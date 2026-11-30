# API Service

The control plane of the deploy platform. It accepts deployment requests, runs (or later enqueues) the clone-and-build pipeline, tracks deployment status, and exposes that status to clients such as the dashboard.

- **Folder:** `services/api`
- **Runtime:** Node.js (ESM) + Express
- **Default port:** `3000`
- **Stage:** built in Stage 1 with the build pipeline inside it; the pipeline moves to `build-worker` in Stage 3

---

## 1. Role in the System

```
Dashboard / curl
      |
      v
  API service  ----(Stage 3+)---->  Redis (BullMQ)  ---->  Build worker
      |                                                         |
      | (Stage 4+)                                              v
      v                                                  Cloudflare R2 (or outputs/ in Stage 1)
  Postgres                                                      ^
                                                                |
                                       Request handler  <-------+   <- browser at <id>.domain
```

The API is the only service users talk to when **creating** a deployment. It does **not** serve the deployed websites; that is the request handler's job.

### Responsibilities
- Validate incoming deployment requests (repo URL, branch, settings)
- Generate a unique deployment ID (also the subdomain)
- Run the deployment pipeline (Stage 1) or enqueue it (Stage 3+)
- Track and report deployment status
- Return the live URL when a deployment succeeds
- Later: authentication, project and env-var management, GitHub webhooks, rollbacks

### Not its responsibility
- Serving built sites (request handler)
- Streaming live logs to browsers (log streamer)
- Rendering the UI (dashboard)
- Running untrusted builds on the host long term (build sandbox, Stage 5)

---

## 2. What It Does (Deployment Pipeline)

When `POST /deploy` is called, the following steps run in order:

| # | Step | Detail |
|---|------|--------|
| 1 | Validate | Only `https://github.com/<owner>/<repo>[.git]` is accepted |
| 2 | Generate ID | `nanoid`, lowercase alphanumeric, 8 chars (safe as a subdomain) |
| 3 | Clone | `simple-git`, shallow (`--depth 1`) into `repos/<id>` |
| 4 | Detect package manager | `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, otherwise npm |
| 5 | Install | `<pm> install` via `child_process.spawn` |
| 6 | Build | `<pm> run build` via `spawn`, with a timeout |
| 7 | Detect output folder | First that exists: `dist`, `build`, `out` |
| 8 | Publish output | Copy to `outputs/<id>/` (Stage 1) or upload to R2 (Stage 2+) |
| 9 | Clean up | Delete `repos/<id>` |
| 10 | Mark live | Status becomes `live` and the URL is stored |

The HTTP request does **not** wait for the build. The API responds immediately and the pipeline runs in the background.

---

## 3. API Reference

Base URL (local): `http://localhost:3000`
All request and response bodies are JSON.

### `POST /deploy`

Starts a new deployment.

**Request**
```json
{
  "repoUrl": "https://github.com/you/test-app",
  "branch": "main"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `repoUrl` | string | yes | Must match `https://github.com/<owner>/<repo>` |
| `branch` | string | no | Defaults to the repo's default branch |

**Response `202 Accepted`**
```json
{
  "id": "k3x9a2bz",
  "status": "building",
  "url": "http://k3x9a2bz.localhost:3001"
}
```
`url` is the address the site will have once the status is `live`.

**Errors**

| Status | `error` code | When |
|---|---|---|
| 400 | `invalid_repo_url` | URL is missing or not a GitHub HTTPS URL |
| 400 | `invalid_branch` | Branch contains illegal characters |
| 429 | `too_many_builds` | `MAX_CONCURRENT_BUILDS` reached (Stage 1 only) |
| 500 | `internal_error` | Unexpected server failure |

### `GET /deployments/:id`

Returns the current state of a deployment.

**Response `200 OK`**
```json
{
  "id": "k3x9a2bz",
  "status": "live",
  "step": "done",
  "repoUrl": "https://github.com/you/test-app",
  "url": "http://k3x9a2bz.localhost:3001",
  "error": null,
  "createdAt": "2026-11-29T10:15:00.000Z",
  "finishedAt": "2026-11-29T10:16:12.000Z"
}
```

| Field | Description |
|---|---|
| `status` | `queued`, `building`, `uploading`, `live`, `failed`, `canceled` |
| `step` | Sub-step while building: `cloning`, `installing`, `building`, `publishing`, `done` |
| `error` | Human-readable message when `status` is `failed`, otherwise `null` |

**Errors:** `404 not_found` if the ID is unknown.

Failed deployment example:
```json
{
  "id": "k3x9a2bz",
  "status": "failed",
  "step": "building",
  "error": "Build failed with exit code 1",
  "url": null
}
```

### `GET /healthz`

Liveness and readiness probe. Returns `200` with:
```json
{ "status": "ok" }
```
Used by Docker Compose healthchecks and the Kubernetes probes in `infra/k8s`.

### Planned endpoints (later stages)

| Endpoint | Stage | Purpose |
|---|---|---|
| `GET /projects`, `POST /projects` | 4 | Manage projects |
| `GET /projects/:id/deployments` | 4 | Deployment history |
| `POST /deployments/:id/cancel` | 3/4 | Cancel a queued or running build |
| `POST /deployments/:id/redeploy` | 4 | Rebuild from the same settings |
| `GET /auth/github`, `/auth/callback` | 9 | GitHub OAuth |
| `POST /webhooks/github` | 10 | Push and PR events (HMAC-verified) |
| `PUT /projects/:id/env` | 11 | Environment variables |
| `POST /projects/:id/rollback` | 12 | Repoint to an earlier deployment |

---

## 4. Deployment Status Lifecycle

```
queued -> building -> uploading -> live
              |            |
              +-----> failed <---+
queued/building -> canceled
```

- **Stage 1:** statuses are kept in an in-memory `Map` (lost on restart). `queued` and `uploading` are not used yet; `step` shows the progress.
- **Stage 3:** `queued` appears once BullMQ is added.
- **Stage 4:** status moves to Postgres (`deployments` table), so it survives restarts.

---

## 5. Technical Details

### Stack
| Concern | Choice |
|---|---|
| Runtime | Node.js LTS, ESM (`"type": "module"`) |
| Language | TypeScript, run with `tsx` in development |
| HTTP | Express |
| Git | `simple-git` |
| IDs | `nanoid` (custom lowercase alphanumeric alphabet) |
| Process execution | `child_process.spawn` (streams output, avoids buffer overflow) |
| Queue (Stage 3) | BullMQ + `ioredis` |
| Storage (Stage 2) | `@aws-sdk/client-s3` pointed at Cloudflare R2 |
| Database (Stage 4) | Postgres via Prisma or Drizzle |

### Project layout
```
services/api/
  package.json
  tsconfig.json
  Dockerfile              (added later for Compose/Kubernetes)
  src/
    index.ts              Boots the server (config, folders, graceful shutdown)
    app.ts                Express app: routes and error middleware
    errors.ts             UserError: messages safe to show to API clients
    config.ts             Loads and validates environment variables
    deploy.ts             Orchestrates the pipeline steps
    git.ts                Clone helper
    detect.ts             Package manager and output folder detection
    build.ts              Install and build with spawn, timeout, log capture
    store.ts              Deployment state (in-memory now, Postgres later)
    validate.ts           repoUrl and branch validation
  test/                   node:test suites (npm test)
```
Each pipeline step lives in its own module so `deploy.ts` and its helpers can be moved into `services/build-worker` in Stage 3 with minimal changes.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `API_PORT` | `3000` | Port to listen on |
| `BASE_DOMAIN` | `localhost` | Domain used when building the site URL |
| `REQUEST_HANDLER_PORT` | `3001` | Port included in local site URLs |
| `OUTPUTS_DIR` | `<repo>/data/outputs` | Where built sites are written (Stage 1) |
| `REPOS_DIR` | `<repo>/data/repos` | Temporary clone location |
| `BUILD_TIMEOUT_SECONDS` | `600` | Kills a build that runs longer |
| `MAX_CONCURRENT_BUILDS` | `1` | Stage 1 safety limit |
| `BUILD_ENV_PASSTHROUGH` | none | Extra env var names builds may see (comma-separated) |
| `REDIS_URL` | none | Stage 3 |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | none | Stage 2 |
| `DATABASE_URL` | none | Stage 4 |

`config.ts` should throw at startup if a required variable is missing, so misconfiguration fails fast.

### Key implementation notes
- **Use `spawn`, not `exec`.** `exec` buffers all output in memory. `spawn` lets you read stdout and stderr line by line, which becomes the live log stream in Stage 7.
- **Do not set `NODE_ENV=production` for install.** It skips devDependencies, and the build tool (Vite) lives there.
- **Timeout:** kill the process tree on timeout (on Linux use a process group) and mark the deployment `failed` with a clear message.
- **Output folder:** check `dist`, then `build`, then `out`. If none exists, fail with: "Build finished but no dist/build/out folder was found."
- **Minimal build environment:** build and git processes receive only PATH/HOME-style variables plus proxy and CA settings (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`, ...). API secrets are never inherited. Add more with `BUILD_ENV_PASSTHROUGH`.
- **Symlinks:** the build output is copied without symlinks, so a hostile repo cannot publish a link to a host file.
- **Atomic publish:** output is copied to a temp folder and renamed, so a site never appears half-copied.
- **Windows:** `npm` is `npm.cmd`; use `shell: true` or the `.cmd` name with `spawn`.
- **Idempotency:** a deployment ID is created once; re-running the same job (Stage 3 retries) must overwrite the same `outputs/<id>/` safely.
- **Error handling:** a global Express error middleware returns `{ error, message }` and never leaks stack traces. Pipeline errors are caught per deployment and stored in `error`.

---

## 6. Security

> **Stage 1 runs `npm install` and `npm run build` from other people's repositories directly on your machine.** Install scripts can execute arbitrary code. Only deploy repositories you own until the Docker sandbox (Stage 5) exists.

Controls in place from the start:
- Strict repo URL allowlist (GitHub HTTPS only); no `file://`, SSH, or other hosts
- Branch name validation (letters, digits, `-`, `_`, `/`, `.`; no leading `-`) to prevent argument injection into `git`
- Arguments passed to `spawn` as an array, never interpolated into a shell string
- Build timeout and a concurrency cap
- Generated IDs only; user input never becomes a filesystem path

Added in later stages: per-user rate limits (9), isolated build containers (5), authentication and ownership checks (9), webhook signature verification (10), encrypted env vars (11).

---

## 7. Running Locally

```bash
cd services/api
npm install
cp ../../.env.example .env      # optional; defaults work for Stage 1
npm run dev        # tsx watch
npm test           # unit + integration tests
npm run build && npm start   # compiled
```

Also run the request handler (`services/request-handler`, port 3001) so you can open the deployed site.

### Try it
```bash
# 1. Start a deployment
curl -X POST http://localhost:3000/deploy \
  -H "content-type: application/json" \
  -d '{"repoUrl":"https://github.com/you/test-app"}'

# 2. Poll status
curl http://localhost:3000/deployments/<id>

# 3. Open the site once status is "live"
#    http://<id>.localhost:3001
```

### Failure cases to test
| Case | Expected |
|---|---|
| `repoUrl` is `file:///etc` or a non-GitHub host | 400 `invalid_repo_url` |
| Repo with a build error | status `failed`, readable `error` |
| Repo with no `build` script | status `failed`, message says so |
| Repo that outputs somewhere other than dist/build/out | status `failed`, output folder message |
| Two deploys at once (Stage 1) | second gets 429 |

---

## 8. How This Service Evolves

| Stage | Change to the API |
|---|---|
| 1 | Pipeline runs inside the API, in-memory status, local `outputs/` |
| 2 | Output uploaded to Cloudflare R2 instead of local disk |
| 3 | Pipeline moves to `build-worker`; API only enqueues a BullMQ job and returns `queued` |
| 4 | Status and history stored in Postgres |
| 5 | Builds run in Docker containers (worker side) |
| 7 | API exposes log location; `log-streamer` handles live streaming |
| 9 | GitHub OAuth, ownership checks, rate limits |
| 10 | `POST /webhooks/github` for auto-deploy and PR previews |
| 15 | Runs as a Kubernetes Deployment; worker creates Jobs per build |

The public contract (`POST /deploy`, `GET /deployments/:id`) stays the same across these stages, so the dashboard code written early keeps working.

---

## 9. Docker and Kubernetes

- **Compose:** uncomment the `api` block in the root `docker-compose.yml` after adding a `Dockerfile` here. It depends on `postgres` and `redis` being healthy.
- **Kubernetes:** manifests are in `infra/k8s/base/apps/api/`. Requirements: expose port `3000`, answer `GET /healthz`, and read all configuration from environment variables (ConfigMap `platform-config` and Secret `platform-secrets`).
- Keep the service **stateless** (once status is in Postgres) so replicas can scale behind the HPA.

---

## 10. Known Limitations (Stage 1)

- Status is in memory and lost on restart
- No queue: builds run inside the API process and compete for CPU with it
- No authentication; anyone who can reach the port can deploy
- Builds are not sandboxed
- Vite projects with a custom `base` path (for example `/repo-name/`) will have broken asset URLs because sites are served at the root
- Repos without a lockfile use `npm install`, so builds may not be reproducible
