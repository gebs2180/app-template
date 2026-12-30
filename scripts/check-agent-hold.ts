/**
 * The agent hold: fails a pull request opened by an agent run until somebody has read it and marked it. An agent's
 * pull request is one whose branch starts with `claude/agent-`; every other branch passes at once, with no API call.
 * Run through scripts/check-agent-hold-run.ts by a `pull_request_target` workflow, so always from main's copy, never
 * the pull request's. It reads the pull request through the GitHub API and runs none of its code.
 *
 * The mark is the label `agent-pr-read`. Each run works out from GitHub's own records whether it counts:
 * - the label is on the pull request, and the repository's owner added it;
 * - it was added at least a minute after the last push to the branch and after the pull request was opened. A label
 *   that arrives with the pull request, or right behind a push, can't mean that somebody read those commits;
 * - since then the pull request wasn't reopened or pointed at another base.
 * A label that is there but doesn't count is removed, so a label that shows is one that counts.
 *
 * It reads the records, and not only the event that started it, so that adding another label or editing the
 * description after the mark doesn't undo it (`owner-approved`, for one, may come after it).
 *
 * Fails closed: an API error, an answer it can't read or a pull request that has moved on fails the check.
 *
 * The same file in gebs2180/autonomy, app-template and the apps: change it in all of them. What it does and doesn't
 * stop is in autonomy's docs/guards.md, "Agent hold".
 */
export const AGENT_BRANCH_PREFIX = "claude/agent-";
export const LABEL = "agent-pr-read";
/** The least time between the last push (or the opening) and the mark. */
export const MIN_SECONDS_TO_READ = 60;
/** GitHub lists 100 events to a page. A pull request with more pages than this fails the check. */
export const PAGE_SIZE = 100;
export const MAX_EVENT_PAGES = 20;

/** The parts of the pull_request_target event this check reads. */
export interface HoldEvent {
  number: number;
  pull_request: { head: { sha: string; ref: string } };
  repository: { full_name: string; owner: { login: string } };
}

/** The pull request as the API reports it now, which can be newer than the event. */
export interface HoldPull {
  headSha: string;
  labels: string[];
  createdAt: string;
}

/** One entry of GET /repos/{owner}/{repo}/issues/{number}/events, oldest first. */
export interface IssueEvent {
  event: string;
  created_at: string;
  actor?: { login?: string } | null;
  label?: { name?: string };
}

/** One entry of GET /repos/{owner}/{repo}/activity: a change to a branch. */
export interface BranchActivity {
  ref: string;
  after: string;
  timestamp: string;
}

export interface HoldApi {
  pull(): Promise<HoldPull>;
  /** Page `page` (from 1) of the pull request's events, PAGE_SIZE to a page. */
  eventsPage(page: number): Promise<IssueEvent[]>;
  /** The newest change to a branch of this repository, or undefined when there is none. */
  lastPush(branch: string): Promise<BranchActivity | undefined>;
  removeLabel(label: string): Promise<void>;
}

export interface HoldDecision {
  pass: boolean;
  lines: string[];
}

/** Case is ignored: a branch that differs from the prefix only by case is still meant as an agent's. */
export const isAgentBranch = (branch: string) => branch.toLowerCase().startsWith(AGENT_BRANCH_PREFIX);

/** An error's message on one line: a line break followed by `::` would start a workflow command in the log. */
export const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : "error").replace(/\s*[\r\n]+\s*/g, " ");

const failed = (what: string, error: unknown): HoldDecision => ({
  pass: false,
  lines: [`agent-hold: could not ${what}, so the check fails: ${errorText(error)}`],
});

const NOT_AGENT: HoldDecision = {
  pass: true,
  lines: [`agent-hold: not an agent's pull request (its branch doesn't start with ${AGENT_BRANCH_PREFIX}).`],
};

/** A time from the API in milliseconds. Throws on anything else: a comparison with NaN would quietly be false. */
function time(value: unknown, what: string): number {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isNaN(at)) throw new Error(`${what} has no time`);
  return at;
}

/** Every event of the pull request, oldest first, or an error: never a partial list. */
export async function readEvents(api: HoldApi): Promise<IssueEvent[]> {
  const events: IssueEvent[] = [];
  for (let page = 1; page <= MAX_EVENT_PAGES; page++) {
    const entries: unknown = await api.eventsPage(page);
    if (!Array.isArray(entries)) throw new Error(`page ${String(page)} of the events is not a list`);
    events.push(...(entries as IssueEvent[]));
    if (entries.length < PAGE_SIZE) return events;
  }
  throw new Error(`the pull request has more than ${String(MAX_EVENT_PAGES * PAGE_SIZE)} events`);
}

/** Events after which an earlier mark no longer says anything about what would merge. New commits: see lastPush. */
const RESETS = new Set(["reopened", "base_ref_changed", "automatic_base_change_succeeded"]);

/** When the owner added the label that is on the pull request now, in milliseconds; undefined when no mark stands. */
export function markedAt(events: IssueEvent[], owner: string): number | undefined {
  let mark: number | undefined;
  let previous = -Infinity;
  for (const entry of events) {
    const at = time(entry.created_at, "an event");
    if (at < previous) throw new Error("the events are not in order");
    previous = at;
    if (RESETS.has(entry.event)) mark = undefined;
    if (entry.label?.name !== LABEL) continue;
    if (entry.event === "unlabeled") mark = undefined;
    if (entry.event === "labeled") mark = entry.actor?.login === owner ? at : undefined;
  }
  return mark;
}

/** Why the label doesn't count for the commits on the pull request, or undefined when it does. Throws if unsure. */
async function problem(event: HoldEvent, pull: HoldPull, api: HoldApi): Promise<string | undefined> {
  if (!pull.labels.includes(LABEL)) return "the label is not on the pull request";
  const branch = event.pull_request.head.ref;
  const push = await api.lastPush(branch);
  if (push?.ref !== `refs/heads/${branch}` || push.after !== pull.headSha) {
    throw new Error("the last recorded push to the branch is not the pull request's head commit");
  }
  const newest = Math.max(time(push.timestamp, "the last push"), time(pull.createdAt, "the pull request"));
  const mark = markedAt(await readEvents(api), event.repository.owner.login);
  if (mark === undefined) {
    return "the repository's owner hasn't added the label since the pull request was last reopened or moved to another base";
  }
  if (mark - newest < MIN_SECONDS_TO_READ * 1000) {
    return `the label was added before the newest commits, or within ${String(MIN_SECONDS_TO_READ)} seconds of them`;
  }
  return undefined;
}

/** The whole check for one event. Never throws: whatever goes wrong is a failed check. */
export async function check(event: HoldEvent, api: HoldApi): Promise<HoldDecision> {
  let sha: string;
  try {
    const { head } = event.pull_request;
    if (
      !Number.isInteger(event.number) ||
      event.number < 1 ||
      typeof head.sha !== "string" ||
      typeof head.ref !== "string" ||
      head.ref === "" ||
      typeof event.repository.owner.login !== "string"
    ) {
      throw new Error("not a pull request event");
    }
    if (!isAgentBranch(head.ref)) return NOT_AGENT;
    sha = head.sha;
  } catch (error) {
    return failed("read the event", error);
  }

  // The result lands on the event's commit, so it must be about that commit.
  const movedOn: HoldDecision = {
    pass: false,
    lines: ["agent-hold: newer commits arrived, so this run fails. The run for the newer commit judges them."],
  };
  try {
    const pull = await api.pull();
    if (pull.headSha !== sha) return movedOn;

    const why = await problem(event, pull, api);
    if (why !== undefined) {
      const lines = [
        "agent-hold: an agent opened this pull request, and nobody has marked these commits as read.",
        `Not marked: ${why}.`,
        `After reading the whole change, the main session adds the label "${LABEL}". New commits need it again.`,
      ];
      if (pull.labels.includes(LABEL)) {
        try {
          await api.removeLabel(LABEL);
          lines.push(`Removed the label "${LABEL}", which didn't count.`);
        } catch (error) {
          lines.push(`Could not remove the label "${LABEL}" (${errorText(error)}): remove it by hand.`);
        }
      }
      return { pass: false, lines };
    }

    // A push, or the label's removal, that landed while the records were being read.
    const after = await api.pull();
    if (after.headSha !== sha) return movedOn;
    if (!after.labels.includes(LABEL)) throw new Error("the label was removed during the check");
    return {
      pass: true,
      lines: [`agent-hold: the label "${LABEL}" was added to these commits after they were pushed.`],
    };
  } catch (error) {
    return failed("confirm the label", error);
  }
}

/**
 * For a run with no pull request event: one that a workflow started on a branch it had just pushed (agent-run.yml in
 * autonomy). No label can be read there, so it passes only a branch that isn't an agent's.
 */
export function checkBranch(branch: string | undefined): HoldDecision {
  if (branch === undefined || branch === "") return failed("read the branch", new Error("no branch name"));
  if (!isAgentBranch(branch)) return NOT_AGENT;
  return failed("confirm the label", new Error("this run has no pull request to read it from"));
}

/** The API calls, for one pull request. `token` reads the repository and may remove a label; nothing else. */
export function githubApi(apiUrl: string, repository: string, number: number, token: string): HoldApi {
  const repo = `${apiUrl}/repos/${repository}`;
  async function call(url: string, method = "GET"): Promise<Response> {
    const response = await fetch(url, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    // A label that is already gone is what removeLabel wants.
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      throw new Error(`${method} ${new URL(url).pathname}: HTTP ${String(response.status)}`);
    }
    return response;
  }
  return {
    async pull() {
      const body = (await (await call(`${repo}/pulls/${String(number)}`)).json()) as {
        head?: { sha?: unknown };
        labels?: unknown;
        created_at?: unknown;
      };
      const sha = body.head?.sha;
      const { labels, created_at: createdAt } = body;
      if (typeof sha !== "string" || !Array.isArray(labels) || typeof createdAt !== "string") {
        throw new Error("the pull request has no head commit, labels or time");
      }
      return { headSha: sha, labels: labels.map((label: { name?: unknown }) => String(label.name)), createdAt };
    },
    async eventsPage(page) {
      const query = `per_page=${String(PAGE_SIZE)}&page=${String(page)}`;
      return (await (await call(`${repo}/issues/${String(number)}/events?${query}`)).json()) as IssueEvent[];
    },
    async lastPush(branch) {
      const ref = encodeURIComponent(`refs/heads/${branch}`);
      const body: unknown = await (await call(`${repo}/activity?ref=${ref}&direction=desc&per_page=1`)).json();
      if (!Array.isArray(body)) throw new Error("the branch's activity is not a list");
      return body[0] as BranchActivity | undefined;
    },
    async removeLabel(label) {
      await call(`${repo}/issues/${String(number)}/labels/${encodeURIComponent(label)}`, "DELETE");
    },
  };
}
