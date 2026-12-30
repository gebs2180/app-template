import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type ChangedFile,
  CONFIG_PATH,
  type GitHubApi,
  type OwnerPathsConfig,
  type PullRequestEvent,
  check,
  decide,
  githubApi,
  markState,
  matches,
  ownerOnlyFiles,
  parseConfig,
  readChangedFiles,
} from "../../scripts/check-owner-paths.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const config = parseConfig(readFileSync(resolve(repoRoot, CONFIG_PATH), "utf8"));

const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);

function file(filename: string, status = "modified", previous_filename?: string): ChangedFile {
  return previous_filename === undefined ? { filename, status } : { filename, status, previous_filename };
}

function event(action: string, extra: Partial<PullRequestEvent> = {}): PullRequestEvent {
  return {
    action,
    number: 7,
    pull_request: { head: { sha: HEAD } },
    repository: { full_name: "gebs2180/app-template", owner: { login: "gebs2180" } },
    sender: { login: "gebs2180" },
    ...extra,
  };
}

/** The run GitHub starts when the owner adds the mark. */
const marked = () => event("labeled", { label: { name: config.label } });

interface Fake {
  files: ChangedFile[];
  labels?: string[];
  headSha?: string;
  /** The head commit from the second read on, for a push that lands while the check runs. */
  headShaLater?: string;
  changedFiles?: number;
  contents?: Record<string, string>;
  failOn?: "pull" | "files" | "content" | "removeLabel";
}

/** A canned GitHub: what the API answers, and which labels the check removed. */
function fakeApi(fake: Fake): GitHubApi & { removed: string[] } {
  const removed: string[] = [];
  let reads = 0;
  return {
    removed,
    pull: () => {
      if (fake.failOn === "pull") return Promise.reject(new Error("HTTP 502"));
      reads++;
      return Promise.resolve({
        headSha: (reads > 1 ? fake.headShaLater : undefined) ?? fake.headSha ?? HEAD,
        labels: fake.labels ?? [],
        changedFiles: fake.changedFiles ?? fake.files.length,
      });
    },
    filesPage: (page) => {
      if (fake.failOn === "files") return Promise.reject(new Error("HTTP 500"));
      return Promise.resolve(fake.files.slice((page - 1) * 100, page * 100));
    },
    content: (path) => {
      const text = fake.contents?.[path];
      if (fake.failOn === "content" || text === undefined) return Promise.reject(new Error("HTTP 404"));
      return Promise.resolve(text);
    },
    removeLabel: (label) => {
      if (fake.failOn === "removeLabel") return Promise.reject(new Error("HTTP 403"));
      removed.push(label);
      return Promise.resolve();
    },
  };
}

describe("the owner-only path list (.github/owner-paths.json)", () => {
  it("names the mark and the files that judge a pull request", () => {
    expect(config.label).toBe("owner-approved");
    for (const path of [
      ".claude/settings.json",
      ".github/workflows/ci.yml",
      ".github/workflows/owner-paths.yml",
      ".github/owner-paths.json",
      ".github/dependabot.yml",
      "REVIEW.md",
      "AGENTS.md",
      "CLAUDE.md",
      "app/AGENTS.md",
      "app/lib/CLAUDE.md",
      "scripts/CLAUDE.local.md",
      "agents.md",
      "Review.md",
      ".GitHub/workflows/ci.yml",
      "scripts/lib/is-main.ts",
      "scripts/check-migrations.ts",
      "scripts/check-banned-terms.ts",
      "scripts/check-owner-paths.ts",
      "scripts/check-owner-paths-run.ts",
      "scripts/check-agent-hold.ts",
      "scripts/check-agent-hold-run.ts",
      "scripts/banned-terms.json",
      "test/node/ci-workflow.test.ts",
      "test/node/owner-paths.test.ts",
      "test/node/agent-hold.test.ts",
      "stryker.config.json",
    ]) {
      expect(ownerOnlyFiles(config, [file(path)]), path).toHaveLength(1);
    }
  });

  it("names the files that decide who may sign in, who sees whose data, and where the app is served", () => {
    for (const path of [
      "app/lib/auth-config.server.ts",
      "app/lib/admin.server.ts",
      "app/lib/invites.server.ts",
      "app/db/owned.server.ts",
      "wrangler.jsonc",
      // Wrangler would read either of these as the configuration too.
      "wrangler.json",
      "wrangler.toml",
      // The Cloudflare plugin in it can change the configuration that is deployed.
      "vite.config.ts",
      "react-router.config.ts",
      ".env",
      ".env.production",
      "scripts/own-hosts.json",
      "scripts/check-own-hosts.ts",
    ]) {
      expect(ownerOnlyFiles(config, [file(path)]), path).toHaveLength(1);
      expect(ownerOnlyFiles(config, [file(path, "removed")]), path).toHaveLength(1);
      expect(ownerOnlyFiles(config, [file("app/moved.ts", "renamed", path)]), path).toHaveLength(1);
    }
  });

  it("leaves ordinary app, test and docs files alone", () => {
    for (const path of [
      "app/routes/home.tsx",
      "docs/REVIEW.md",
      "docs/NOT-AGENTS.md",
      "scripts/lib/admin-sql.ts",
      "scripts/seed.ts",
      "scripts/check-migrations.test.ts.bak/x",
      "test/node/check-migrations.test.ts",
      "package.json",
      "migrations/0009_more.sql",
      "e2e/journeys/open/sign-in.spec.ts",
    ]) {
      expect(ownerOnlyFiles(config, [file(path)]), path).toEqual([]);
    }
  });

  it("matches * inside one folder and ** across folders, and nothing by prefix alone", () => {
    expect(matches(".github/**", ".github/workflows/ci.yml")).toBe(true);
    expect(matches(".github/**", ".github")).toBe(false);
    expect(matches(".github/**", ".githubx/ci.yml")).toBe(false);
    expect(matches("scripts/check-*.ts", "scripts/check-deploy.ts")).toBe(true);
    expect(matches("scripts/check-*.ts", "scripts/lib/check-x.ts")).toBe(false);
    expect(matches("scripts/check-*.ts", "scripts/check-a/b.ts")).toBe(false);
    expect(matches("REVIEW.md", "REVIEW.md")).toBe(true);
    expect(matches("REVIEW.md", "REVIEWxmd")).toBe(false);
    expect(matches("REVIEW.md", "docs/REVIEW.md")).toBe(false);
    expect(matches("**/AGENTS.md", "app/lib/AGENTS.md")).toBe(true);
    expect(matches("**/AGENTS.md", "AGENTS.md")).toBe(false);
    expect(matches("**/AGENTS.md", "app/MY-AGENTS.md")).toBe(false);
  });

  it("ignores case, because a Windows checkout does", () => {
    expect(matches("REVIEW.md", "review.md")).toBe(true);
    expect(matches(".github/**", ".GITHUB/workflows/ci.yml")).toBe(true);
  });

  it("counts a rename away from an owner-only path, and a rename onto one", () => {
    expect(ownerOnlyFiles(config, [file("docs/old-review.md", "renamed", "REVIEW.md")])).toHaveLength(1);
    expect(ownerOnlyFiles(config, [file("REVIEW.md", "renamed", "docs/draft.md")])).toHaveLength(1);
  });

  it("lets a journey be added or edited, and not deleted or renamed", () => {
    expect(ownerOnlyFiles(config, [file("e2e/journeys/open/new.spec.ts", "added")])).toEqual([]);
    expect(ownerOnlyFiles(config, [file("e2e/journeys/open/sign-in.spec.ts", "modified")])).toEqual([]);
    expect(ownerOnlyFiles(config, [file("e2e/journeys/open/sign-in.spec.ts", "removed")])).toHaveLength(1);
    expect(
      ownerOnlyFiles(config, [file("e2e/skipped/sign-in.spec.ts", "renamed", "e2e/journeys/open/sign-in.spec.ts")]),
    ).toHaveLength(1);
    expect(
      ownerOnlyFiles(config, [
        file("e2e/journeys/open/log-in.spec.ts", "renamed", "e2e/journeys/open/sign-in.spec.ts"),
      ]),
    ).toHaveLength(1);
  });

  it("refuses a list file that is missing a part, so a bad edit can't empty the gate", () => {
    expect(() => parseConfig("{}")).toThrow();
    expect(() => parseConfig("not json")).toThrow();
    expect(() => parseConfig(JSON.stringify({ label: "", paths: ["a"], removedOrRenamed: [] }))).toThrow();
    expect(() => parseConfig(JSON.stringify({ label: "x", paths: [], removedOrRenamed: [] }))).toThrow();
    expect(() => parseConfig(JSON.stringify({ label: "x", paths: ["a", 3], removedOrRenamed: [] }))).toThrow();
    expect(() => parseConfig(JSON.stringify({ label: "x", paths: ["a"] }))).toThrow();
    const ok: OwnerPathsConfig = { label: "x", paths: ["a"], removedOrRenamed: [] };
    expect(parseConfig(JSON.stringify(ok))).toEqual(ok);
  });
});

describe("the mark", () => {
  const current = { headSha: HEAD, labels: [config.label] };

  it("counts only in the run started by the owner adding the label to the commits now on the pull request", () => {
    expect(markState(marked(), current, config.label)).toMatchObject({ marked: true, clear: false });
  });

  it("doesn't count when someone else added the label", () => {
    const byOther = { ...marked(), sender: { login: "dependabot[bot]" } };
    expect(markState(byOther, current, config.label).marked).toBe(false);
  });

  it("doesn't count once the label is gone again, or when the commits have moved on", () => {
    expect(markState(marked(), { headSha: HEAD, labels: [] }, config.label).marked).toBe(false);
    expect(markState(marked(), { headSha: NEXT, labels: [config.label] }, config.label).marked).toBe(false);
  });

  it("doesn't count for another label, a removed label or an edit to the description", () => {
    expect(markState(event("labeled", { label: { name: "bug" } }), current, config.label).marked).toBe(false);
    expect(markState(event("unlabeled", { label: { name: config.label } }), current, config.label).marked).toBe(false);
    expect(markState(event("edited", { changes: { title: { from: "x" } } }), current, config.label)).toMatchObject({
      marked: false,
      clear: false,
    });
  });

  it("is stale, and cleared, when the commits or the base change", () => {
    for (const stale of [
      event("opened"),
      event("reopened"),
      event("synchronize"),
      event("edited", { changes: { base: { ref: { from: "other" } } } }),
    ]) {
      expect(markState(stale, current, config.label), stale.action).toMatchObject({ marked: false, clear: true });
    }
    expect(markState(event("synchronize"), { headSha: HEAD, labels: [] }, config.label).clear).toBe(false);
  });
});

describe("reading the changed files", () => {
  it("reads every page", async () => {
    const files = Array.from({ length: 230 }, (_, i) => file(`app/f${String(i)}.ts`));
    await expect(readChangedFiles(fakeApi({ files }), 230)).resolves.toHaveLength(230);
  });

  it("fails when the list is shorter than the pull request says: a full page with more pages unread", async () => {
    const files = Array.from({ length: 100 }, (_, i) => file(`app/f${String(i)}.ts`));
    await expect(readChangedFiles(fakeApi({ files }), 250)).rejects.toThrow(/100 of 250/);
  });

  it("fails at the API's cap, where GitHub stops listing", async () => {
    const files = Array.from({ length: 3000 }, (_, i) => file(`app/f${String(i)}.ts`));
    await expect(readChangedFiles(fakeApi({ files }), 3000)).rejects.toThrow(/3000/);
  });

  it("fails on an entry it can't read", async () => {
    const api = fakeApi({ files: [] });
    api.filesPage = () => Promise.resolve([{ filename: 7 }] as unknown as ChangedFile[]);
    await expect(readChangedFiles(api, 1)).rejects.toThrow();
  });
});

describe("the decision", () => {
  it("passes a pull request that touches no owner-only file", () => {
    expect(decide(config, [], { marked: false, clear: false, why: "" })).toMatchObject({ pass: true });
  });

  it("fails an unmarked one, naming each file and saying Zach must mark it", () => {
    const hits = ownerOnlyFiles(config, [file("REVIEW.md"), file("app/routes/home.tsx")]);
    const decision = decide(config, hits, { marked: false, clear: false, why: "no mark" });
    expect(decision.pass).toBe(false);
    const text = decision.lines.join("\n");
    expect(text).toContain('"REVIEW.md"');
    expect(text).not.toContain("home.tsx");
    expect(text).toMatch(/Zach must mark/);
    expect(text).toContain("owner-approved");
  });

  it("prints file names as JSON strings, so a name can't write a workflow command into the log", () => {
    const hits = ownerOnlyFiles(config, [file(".github/a\n::error::x")]);
    const text = decide(config, hits, { marked: false, clear: false, why: "" }).lines.join("\n");
    expect(text).not.toMatch(/^::error::x/m);
    expect(text).toContain("\\n::error::x");
  });
});

describe("the check, end to end against a canned API (the brief's expected values)", () => {
  const drop = "-- migration-guard: nobody reads it any more\nDROP TABLE note;\n";

  it("passes a pull request changing only app/routes/home.tsx", async () => {
    const result = await check(config, event("synchronize"), fakeApi({ files: [file("app/routes/home.tsx")] }));
    expect(result.pass).toBe(true);
  });

  it("fails one changing REVIEW.md with no mark", async () => {
    const result = await check(config, event("opened"), fakeApi({ files: [file("REVIEW.md")] }));
    expect(result.pass).toBe(false);
    expect(result.lines.join("\n")).toContain('"REVIEW.md"');
    expect(result.lines.join("\n")).toMatch(/Zach must mark/);
  });

  it("passes it after the mark, and fails again after one more commit, with the mark cleared", async () => {
    const files = [file("REVIEW.md")];
    const afterMark = await check(config, marked(), fakeApi({ files, labels: [config.label] }));
    expect(afterMark.pass).toBe(true);

    const api = fakeApi({ files, labels: [config.label], headSha: NEXT });
    const pushed = event("synchronize", { pull_request: { head: { sha: NEXT } } });
    const afterPush = await check(config, pushed, api);
    expect(afterPush.pass).toBe(false);
    expect(api.removed).toEqual([config.label]);
  });

  it("still fails the commits after a push when the stale mark can't be cleared", async () => {
    const api = fakeApi({ files: [file("REVIEW.md")], labels: [config.label], failOn: "removeLabel" });
    const result = await check(config, event("synchronize"), api);
    expect(result.pass).toBe(false);
    expect(result.lines.join("\n")).toMatch(/remove the label/i);
  });

  it("fails one that edits the gate's own workflow", async () => {
    const api = fakeApi({ files: [file(".github/workflows/owner-paths.yml")] });
    expect((await check(config, event("synchronize"), api)).pass).toBe(false);
  });

  it("fails a migration that drops a table, guard line or not, until it is marked", async () => {
    const files = [file("migrations/0009_drop.sql", "added")];
    const contents = { "migrations/0009_drop.sql": drop };
    const unmarked = await check(config, event("opened"), fakeApi({ files, contents }));
    expect(unmarked.pass).toBe(false);
    expect(unmarked.lines.join("\n")).toContain('"migrations/0009_drop.sql"');
    expect(unmarked.lines.join("\n")).toContain("migration-guard");

    const withMark = await check(config, marked(), fakeApi({ files, contents, labels: [config.label] }));
    expect(withMark.pass).toBe(true);
  });

  it("fails a migration that deletes or rewrites rows, guard line or not, until it is marked", async () => {
    const files = [file("migrations/0009_rows.sql", "added")];
    for (const sql of ["DELETE FROM `note`;", "UPDATE `user` SET `role` = 'admin';"]) {
      const contents = { "migrations/0009_rows.sql": `-- migration-guard: tidying up\n${sql}\n` };
      expect((await check(config, event("opened"), fakeApi({ files, contents }))).pass, sql).toBe(false);
      const withMark = await check(config, marked(), fakeApi({ files, contents, labels: [config.label] }));
      expect(withMark.pass, sql).toBe(true);
    }
  });

  it("passes an additive migration, and fails when a migration can't be read", async () => {
    const files = [file("migrations/0009_add.sql", "added")];
    const contents = { "migrations/0009_add.sql": "ALTER TABLE `note` ADD `tag` text;\n" };
    expect((await check(config, event("opened"), fakeApi({ files, contents }))).pass).toBe(true);
    expect((await check(config, event("opened"), fakeApi({ files, failOn: "content" }))).pass).toBe(false);
  });

  it("fails a deleted migration", async () => {
    const api = fakeApi({ files: [file("migrations/0003_old.sql", "removed")] });
    expect((await check(config, event("opened"), api)).pass).toBe(false);
  });

  it("passes a new journey under e2e/journeys/open/, and fails a deleted one", async () => {
    const added = fakeApi({ files: [file("e2e/journeys/open/refund.spec.ts", "added")] });
    expect((await check(config, event("opened"), added)).pass).toBe(true);
    const removed = fakeApi({ files: [file("e2e/journeys/open/checkout.spec.ts", "removed")] });
    expect((await check(config, event("opened"), removed)).pass).toBe(false);
  });

  it("fails closed when the API errors or the file list is cut short, even with the mark", async () => {
    const files = [file("app/routes/home.tsx")];
    for (const failOn of ["pull", "files"] as const) {
      const result = await check(config, marked(), fakeApi({ files, labels: [config.label], failOn }));
      expect(result.pass, failOn).toBe(false);
      expect(result.lines.join("\n"), failOn).toMatch(/could not/i);
    }
    const page = Array.from({ length: 100 }, (_, i) => file(`app/f${String(i)}.ts`));
    const short = await check(config, marked(), fakeApi({ files: page, labels: [config.label], changedFiles: 250 }));
    expect(short.pass).toBe(false);
  });

  it("fails when the pull request has moved on from the commit the run is for, whatever the files are now", async () => {
    const files = [file("app/routes/home.tsx")];
    const moved = await check(config, event("synchronize"), fakeApi({ files, headSha: NEXT }));
    expect(moved.pass).toBe(false);
    expect(moved.lines.join("\n")).toMatch(/moved on/);
    const during = await check(config, event("synchronize"), fakeApi({ files, headShaLater: NEXT }));
    expect(during.pass).toBe(false);
    const marking = fakeApi({ files: [file("REVIEW.md")], labels: [config.label], headShaLater: NEXT });
    expect((await check(config, marked(), marking)).pass).toBe(false);
  });

  it("prints an error on one line, so its text can't write a workflow command into the log", async () => {
    const api = fakeApi({ files: [file("app/routes/home.tsx")] });
    api.pull = () => Promise.reject(new Error("bad\r\n::error::x"));
    const lines = (await check(config, event("opened"), api)).lines;
    expect(lines.join("\n")).not.toMatch(/[\r\n]::error::x/);
    expect(lines.join("\n")).toContain("bad ::error::x");
  });

  it("fails closed on an event it can't read", async () => {
    const api = fakeApi({ files: [] });
    expect((await check(config, {} as PullRequestEvent, api)).pass).toBe(false);
    expect((await check(config, event("opened", { number: 0 }), api)).pass).toBe(false);
  });
});

describe("the GitHub API calls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Answers each request from `routes` (method and path with query), 500 for anything else; records the calls. */
  function stubFetch(routes: Record<string, { status?: number; body: unknown }>) {
    const calls: { key: string; headers: Record<string, string>; redirect: unknown }[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const { pathname, search } = new URL(url);
      const key = `${init.method ?? "GET"} ${pathname}${search}`;
      calls.push({ key, headers: init.headers as Record<string, string>, redirect: init.redirect });
      const route = routes[key];
      const text = typeof route?.body === "string" ? route.body : JSON.stringify(route?.body ?? {});
      return Promise.resolve(new Response(route?.status === 204 ? null : text, { status: route?.status ?? 500 }));
    });
    return calls;
  }

  const api = () => githubApi("https://api.github.test", "gebs2180/app-template", 7, "token-for-test");
  const pulls = "/repos/gebs2180/app-template/pulls/7";

  it("reads the pull request's head commit, labels and file count", async () => {
    const body = { head: { sha: HEAD }, labels: [{ name: "owner-approved" }, { name: "bug" }], changed_files: 2 };
    const calls = stubFetch({ [`GET ${pulls}`]: { status: 200, body } });
    await expect(api().pull()).resolves.toEqual({
      headSha: HEAD,
      labels: ["owner-approved", "bug"],
      changedFiles: 2,
    });
    expect(calls[0]?.headers.authorization).toBe("Bearer token-for-test");
    expect(calls[0]?.redirect).toBe("error");
  });

  it("fails on an error answer, and on a pull request missing a part", async () => {
    stubFetch({});
    await expect(api().pull()).rejects.toThrow("HTTP 500");
    await expect(api().filesPage(1)).rejects.toThrow("HTTP 500");
    await expect(api().content("migrations/0001_a.sql", HEAD)).rejects.toThrow("HTTP 500");
    await expect(api().removeLabel("owner-approved")).rejects.toThrow("HTTP 500");
    stubFetch({ [`GET ${pulls}`]: { status: 200, body: { head: { sha: HEAD }, labels: [] } } });
    await expect(api().pull()).rejects.toThrow();
  });

  it("asks for the changed files 100 to a page", async () => {
    const calls = stubFetch({ [`GET ${pulls}/files?per_page=100&page=2`]: { status: 200, body: [file("a.ts")] } });
    await expect(api().filesPage(2)).resolves.toEqual([file("a.ts")]);
    expect(calls).toHaveLength(1);
  });

  it("reads a file at the head commit as text, with its path escaped", async () => {
    const path = "/repos/gebs2180/app-template/contents/migrations/0009%20a%3Fb%23.sql";
    stubFetch({ [`GET ${path}?ref=${HEAD}`]: { status: 200, body: "DROP TABLE note;" } });
    await expect(api().content("migrations/0009 a?b#.sql", HEAD)).resolves.toBe("DROP TABLE note;");
  });

  it("removes the label, and takes a label that is already gone as done", async () => {
    const path = "DELETE /repos/gebs2180/app-template/issues/7/labels/owner-approved";
    stubFetch({ [path]: { status: 200, body: [] } });
    await expect(api().removeLabel("owner-approved")).resolves.toBeUndefined();
    stubFetch({ [path]: { status: 404, body: {} } });
    await expect(api().removeLabel("owner-approved")).resolves.toBeUndefined();
    stubFetch({ [path]: { status: 403, body: {} } });
    await expect(api().removeLabel("owner-approved")).rejects.toThrow("HTTP 403");
  });
});
