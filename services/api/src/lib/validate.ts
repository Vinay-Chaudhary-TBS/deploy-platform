export type ValidationErrorCode = 'invalid_repo_url' | 'invalid_branch';

export class ValidationError extends Error {
  readonly statusCode = 400;
  readonly code: ValidationErrorCode;

  constructor(code: ValidationErrorCode, message: string) {
    super(message);
    this.name = 'ValidationError';
    this.code = code;
  }
}

const GITHUB_OWNER_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const GITHUB_REPO_REGEX = /^[a-zA-Z0-9._-]+$/;
const BRANCH_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._/-]{0,254}$/;

/**
 * Validates that repoUrl is strictly an HTTPS GitHub repository URL:
 * https://github.com/<owner>/<repo>[.git]
 */
export function validateRepoUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new ValidationError(
      'invalid_repo_url',
      'repoUrl is required and must be a GitHub HTTPS URL',
    );
  }

  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError('invalid_repo_url', 'repoUrl must be a valid GitHub HTTPS URL');
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname.toLowerCase() !== 'github.com' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new ValidationError(
      'invalid_repo_url',
      'Only https://github.com/<owner>/<repo> URLs are supported',
    );
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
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

  if (
    !repo ||
    repo === '.' ||
    repo === '..' ||
    repo.startsWith('-') ||
    !GITHUB_REPO_REGEX.test(repo)
  ) {
    throw new ValidationError('invalid_repo_url', 'Invalid GitHub repository name');
  }

  return `https://github.com/${owner}/${repo}`;
}

/**
 * Validates an optional git branch name to prevent argument injection and invalid refs.
 */
export function validateBranch(rawBranch: unknown): string | undefined {
  if (rawBranch === undefined) {
    return undefined;
  }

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
