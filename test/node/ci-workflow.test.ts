import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { checkPreviewUrl, previewUrl } from "../../scripts/preview-url.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const workflowsDir = join(repoRoot, ".github/workflows");
const ci = readFileSync(join(workflowsDir, "ci.yml"), "utf8");

/** YAML without its comment lines, so prose about a trigger or environment doesn't count as using it. */
function withoutComments(yaml: string): string {
  return yaml
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

/** The deploy-preview job: from its key to the end of the file (it is the last job). */
const deployJob = ci.slice(ci.indexOf("\n  deploy-preview:"));

/** Every step of the deploy job, split on the step list's "- " items. */
const steps = deployJob
  .split("\n    steps:\n")[1]!
  .split(/\n(?= {6}- )/)
  .filter((step) => step.trim().startsWith("- "));

describe("CI preview deploy (docs/deploy.md, 'Preview deploys from CI')", () => {
  it("is the last job and runs only after every check passes", () => {
    expect(deployJob.length).toBeGreaterThan(1);
    expect(deployJob.slice(1)).not.toMatch(/\n {2}[a-z-]+:\n/);
    expect(deployJob).toContain("needs: [typecheck, lint, test, build, e2e]");
  });

  it("never deploys production, and nothing else can start a deploy", () => {
    for (const file of readdirSync(workflowsDir)) {
      const text = withoutComments(readFileSync(join(workflowsDir, file), "utf8"));
      expect(text, file).not.toMatch(/:production|--env production|CLOUDFLARE_ENV=production|env\.production/);
      expect(text, file).not.toMatch(/workflow_dispatch|workflow_run|repository_dispatch|schedule:/);
      // Only the owner-paths gate may run with the base repository's token on a pull request (its own tests, below).
      if (file !== "owner-paths.yml") expect(text, file).not.toContain("pull_request_target");
    }
    expect(withoutComments(ci)).toMatch(/^on:\n {2}pull_request:\n {2}push:\n {4}branches: \[main\]\n/m);
  });

  it("runs only for a push to main in the owner's repository, never a pull request or a fork", () => {
    const condition = /if: >-\n((?: {6}.+\n)+)/.exec(deployJob)?.[1]?.replace(/\s+/g, " ") ?? "";
    expect(condition).toContain("github.event_name == 'push'");
    expect(condition).toContain("github.ref == 'refs/heads/main'");
    expect(condition).toContain("github.repository_owner == 'gebs2180'");
    expect(condition).toContain("!github.event.repository.fork");
    expect(condition).not.toContain("||");
  });

  it("queues behind a running deploy instead of cancelling it", () => {
    expect(deployJob).toContain("group: deploy-preview-${{ github.repository }}");
    expect(deployJob).toContain("cancel-in-progress: false");
    // Pushes to main get a CI group of their own, so the workflow-level cancel never reaches a running deploy.
    expect(ci).toContain("group: ci-${{ github.event.pull_request.number || github.sha }}");
  });

  it("skips with a notice when the token secret is missing", () => {
    const [check, ...rest] = steps;
    expect(check).toContain("id: token");
    expect(check).toContain("HAS_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN != '' }}");
    expect(check).toContain("::notice title=Preview deploy skipped::");
    for (const step of rest)
      expect(step).toMatch(/(?:\n {8}|^ {6}- )if: steps\.(token|latest)\.outputs\.(present|current) == 'true'\n/);
  });

  it("passes the token only to the wrangler steps, and has a read-only GitHub token", () => {
    expect(ci).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(withoutComments(ci).match(/permissions:/g)).toHaveLength(1);
    const withToken = steps.filter((step) => step.includes("secrets.CLOUDFLARE_API_TOKEN }}"));
    expect(withToken.map((step) => /name: (.+)/.exec(step)?.[1])).toEqual([
      "Record the database bookmark",
      "Apply the D1 migrations to preview",
      "Build and deploy the preview Worker",
    ]);
    for (const step of withToken) expect(step).toContain("CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}");
    // Outside the deploy job, and outside step-level env, the secret is never referenced.
    expect(ci.slice(0, ci.indexOf("\n  deploy-preview:"))).not.toContain("secrets.");
    expect(deployJob).not.toMatch(/echo[^\n]*secrets\./);
  });

  it("migrates, deploys through check-deploy, then smoke tests the configured preview URL", () => {
    const order = ["npm run db:migrate:preview", "npm run deploy:preview", 'npm run smoke -- "$PREVIEW_URL"'];
    const positions = order.map((command) => deployJob.indexOf(command));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(deployJob).toContain("node scripts/preview-url.ts");
    expect(deployJob).not.toContain("DEPLOY_ANY_COMMIT");
  });

  it("pins every action to a commit SHA", () => {
    for (const file of readdirSync(workflowsDir)) {
      const text = readFileSync(join(workflowsDir, file), "utf8");
      for (const [, ref] of text.matchAll(/uses: [^@\s]+@(\S+)/g)) expect(ref, file).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});

describe("owner-only paths gate and agent hold (AGENTS.md, 'Owner-only files' and 'Agent hold')", () => {
  const gate = withoutComments(readFileSync(join(workflowsDir, "owner-paths.yml"), "utf8"));

  it("runs for every change to a pull request into main, from main's copy of the workflow", () => {
    expect(gate).toMatch(
      /^on:\n {2}pull_request_target:\n {4}types: \[opened, reopened, synchronize, edited, labeled, unlabeled\]\n {4}branches: \[main\]\n\n/m,
    );
    expect(gate.match(/pull_request_target/g)).toHaveLength(1);
    expect(gate).not.toMatch(/^ {2}(pull_request|push|merge_group):/m);
  });

  it("reports as the two jobs named owner-paths and agent-hold, with no condition that could skip one into a pass", () => {
    expect(gate.match(/^ {2}[a-z_-]+:\n/gm)).toEqual([
      "  pull_request_target:\n",
      "  owner-paths:\n",
      "  agent-hold:\n",
    ]);
    expect(gate).toContain("\n  owner-paths:\n    name: owner-paths\n");
    expect(gate).toContain("\n  agent-hold:\n    name: agent-hold\n");
    // Neither waits for the other: a job whose `needs` failed is skipped.
    expect(gate).not.toMatch(/\bneeds:/);
    expect(gate).not.toMatch(/\bif:|continue-on-error|\|\| true/);
  });

  it("never checks out or runs the pull request's code", () => {
    // The checkout takes the workflow's own commit, which for this trigger is main's.
    expect(gate.match(/uses: /g)).toHaveLength(4);
    expect(
      gate.match(/uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}persist-credentials: false\n/g),
    ).toHaveLength(2);
    expect(gate).not.toMatch(/\bref:|repository:|refs\/pull|head_ref|head\.(sha|ref)|merge_commit/);
    expect(gate).not.toMatch(/npm |npx |cache|git (fetch|checkout|pull|merge)|curl|gh /);
    expect(gate.match(/^ {6}(?:- | {2})run: /gm)).toHaveLength(2);
    expect(gate).toContain("run: node scripts/check-owner-paths-run.ts\n");
    expect(gate).toContain("run: node scripts/check-agent-hold-run.ts\n");
  });

  it("puts nothing from the pull request into the workflow text, and holds no secret", () => {
    expect(gate.match(/\$\{\{[^}]*\}\}/g)).toEqual(["${{ github.token }}", "${{ github.token }}"]);
    expect(gate).not.toMatch(/secrets\.|environment:|id-token/);
  });

  it("has a read-only token, plus the one permission that removes a stale label", () => {
    expect(gate).toMatch(/^permissions: \{\}\n/m);
    expect(gate.match(/\n {4}permissions:\n {6}contents: read\n {6}pull-requests: write\n {4}[a-z-]+:/g)).toHaveLength(
      2,
    );
    expect(gate.match(/permissions:/g)).toHaveLength(3);
  });
});

describe("preview-url", () => {
  it("reads env.preview.vars.APP_URL from wrangler.jsonc", () => {
    expect(previewUrl(join(repoRoot, "wrangler.jsonc"))).toMatch(/^https:\/\/[a-z0-9.-]+$/);
  });

  it("accepts an https origin", () => {
    expect(checkPreviewUrl("https://my-app.autoshed.app")).toBe("https://my-app.autoshed.app");
  });

  it("refuses a missing, local, placeholder or non-origin URL", () => {
    expect(() => checkPreviewUrl(undefined)).toThrow("is not set");
    expect(() => checkPreviewUrl("")).toThrow("is not set");
    expect(() => checkPreviewUrl("not a url")).toThrow("is not a URL");
    expect(() => checkPreviewUrl("http://my-app.autoshed.app")).toThrow("must be https");
    expect(() => checkPreviewUrl("https://my-app.autoshed.app/")).toThrow("origin with no path");
    expect(() => checkPreviewUrl("https://REPLACE_ME.example")).toThrow("placeholder");
    expect(() => checkPreviewUrl("https://localhost")).toThrow("placeholder");
  });
});
