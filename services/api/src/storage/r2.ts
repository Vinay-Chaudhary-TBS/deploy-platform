/**
 * storage/r2.ts
 *
 * Stage 2 publisher: uploads every file from the build output directory to
 * Cloudflare R2 (S3-compatible) under the prefix `<deploymentId>/`.
 *
 * Uses @aws-sdk/lib-storage's Upload helper for multipart uploads, which
 * handles large files gracefully and streams from disk rather than buffering.
 *
 * Content-type is inferred by file extension so the browser renders HTML, CSS,
 * and JS correctly without an extra step.
 */

import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import type { R2Config, AppConfig } from '../lib/config.js';
import type { Logger } from '../lib/logger.js';
import type { PublishResult } from './index.js';

// ─── MIME type map (extend as needed) ───────────────────────────────────────

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
};

function inferContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

// ─── Recursive file walker ───────────────────────────────────────────────────

async function listAllFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const results: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listAllFiles(fullPath)));
    } else {
      results.push(fullPath);
    }
  }

  return results;
}

// ─── R2 client factory ───────────────────────────────────────────────────────

function createR2Client(r2: R2Config): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: `https://${r2.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: r2.accessKeyId,
      secretAccessKey: r2.secretAccessKey,
    },
  });
}

// ─── Upload a single file ────────────────────────────────────────────────────

async function uploadFile(
  client: S3Client,
  bucket: string,
  key: string,
  filePath: string,
): Promise<void> {
  const fileSize = (await stat(filePath)).size;
  const contentType = inferContentType(filePath);

  const upload = new Upload({
    client,
    params: {
      Bucket: bucket,
      Key: key,
      Body: createReadStream(filePath),
      ContentType: contentType,
      ContentLength: fileSize,
      // Static assets with content-hash in filename can be cached aggressively.
      // For index.html and other entry points we set no-cache so updates propagate.
      CacheControl: path.basename(filePath) === 'index.html'
        ? 'no-cache, no-store, must-revalidate'
        : 'public, max-age=31536000, immutable',
    },
    // Upload in parallel chunks of 10 MB
    partSize: 10 * 1024 * 1024,
    queueSize: 4,
  });

  await upload.done();
}

// ─── Main publish function ───────────────────────────────────────────────────

/**
 * Uploads all files from `sourceOutputDir` to R2 under the key prefix
 * `<deploymentId>/`.  Logs progress per file and returns the public URL
 * of the deployment's index.html.
 */
export async function r2Publish(
  sourceOutputDir: string,
  deploymentId: string,
  r2Config: R2Config,
  config: Pick<AppConfig, 'baseDomain' | 'requestHandlerPort'>,
  logger: Logger,
): Promise<PublishResult> {
  const client = createR2Client(r2Config);
  const files = await listAllFiles(sourceOutputDir);

  if (files.length === 0) {
    throw new Error('R2 upload: no files found in output directory');
  }

  logger.info('r2.upload.start', {
    deploymentId,
    bucket: r2Config.bucket,
    fileCount: files.length,
  });

  // Upload all files concurrently (bounded to avoid overwhelming the API)
  const CONCURRENCY = 10;
  let uploaded = 0;

  for (let i = 0; i < files.length; i += CONCURRENCY) {
    const batch = files.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (filePath) => {
        const relPath = path.relative(sourceOutputDir, filePath);
        // Always use forward slashes in S3 keys
        const key = `${deploymentId}/${relPath.split(path.sep).join('/')}`;

        logger.debug('r2.upload.file', { key, contentType: inferContentType(filePath) });

        await uploadFile(client, r2Config.bucket, key, filePath);
        uploaded += 1;
      }),
    );

    logger.info('r2.upload.progress', {
      deploymentId,
      uploaded,
      total: files.length,
    });
  }

  logger.info('r2.upload.done', { deploymentId, uploaded });

  // Build the public URL.  If the user has set a custom CDN / public base URL
  // on the R2 bucket, use that.  Otherwise fall back to the request-handler URL.
  const url = r2Config.publicBaseUrl
    ? `${r2Config.publicBaseUrl.replace(/\/$/, '')}/${deploymentId}/`
    : buildPublicUrl(deploymentId, config);

  return { url };
}

function buildPublicUrl(
  id: string,
  config: Pick<AppConfig, 'baseDomain' | 'requestHandlerPort'>,
): string {
  if (config.requestHandlerPort === 443) return `https://${id}.${config.baseDomain}`;
  if (config.requestHandlerPort === 80) return `http://${id}.${config.baseDomain}`;
  return `http://${id}.${config.baseDomain}:${config.requestHandlerPort}`;
}
