import { spawn } from "node:child_process";
import { UserError } from "./errors.js";

export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  /** Used in the failure message, e.g. "Install" or "Build". */
  label?: string;
  /** Called once per output line (stdout and stderr). Becomes the live log stream in Stage 7. */
  onLine?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
}

// Only these variables are passed to child processes. Anything else in the API's environment
// (database URLs, R2 keys, ...) stays invisible to code from cloned repositories.
const PASS_THROUGH = [
  "PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL",
  // Network settings: without these, npm and git hang or fail behind a proxy or a TLS-inspecting
  // gateway. They are connectivity config, not application secrets.
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "NPM_CONFIG_USERCONFIG", "NPM_CONFIG_REGISTRY", "npm_config_registry",
];

/** Minimal environment for builds. Deliberately does NOT set NODE_ENV (production would skip devDependencies). */
export function buildEnv(
  source: NodeJS.ProcessEnv = process.env,
  extraPassThrough: string[] = [],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [...PASS_THROUGH, ...extraPassThrough]) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  env.NO_UPDATE_NOTIFIER = "1";
  env.npm_config_update_notifier = "false";
  env.npm_config_fund = "false";
  env.npm_config_audit = "false";
  env.DISABLE_OPENCOLLECTIVE = "1";
  env.ADBLOCK = "1";
  return env;
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL"); // negative pid = whole process group
  } catch {
    try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  }
}

/**
 * Run one command with a timeout, streaming output line by line.
 * Uses spawn (not exec) so output is never buffered in memory, and passes args as an array
 * so nothing is ever interpreted by a shell.
 */
export function run(cmd: string, args: string[], opts: RunOptions): Promise<void> {
  const label = opts.label ?? cmd;
  const isWin = process.platform === "win32";

  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? buildEnv(),
      shell: isWin, // npm is npm.cmd on Windows; args here are fixed strings, never user input
      detached: !isWin, // own process group, so a timeout can kill the whole tree
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, opts.timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const attach = (stream: NodeJS.ReadableStream) => {
      let buffer = "";
      stream.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) if (line) opts.onLine?.(line);
        if (buffer.length > 1_000_000) { // a single enormous line: flush instead of growing forever
          opts.onLine?.(buffer);
          buffer = "";
        }
      });
      stream.on("end", () => {
        if (buffer) opts.onLine?.(buffer);
      });
    };
    attach(child.stdout!);
    attach(child.stderr!);

    child.on("error", (err: NodeJS.ErrnoException) => {
      finish(() =>
        reject(err.code === "ENOENT" ? new UserError(`${cmd} is not installed on the server`) : err),
      );
    });

    child.on("close", (code, signal) => {
      finish(() => {
        if (timedOut) return reject(new UserError("Build timed out"));
        if (code === 0) return resolve();
        reject(new UserError(`${label} failed with exit code ${code ?? signal}`));
      });
    });
  });
}
