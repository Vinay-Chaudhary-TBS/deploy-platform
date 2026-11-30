const REPO_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;
const BRANCH_RE = /^(?!-)[A-Za-z0-9._/-]{1,100}$/;

export interface ParsedRepo {
  owner: string;
  repo: string;
  /** Canonical URL used for cloning: https://github.com/<owner>/<repo>.git */
  cloneUrl: string;
  /** Canonical URL for display: https://github.com/<owner>/<repo> */
  displayUrl: string;
}

/** Accepts only https://github.com/<owner>/<repo>[.git]. Returns null for anything else. */
export function parseRepoUrl(input: unknown): ParsedRepo | null {
  if (typeof input !== "string" || input.length > 200) return null;
  const match = REPO_RE.exec(input.trim());
  if (!match) return null;
  const owner = match[1]!;
  const repo = match[2]!;
  // "." and ".." are matched by the character class but are not real names.
  if (/^\.+$/.test(owner) || /^\.+$/.test(repo)) return null;
  return {
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    displayUrl: `https://github.com/${owner}/${repo}`,
  };
}

/**
 * The branch ends up as an argument to `git clone --branch`, so it must never start with "-"
 * (argument injection) and must not contain path tricks.
 */
export function isValidBranch(input: unknown): input is string {
  return (
    typeof input === "string" &&
    BRANCH_RE.test(input) &&
    !input.includes("..") &&
    !input.includes("//") &&
    !input.endsWith("/")
  );
}
