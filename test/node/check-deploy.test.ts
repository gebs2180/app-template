import { describe, expect, it } from "vitest";

import { deployProblems, type CheckoutState } from "../../scripts/check-deploy.ts";

const HEAD = "a".repeat(40);
const clean: CheckoutState = { branch: "main", changes: "", head: HEAD, upstream: HEAD };

describe("check-deploy", () => {
  it("allows a clean main that matches origin/main", () => {
    expect(deployProblems(clean)).toEqual([]);
  });

  it("refuses a main that is behind origin/main (the stale preview deploy)", () => {
    expect(deployProblems({ ...clean, upstream: "b".repeat(40) })).toEqual([
      "HEAD is aaaaaaa but origin/main is bbbbbbb: git pull (or push) first",
    ]);
  });

  it("refuses another branch, uncommitted changes and a failed fetch", () => {
    expect(deployProblems({ branch: "fix/x", changes: " M app/root.tsx\n", head: HEAD, upstream: null })).toEqual([
      "on branch fix/x, not main: git switch main",
      "uncommitted changes: commit, stash or discard them",
      "couldn't fetch origin/main: check the network and try again",
    ]);
    expect(deployProblems({ ...clean, branch: "" })[0]).toBe("on branch (detached), not main: git switch main");
  });
});
