/**
 * The owner-only paths gate: fails a pull request that touches a file only the owner may change, until the owner has
 * marked it. Run by .github/workflows/owner-paths.yml through scripts/check-owner-paths-run.ts, always from main's
 * copy, never the pull request's. It reads the pull request through the GitHub API and runs none of its code.
 *
 * Owner-only (.github/owner-paths.json):
 * - a file matching `paths`, changed in any way (a rename counts under both names);
 * - a file matching `removedOrRenamed` that the pull request deletes or renames;
 * - a migration that scripts/check-migrations.ts would flag, whether or not it carries a `-- migration-guard:` line:
 *   the session that wrote the migration wrote that line too.
 *
 * The mark is the label named in the list file. It counts only in the run GitHub starts when the repository's owner
 * adds it, and only for the commits on the pull request at that moment. Every other run judges the pull request as
 * unmarked, and a run started by new commits or a new base also removes the label. So one more commit, or any other
 * change to the pull request, needs the mark again (remove the label and add it back).
 *
 * Fails closed: an API error, a file list shorter than the pull request says, or a list file it can't read fails
 * the check. See AGENTS.md, "Owner-only files".
 */
import { MIGRATIONS_DIR, findRisks } from "./check-migrations.ts";

export const CONFIG_PATH = ".github/owner-paths.json";
/** GitHub lists at most this many files of a pull request, 100 to a page. */
export const PAGE_SIZE = 100;
export const MAX_LISTED_FILES = 3000;

export interface OwnerPathsConfig {
  /** The label that is the owner's mark. */
  label: string;
  /** Owner-only whenever a pull request changes them. */
  paths: string[];
  /** Owner-only when a pull request deletes or renames them; adding and editing is open. */
  removedOrRenamed: string[];
}

/** One entry of GET /repos/{owner}/{repo}/pulls/{number}/files. */
export interface ChangedFile {
  filename: string;
  status: string;
  previous_filename?: string;
}

/** The parts of the pull_request_target event this check reads. */
export interface PullRequestEvent {
  action: string;
  number: number;
  label?: { name: string };
  changes?: { base?: unknown; title?: unknown; body?: unknown };
  pull_request: { head: { sha: string } };
  repository: { full_name: string; owner: { login: string } };
  sender: { login: string };
}

/** The pull request as the API reports it now, which can be newer than the event. */
export interface PullState {
  headSha: string;
  labels: string[];
  changedFiles: number;
}

export interface GitHubApi {
  pull(): Promise<PullState>;
  /** Page `page` (from 1) of the changed files, PAGE_SIZE to a page. */
  filesPage(page: number): Promise<ChangedFile[]>;
  /** A file's text at the pull request's head commit. Read as data; never run. */
  content(path: string, sha: string): Promise<string>;
  removeLabel(label: string): Promise<void>;
}

export interface Hit {
  path: string;
  reason: string;
}

export interface Mark {
  marked: boolean;
  /** True when the label is on the pull request but stale, and should be removed. */
  clear: boolean;
  why: string;
}

export interface Decision {
  pass: boolean;
  lines: string[];
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);
}

/** Reads the list file. Throws when a part is missing or empty: a bad edit must fail the check, not empty it. */
export function parseConfig(text: string): OwnerPathsConfig {
  const raw = JSON.parse(text) as Partial<Record<keyof OwnerPathsConfig, unknown>>;
  const { label, paths, removedOrRenamed } = raw;
  if (typeof label !== "string" || label.trim() === "") throw new Error(`${CONFIG_PATH}: "label" is missing`);
  if (!isStringList(paths) || paths.length === 0) throw new Error(`${CONFIG_PATH}: "paths" is missing or empty`);
  if (!isStringList(removedOrRenamed)) throw new Error(`${CONFIG_PATH}: "removedOrRenamed" is missing`);
  return { label, paths, removedOrRenamed };
}

/**
 * True when `path` matches `pattern`. `*` is any run of characters inside one folder, `**` any run across folders;
 * everything else is literal and the whole path must match. Case is ignored: GitHub tells `Review.md` from
 * `REVIEW.md`, but a Windows checkout holds one file for both, so a twin in another case is the same file there.
 */
export function matches(pattern: string, path: string): boolean {
  const source = pattern
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((literal) => literal.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*"),
    )
    .join(".*");
  return new RegExp(`^${source}$`, "is").test(path);
}

const matchesAny = (patterns: string[], path: string) => patterns.some((pattern) => matches(pattern, path));

/** The changed files that are owner-only by their path alone (migrations are read separately). */
export function ownerOnlyFiles(config: OwnerPathsConfig, files: ChangedFile[]): Hit[] {
  const hits: Hit[] = [];
  for (const file of files) {
    const names = file.previous_filename === undefined ? [file.filename] : [file.filename, file.previous_filename];
    const listed = names.find((name) => matchesAny(config.paths, name));
    if (listed !== undefined) {
      hits.push({ path: listed, reason: "on the owner-only list" });
      continue;
    }
    // What is deleted or renamed away is the old name: for a rename that is previous_filename.
    const gone =
      file.status === "removed" ? file.filename : file.status === "renamed" ? file.previous_filename : undefined;
    if (gone !== undefined && matchesAny(config.removedOrRenamed, gone)) {
      hits.push({ path: gone, reason: "deleted or renamed (adding and editing is open)" });
    }
  }
  return hits;
}

/** The migrations a pull request adds or changes: their text decides whether they are owner-only. */
export function migrationsToRead(files: ChangedFile[]): string[] {
  return files
    .filter((file) => file.status !== "removed" && matches(`${MIGRATIONS_DIR}/*.sql`, file.filename))
    .map((file) => file.filename);
}

/** Whether the owner's mark counts for this run, and whether a stale label should be removed. */
export function markState(
  event: PullRequestEvent,
  current: Pick<PullState, "headSha" | "labels">,
  label: string,
): Mark {
  const present = current.labels.includes(label);
  const action = event.action;
  if (
    action === "opened" ||
    action === "reopened" ||
    action === "synchronize" ||
    (action === "edited" && event.changes?.base !== undefined)
  ) {
    return { marked: false, clear: present, why: "the commits or the base changed, so an earlier mark is stale" };
  }
  if (action !== "labeled" || event.label?.name !== label) {
    return { marked: false, clear: false, why: `only the run started by adding the label "${label}" counts` };
  }
  if (event.sender.login !== event.repository.owner.login) {
    return { marked: false, clear: false, why: "the label was not added by the repository's owner" };
  }
  if (!present) return { marked: false, clear: false, why: "the label is no longer on the pull request" };
  if (current.headSha !== event.pull_request.head.sha) {
    return { marked: false, clear: false, why: "new commits arrived after the label was added" };
  }
  return { marked: true, clear: false, why: `marked: the owner added "${label}" to these commits` };
}

function isChangedFile(value: unknown): value is ChangedFile {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.filename === "string" &&
    typeof entry.status === "string" &&
    (entry.previous_filename === undefined || typeof entry.previous_filename === "string")
  );
}

/** Every changed file, or an error: never a partial list. `expected` is the pull request's own count. */
export async function readChangedFiles(api: GitHubApi, expected: number): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  for (let page = 1; files.length < MAX_LISTED_FILES; page++) {
    const entries: unknown = await api.filesPage(page);
    if (!Array.isArray(entries) || !entries.every(isChangedFile)) {
      throw new Error(`page ${String(page)} of the changed files is not a list of files`);
    }
    files.push(...entries);
    if (entries.length < PAGE_SIZE) break;
  }
  if (files.length >= MAX_LISTED_FILES) {
    throw new Error(`the pull request changes ${String(MAX_LISTED_FILES)} files or more, and GitHub lists no further`);
  }
  if (files.length !== expected) {
    throw new Error(`read ${String(files.length)} of ${String(expected)} changed files`);
  }
  return files;
}

/** File names come from the pull request: printed as JSON strings, so none can start a line with a workflow command. */
const shown = (path: string) => JSON.stringify(path);

export function decide(config: OwnerPathsConfig, hits: Hit[], mark: Mark): Decision {
  if (hits.length === 0) return { pass: true, lines: ["owner-paths: no owner-only file is touched."] };
  const list = hits.map((hit) => `  ${shown(hit.path)}: ${hit.reason}`);
  if (mark.marked) {
    return { pass: true, lines: [`owner-paths: ${mark.why}. Owner-only files in this pull request:`, ...list] };
  }
  return {
    pass: false,
    lines: [
      "owner-paths: this pull request touches files only the owner may change:",
      ...list,
      `Not marked: ${mark.why}.`,
      `Zach must mark this pull request: after reading these changes, he adds the label "${config.label}".`,
      "The mark covers the commits it was given to. If the label is already there, he removes it and adds it again.",
    ],
  };
}

/** An error's message on one line: a line break followed by `::` would start a workflow command in the log. */
export const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : "error").replace(/\s*[\r\n]+\s*/g, " ");

const failed = (what: string, error: unknown): Decision => ({
  pass: false,
  lines: [`owner-paths: could not ${what}, so the check fails: ${errorText(error)}`],
});

/** A run judges the commit in its event. Once the pull request is at another commit, that commit's own run judges it. */
const movedOn = (event: PullRequestEvent, now: string): Decision => ({
  pass: false,
  lines: [
    `owner-paths: the pull request has moved on from ${event.pull_request.head.sha.slice(0, 7)} to ` +
      `${now.slice(0, 7)}, so this run fails. The run for the newer commit judges it.`,
  ],
});

/** The whole check for one event. Never throws: whatever goes wrong is a failed check. */
export async function check(config: OwnerPathsConfig, event: PullRequestEvent, api: GitHubApi): Promise<Decision> {
  try {
    if (
      typeof event.action !== "string" ||
      !Number.isInteger(event.number) ||
      event.number < 1 ||
      typeof event.pull_request.head.sha !== "string" ||
      typeof event.repository.owner.login !== "string" ||
      typeof event.sender.login !== "string"
    ) {
      throw new Error("not a pull request event");
    }
  } catch (error) {
    return failed("read the event", error);
  }

  let pull: PullState;
  let files: ChangedFile[];
  try {
    pull = await api.pull();
    files = await readChangedFiles(api, pull.changedFiles);
  } catch (error) {
    return failed("read the pull request's changed files", error);
  }
  // The result lands on the event's commit, so it must be about that commit's files.
  if (pull.headSha !== event.pull_request.head.sha) return movedOn(event, pull.headSha);

  const mark = markState(event, pull, config.label);
  const notes: string[] = [];
  if (mark.clear) {
    try {
      await api.removeLabel(config.label);
      notes.push(`Removed the label "${config.label}": ${mark.why}.`);
    } catch (error) {
      notes.push(
        `Could not remove the stale label "${config.label}" (${errorText(error)}). It no longer counts: ` +
          "remove the label by hand, then add it again to mark these commits.",
      );
    }
  }

  const hits = ownerOnlyFiles(config, files);
  const listed = new Set(hits.map((hit) => hit.path));
  try {
    for (const path of migrationsToRead(files)) {
      if (listed.has(path)) continue;
      const risks = findRisks(path, await api.content(path, pull.headSha));
      if (risks.length > 0) {
        const rules = [...new Set(risks.map((risk) => risk.rule))].join(", ");
        hits.push({
          path,
          reason: `a migration that can lose data (${rules}); a migration-guard line doesn't cover it`,
        });
      }
    }
  } catch (error) {
    return failed("read a migration in the pull request", error);
  }

  // A push that landed while the files were being read: what was read may be the newer commit's.
  let after: PullState;
  try {
    after = await api.pull();
  } catch (error) {
    return failed("read the pull request again", error);
  }
  if (after.headSha !== pull.headSha) return movedOn(event, after.headSha);

  const decision = decide(config, hits, mark);
  return { pass: decision.pass, lines: [...decision.lines, ...notes] };
}

/** The API calls, for one pull request. `token` reads the pull request and may remove a label; nothing else. */
export function githubApi(apiUrl: string, repository: string, number: number, token: string): GitHubApi {
  const repo = `${apiUrl}/repos/${repository}`;
  async function call(url: string, accept: string, method = "GET"): Promise<Response> {
    const response = await fetch(url, {
      method,
      headers: { accept, authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    // A label that is already gone is what removeLabel wants.
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      throw new Error(`${method} ${new URL(url).pathname}: HTTP ${String(response.status)}`);
    }
    return response;
  }
  const json = "application/vnd.github+json";
  return {
    async pull() {
      const body = (await (await call(`${repo}/pulls/${String(number)}`, json)).json()) as {
        head?: { sha?: unknown };
        labels?: unknown;
        changed_files?: unknown;
      };
      const sha = body.head?.sha;
      const labels = body.labels;
      const count = body.changed_files;
      if (typeof sha !== "string" || !Array.isArray(labels) || typeof count !== "number") {
        throw new Error("the pull request has no head commit, labels or file count");
      }
      return {
        headSha: sha,
        labels: labels.map((label: unknown) => String((label as { name?: unknown }).name)),
        changedFiles: count,
      };
    },
    async filesPage(page) {
      const url = `${repo}/pulls/${String(number)}/files?per_page=${String(PAGE_SIZE)}&page=${String(page)}`;
      return (await (await call(url, json)).json()) as ChangedFile[];
    },
    async content(path, sha) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const url = `${repo}/contents/${encoded}?ref=${encodeURIComponent(sha)}`;
      return (await call(url, "application/vnd.github.raw+json")).text();
    },
    async removeLabel(label) {
      await call(`${repo}/issues/${String(number)}/labels/${encodeURIComponent(label)}`, json, "DELETE");
    },
  };
}
