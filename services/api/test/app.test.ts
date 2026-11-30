import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { DeploymentStore } from "../src/store.js";

let server: Server;
let base: string;
let release: (() => void) | undefined;
const calls: Array<{ id: string; cloneUrl: string; branch: string | undefined }> = [];
const store = new DeploymentStore(1);

before(async () => {
  const app = createApp({
    config: loadConfig({}),
    store,
    // A "build" that stays running until the test releases it, to test the concurrency cap.
    startDeployment: (id, cloneUrl, branch) =>
      new Promise<void>((resolve) => {
        calls.push({ id, cloneUrl, branch });
        release = () => {
          store.markLive(id, "http://x");
          resolve();
        };
      }),
  });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

const post = (body: unknown, raw = false) =>
  fetch(`${base}/deploy`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ? (body as string) : JSON.stringify(body),
  });

test("GET /healthz", async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok" });
});

test("POST /deploy rejects bad input", async () => {
  for (const body of [{}, { repoUrl: "file:///etc/passwd" }, { repoUrl: "https://gitlab.com/a/b" }]) {
    const res = await post(body);
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: string }).error, "invalid_repo_url");
  }
  const badBranch = await post({ repoUrl: "https://github.com/you/app", branch: "--upload-pack=x" });
  assert.equal(badBranch.status, 400);
  assert.equal(((await badBranch.json()) as { error: string }).error, "invalid_branch");

  const badJson = await post("{ nope", true);
  assert.equal(badJson.status, 400);
  assert.equal(((await badJson.json()) as { error: string }).error, "invalid_json");
  assert.equal(calls.length, 0, "nothing may start for invalid input");
});

test("deploy lifecycle: 202, status polling, 429 while busy, slot freed afterwards", async () => {
  const res = await post({ repoUrl: "https://github.com/you/app.git", branch: "main" });
  assert.equal(res.status, 202);
  const body = (await res.json()) as { id: string; status: string; url: string };
  assert.match(body.id, /^[a-z0-9]{8}$/);
  assert.equal(body.status, "building");
  assert.equal(body.url, `http://${body.id}.localhost:3001`);
  assert.deepEqual(calls[0], { id: body.id, cloneUrl: "https://github.com/you/app.git", branch: "main" });

  const mid = await fetch(`${base}/deployments/${body.id}`);
  assert.equal(((await mid.json()) as { status: string }).status, "building");

  const busy = await post({ repoUrl: "https://github.com/you/other" });
  assert.equal(busy.status, 429);
  assert.equal(((await busy.json()) as { error: string }).error, "too_many_builds");

  release!();
  await new Promise((r) => setTimeout(r, 20));

  const done = (await (await fetch(`${base}/deployments/${body.id}`)).json()) as Record<string, unknown>;
  assert.equal(done.status, "live");
  assert.deepEqual(
    Object.keys(done).sort(),
    ["createdAt", "error", "finishedAt", "id", "repoUrl", "status", "step", "url"],
  );

  const again = await post({ repoUrl: "https://github.com/you/other" });
  assert.equal(again.status, 202, "slot must be released when a deployment finishes");
  release!();
  await new Promise((r) => setTimeout(r, 20));
});

test("unknown deployment and unknown route return 404 JSON", async () => {
  const a = await fetch(`${base}/deployments/nope0000`);
  assert.equal(a.status, 404);
  assert.equal(((await a.json()) as { error: string }).error, "not_found");
  const b = await fetch(`${base}/nothing-here`);
  assert.equal(b.status, 404);
});
