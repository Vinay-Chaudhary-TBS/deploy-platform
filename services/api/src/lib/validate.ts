// ─── Validation helpers ──────────────────────────────────────────────────────

export class ValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ValidationError';
    this.code = code;
  }
}

// GitHub owner: 1-39 alphanumeric chars or hyphens, no leading/trailing hyphen
const GITHUB_OWNER_REGEX = /^(?!-)(?!.*--)[a-zA-Z0-9-]{1,39}(?<!-)$/;
// GitHub repo: 1-100 chars: alphanumeric, hyphens, underscores, dots
const GITHUB_REPO_REGEX = /^[a-zA-Z0-9._-]{1,100}$/;
// Branch: letters, digits, -, _, /, .  — no leading dash
const BRANCH_REGEX = /^[a-zA-Z0-9_/.][a-zA-Z0-9_/.-]*$/;

/**
 * Validates and normalises a GitHub HTTPS repo URL.
 * Returns the canonical form `https://github.com/<owner>/<repo>` (no .git suffix).
 */
export function validateRepoUrl(rawUrl: unknown): string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new ValidationError('invalid_repo_url', 'repoUrl is required and must be a string');
  }

  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new ValidationError('invalid_repo_url', 'repoUrl is not a valid URL');
  }

  if (url.protocol !== 'https:' || url.hostname !== 'github.com') {
    throw new ValidationError(
      'invalid_repo_url',
      'repoUrl must be an HTTPS GitHub URL (https://github.com/<owner>/<repo>)',
    );
  }

  const cleanPath = url.pathname.replace(/^\/+|\/+$/g, '');
  const segments = cleanPath.split('/').filter(Boolean);
  if (segments.length !== 2) {
    throw new ValidationError(
      'invalid_repo_url',
      'repoUrl must match https://github.com/<owner>/<repo>',
    );
  }

  const owner = segments[0]!;
  const rawRepo = segments[1]!;
  const repo = rawRepo.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo;

  if (!GITHUB_OWNER_REGEX.test(owner)) {
    throw new ValidationError('invalid_repo_url', 'Invalid GitHub repository owner');
  }
  if (!repo || repo === '.' || repo === '..' || repo.startsWith('-') || !GITHUB_REPO_REGEX.test(repo)) {
    throw new ValidationError('invalid_repo_url', 'Invalid GitHub repository name');
  }

  return `https://github.com/${owner}/${repo}`;
}

/**
 * Validates an optional git branch name.
 * Returns the branch string, or `undefined` when no branch was supplied.
 */
export function validateBranch(rawBranch: unknown): string | undefined {
  if (rawBranch === undefined) return undefined;

  if (typeof rawBranch !== 'string') {
    throw new ValidationError('invalid_branch', 'branch must be a string');
  }

  if (!rawBranch || /\s/.test(rawBranch)) {
    throw new ValidationError('invalid_branch', 'branch must be a non-empty valid git branch name');
  }

  if (
    !BRANCH_REGEX.test(rawBranch) ||
    rawBranch.includes('..') ||
    rawBranch.includes('//') ||
    rawBranch.includes('@{') ||
    rawBranch.endsWith('/') ||
    rawBranch.endsWith('.') ||
    rawBranch.endsWith('.lock')
  ) {
    throw new ValidationError(
      'invalid_branch',
      'branch contains illegal characters or invalid git ref syntax',
    );
  }

  return rawBranch;
}
