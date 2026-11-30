import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export type PackageManager = 'pnpm' | 'yarn' | 'npm';

const OUTPUT_CANDIDATES = ['dist', 'build', 'out'] as const;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detects the repository's package manager from its lockfile.
 */
export async function detectPackageManager(repoDir: string): Promise<PackageManager> {
  if (await fileExists(path.join(repoDir, 'pnpm-lock.yaml'))) {
    return 'pnpm';
  }
  if (await fileExists(path.join(repoDir, 'yarn.lock'))) {
    return 'yarn';
  }
  return 'npm';
}

export interface RepoPackageJson {
  scripts?: Record<string, unknown>;
}

/**
 * Reads and parses package.json from the cloned repository root.
 */
export async function readPackageJson(repoDir: string): Promise<RepoPackageJson> {
  const pkgPath = path.join(repoDir, 'package.json');
  let raw: string;
  try {
    raw = await readFile(pkgPath, 'utf8');
  } catch {
    throw new Error('No package.json found in repository.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Repository package.json is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Repository package.json must be a JSON object.');
  }

  return parsed as RepoPackageJson;
}

/**
 * Ensures package.json defines a non-empty build script.
 */
export function assertBuildScript(pkg: RepoPackageJson): void {
  const buildScript = pkg.scripts?.build;
  if (typeof buildScript !== 'string' || !buildScript.trim()) {
    throw new Error('Repository package.json does not define a build script.');
  }
}

/**
 * Detects the first existing output directory among dist, build, and out.
 */
export async function detectOutputDir(repoDir: string): Promise<string> {
  for (const candidate of OUTPUT_CANDIDATES) {
    const candidatePath = path.join(repoDir, candidate);
    try {
      const info = await stat(candidatePath);
      if (info.isDirectory()) {
        return candidatePath;
      }
    } catch {
      // Candidate does not exist; try next.
    }
  }

  throw new Error('Build finished but no dist/build/out folder was found.');
}
