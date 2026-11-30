import fs from "node:fs/promises";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { runDeployment } from "./deploy.js";
import { DeploymentStore } from "./store.js";

const config = loadConfig();
const store = new DeploymentStore(config.maxConcurrentBuilds);

// Leftover clones can only come from a crashed run; start clean.
await fs.rm(config.reposDir, { recursive: true, force: true });
await fs.mkdir(config.reposDir, { recursive: true });
await fs.mkdir(config.outputsDir, { recursive: true });

const app = createApp({
  config,
  store,
  startDeployment: (id, cloneUrl, branch) => runDeployment(id, cloneUrl, branch, { config, store }),
});

const server = app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
  console.log(`  outputs:  ${config.outputsDir}`);
  console.log(`  repos:    ${config.reposDir}`);
  console.log(`  timeout:  ${config.buildTimeoutMs / 1000}s, max concurrent builds: ${config.maxConcurrentBuilds}`);
});

const shutdown = (signal: string) => {
  console.log(`${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
