/**
 * pipeline/detect.ts
 *
 * Detects the package manager and the output folder produced by the build.
 */

import { access, readFile } from 'node:fs/promises';
import path from 'node:path';

export type PackageManager = 'npm' | 'pnpm' | 'yarn';

/** Candidate output folders, checked in priority order. */
const OUTPUT_DIR_CANDIDATES = ['dist', 'build', 'out', '.next', 'public'] as const;

/**
 * Detects which package manager to use by checking for lockfiles.
 * Falls back to npm if no lockfile is found.
 */
export async function detectPackageManager(repoDir: string): Promise<PackageManager> {
  const checks: Array<[string, PackageManager]> = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['package-lock.json', 'npm'],
  ];

  for (const [lockfile, pm] of checks) {
    try {
      await access(path.join(repoDir, lockfile));
      return pm;
    } catch {
      // not found, try next
    }
  }

  return 'npm';
}

export interface PackageJson {
  scripts?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Reads and parses package.json from `repoDir`.
 * Throws with a clear message if it is missing or malformed.
 */
export async function readPackageJson(repoDir: string): Promise<PackageJson> {
  const pkgPath = path.join(repoDir, 'package.json');
  let raw: string;
  try {
    raw = await readFile(pkgPath, 'utf-8');
  } catch {
    throw new Error('No package.json found in the repository root');
  }

  try {
    return JSON.parse(raw) as PackageJson;
  } catch {
    throw new Error('package.json is not valid JSON');
  }
}

/**
 * Throws if the package.json has no `build` script, before we even try to run it.
 */
export function assertBuildScript(pkg: PackageJson): void {
  if (!pkg.scripts?.['build']) {
    throw new Error(
      'No "build" script found in package.json. Add a build script to your project.',
    );
  }
}

/**
 * Returns the first output directory that exists after a build.
 * Throws with a descriptive message if none of the candidates are found.
 */
export async function detectOutputDir(repoDir: string): Promise<string> {
  for (const candidate of OUTPUT_DIR_CANDIDATES) {
    const dir = path.join(repoDir, candidate);
    try {
      await access(dir);
      return dir;
    } catch {
      // not found
    }
  }

  throw new Error(
    `Build finished but no output folder was found. ` +
      `Checked: ${OUTPUT_DIR_CANDIDATES.join(', ')}. ` +
      `Configure your build tool to output to one of these directories.`,
  );
}
