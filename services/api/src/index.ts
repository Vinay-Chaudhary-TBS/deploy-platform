/**
 * src/index.ts
 *
 * Entry point: load config, create the app, and start listening.
 */

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './lib/config.js';
import { createLogger } from './lib/logger.js';
import { createApp } from './app.js';

function isMain(): boolean {
  try {
    return (
      pathToFileURL(realpathSync(process.argv[1]!)).href ===
      import.meta.url
    );
  } catch {
    return false;
  }
}

if (isMain()) {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel, format: config.logFormat });

  logger.info('api.starting', {
    port: config.apiPort,
    stage: 2,
    storage: config.r2 ? 'r2' : 'local',
    r2Bucket: config.r2?.bucket ?? null,
  });

  const app = createApp({ config, logger });

  const server = app.listen(config.apiPort, () => {
    logger.info('api.ready', {
      port: config.apiPort,
      baseDomain: config.baseDomain,
      storage: config.r2 ? 'r2' : 'local',
    });
  });

  // Graceful shutdown
  const shutdown = (signal: string) => {
    logger.info('api.shutdown', { signal });
    server.close(() => {
      logger.info('api.stopped');
      process.exit(0);
    });
    // Force exit after 10 s if connections are still open
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
