import { simpleGit } from "simple-git";
import { buildEnv } from "./build.js";
import { UserError } from "./errors.js";

/** Shallow-clone one branch (or the default branch) into dest. */
export async function cloneRepo(url: string, branch: string | undefined, dest: string): Promise<void> {
  const args = ["--depth", "1", "--single-branch"];
  if (branch) args.push("--branch", branch);

  try {
    await simpleGit({
      timeout: { block: 120_000 },
      // simple-git blocks git-affecting env vars unless they are explicitly allowed.
      allowEnvironment: ["GIT_TERMINAL_PROMPT", "GIT_LFS_SKIP_SMUDGE"],
    })
      .env({ ...buildEnv(), GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" }) // never prompt for credentials
      .clone(url, dest, args);
  } catch (err) {
    console.error("git clone failed:", err instanceof Error ? err.message : err);
    throw new UserError("Could not clone repository. Is it public, and does the branch exist?");
  }
}
