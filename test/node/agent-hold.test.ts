// Tests for the agent hold (scripts/check-agent-hold.ts), against API shapes copied from GitHub (no network).
// The same file in autonomy and the app repos, apart from the import of `test` and the two paths below it.
import { test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BranchActivity,
  type HoldApi,
  type HoldEvent,
  type HoldPull,
  type IssueEvent,
  LABEL,
  PAGE_SIZE,
  check,
  checkBranch,
  githubApi,
  isAgentBranch,
} from "../../scripts/check-agent-hold.ts";
const RUN = join(import.meta.dirname, "../../scripts/check-agent-hold-run.ts");

const BRANCH = "claude/agent-builder-fix-empty-state";
const SHA = "a".repeat(40);
const NEWER = "b".repeat(40);
/** A time on the day of the test, as GitHub writes it. */
const at = (clock: string) => `2026-12-30T${clock}Z`;

const holdEvent = (ref: string = BRANCH, sha: string = SHA): HoldEvent => ({
  number: 7,
  pull_request: { head: { sha, ref } },
  repository: { full_name: "gebs2180/tallybin", owner: { login: "gebs2180" } },
});

const labelEvent = (event: string, clock: string, name = LABEL, login = "gebs2180"): IssueEvent => ({
  event,
  created_at: at(clock),
  actor: { login },
  label: { name },
});
const plainEvent = (event: string, clock: string): IssueEvent => ({
  event,
  created_at: at(clock),
  actor: { login: "gebs2180" },
});

interface Records {
  pull?: Partial<HoldPull>;
  /** What the pull request looks like when it is read the second time. */
  later?: Partial<HoldPull>;
  events?: IssueEvent[];
  push?: Partial<BranchActivity> | null;
  failing?: keyof HoldApi;
}

/** GitHub as it is when a person has marked the pull request: opened 10:00, last push 10:05, label 10:30. */
function github(records: Records = {}) {
  const pull: HoldPull = { headSha: SHA, labels: [LABEL], createdAt: at("10:00:00"), ...records.pull };
  const removed: string[] = [];
  const calls: string[] = [];
  let reads = 0;
  const called = (name: keyof HoldApi) => {
    calls.push(name);
    return records.failing === name ? Promise.reject(new Error("HTTP 503")) : Promise.resolve();
  };
  const api: HoldApi = {
    async pull() {
      await called("pull");
      reads += 1;
      return reads > 1 ? { ...pull, ...records.later } : pull;
    },
    async eventsPage(page) {
      await called("eventsPage");
      return (records.events ?? [labelEvent("labeled", "10:30:00")]).slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    },
    async lastPush(branch) {
      await called("lastPush");
      if (records.push === null) return undefined;
      return { ref: `refs/heads/${branch}`, after: SHA, timestamp: at("10:05:00"), ...records.push };
    },
    async removeLabel(label) {
      await called("removeLabel");
      removed.push(label);
    },
  };
  return { api, removed, calls };
}

async function run(records: Records = {}, event: HoldEvent = holdEvent()) {
  const { api, removed, calls } = github(records);
  const decision = await check(event, api);
  return { pass: decision.pass, text: decision.lines.join("\n"), removed, calls };
}

/** The check must fail, and must have taken the label off. */
async function assertCleared(records: Records) {
  const result = await run(records);
  assert.equal(result.pass, false, result.text);
  assert.deepEqual(result.removed, [LABEL]);
}

/** The check must fail without touching the label: it couldn't tell whether the label counts. */
async function assertUnsure(records: Records, reason: RegExp) {
  const result = await run(records);
  assert.equal(result.pass, false, result.text);
  assert.match(result.text, reason);
  assert.deepEqual(result.removed, []);
}

test("other branches pass without a call to GitHub, Dependabot's and the scout's included", async () => {
  for (const branch of [
    "claude/guard-rails",
    "claude/agents-page",
    "claude/agent",
    "feature/claude/agent-x",
    "dependabot/npm_and_yarn/wrangler-4.172.0",
    "scout/2026-12-30-pet-sitters",
    "critic/2026-12-30-pet-sitters",
  ]) {
    const result = await run({ failing: "pull" }, holdEvent(branch));
    assert.equal(result.pass, true, branch);
    assert.deepEqual(result.calls, [], branch);
  }
});

test("an agent's branch is told by its prefix, whatever the case", () => {
  assert.equal(isAgentBranch(BRANCH), true);
  assert.equal(isAgentBranch("claude/agent-"), true);
  assert.equal(isAgentBranch("Claude/Agent-builder-x"), true);
});

test("an agent's pull request with no label fails, and says what to do", async () => {
  const result = await run({ pull: { labels: ["bug"] }, events: [] });
  assert.equal(result.pass, false);
  assert.match(result.text, /adds the label "agent-pr-read"/);
  assert.deepEqual(result.removed, []);
});

test("the owner's label, added after the last push, passes and stays", async () => {
  const result = await run();
  assert.equal(result.pass, true, result.text);
  assert.deepEqual(result.removed, []);
});

test("another label or an edited description after the mark doesn't undo it", async () => {
  const result = await run({
    pull: { labels: [LABEL, "owner-approved"] },
    events: [
      plainEvent("ready_for_review", "10:29:00"),
      labelEvent("labeled", "10:30:00"),
      labelEvent("labeled", "10:31:00", "owner-approved"),
      labelEvent("unlabeled", "10:32:00", "bug"),
      plainEvent("renamed", "10:33:00"),
    ],
  });
  assert.equal(result.pass, true, result.text);
});

test("label then push: the label is removed and the check fails", async () => {
  await assertCleared({ push: { timestamp: at("10:40:00") } });
});

test("a label added in the same minute as the push doesn't count", async () => {
  await assertCleared({ push: { timestamp: at("10:30:00") } });
  await assertCleared({ push: { timestamp: at("10:29:01") } });
  assert.equal((await run({ push: { timestamp: at("10:29:00") } })).pass, true);
});

test("a label that arrives with the pull request doesn't count", async () => {
  await assertCleared({ pull: { createdAt: at("10:30:00") }, events: [labelEvent("labeled", "10:30:01")] });
});

test("label removed: the check fails", async () => {
  const events = [labelEvent("labeled", "10:30:00"), labelEvent("unlabeled", "10:40:00")];
  assert.equal((await run({ pull: { labels: [] }, events })).pass, false);
  // GitHub's two answers disagree: the label shows, but its last event is the removal.
  await assertCleared({ events });
});

test("a label removed and added again counts from the second time", async () => {
  const events = [
    labelEvent("labeled", "10:01:30"),
    labelEvent("unlabeled", "10:05:10"),
    labelEvent("labeled", "10:30:00"),
  ];
  assert.equal((await run({ events })).pass, true);
});

test("a label somebody else added doesn't count", async () => {
  await assertCleared({ events: [labelEvent("labeled", "10:30:00", LABEL, "someone-else")] });
  await assertCleared({
    events: [{ event: "labeled", created_at: at("10:30:00"), actor: null, label: { name: LABEL } }],
  });
});

test("reopening the pull request or moving it to another base undoes the mark", async () => {
  for (const reset of ["reopened", "base_ref_changed", "automatic_base_change_succeeded"]) {
    await assertCleared({ events: [labelEvent("labeled", "10:30:00"), plainEvent(reset, "10:40:00")] });
  }
});

test("the mark is found on a later page of events", async () => {
  const comments = Array.from({ length: PAGE_SIZE + 5 }, () => plainEvent("mentioned", "10:10:00"));
  assert.equal((await run({ events: [...comments, labelEvent("labeled", "10:30:00")] })).pass, true);
  await assertCleared({
    events: [labelEvent("labeled", "10:09:00"), ...comments, labelEvent("unlabeled", "10:30:00")],
  });
});

test("an endless list of events fails", async () => {
  await assertUnsure({ events: Array.from({ length: 2100 }, () => plainEvent("mentioned", "10:10:00")) }, /more than/);
});

test("anything GitHub won't answer fails the check", async () => {
  for (const failing of ["pull", "eventsPage", "lastPush"] as const) {
    await assertUnsure({ failing }, /HTTP 503/);
  }
});

test("a label that can't be removed is reported, and the check still fails", async () => {
  const result = await run({ failing: "removeLabel", push: { timestamp: at("10:40:00") } });
  assert.equal(result.pass, false);
  assert.match(result.text, /remove it by hand/);
});

test("a push record that is missing, or isn't about these commits, fails", async () => {
  await assertUnsure({ push: null }, /last recorded push/);
  await assertUnsure({ push: { after: NEWER } }, /last recorded push/);
  await assertUnsure({ push: { ref: "refs/heads/claude/agent-other" } }, /last recorded push/);
});

test("times that can't be read, or are out of order, fail", async () => {
  await assertUnsure({ push: { timestamp: "soon" } }, /no time/);
  await assertUnsure({ pull: { createdAt: "" } }, /no time/);
  await assertUnsure({ events: [labelEvent("labeled", "never")] }, /no time/);
  await assertUnsure({ events: [labelEvent("labeled", "10:30:00"), plainEvent("renamed", "10:00:00")] }, /order/);
});

test("a run for older commits fails, before and during the check", async () => {
  assert.match((await run({ pull: { headSha: NEWER } })).text, /newer commits/);
  const during = await run({ later: { headSha: NEWER } });
  assert.equal(during.pass, false);
  assert.match(during.text, /newer commits/);
});

test("a label removed during the check fails it", async () => {
  await assertUnsure({ later: { labels: [] } }, /removed during/);
});

test("an event it can't read fails", async () => {
  for (const event of [
    {},
    { ...holdEvent(), pull_request: {} },
    { ...holdEvent(), pull_request: { head: { sha: SHA } } },
    { ...holdEvent(), pull_request: { head: { sha: SHA, ref: "" } } },
    { ...holdEvent(), number: 0 },
  ]) {
    assert.equal((await run({}, event as HoldEvent)).pass, false);
  }
});

test("an error's text can't start a workflow command in the log", async () => {
  const { api } = github();
  const result = await check(holdEvent(), { ...api, pull: () => Promise.reject(new Error("x\n::warning::y")) });
  assert.equal(result.pass, false);
  assert.ok(result.lines.every((line) => !line.includes("\n")));
});

test("a run with no pull request passes only a branch that isn't an agent's", () => {
  assert.equal(checkBranch("scout/2026-12-30-pet-sitters").pass, true);
  assert.equal(checkBranch(BRANCH).pass, false);
  assert.equal(checkBranch("").pass, false);
  assert.equal(checkBranch(undefined).pass, false);
});

/** Runs `use` with GitHub's API answering `status` and `body`, and returns the requests it got. */
async function answering(status: number, body: unknown, use: (api: HoldApi) => Promise<unknown>) {
  const requests: { method: string; url: string; authorization: string | null }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    requests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.get("authorization"),
    });
    return Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  };
  try {
    await use(githubApi("https://api.example.test", "gebs2180/tallybin", 7, "a-token"));
  } finally {
    globalThis.fetch = real;
  }
  return requests;
}

const PULL_BODY = { head: { sha: SHA }, labels: [{ name: LABEL }, { name: "bug" }], created_at: at("10:00:00") };
const READS: ((api: HoldApi) => Promise<unknown>)[] = [
  (api) => api.pull(),
  (api) => api.eventsPage(1),
  (api) => api.lastPush(BRANCH),
];

test("each call asks GitHub for the right thing, with the token", async () => {
  const repo = "https://api.example.test/repos/gebs2180/tallybin";
  const asked = async (body: unknown, use: (api: HoldApi) => Promise<unknown>) => {
    const requests = await answering(200, body, use);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.authorization, "Bearer a-token");
    return `${requests[0].method} ${requests[0].url}`;
  };
  assert.equal(await asked(PULL_BODY, (api) => api.pull()), `GET ${repo}/pulls/7`);
  assert.equal(await asked([], (api) => api.eventsPage(3)), `GET ${repo}/issues/7/events?per_page=100&page=3`);
  assert.equal(
    await asked([], (api) => api.lastPush("claude/agent-a&b")),
    `GET ${repo}/activity?ref=refs%2Fheads%2Fclaude%2Fagent-a%26b&direction=desc&per_page=1`,
  );
  assert.equal(await asked([], (api) => api.removeLabel(LABEL)), `DELETE ${repo}/issues/7/labels/agent-pr-read`);
});

test("GitHub's answers are read into the shapes the rule uses", async () => {
  await answering(200, PULL_BODY, async (api) => {
    assert.deepEqual(await api.pull(), { headSha: SHA, labels: [LABEL, "bug"], createdAt: at("10:00:00") });
  });
  const push = { ref: `refs/heads/${BRANCH}`, after: SHA, timestamp: at("10:05:00") };
  await answering(200, [push], async (api) => {
    assert.deepEqual(await api.lastPush(BRANCH), push);
  });
  await answering(200, [], async (api) => {
    assert.equal(await api.lastPush(BRANCH), undefined);
  });
});

test("an error status fails every read, with a body that would otherwise pass", async () => {
  for (const status of [401, 403, 404, 500, 503]) {
    for (const [index, read] of READS.entries()) {
      const body = index === 0 ? PULL_BODY : [];
      await answering(status, body, (api) => assert.rejects(read(api), new RegExp(`HTTP ${String(status)}`)));
    }
  }
});

test("removing a label that is already gone is fine; any other error isn't", async () => {
  await answering(404, { message: "Label does not exist" }, (api) => api.removeLabel(LABEL));
  for (const status of [401, 403, 500]) {
    await answering(status, {}, (api) => assert.rejects(api.removeLabel(LABEL), /HTTP/));
  }
});

test("an answer in another shape fails", async () => {
  for (const body of [{}, { ...PULL_BODY, head: {} }, { ...PULL_BODY, labels: "x" }, { ...PULL_BODY, created_at: 1 }]) {
    await answering(200, body, (api) => assert.rejects(api.pull(), /no head commit/));
  }
  await answering(200, {}, (api) => assert.rejects(api.lastPush(BRANCH), /not a list/));
  for (const read of READS) await answering(200, "not json", (api) => assert.rejects(read(api)));
});

test("the entry point exits 0 only when the check passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-hold-"));
  try {
    const file = join(dir, "event.json");
    const exitCode = (env: Record<string, string>, event?: unknown) => {
      if (event !== undefined) writeFileSync(file, JSON.stringify(event));
      const result = spawnSync(process.execPath, [RUN], {
        env: {
          PATH: process.env.PATH ?? "",
          SystemRoot: process.env.SystemRoot ?? "",
          GITHUB_EVENT_PATH: file,
          // Nothing listens on port 1: a call to GitHub fails.
          GITHUB_API_URL: "http://127.0.0.1:1",
          GITHUB_TOKEN: "none",
          ...env,
        },
        encoding: "utf8",
      });
      return result.status;
    };
    const onPull = { GITHUB_EVENT_NAME: "pull_request_target" };
    const onDispatch = { GITHUB_EVENT_NAME: "workflow_dispatch" };
    assert.equal(exitCode(onPull, holdEvent("claude/guard-rails")), 0);
    assert.equal(exitCode(onPull, holdEvent()), 1);
    assert.equal(exitCode(onPull, {}), 1);
    assert.equal(exitCode({}, holdEvent("claude/guard-rails")), 1);
    assert.equal(exitCode({ GITHUB_EVENT_NAME: "push" }, holdEvent("claude/guard-rails")), 1);
    assert.equal(exitCode({ ...onDispatch, GITHUB_REF_NAME: "scout/x" }), 0);
    assert.equal(exitCode({ ...onDispatch, GITHUB_REF_NAME: BRANCH }), 1);
    assert.equal(exitCode(onDispatch), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
