import { existsSync } from 'node:fs';
import path from 'node:path';
import type { LogFormat, LogLevel } from './logger.js';

// ─── Core Config ────────────────────────────────────────────────────────────

export interface AppConfig {
  apiPort: number;
  baseDomain: string;
  requestHandlerPort: number;
  outputsDir: string;
  reposDir: string;
  buildTimeoutSeconds: number;
  maxConcurrentBuilds: number;
  logLevel: LogLevel;
  logFormat: LogFormat;
  // Stage 2 – Cloudflare R2
  r2: R2Config | null;
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Public base URL where the R2 bucket / CDN serves files, e.g. https://pub.example.com */
  publicBaseUrl: string | null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error', 'silent']);
const VALID_LOG_FORMATS = new Set<LogFormat>(['pretty', 'json']);

function parseEnum<T extends string>(
  raw: string | undefined,
  name: string,
  valid: Set<T>,
  fallback: T,
): T {
  if (raw === undefined) return fallback;
  const normalized = raw.trim().toLowerCase() as T;
  if (!valid.has(normalized)) {
    throw new Error(
      `Invalid config: ${name} must be one of ${Array.from(valid).join(', ')} (got "${raw}")`,
    );
  }
  return normalized;
}

function parsePositiveInt(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid config: ${name} must be a positive integer (got "${raw}")`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid config: ${name} must be > 0 (got "${raw}")`);
  }
  return value;
}

function parsePort(raw: string | undefined, name: string, fallback: number): number {
  const port = parsePositiveInt(raw, name, fallback);
  if (port > 65535) {
    throw new Error(`Invalid config: ${name} must be <= 65535 (got ${port})`);
  }
  return port;
}

function parseNonEmptyString(raw: string | undefined, name: string, fallback: string): string {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`Invalid config: ${name} must not be empty`);
  return trimmed;
}

function requireNonEmptyString(raw: string | undefined, name: string): string {
  const val = raw?.trim();
  if (!val) throw new Error(`Missing required config: ${name} must be set and non-empty`);
  return val;
}

// ─── R2 config (all four keys must be present to enable Stage 2) ────────────

function loadR2Config(env: NodeJS.ProcessEnv): R2Config | null {
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = env.R2_BUCKET?.trim();

  // If none are set, Stage 2 is disabled – fall back to local outputs/
  if (!accountId && !accessKeyId && !secretAccessKey && !bucket) return null;

  // If some but not all are set, fail fast so misconfiguration is obvious
  return {
    accountId: requireNonEmptyString(accountId, 'R2_ACCOUNT_ID'),
    accessKeyId: requireNonEmptyString(accessKeyId, 'R2_ACCESS_KEY_ID'),
    secretAccessKey: requireNonEmptyString(secretAccessKey, 'R2_SECRET_ACCESS_KEY'),
    bucket: requireNonEmptyString(bucket, 'R2_BUCKET'),
    publicBaseUrl: env.R2_PUBLIC_BASE_URL?.trim() || null,
  };
}

// ─── Main loader ─────────────────────────────────────────────────────────────

/**
 * Loads optional .env from cwd, then validates and returns the full AppConfig.
 * Throws at startup on any missing / invalid required value.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (env === process.env) {
    const envPath = path.resolve(process.cwd(), '.env');
    if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
    }
  }

  const baseDomain = parseNonEmptyString(env.BASE_DOMAIN, 'BASE_DOMAIN', 'localhost');
  if (/[/:@\s]/.test(baseDomain)) {
    throw new Error(
      `Invalid config: BASE_DOMAIN must be a plain hostname (got "${baseDomain}")`,
    );
  }

  const outputsDirRaw = parseNonEmptyString(env.OUTPUTS_DIR, 'OUTPUTS_DIR', './outputs');
  const reposDirRaw = parseNonEmptyString(env.REPOS_DIR, 'REPOS_DIR', './repos');

  return {
    apiPort: parsePort(env.API_PORT, 'API_PORT', 3000),
    baseDomain,
    requestHandlerPort: parsePort(env.REQUEST_HANDLER_PORT, 'REQUEST_HANDLER_PORT', 3001),
    outputsDir: path.resolve(outputsDirRaw),
    reposDir: path.resolve(reposDirRaw),
    buildTimeoutSeconds: parsePositiveInt(env.BUILD_TIMEOUT_SECONDS, 'BUILD_TIMEOUT_SECONDS', 600),
    maxConcurrentBuilds: parsePositiveInt(env.MAX_CONCURRENT_BUILDS, 'MAX_CONCURRENT_BUILDS', 1),
    logLevel: parseEnum(env.LOG_LEVEL, 'LOG_LEVEL', VALID_LOG_LEVELS, 'info'),
    logFormat: parseEnum(env.LOG_FORMAT, 'LOG_FORMAT', VALID_LOG_FORMATS, 'pretty'),
    r2: loadR2Config(env),
  };
}

/**
 * Builds the public URL where a deployment will be served by the request handler.
 */
export function buildDeploymentUrl(
  id: string,
  config: Pick<AppConfig, 'baseDomain' | 'requestHandlerPort'>,
): string {
  if (config.requestHandlerPort === 443) return `https://${id}.${config.baseDomain}`;
  if (config.requestHandlerPort === 80) return `http://${id}.${config.baseDomain}`;
  return `http://${id}.${config.baseDomain}:${config.requestHandlerPort}`;
}
