/**
 * pipeline/build.ts
 *
 * Runs npm / pnpm / yarn install and build via child_process.spawn.
 *
 * Key design decisions (from the README):
 * - Use spawn (not exec) to avoid buffering all output in memory.
 * - Stream stdout/stderr line-by-line so Stage 7 can expose live logs.
 * - Never set NODE_ENV=production during install – build tools like Vite
 *   are devDependencies and would be skipped.
 * - Kill the entire process group on timeout (Linux/macOS: negative PID).
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { PackageManager } from './detect.js';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface RunCommandOptions {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  onLog?: (line: string, stream: 'stdout' | 'stderr') => void;
}

export interface RunCommandResult {
  exitCode: number;
  tailLines: string[];
}

// ─── Error class ─────────────────────────────────────────────────────────────

export class BuildCommandError extends Error {
  readonly exitCode: number;
  readonly tailLines: string[];

  constructor(message: string, exitCode: number, tailLines: string[]) {
    super(message);
    this.name = 'BuildCommandError';
    this.exitCode = exitCode;
    this.tailLines = tailLines;
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const MAX_TAIL_LINES = 50;
const KILL_GRACE_MS = 5_000;

function resolveExecutable(command: string): string {
  if (process.platform === 'win32' && !command.endsWith('.cmd')) {
    return `${command}.cmd`;
  }
  return command;
}

function killProcessTree(pid: number, signal: NodeJS.Signals): void {
  try {
    // Negative PID kills the entire process group (Linux/macOS).
    // On Windows we can only kill the root process.
    process.kill(process.platform !== 'win32' ? -pid : pid, signal);
  } catch {
    // Process may have already exited.
  }
}

// ─── Core spawn wrapper ───────────────────────────────────────────────────────

/**
 * Runs a command via spawn, streams line output, and enforces a wall-clock timeout.
 * Never sets NODE_ENV so devDependencies are always available during builds.
 */
export async function spawnCommand({
  command,
  args,
  cwd,
  timeoutMs,
  onLog,
}: RunCommandOptions): Promise<RunCommandResult> {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv['NODE_ENV'];

  const executable = resolveExecutable(command);
  const tailLines: string[] = [];

  const pushLine = (line: string, stream: 'stdout' | 'stderr') => {
    tailLines.push(line);
    if (tailLines.length > MAX_TAIL_LINES) tailLines.shift();
    onLog?.(line, stream);
  };

  return new Promise<RunCommandResult>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let timedOut = false;
    let settled = false;
    let forceKillTimer: NodeJS.Timeout | undefined;

    const stdoutRl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const stderrRl = createInterface({ input: child.stderr, crlfDelay: Infinity });
    stdoutRl.on('line', (line) => pushLine(line, 'stdout'));
    stderrRl.on('line', (line) => pushLine(line, 'stderr'));

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) {
        killProcessTree(child.pid, 'SIGTERM');
        forceKillTimer = setTimeout(() => {
          if (child.pid !== undefined) killProcessTree(child.pid, 'SIGKILL');
        }, KILL_GRACE_MS);
        forceKillTimer.unref();
      }
    }, timeoutMs);
    timeoutTimer.unref();

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      stdoutRl.close();
      stderrRl.close();
    };

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Failed to start ${command}: ${err.message}`));
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();

      if (timedOut) {
        reject(new Error(`Build timed out after ${Math.ceil(timeoutMs / 1000)} seconds`));
        return;
      }

      resolve({ exitCode: code ?? (signal ? 1 : 0), tailLines });
    });
  });
}

// ─── High-level install / build ──────────────────────────────────────────────

export async function installDependencies(
  pm: PackageManager,
  repoDir: string,
  timeoutMs: number,
  onLog?: (line: string, stream: 'stdout' | 'stderr') => void,
): Promise<void> {
  const result = await spawnCommand({
    command: pm,
    args: ['install'],
    cwd: repoDir,
    timeoutMs,
    onLog,
  });

  if (result.exitCode !== 0) {
    throw new BuildCommandError(
      `Install finished with exit code ${result.exitCode}`,
      result.exitCode,
      result.tailLines,
    );
  }
}

export async function runBuild(
  pm: PackageManager,
  repoDir: string,
  timeoutMs: number,
  onLog?: (line: string, stream: 'stdout' | 'stderr') => void,
): Promise<void> {
  const result = await spawnCommand({
    command: pm,
    args: ['run', 'build'],
    cwd: repoDir,
    timeoutMs,
    onLog,
  });

  if (result.exitCode !== 0) {
    throw new BuildCommandError(
      `Build finished with exit code ${result.exitCode}`,
      result.exitCode,
      result.tailLines,
    );
  }
}
