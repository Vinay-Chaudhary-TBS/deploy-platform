/**
 * pipeline/deploy.ts
 *
 * Orchestrates the full deployment pipeline:
 *   clone → install → build → publish (local or R2) → cleanup
 *
 * Stage 2 change: publish step delegates to the Publisher abstraction
 * in src/storage/index.ts instead of always writing to local disk.
 *
 * The pipeline is designed to be moved verbatim into `services/build-worker`
 * in Stage 3 with minimal changes.
 */

import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../lib/config.js';
import { createLogger, type Logger } from '../lib/logger.js';
import type { DeploymentStore } from '../lib/store.js';
import { createPublisher } from '../storage/index.js';
import {
  BuildCommandError,
  installDependencies,
  runBuild,
} from './build.js';
import {
  assertBuildScript,
  detectOutputDir,
  detectPackageManager,
  readPackageJson,
} from './detect.js';
import { cloneRepo } from './git.js';

// ─── Dependency injection (makes unit testing easy) ──────────────────────────

export interface PipelineDependencies {
  cloneRepo: typeof cloneRepo;
  readPackageJson: typeof readPackageJson;
  detectPackageManager: typeof detectPackageManager;
  assertBuildScript: typeof assertBuildScript;
  installDependencies: typeof installDependencies;
  runBuild: typeof runBuild;
  detectOutputDir: typeof detectOutputDir;
}

const defaultDependencies: PipelineDependencies = {
  cloneRepo,
  readPackageJson,
  detectPackageManager,
  assertBuildScript,
  installDependencies,
  runBuild,
  detectOutputDir,
};

// ─── Pipeline params ─────────────────────────────────────────────────────────

export interface RunDeployPipelineParams {
  id: string;
  repoUrl: string;
  branch?: string;
  config: AppConfig;
  store: DeploymentStore;
  logger?: Logger;
  deps?: Partial<PipelineDependencies>;
}

// ─── Main pipeline ───────────────────────────────────────────────────────────

/**
 * Runs the deployment pipeline in the background.
 * Always cleans up the temp clone directory and releases the build slot,
 * even on failure.
 */
export async function runDeployPipeline({
  id,
  repoUrl,
  branch,
  config,
  store,
  logger,
  deps: overrides,
}: RunDeployPipelineParams): Promise<void> {
  const deps: PipelineDependencies = { ...defaultDependencies, ...overrides };
  const log = (
    logger ?? createLogger({ level: config.logLevel, format: config.logFormat })
  ).child({ deploymentId: id });

  const repoDir = path.join(config.reposDir, id);
  const startedAt = Date.now();
  const deadline = startedAt + config.buildTimeoutSeconds * 1000;

  const remainingMs = (): number => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`Build timed out after ${config.buildTimeoutSeconds} seconds`);
    return left;
  };

  // Create the publisher once; it decides local vs R2 based on config
  const publisher = createPublisher(config, log);

  log.info('deploy.started', { repoUrl, branch: branch ?? 'default' });

  try {
    // ── 1. Clone ──────────────────────────────────────────────────────────────
    let stepStart = Date.now();
    store.update(id, { status: 'building', step: 'cloning' });
    log.info('deploy.step', { step: 'cloning' });

    await deps.cloneRepo({ repoUrl, targetDir: repoDir, branch, timeoutMs: remainingMs() });
    log.info('deploy.step.done', { step: 'cloning', durationMs: Date.now() - stepStart });

    // ── 2. Install ────────────────────────────────────────────────────────────
    stepStart = Date.now();
    store.update(id, { step: 'installing' });
    const pkg = await deps.readPackageJson(repoDir);
    const pm = await deps.detectPackageManager(repoDir);
    log.info('deploy.step', { step: 'installing', pm });

    await deps.installDependencies(pm, repoDir, remainingMs(), (line, stream) => {
      log.debug('deploy.output', { step: 'installing', stream, line });
    });
    log.info('deploy.step.done', { step: 'installing', pm, durationMs: Date.now() - stepStart });

    // ── 3. Build ──────────────────────────────────────────────────────────────
    stepStart = Date.now();
    store.update(id, { step: 'building' });
    deps.assertBuildScript(pkg);
    log.info('deploy.step', { step: 'building', pm });

    await deps.runBuild(pm, repoDir, remainingMs(), (line, stream) => {
      log.debug('deploy.output', { step: 'building', stream, line });
    });
    log.info('deploy.step.done', { step: 'building', pm, durationMs: Date.now() - stepStart });

    // ── 4. Publish ────────────────────────────────────────────────────────────
    stepStart = Date.now();
    store.update(id, { step: 'publishing', status: 'uploading' });
    const outputDir = await deps.detectOutputDir(repoDir);
    log.info('deploy.step', { step: 'publishing', outputDir: path.basename(outputDir) });

    const { url: publishedUrl } = await publisher.publish(outputDir, id);
    log.info('deploy.step.done', {
      step: 'publishing',
      publishedUrl,
      durationMs: Date.now() - stepStart,
    });

    // ── 5. Mark live ──────────────────────────────────────────────────────────
    const updated = store.update(id, {
      status: 'live',
      step: 'done',
      finishedAt: new Date().toISOString(),
    });
    log.info('deploy.live', { url: updated?.url ?? null, durationMs: Date.now() - startedAt });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Deployment failed unexpectedly';
    const current = store.get(id);
    store.update(id, {
      status: 'failed',
      error: message,
      url: null,
      finishedAt: new Date().toISOString(),
    });
    log.error('deploy.failed', {
      step: current?.step ?? 'unknown',
      error: message,
      durationMs: Date.now() - startedAt,
      tail: err instanceof BuildCommandError ? err.tailLines.slice(-10) : undefined,
    });
  } finally {
    // Always clean up the clone directory and release the slot
    await rm(repoDir, { recursive: true, force: true }).catch((cleanupErr) => {
      log.warn('deploy.cleanup_failed', {
        repoDir,
        error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
      });
    });
    store.releaseBuildSlot();
    log.debug('deploy.cleaned_up', { activeBuilds: store.getActiveBuildCount() });
  }
}
