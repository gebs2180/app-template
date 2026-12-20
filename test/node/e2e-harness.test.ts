/**
 * The end-to-end run's test-only pieces (e2e/, vite.e2e.config.ts) stay out of every deploy: the Worker that ships
 * is workers/app.ts, built by vite.config.ts. See also test/workers/e2e-harness.test.ts.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { assertLocalBuild } from "../../e2e/harness/local-only.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(join(repoRoot, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(repoRoot, path)).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("the end-to-end harness stays out of deploys", () => {
  it("wrangler.jsonc ships workers/app.ts and never names the harness or its fake origin", () => {
    const wrangler = read("wrangler.jsonc");
    expect(wrangler.match(/"main":\s*"([^"]+)"/g)).toEqual(['"main": "./workers/app.ts"']);
    expect(wrangler).not.toMatch(/e2e/i);
  });

  it("only the e2e script uses vite.e2e.config.ts", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    const users = Object.keys(scripts).filter((name) => /e2e/i.test(scripts[name] ?? ""));
    expect(users).toEqual(["e2e"]);
    expect(scripts.e2e).toContain("--config vite.e2e.config.ts");
    for (const name of ["build", "preview", "deploy:preview", "deploy:production"]) {
      expect(scripts[name], name).toContain("react-router build");
      expect(scripts[name], name).not.toContain("--config");
    }
    expect(read("vite.config.ts")).not.toMatch(/e2e/i);
  });

  it("no app or Worker source imports the harness", () => {
    const files = [...sourceFiles("app"), ...sourceFiles("workers")];
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) expect(read(file), file).not.toMatch(/e2e\/harness|E2E_FAKE_ORIGIN/);
  });

  it.each(["preview", "production"])("vite.e2e.config.ts refuses to build for %s", (environment) => {
    expect(() => assertLocalBuild({ CLOUDFLARE_ENV: environment })).toThrow("builds the local end-to-end run only");
    expect(() => assertLocalBuild({})).not.toThrow();
    // The config runs the guard before it defines anything.
    const config = read("vite.e2e.config.ts");
    expect(config).toContain("assertLocalBuild(process.env);");
    expect(config.indexOf("assertLocalBuild(process.env);")).toBeLessThan(config.indexOf("defineConfig({"));
  });

  it("the CI workflows never build with vite.e2e.config.ts for a deploy", () => {
    const ci = read(".github/workflows/ci.yml");
    const deployJob = ci.slice(ci.indexOf("\n  deploy-preview:"));
    expect(deployJob.length).toBeGreaterThan(1);
    // The job waits for the e2e job (its needs line) and mentions the harness nowhere else: no step, script or config.
    const needs = "\n    needs: [typecheck, lint, test, build, e2e]\n";
    expect(deployJob.split(needs)).toHaveLength(2);
    expect(deployJob.replace(needs, "\n")).not.toMatch(/e2e/i);
  });
});
