import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertBuildScript, detectPackageManager, findOutputDir } from "../src/detect.js";
import { UserError } from "../src/errors.js";

async function tmp(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "detect-"));
}

test("detects package manager from lockfile", async () => {
  const dir = await tmp();
  assert.equal(await detectPackageManager(dir), "npm");
  await fs.writeFile(path.join(dir, "yarn.lock"), "");
  assert.equal(await detectPackageManager(dir), "yarn");
  await fs.writeFile(path.join(dir, "pnpm-lock.yaml"), "");
  assert.equal(await detectPackageManager(dir), "pnpm");
});

test("assertBuildScript gives clear errors", async () => {
  const dir = await tmp();
  await assert.rejects(assertBuildScript(dir), (e) => e instanceof UserError && /No package.json/.test(e.message));

  await fs.writeFile(path.join(dir, "package.json"), "{ nope");
  await assert.rejects(assertBuildScript(dir), /not valid JSON/);

  await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ scripts: { start: "x" } }));
  await assert.rejects(assertBuildScript(dir), /No build script/);

  await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ scripts: { build: "vite build" } }));
  await assertBuildScript(dir);
});

test("findOutputDir prefers dist, then build, then out, and needs index.html", async () => {
  const dir = await tmp();
  await assert.rejects(findOutputDir(dir), /no dist\/build\/out/);

  await fs.mkdir(path.join(dir, "dist"));
  await assert.rejects(findOutputDir(dir), /no dist\/build\/out/); // dist exists but has no index.html

  await fs.mkdir(path.join(dir, "build"));
  await fs.writeFile(path.join(dir, "build", "index.html"), "x");
  assert.equal(await findOutputDir(dir), path.join(dir, "build"));

  await fs.writeFile(path.join(dir, "dist", "index.html"), "x");
  assert.equal(await findOutputDir(dir), path.join(dir, "dist"));
});
