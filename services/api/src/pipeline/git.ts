import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { simpleGit } from 'simple-git';

export interface CloneOptions {
  repoUrl: string;
  targetDir: string;
  branch?: string;
  timeoutMs?: number;
}

/**
 * Shallow-clones a repository into targetDir using simple-git.
 * Disables interactive git credential prompts so missing/private repos fail fast.
 */
export async function cloneRepo({
  repoUrl,
  targetDir,
  branch,
  timeoutMs = 120_000,
}: CloneOptions): Promise<void> {
  await mkdir(path.dirname(targetDir), { recursive: true });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();

  const args = ['--depth', '1'];
  if (branch) {
    args.push('--branch', branch, '--single-branch');
  }

  try {
    const git = simpleGit({
      abort: controller.signal,
      timeout: { block: timeoutMs },
      allowEnvironment: ['GIT_TERMINAL_PROMPT'],
    }).env('GIT_TERMINAL_PROMPT', '0');

    await git.clone(repoUrl, targetDir, args);
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Repository clone timed out after ${Math.ceil(timeoutMs / 1000)} seconds`);
    }
    const rawMessage = err instanceof Error ? err.message : String(err);
    const cleaned = rawMessage.split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
    throw new Error(`Failed to clone repository: ${cleaned || 'unknown git error'}`);
  } finally {
    clearTimeout(timer);
  }
}
