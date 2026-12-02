/**
 * pipeline/git.ts
 *
 * Thin wrapper around simple-git's clone.
 * Shallow clones (--depth 1) are used for speed; a specific branch is optional.
 * Arguments are always passed as an array – never interpolated into a shell string.
 */

import { simpleGit } from 'simple-git';

export interface CloneRepoOptions {
  repoUrl: string;
  targetDir: string;
  branch?: string;
  timeoutMs: number;
}

/**
 * Clones `repoUrl` shallowly into `targetDir`.
 * Rejects when the clone takes longer than `timeoutMs`.
 */
export async function cloneRepo({
  repoUrl,
  targetDir,
  branch,
  timeoutMs,
}: CloneRepoOptions): Promise<void> {
  const options: string[] = ['--depth', '1'];
  if (branch) {
    options.push('--branch', branch);
  }

  const git = simpleGit({ timeout: { block: timeoutMs } });
  await git.clone(repoUrl, targetDir, options);
}
