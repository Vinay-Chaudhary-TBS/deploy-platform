export type Status = "queued" | "building" | "uploading" | "live" | "failed" | "canceled";
export type Step = "cloning" | "installing" | "building" | "publishing" | "done";

export interface Deployment {
  id: string;
  status: Status;
  step: Step | null;
  repoUrl: string;
  url: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

const MAX_RECORDS = 1000;

/**
 * Stage 1: in-memory state (lost on restart).
 * Stage 4 replaces the Map with Postgres; keep these method names stable.
 */
export class DeploymentStore {
  private records = new Map<string, Deployment>();
  private activeBuilds = 0;

  constructor(private readonly maxConcurrentBuilds: number) {}

  /** Reserve a build slot. Returns false when the concurrency cap is reached. */
  tryAcquireSlot(): boolean {
    if (this.activeBuilds >= this.maxConcurrentBuilds) return false;
    this.activeBuilds++;
    return true;
  }

  releaseSlot(): void {
    this.activeBuilds = Math.max(0, this.activeBuilds - 1);
  }

  create(id: string, repoUrl: string): Deployment {
    this.evictOldFinished();
    const deployment: Deployment = {
      id,
      status: "building",
      step: null,
      repoUrl,
      url: null,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.records.set(id, deployment);
    return deployment;
  }

  get(id: string): Deployment | undefined {
    return this.records.get(id);
  }

  setStep(id: string, step: Step): void {
    const d = this.records.get(id);
    if (!d) return;
    d.status = "building";
    d.step = step;
  }

  markLive(id: string, url: string): void {
    const d = this.records.get(id);
    if (!d) return;
    d.status = "live";
    d.step = "done";
    d.url = url;
    d.error = null;
    d.finishedAt = new Date().toISOString();
  }

  markFailed(id: string, message: string): void {
    const d = this.records.get(id);
    if (!d) return;
    d.status = "failed";
    d.error = message;
    d.finishedAt = new Date().toISOString();
  }

  /** Keep memory bounded: drop the oldest finished records once the cap is reached. */
  private evictOldFinished(): void {
    if (this.records.size < MAX_RECORDS) return;
    for (const [id, d] of this.records) {
      if (d.finishedAt) this.records.delete(id);
      if (this.records.size < MAX_RECORDS) return;
    }
  }
}
