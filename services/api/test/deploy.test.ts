import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { runDeployment, type CloneFn } from "../src/deploy.js";
import { DeploymentStore } from "../src/store.js";

/** Project whose "build" needs no npm packages, so tests run offline. */
async function writeProject(dir: string, opts: { build?: string; outputDir?: string; symlink?: boolean } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const out = opts.outputDir ?? "dist";
  const buildScript =
    opts.build ??
    `require('fs').mkdirSync('${out}',{recursive:true});require('fs').writeFileSync('${out}/index.html','<h1>hello</h1>')`;
  await fs.writeFile(path.join(dir, "build.js"), buildScript);
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { build: "node build.js" } }),
  );
}

async function setup(project: Parameters<typeof writeProject>[1] = {}, timeoutSeconds = 120) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "deploy-"));
  const fixture = path.join(root, "fixture");
  await writeProject(fixture, project);

  const config = loadConfig({
    OUTPUTS_DIR: path.join(root, "outputs"),
    REPOS_DIR: path.join(root, "repos"),
    BUILD_TIMEOUT_SECONDS: String(timeoutSeconds),
  });
  const store = new DeploymentStore(1);
  const clone: CloneFn = async (_url, _branch, dest) => {
    await fs.cp(fixture, dest, { recursive: true });
  };
  const logs: string[] = [];
  const deps = { config, store, clone, log: (_id: string, line: string) => logs.push(line) };
  return { root, config, store, deps, logs, fixture };
}

test("successful deployment ends live and publishes the output", async () => {
  const { config, store, deps } = await setup();
  store.create("abc12345", "https://github.com/you/app");
  await runDeployment("abc12345", "https://github.com/you/app.git", undefined, deps);

  const d = store.get("abc12345")!;
  assert.equal(d.status, "live");
  assert.equal(d.step, "done");
  assert.equal(d.url, "http://abc12345.localhost:3001");
  assert.equal(d.error, null);
  assert.ok(d.finishedAt);

  assert.equal(await fs.readFile(path.join(config.outputsDir, "abc12345", "index.html"), "utf8"), "<h1>hello</h1>");
  await assert.rejects(fs.stat(path.join(config.reposDir, "abc12345")), "clone must be cleaned up");
  const leftovers = (await fs.readdir(config.outputsDir)).filter((n) => n.startsWith("."));
  assert.deepEqual(leftovers, [], "no temp folders left behind");
});

test("works with a build folder (Create React App style)", async () => {
  const { config, store, deps } = await setup({ outputDir: "build" });
  store.create("cra00001", "x");
  await runDeployment("cra00001", "x", undefined, deps);
  assert.equal(store.get("cra00001")!.status, "live");
  await fs.stat(path.join(config.outputsDir, "cra00001", "index.html"));
});

test("a build error ends failed with a readable message and publishes nothing", async () => {
  const { config, store, deps } = await setup({ build: "process.exit(1)" });
  store.create("bad00001", "x");
  await runDeployment("bad00001", "x", undefined, deps);

  const d = store.get("bad00001")!;
  assert.equal(d.status, "failed");
  assert.equal(d.error, "Build failed with exit code 1");
  assert.equal(d.url, null);
  await assert.rejects(fs.stat(path.join(config.outputsDir, "bad00001")));
});

test("missing build script fails with a clear message", async () => {
  const { store, deps, fixture } = await setup();
  await fs.writeFile(path.join(fixture, "package.json"), JSON.stringify({ name: "x", scripts: {} }));
  store.create("nos00001", "x");
  await runDeployment("nos00001", "x", undefined, deps);
  assert.equal(store.get("nos00001")!.error, "No build script found in package.json");
});

test("build that produces no output folder fails clearly", async () => {
  const { store, deps } = await setup({ build: "console.log('built nothing')" });
  store.create("emp00001", "x");
  await runDeployment("emp00001", "x", undefined, deps);
  assert.match(store.get("emp00001")!.error!, /no dist\/build\/out folder/);
});

test("clone failure is reported without leaking details", async () => {
  const { store, deps } = await setup();
  deps.clone = async () => {
    throw new Error("secret internal path /home/server/x");
  };
  store.create("clo00001", "x");
  await runDeployment("clo00001", "x", undefined, deps);
  const d = store.get("clo00001")!;
  assert.equal(d.status, "failed");
  assert.equal(d.error, "Deployment failed unexpectedly. Check the server logs.");
});

test("symlinks in the build output are not published", async () => {
  const { config, store, deps } = await setup({
    build: `const fs=require('fs');fs.mkdirSync('dist');fs.writeFileSync('dist/index.html','ok');fs.symlinkSync('/etc/passwd','dist/leak.txt')`,
  });
  store.create("sym00001", "x");
  await runDeployment("sym00001", "x", undefined, deps);
  assert.equal(store.get("sym00001")!.status, "live");
  await assert.rejects(fs.lstat(path.join(config.outputsDir, "sym00001", "leak.txt")));
});

test("overall timeout fails the deployment", async () => {
  const { store, deps } = await setup({ build: "setTimeout(()=>{},60000)" }, 1);
  store.create("slo00001", "x");
  const started = Date.now();
  await runDeployment("slo00001", "x", undefined, deps);
  assert.equal(store.get("slo00001")!.error, "Build timed out");
  assert.ok(Date.now() - started < 15_000);
});

test("redeploying over an existing id replaces the old output", async () => {
  const { config, store, deps } = await setup();
  store.create("rep00001", "x");
  await runDeployment("rep00001", "x", undefined, deps);
  await fs.writeFile(path.join(config.outputsDir, "rep00001", "stale.txt"), "old");
  await runDeployment("rep00001", "x", undefined, deps);
  await assert.rejects(fs.stat(path.join(config.outputsDir, "rep00001", "stale.txt")));
});
