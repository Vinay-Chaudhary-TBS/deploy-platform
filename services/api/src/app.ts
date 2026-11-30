import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { customAlphabet } from "nanoid";
import { siteUrl, type Config } from "./config.js";
import type { DeploymentStore } from "./store.js";
import { isValidBranch, parseRepoUrl } from "./validate.js";

const newId = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 8);

export interface AppDeps {
  config: Config;
  store: DeploymentStore;
  /** Starts the pipeline. Must resolve/reject when the deployment has fully finished. */
  startDeployment: (id: string, cloneUrl: string, branch: string | undefined) => Promise<void>;
  generateId?: () => string;
}

export function createApp({ config, store, startDeployment, generateId = newId }: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors());
  app.use(express.json({ limit: "10kb" }));

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/deploy", (req, res) => {
    const body = (req.body ?? {}) as { repoUrl?: unknown; branch?: unknown };

    const repo = parseRepoUrl(body.repoUrl);
    if (!repo) {
      res.status(400).json({
        error: "invalid_repo_url",
        message: "repoUrl must look like https://github.com/<owner>/<repo>",
      });
      return;
    }

    let branch: string | undefined;
    if (body.branch !== undefined && body.branch !== null && body.branch !== "") {
      if (!isValidBranch(body.branch)) {
        res.status(400).json({ error: "invalid_branch", message: "branch contains illegal characters" });
        return;
      }
      branch = body.branch;
    }

    if (!store.tryAcquireSlot()) {
      res.status(429).json({
        error: "too_many_builds",
        message: "The maximum number of concurrent builds is running. Try again shortly.",
      });
      return;
    }

    let id = generateId();
    while (store.get(id)) id = generateId();

    store.create(id, repo.displayUrl);

    // Fire and forget: the HTTP request does not wait for the build.
    startDeployment(id, repo.cloneUrl, branch)
      .catch((err) => {
        console.error(`[${id}] pipeline crashed:`, err);
        store.markFailed(id, "Deployment failed unexpectedly. Check the server logs.");
      })
      .finally(() => store.releaseSlot());

    res.status(202).json({ id, status: "building", url: siteUrl(config, id) });
  });

  app.get("/deployments/:id", (req, res) => {
    const d = store.get(req.params.id);
    if (!d) {
      res.status(404).json({ error: "not_found", message: "Deployment not found" });
      return;
    }
    res.json({
      id: d.id,
      status: d.status,
      step: d.step,
      repoUrl: d.repoUrl,
      url: d.url,
      error: d.error,
      createdAt: d.createdAt,
      finishedAt: d.finishedAt,
    });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found", message: "Route not found" });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "invalid_json", message: "Request body is not valid JSON" });
      return;
    }
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "payload_too_large", message: "Request body is too large" });
      return;
    }
    console.error("unhandled error:", err);
    res.status(500).json({ error: "internal_error", message: "Something went wrong" });
  };
  app.use(onError);

  return app;
}
