/**
 * routes/health.ts
 *
 * GET /healthz – liveness / readiness probe used by Docker Compose and Kubernetes.
 */

import type { Router } from 'express';
import type { AppConfig } from '../lib/config.js';

export function registerHealthRoute(router: Router, config: AppConfig): void {
  router.get('/healthz', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      stage: 2,
      storage: config.r2 ? 'r2' : 'local',
    });
  });
}
