/**
 * src/app.ts
 *
 * Builds and returns the Express application.
 * Separated from index.ts so the app can be imported in tests without
 * starting the HTTP server.
 */

import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express, { type ErrorRequestHandler, type Express } from 'express';
import { loadConfig, type AppConfig } from './lib/config.js';
import { createLogger, type Logger } from './lib/logger.js';
import { deploymentStore, type DeploymentStore } from './lib/store.js';
import { runDeployPipeline, type RunDeployPipelineParams } from './pipeline/deploy.js';
import { registerDeployRoutes } from './routes/deploy.js';
import { registerHealthRoute } from './routes/health.js';

export interface CreateAppOptions {
  config?: AppConfig;
  store?: DeploymentStore;
  logger?: Logger;
  runPipeline?: (params: RunDeployPipelineParams) => Promise<void>;
}

const REQUEST_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

function resolveRequestId(headerValue: string | string[] | undefined): string {
  const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (candidate && REQUEST_ID_REGEX.test(candidate)) return candidate;
  return randomUUID();
}

export function createApp(options: CreateAppOptions = {}): Express {
  const config = options.config ?? loadConfig();
  const store = options.store ?? deploymentStore;
  const logger =
    options.logger ?? createLogger({ level: config.logLevel, format: config.logFormat });
  const runPipeline = options.runPipeline ?? runDeployPipeline;

  const app = express();
  app.disable('x-powered-by');

  // ── Request tracking middleware ───────────────────────────────────────────
  app.use((req, res, next) => {
    const reqId = resolveRequestId(req.headers['x-request-id']);
    const startedAt = Date.now();
    res.locals['reqId'] = reqId;
    res.setHeader('X-Request-Id', reqId);

    res.on('finish', () => {
      const durationMs = Date.now() - startedAt;
      const fields = {
        reqId,
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        durationMs,
        deploymentId: res.locals['deploymentId'] as string | undefined,
      };

      if (req.path === '/healthz' && res.statusCode < 400) {
        logger.debug('http.request', fields);
      } else if (res.statusCode >= 500) {
        logger.error('http.request', fields);
      } else if (res.statusCode >= 400) {
        logger.warn('http.request', fields);
      } else {
        logger.info('http.request', fields);
      }
    });

    next();
  });

  app.use(cors());
  app.use(express.json({ limit: '64kb' }));

  // ── Routes ────────────────────────────────────────────────────────────────
  registerHealthRoute(app, config);
  registerDeployRoutes(app, config, store, logger, runPipeline);

  // ── 404 catch-all ─────────────────────────────────────────────────────────
  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'Route not found' });
  });

  // ── Global error handler ──────────────────────────────────────────────────
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    logger.error('http.unhandled_error', {
      error: err instanceof Error ? err.message : String(err),
    });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal_error', message: 'An unexpected error occurred' });
    }
  };
  app.use(errorHandler);

  return app;
}
