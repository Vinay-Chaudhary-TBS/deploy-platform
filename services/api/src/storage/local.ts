/**
 * storage/local.ts
 *
 * Stage 1 publisher: copies the built output to the local `outputs/<id>/`
 * directory, which the request-handler serves by subdomain.
 */

import { cp, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from '../lib/logger.js';
import type { PublishResult } from './index.js';

/**
 * Atomically copies `sourceOutputDir` to `<outputsDir>/<deploymentId>`.
 * Uses a staging directory so a partial write never makes the deployment appear live.
 */
export async function localPublish(
  sourceOutputDir: string,
  deploymentId: string,
  outputsDir: string,
  _logger: Logger,
): Promise<PublishResult> {
  await mkdir(outputsDir, { recursive: true });

  const finalDir = path.join(outputsDir, deploymentId);
  const stagingDir = path.join(outputsDir, `.tmp-${deploymentId}-${Date.now()}`);

  try {
    await cp(sourceOutputDir, stagingDir, { recursive: true });
    await rm(finalDir, { recursive: true, force: true });
    await rename(stagingDir, finalDir);
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  // The URL is determined by the request handler, not us.
  // We return a placeholder; the actual URL was set when the deployment was created.
  return { url: finalDir };
}
