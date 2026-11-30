import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

// Load <repo>/.env if it exists. Real environment variables always win.
dotenv.config({ path: path.join(repoRoot, ".env"), quiet: true });

export interface Config {
  port: number;
  baseDomain: string;
  requestHandlerPort: number;
  outputsDir: string;
  reposDir: string;
  buildTimeoutMs: number;
  maxConcurrentBuilds: number;
  /** Extra environment variable NAMES to pass to builds (BUILD_ENV_PASSTHROUGH=A,B). Values come from the API's env. */
  buildEnvPassthrough: string[];
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}: "${raw}" (expected a positive integer)`);
  }
  return value;
}

/** Pure function over an env object so it can be tested. Fails fast on bad values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: int(env, "API_PORT", 3000),
    baseDomain: (env.BASE_DOMAIN || "localhost").toLowerCase(),
    requestHandlerPort: int(env, "REQUEST_HANDLER_PORT", 3001),
    outputsDir: path.resolve(env.OUTPUTS_DIR || path.join(repoRoot, "data", "outputs")),
    reposDir: path.resolve(env.REPOS_DIR || path.join(repoRoot, "data", "repos")),
    buildTimeoutMs: int(env, "BUILD_TIMEOUT_SECONDS", 600) * 1000,
    maxConcurrentBuilds: int(env, "MAX_CONCURRENT_BUILDS", 1),
    buildEnvPassthrough: (env.BUILD_ENV_PASSTHROUGH || "")
      .split(",")
      .map((n) => n.trim())
      .filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)),
  };
}

/** Address the deployed site will have once it is live. */
export function siteUrl(config: Config, id: string): string {
  return `http://${id}.${config.baseDomain}:${config.requestHandlerPort}`;
}
