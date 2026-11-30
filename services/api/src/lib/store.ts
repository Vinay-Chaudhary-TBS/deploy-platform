import { customAlphabet } from 'nanoid';

export type DeploymentStatus =
  | 'queued'
  | 'building'
  | 'uploading'
  | 'live'
  | 'failed'
  | 'canceled';

export type DeploymentStep = 'cloning' | 'installing' | 'building' | 'publishing' | 'done';

export interface DeploymentRecord {
  id: string;
  status: DeploymentStatus;
  step: DeploymentStep;
  repoUrl: string;
  branch: string | null;
  url: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export type CreateDeploymentInput = {
  id: string;
  repoUrl: string;
  branch: string | null;
  url: string;
};

export type UpdateDeploymentPatch = Partial<
  Pick<DeploymentRecord, 'status' | 'step' | 'url' | 'error' | 'finishedAt'>
>;

const generateNanoId = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 8);

/**
 * In-memory deployment state store for Stages 1–3.
 * Replaced by Postgres in Stage 4 while preserving this same interface.
 */
export class DeploymentStore {
  private readonly deployments = new Map<string, DeploymentRecord>();
  private activeBuilds = 0;

  generateId(): string {
    let id = generateNanoId();
    while (this.deployments.has(id)) id = generateNanoId();
    return id;
  }

  tryAcquireBuildSlot(maxConcurrentBuilds: number): boolean {
    if (this.activeBuilds >= maxConcurrentBuilds) return false;
    this.activeBuilds += 1;
    return true;
  }

  releaseBuildSlot(): void {
    if (this.activeBuilds > 0) this.activeBuilds -= 1;
  }

  getActiveBuildCount(): number {
    return this.activeBuilds;
  }

  create(input: CreateDeploymentInput): DeploymentRecord {
    const record: DeploymentRecord = {
      id: input.id,
      status: 'building',
      step: 'cloning',
      repoUrl: input.repoUrl,
      branch: input.branch,
      url: input.url,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.deployments.set(input.id, record);
    return { ...record };
  }

  get(id: string): DeploymentRecord | undefined {
    const record = this.deployments.get(id);
    return record ? { ...record } : undefined;
  }

  list(): DeploymentRecord[] {
    return Array.from(this.deployments.values()).map((r) => ({ ...r }));
  }

  update(id: string, patch: UpdateDeploymentPatch): DeploymentRecord | undefined {
    const existing = this.deployments.get(id);
    if (!existing) return undefined;
    const updated: DeploymentRecord = { ...existing, ...patch };
    this.deployments.set(id, updated);
    return { ...updated };
  }
}

export const deploymentStore = new DeploymentStore();
