import fs from "node:fs/promises";
import path from "node:path";
import { buildEnv, run } from "./build.js";
import { cloneRepo } from "./git.js";
import { assertBuildScript, detectPackageManager, findOutputDir } from "./detect.js";
import { UserError } from "./errors.js";
import { siteUrl, type Config } from "./config.js";
import type { DeploymentStore } from "./store.js";

export type CloneFn = (url: string, branch: string | undefined, dest: string) => Promise<void>;

export interface DeployDeps {
  config: Config;
  store: DeploymentStore;
  /** Injectable so tests (and, later, other sources) do not need the network. */
  clone?: CloneFn;
  log?: (id: string, line: string) => void;
}

/** Copy the build output, skipping symlinks (a hostile repo could point one at /etc/passwd). */
async function copyOutput(src: string, dest: string): Promise<void> {
  await fs.cp(src, dest, {
    recursive: true,
    filter: async (entry) => !(await fs.lstat(entry)).isSymbolicLink(),
  });
}

/**
 * Run the whole pipeline for one deployment: clone, install, build, publish.
 * Never throws: every outcome ends as `live` or `failed` in the store.
 * The caller owns the concurrency slot (acquire before, release after).
 */
export async function runDeployment(
  id: string,
  cloneUrl: string,
  branch: string | undefined,
  deps: DeployDeps,
): Promise<void> {
  const { config, store } = deps;
  const clone = deps.clone ?? cloneRepo;
  const log = deps.log ?? ((deployId, line) => console.log(`[${deployId}] ${line}`));
  const onLine = (line: string) => log(id, line);
  const env = buildEnv(process.env, config.buildEnvPassthrough);

  const repoDir = path.join(config.reposDir, id);
  const tmpOut = path.join(config.outputsDir, `.${id}.tmp`);
  const finalOut = path.join(config.outputsDir, id);

  const deadline = Date.now() + config.buildTimeoutMs;
  const remaining = (): number => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new UserError("Build timed out");
    return ms;
  };

  try {
    store.setStep(id, "cloning");
    await clone(cloneUrl, branch, repoDir);

    await assertBuildScript(repoDir);
    const pm = await detectPackageManager(repoDir);
    onLine(`Using ${pm}`);

    store.setStep(id, "installing");
    await run(pm, ["install"], { cwd: repoDir, timeoutMs: remaining(), label: "Install", onLine, env });

    store.setStep(id, "building");
    await run(pm, ["run", "build"], { cwd: repoDir, timeoutMs: remaining(), label: "Build", onLine, env });

    store.setStep(id, "publishing");
    const built = await findOutputDir(repoDir);
    await fs.mkdir(config.outputsDir, { recursive: true });
    await fs.rm(tmpOut, { recursive: true, force: true });
    await copyOutput(built, tmpOut);
    await fs.rm(finalOut, { recursive: true, force: true });
    await fs.rename(tmpOut, finalOut); // appears atomically: never a half-copied site

    store.markLive(id, siteUrl(config, id));
    onLine("Deployment is live");
  } catch (err) {
    if (err instanceof UserError) {
      store.markFailed(id, err.message);
    } else {
      console.error(`[${id}] unexpected error:`, err);
      store.markFailed(id, "Deployment failed unexpectedly. Check the server logs.");
    }
    onLine("Deployment failed");
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tmpOut, { recursive: true, force: true }).catch(() => {});
  }
}
