import { cp, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { BuildCommandError, installDependencies, runBuild } from './build.js';
import type { AppConfig } from './config.js';
import {
  assertBuildScript,
  detectOutputDir,
  detectPackageManager,
  readPackageJson,
  type PackageManager,
} from './detect.js';
import { cloneRepo } from './git.js';
import { createLogger, type Logger } from './logger.js';
import type { DeploymentStore } from './store.js';

export interface PipelineDependencies {
  cloneRepo: typeof cloneRepo;
  detectPackageManager: typeof detectPackageManager;
  readPackageJson: typeof readPackageJson;
  assertBuildScript: typeof assertBuildScript;
  installDependencies: typeof installDependencies;
  runBuild: typeof runBuild;
  detectOutputDir: typeof detectOutputDir;
  publishOutput: typeof publishOutput;
}

const defaultDependencies: PipelineDependencies = {
  cloneRepo,
  detectPackageManager,
  readPackageJson,
  assertBuildScript,
  installDependencies,
  runBuild,
  detectOutputDir,
  publishOutput,
};

/**
 * Copies built static files into outputs/<id>/ via a temporary staging folder
 * so re-running a deployment overwrites outputs/<id>/ atomically.
 */
export async function publishOutput(
  sourceOutputDir: string,
  outputsDir: string,
  deploymentId: string,
): Promise<string> {
  await mkdir(outputsDir, { recursive: true });

  const finalDir = path.join(outputsDir, deploymentId);
  const stagingDir = path.join(outputsDir, `.tmp-${deploymentId}-${Date.now()}`);

  try {
    await cp(sourceOutputDir, stagingDir, { recursive: true });
    await rm(finalDir, { recursive: true, force: true });
    await rename(stagingDir, finalDir);
    return finalDir;
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export interface RunDeployPipelineParams {
  id: string;
  repoUrl: string;
  branch?: string;
  config: AppConfig;
  store: DeploymentStore;
  logger?: Logger;
  deps?: Partial<PipelineDependencies>;
}

/**
 * Executes the Stage 1 deployment pipeline in the background:
 * clone -> detect package manager -> install -> build -> detect output -> publish -> cleanup.
 * Always cleans up the temporary cloned repo directory and releases the build slot.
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
    if (left <= 0) {
      throw new Error(`Build timed out after ${config.buildTimeoutSeconds} seconds`);
    }
    return left;
  };

  log.info('deploy.started', { repoUrl, branch: branch ?? 'default' });

  try {
    let stepStartedAt = Date.now();
    store.update(id, { status: 'building', step: 'cloning' });
    log.info('deploy.step', { step: 'cloning' });
    await deps.cloneRepo({
      repoUrl,
      targetDir: repoDir,
      branch,
      timeoutMs: remainingMs(),
    });
    log.info('deploy.step.done', { step: 'cloning', durationMs: Date.now() - stepStartedAt });

    stepStartedAt = Date.now();
    store.update(id, { step: 'installing' });
    const pkg = await deps.readPackageJson(repoDir);
    const pm: PackageManager = await deps.detectPackageManager(repoDir);
    log.info('deploy.step', { step: 'installing', pm });
    await deps.installDependencies(pm, repoDir, remainingMs(), (line, stream) => {
      log.debug('deploy.output', { step: 'installing', stream, line });
    });
    log.info('deploy.step.done', {
      step: 'installing',
      pm,
      durationMs: Date.now() - stepStartedAt,
    });

    stepStartedAt = Date.now();
    store.update(id, { step: 'building' });
    deps.assertBuildScript(pkg);
    log.info('deploy.step', { step: 'building', pm });
    await deps.runBuild(pm, repoDir, remainingMs(), (line, stream) => {
      log.debug('deploy.output', { step: 'building', stream, line });
    });
    log.info('deploy.step.done', {
      step: 'building',
      pm,
      durationMs: Date.now() - stepStartedAt,
    });

    stepStartedAt = Date.now();
    store.update(id, { step: 'publishing' });
    const outputDir = await deps.detectOutputDir(repoDir);
    log.info('deploy.step', { step: 'publishing', outputDir: path.basename(outputDir) });
    const publishedDir = await deps.publishOutput(outputDir, config.outputsDir, id);
    log.info('deploy.step.done', {
      step: 'publishing',
      publishedDir,
      durationMs: Date.now() - stepStartedAt,
    });

    const updated = store.update(id, {
      status: 'live',
      step: 'done',
      finishedAt: new Date().toISOString(),
    });
    log.info('deploy.live', {
      url: updated?.url ?? null,
      durationMs: Date.now() - startedAt,
    });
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
