import { test } from "node:test";
import assert from "node:assert/strict";
import { isValidBranch, parseRepoUrl } from "../src/validate.js";

test("accepts GitHub https URLs and normalizes them", () => {
  const a = parseRepoUrl("https://github.com/you/test-app");
  assert.equal(a?.cloneUrl, "https://github.com/you/test-app.git");
  assert.equal(a?.displayUrl, "https://github.com/you/test-app");
  assert.equal(parseRepoUrl("https://github.com/you/test-app.git")?.repo, "test-app");
  assert.equal(parseRepoUrl("https://github.com/you/test-app/")?.repo, "test-app");
});

test("rejects everything that is not a GitHub https repo URL", () => {
  const bad = [
    "file:///etc/passwd",
    "http://github.com/you/app",
    "git@github.com:you/app.git",
    "https://gitlab.com/you/app",
    "https://github.com.evil.com/you/app",
    "https://github.com/you",
    "https://github.com/you/app/tree/main",
    "https://github.com/../app",
    "https://github.com/you/..",
    "https://github.com/you/app;rm -rf /",
    "https://github.com/you/app extra",
    "",
    undefined,
    null,
    42,
    {},
    "https://github.com/you/" + "a".repeat(300),
  ];
  for (const input of bad) assert.equal(parseRepoUrl(input), null, `should reject ${String(input)}`);
});

test("branch validation blocks argument injection and path tricks", () => {
  for (const ok of ["main", "feature/login", "release-1.2", "v2_beta"]) {
    assert.equal(isValidBranch(ok), true, ok);
  }
  for (const bad of ["--upload-pack=evil", "-x", "a..b", "a//b", "a/", "has space", "semi;colon", "", 5, null]) {
    assert.equal(isValidBranch(bad), false, String(bad));
  }
});
