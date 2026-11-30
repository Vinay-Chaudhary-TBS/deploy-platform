import fs from "node:fs/promises";
import path from "node:path";
import { UserError } from "./errors.js";

export type PackageManager = "npm" | "yarn" | "pnpm";

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export async function detectPackageManager(dir: string): Promise<PackageManager> {
  if (await isFile(path.join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (await isFile(path.join(dir, "yarn.lock"))) return "yarn";
  return "npm";
}

/** Fail early, with a clear message, if the project cannot be built. */
export async function assertBuildScript(dir: string): Promise<void> {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(dir, "package.json"), "utf8");
  } catch {
    throw new UserError("No package.json found at the repository root");
  }

  let pkg: { scripts?: Record<string, unknown> };
  try {
    pkg = JSON.parse(raw);
  } catch {
    throw new UserError("package.json is not valid JSON");
  }

  if (typeof pkg?.scripts?.build !== "string") {
    throw new UserError("No build script found in package.json");
  }
}

/** Vite builds to dist, Create React App to build, some frameworks to out. */
export async function findOutputDir(dir: string): Promise<string> {
  for (const name of ["dist", "build", "out"]) {
    const candidate = path.join(dir, name);
    if ((await isDirectory(candidate)) && (await isFile(path.join(candidate, "index.html")))) {
      return candidate;
    }
  }
  throw new UserError("Build finished but no dist/build/out folder with an index.html was found");
}
