import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEnv, run } from "../src/build.js";
import { UserError } from "../src/errors.js";

const cwd = process.cwd();
const node = process.execPath;

test("streams output line by line", async () => {
  const lines: string[] = [];
  await run(node, ["-e", "console.log('one'); console.error('two'); console.log('three')"], {
    cwd,
    timeoutMs: 10_000,
    onLine: (l) => lines.push(l),
  });
  assert.deepEqual([...lines].sort(), ["one", "three", "two"]);
});

test("non-zero exit becomes a readable UserError", async () => {
  await assert.rejects(
    run(node, ["-e", "process.exit(3)"], { cwd, timeoutMs: 10_000, label: "Build" }),
    (e) => e instanceof UserError && e.message === "Build failed with exit code 3",
  );
});

test("kills the process on timeout", async () => {
  const started = Date.now();
  await assert.rejects(
    run(node, ["-e", "setTimeout(() => {}, 60000)"], { cwd, timeoutMs: 400 }),
    (e) => e instanceof UserError && e.message === "Build timed out",
  );
  assert.ok(Date.now() - started < 5000, "should not wait for the child to finish");
});

test("missing command gives a clear message", { skip: process.platform === "win32" }, async () => {
  await assert.rejects(
    run("definitely-not-a-real-command", [], { cwd, timeoutMs: 5000 }),
    /is not installed on the server/,
  );
});

test("child processes do not see the API's secrets", async () => {
  process.env.SUPER_SECRET_FOR_TEST = "hunter2";
  let out = "";
  await run(node, ["-e", "console.log(process.env.SUPER_SECRET_FOR_TEST ?? 'hidden')"], {
    cwd,
    timeoutMs: 10_000,
    onLine: (l) => (out += l),
  });
  assert.equal(out, "hidden");
  assert.equal(buildEnv().NODE_ENV, undefined);
});

test("network settings pass through, other variables do not", () => {
  const env = buildEnv({
    PATH: "/bin",
    HTTPS_PROXY: "http://proxy:8080",
    NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
    DATABASE_URL: "postgres://secret",
    R2_SECRET_ACCESS_KEY: "secret",
    MY_EXTRA: "yes",
  }, ["MY_EXTRA"]);
  assert.equal(env.HTTPS_PROXY, "http://proxy:8080");
  assert.equal(env.NODE_EXTRA_CA_CERTS, "/etc/ca.pem");
  assert.equal(env.MY_EXTRA, "yes");
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.R2_SECRET_ACCESS_KEY, undefined);
});
