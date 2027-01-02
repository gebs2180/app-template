/** The check that a Worker's routes and addresses are this app's own (scripts/check-own-hosts.ts). */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { check, findProblems, OWN_HOSTS_PATH, parseOwnHosts } from "../../scripts/check-own-hosts.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const own = { worker: "tool", hosts: ["tool.example.app", "old-tool.example.app"] };

/** A config that passes, with changes to its preview environment and top level. */
function config(preview: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  return {
    name: "tool",
    vars: { APP_URL: "http://localhost:5173" },
    env: {
      preview: {
        routes: [{ pattern: "tool.example.app", custom_domain: true }],
        vars: { APP_URL: "https://tool.example.app" },
        ...preview,
      },
      production: { vars: { APP_URL: "https://REPLACE_ME.example" } },
    },
    ...top,
  };
}

describe("an app's routes and hosts", () => {
  it("passes this repository's own wrangler.jsonc", () => {
    expect(check(repoRoot)).toEqual([]);
  });

  it("lists every host this repository's preview serves", () => {
    const { worker, hosts } = parseOwnHosts(readFileSync(join(repoRoot, OWN_HOSTS_PATH), "utf8"));
    const wrangler = readFileSync(join(repoRoot, "wrangler.jsonc"), "utf8");
    expect(wrangler).toContain(`"name": "${worker}"`);
    for (const host of hosts) expect(wrangler).toContain(`"pattern": "${host}"`);
  });

  it("passes own hosts in every form of route", () => {
    expect(findProblems(own, config())).toEqual([]);
    for (const route of [
      "tool.example.app",
      "Tool.Example.App/*",
      "https://tool.example.app/api/*",
      { pattern: "old-tool.example.app/*", zone_name: "example.app" },
    ]) {
      expect(findProblems(own, config({ routes: [route] })), JSON.stringify(route)).toEqual([]);
      expect(findProblems(own, config({ route })), JSON.stringify(route)).toEqual([]);
    }
  });

  it("fails a route on another app's host, a wildcard, the bare domain or a lookalike", () => {
    for (const pattern of [
      "other.example.app",
      "other.example.app/*",
      "*.example.app/*",
      "*tool.example.app/*",
      "example.app",
      "tool.example.app.evil.example",
      "tool.example.app@other.example.app/*",
      "tool.example.app:8443/*",
      "",
    ]) {
      for (const route of [pattern, { pattern, custom_domain: true }]) {
        const planted = config({ routes: [{ pattern: "tool.example.app", custom_domain: true }, route] });
        expect(findProblems(own, planted), JSON.stringify(route)).toHaveLength(1);
      }
    }
  });

  it("looks at every environment and the top level, and at both the routes and route keys", () => {
    const foreign = "other.example.app/*";
    expect(findProblems(own, config({ route: foreign }))).toHaveLength(1);
    expect(findProblems(own, config({}, { routes: [foreign] }))).toHaveLength(1);
    expect(findProblems(own, config({}, { route: foreign }))).toHaveLength(1);
    expect(findProblems(own, config({}, { env: { staging: { routes: [foreign] } } }))[0]).toContain("env.staging");
  });

  it("fails routes it can't read", () => {
    for (const routes of ["other.example.app", {}, [7], [null], [{ zone_name: "example.app" }]]) {
      expect(findProblems(own, config({ routes })), JSON.stringify(routes)).toHaveLength(1);
    }
    expect(findProblems(own, config({}, { env: [] }))).toHaveLength(1);
    expect(findProblems(own, config({}, { env: { preview: null } }))).toHaveLength(1);
  });

  it("fails an APP_URL on another host, and passes localhost only at the top level", () => {
    for (const url of [
      "https://other.example.app",
      "http://localhost:5173",
      "http://tool.example.app",
      "nonsense",
      7,
    ]) {
      expect(findProblems(own, config({ vars: { APP_URL: url } })), String(url)).toHaveLength(1);
    }
    expect(findProblems(own, config({}, { vars: { APP_URL: "https://other.example.app" } }))).toHaveLength(1);
    expect(findProblems(own, config({ vars: {} }))).toEqual([]);
  });

  it("fails a Worker name that is another app's: deploying would replace that app", () => {
    expect(findProblems(own, config({}, { name: "other" }))).toHaveLength(1);
    expect(findProblems(own, config({ name: "other-preview" }))).toHaveLength(1);
    expect(findProblems(own, config({ name: "tool-preview" }))).toEqual([]);
  });

  it("refuses a list that is missing a part or holds a wildcard", () => {
    for (const bad of [
      "{}",
      "not json",
      '{"worker":"","hosts":["a.example"]}',
      '{"worker":"a","hosts":[]}',
      '{"worker":"a","hosts":["*.example.app"]}',
      '{"worker":"a","hosts":["a.example/x"]}',
    ]) {
      expect(() => parseOwnHosts(bad), bad).toThrow();
    }
  });
});

describe("the check on a folder", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function folder(wrangler: string): string {
    dir = mkdtempSync(join(tmpdir(), "own-hosts-"));
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, OWN_HOSTS_PATH), JSON.stringify(own));
    writeFileSync(join(dir, "wrangler.jsonc"), wrangler);
    return dir;
  }

  it("fails on a foreign host planted in this repository's real config", () => {
    const real = readFileSync(join(repoRoot, "wrangler.jsonc"), "utf8");
    const root = folder(real);
    writeFileSync(join(root, OWN_HOSTS_PATH), readFileSync(join(repoRoot, OWN_HOSTS_PATH), "utf8"));
    expect(check(root)).toEqual([]);
    const planted = real.replace(
      '"routes": [',
      '"routes": [{ "pattern": "victim.autoshed.app", "custom_domain": true }, ',
    );
    expect(planted).not.toBe(real);
    writeFileSync(join(root, "wrangler.jsonc"), planted);
    expect(check(root)).toEqual([expect.stringContaining("victim.autoshed.app")]);
  });

  it("reads comments and trailing commas, and fails when a second config file could be used instead", () => {
    const root = folder(`// a comment\n${JSON.stringify(config()).replace(/}$/, ",}")}`);
    expect(check(root)).toEqual([]);
    writeFileSync(join(root, "wrangler.toml"), 'name = "tool"\n');
    expect(check(root)).toHaveLength(1);
  });
});
