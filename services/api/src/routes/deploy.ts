/**
 * routes/deploy.ts
 *
 * POST /deploy  – start a deployment
 * GET  /deployments/:id – fetch deployment status
 * GET  /deployments     – list all deployments (useful for the dashboard)
 */

import type { Router } from 'express';
import { buildDeploymentUrl, type AppConfig } from '../lib/config.js';
import type { Logger } from '../lib/logger.js';
import type { DeploymentStore } from '../lib/store.js';
import { ValidationError, validateBranch, validateRepoUrl } from '../lib/validate.js';
import type { RunDeployPipelineParams } from '../pipeline/deploy.js';

type RunPipelineFn = (params: RunDeployPipelineParams) => Promise<void>;

export function registerDeployRoutes(
  router: Router,
  config: AppConfig,
  store: DeploymentStore,
  logger: Logger,
  runPipeline: RunPipelineFn,
): void {
  // ── POST /deploy ──────────────────────────────────────────────────────────
  router.post('/deploy', (req, res, next) => {
    const reqId = res.locals['reqId'] as string;

    let repoUrl: string;
    let branch: string | undefined;

    try {
      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};

      repoUrl = validateRepoUrl(body['repoUrl']);
      branch = validateBranch(body['branch']);
    } catch (err) {
      if (err instanceof ValidationError) {
        res.status(400).json({ error: err.code, message: err.message });
        return;
      }
      next(err);
      return;
    }

    if (!store.tryAcquireBuildSlot(config.maxConcurrentBuilds)) {
      logger.warn('deploy.rejected', {
        reqId,
        reason: 'too_many_builds',
        activeBuilds: store.getActiveBuildCount(),
        maxConcurrentBuilds: config.maxConcurrentBuilds,
      });
      res.status(429).json({
        error: 'too_many_builds',
        message: 'Maximum concurrent builds reached. Please try again later.',
      });
      return;
    }

    let id: string;
    let url: string;
    try {
      id = store.generateId();
      url = buildDeploymentUrl(id, config);
      store.create({ id, repoUrl, branch: branch ?? null, url });
    } catch (err) {
      store.releaseBuildSlot();
      next(err);
      return;
    }

    res.locals['deploymentId'] = id;
    logger.info('deploy.accepted', {
      reqId,
      deploymentId: id,
      repoUrl,
      branch: branch ?? 'default',
      url,
    });

    void runPipeline({ id, repoUrl, branch, config, store, logger }).catch((err) => {
      logger.error('deploy.unexpected_error', {
        deploymentId: id,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    res.status(202).json({ id, status: 'building', url });
  });

  // ── GET /deployments ──────────────────────────────────────────────────────
  router.get('/deployments', (_req, res) => {
    res.status(200).json(store.list());
  });

  // ── GET /deployments/:id ──────────────────────────────────────────────────
  router.get('/deployments/:id', (req, res) => {
    res.locals['deploymentId'] = req.params['id'];
    const deployment = store.get(req.params['id']!);
    if (!deployment) {
      res.status(404).json({ error: 'not_found', message: 'Deployment not found' });
      return;
    }
    res.status(200).json(deployment);
  });
}
