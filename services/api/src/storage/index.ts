/**
 * storage/index.ts
 *
 * Thin abstraction over the publish step so the pipeline can call
 * `publishOutput(...)` without caring whether we are writing to the
 * local filesystem (Stage 1) or Cloudflare R2 (Stage 2+).
 *
 * Usage:
 *   const publisher = createPublisher(config, logger);
 *   const url = await publisher.publish(outputDir, deploymentId);
 */

import type { AppConfig } from '../lib/config.js';
import type { Logger } from '../lib/logger.js';
import { localPublish } from './local.js';
import { r2Publish } from './r2.js';

export interface PublishResult {
  /** Public URL where the deployment is accessible */
  url: string;
}

export interface Publisher {
  /**
   * Publishes the contents of `outputDir` for a given `deploymentId`.
   * Returns the public URL of the deployed site.
   */
  publish(outputDir: string, deploymentId: string): Promise<PublishResult>;
}

/**
 * Returns the correct publisher based on config:
 * – If R2 credentials are set  → R2Publisher (Stage 2)
 * – Otherwise                  → LocalPublisher (Stage 1 fallback)
 */
export function createPublisher(config: AppConfig, logger: Logger): Publisher {
  if (config.r2) {
    logger.info('storage.mode', { mode: 'r2', bucket: config.r2.bucket });
    return {
      publish: (outputDir, deploymentId) =>
        r2Publish(outputDir, deploymentId, config.r2!, config, logger),
    };
  }

  logger.info('storage.mode', { mode: 'local', outputsDir: config.outputsDir });
  return {
    publish: (outputDir, deploymentId) =>
      localPublish(outputDir, deploymentId, config.outputsDir, logger),
  };
}
