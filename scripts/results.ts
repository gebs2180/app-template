/**
 * A test page's results against the pass mark in its test plan: page views, waitlist sign-ups and price clicks by
 * plan, a pass or fail per mark, and a sample-size caveat. Reads only. Never calls a result "validated": the output
 * is checked for the word before it is printed.
 *
 *   npm run results -- --local --signups 25 --clicks 6
 *   npm run results -- --env preview --signups 25 --clicks 6 --since 2027-01-05 --until 2027-01-19
 *   npm run results -- --env preview --signups 2 --utm-source direct-note
 *   npm run results -- --counts saved.json --signups 25
 *
 * Where the counts come from (one of):
 *   --local            this clone's local D1 (`npm run dev`)
 *   --env <name>       a deployed database, preview or production: Zach runs this (it reads a server, with
 *                      `wrangler d1 execute --remote`, SELECTs only)
 *   --counts <file>    a saved JSON file: {"views": 412, "signups": 30, "clicks": [{"plan", "monthlyCents", "clicks"}]}
 * Marks (at least one), each "this many or more", copied from the test plan:
 *   --signups <n>  --clicks <n> (all plans together)  --views <n>
 * Dates (optional, UTC days, both inclusive): --since <YYYY-MM-DD>  --until <YYYY-MM-DD>
 * One link's visitors (optional): --utm-source <source>, for a mark that counts one channel only. It applies to views
 *   and sign-ups; price clicks are stored without a source, so it can't go with --clicks (or with --counts).
 *
 * Exits 0 whether the marks pass or fail (a fail is a result), 2 on bad arguments, 1 when the counts can't be read.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { formatMonthly } from "../app/lib/price-click.ts";
import { TRAFFIC_SOURCES, type TrafficSource } from "../app/lib/traffic.ts";

import { isMain } from "./lib/is-main.ts";
import { checkDay, countsFromRows, resultQueries, type ResultCounts } from "./lib/results-sql.ts";

export type { ResultCounts };

export interface Marks {
  signups?: number;
  clicks?: number;
  views?: number;
}

export interface ResultsArgs {
  source: { kind: "local" } | { kind: "remote"; env: "preview" | "production" } | { kind: "file"; path: string };
  marks: Marks;
  since: string | undefined;
  until: string | undefined;
  utmSource?: TrafficSource;
}

const USAGE =
  "Usage: npm run results -- (--local | --env preview|production | --counts <file>) [--signups <n>] [--clicks <n>] " +
  "[--views <n>] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--utm-source <source>]";

function whole(value: string | undefined, name: string): number {
  if (value === undefined || !/^\d{1,9}$/.test(value)) throw new Error(`${name} needs a whole number, like ${name} 25`);
  return Number(value);
}

/** Only a source the app stores by name: a mistyped one would count nothing and read as a fail. */
function knownSource(value: string | undefined): TrafficSource {
  const known = TRAFFIC_SOURCES.find((source) => source === value);
  if (!known) throw new Error(`--utm-source must be one of ${TRAFFIC_SOURCES.join(", ")}`);
  return known;
}

export function parseResultsArgs(argv: string[]): ResultsArgs {
  let source: ResultsArgs["source"] | undefined;
  const marks: Marks = {};
  let since: string | undefined;
  let until: string | undefined;
  let utmSource: TrafficSource | undefined;
  const setSource = (next: ResultsArgs["source"]) => {
    if (source) throw new Error("Give only one of --local, --env and --counts");
    source = next;
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const value = () => argv[++index];
    switch (flag) {
      case "--local":
        setSource({ kind: "local" });
        break;
      case "--env": {
        const env = value();
        if (env !== "preview" && env !== "production") throw new Error("--env must be preview or production");
        setSource({ kind: "remote", env });
        break;
      }
      case "--counts": {
        const path = value();
        if (!path) throw new Error("--counts needs a file");
        setSource({ kind: "file", path });
        break;
      }
      case "--signups":
        marks.signups = whole(value(), "--signups");
        break;
      case "--clicks":
        marks.clicks = whole(value(), "--clicks");
        break;
      case "--views":
        marks.views = whole(value(), "--views");
        break;
      case "--since":
        since = checkDay(value() ?? "", "--since");
        break;
      case "--until":
        until = checkDay(value() ?? "", "--until");
        break;
      case "--utm-source":
        utmSource = knownSource(value());
        break;
      default:
        throw new Error(`Unknown argument ${flag ?? ""}`);
    }
  }
  if (!source) throw new Error("Say where the counts come from: one of --local, --env <name> or --counts <file>");
  if (Object.keys(marks).length === 0) {
    throw new Error("Give at least one mark from the test plan: --signups, --clicks or --views");
  }
  if (since && until && since > until) throw new Error("--since must not be after --until");
  if (utmSource && marks.clicks !== undefined) {
    throw new Error("--utm-source can't go with --clicks: price clicks are stored without a source");
  }
  if (utmSource && source.kind === "file") {
    throw new Error("--utm-source can't go with --counts: a saved file has totals only");
  }
  return { source, marks, since, until, ...(utmSource ? { utmSource } : {}) };
}

/** Wilson score interval at 95%, as percentages with one decimal. */
function interval(successes: number, trials: number): string {
  const z = 1.96;
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const centre = (p + (z * z) / (2 * trials)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  const percent = (value: number) => `${(Math.min(Math.max(value, 0), 1) * 100).toFixed(1)}%`;
  return `${percent(centre - half)} to ${percent(centre + half)}`;
}

function rateOfViews(count: number, views: number): string {
  if (views === 0) return "";
  return ` (${((count / views) * 100).toFixed(1)}% of views; 95% range ${interval(Math.min(count, views), views)})`;
}

/** The word this script never prints, in any case or form ("validated", "validation"...). */
const NEVER = /validat\w*/gi;

/** The report, line by line. Pure: the tests call it directly. */
export function formatResults(
  counts: ResultCounts,
  marks: Marks,
  label: string,
  range: Partial<Pick<ResultsArgs, "since" | "until" | "utmSource">> = {},
): string[] {
  const clicks = counts.clicks.reduce((total, row) => total + row.clicks, 0);
  const period =
    range.since || range.until ? `${range.since ?? "the start"} to ${range.until ?? "today"} (UTC days)` : "all days";
  const lines = [
    `Results from ${label}, ${period}`,
    range.utmSource
      ? `Counting only visits and sign-ups from ?utm_source=${range.utmSource}`
      : "Counting every source together (--utm-source counts one)",
    "",
    "Counts",
    `Page views (home page, not unique visitors): ${counts.views}`,
    `Waitlist sign-ups: ${counts.signups}${rateOfViews(counts.signups, counts.views)}`,
    // Stored without a source, so a report on one source leaves them out.
    ...(range.utmSource
      ? []
      : [
          `Price clicks (once per plan, visitor and day): ${clicks}${rateOfViews(clicks, counts.views)}`,
          ...counts.clicks.map((row) => `  ${row.plan} (${formatMonthly(row.monthlyCents)} a month): ${row.clicks}`),
        ]),
    "",
    "Against the pass mark",
  ];
  const mark = (name: string, count: number, at: number | undefined) => {
    if (at !== undefined) lines.push(`${count >= at ? "PASS" : "FAIL"}  ${name}: ${count}, mark ${at} or more`);
  };
  mark("Page views", counts.views, marks.views);
  mark("Waitlist sign-ups", counts.signups, marks.signups);
  mark("Price clicks", clicks, marks.clicks);
  lines.push(
    "",
    `Sample-size caveat: these are small counts from one page over one period (${counts.views} views, ` +
      `${counts.signups} sign-ups${range.utmSource ? "" : `, ${clicks} price clicks`}). A pass means the marks in the test plan were met, not ` +
      "that people will pay; a pass or fail by a few could be chance, so read the ranges above and the replies " +
      "before deciding anything.",
  );
  return lines.map((line) => line.replace(NEVER, "[word withheld]"));
}

const WRANGLER = resolve(import.meta.dirname, "../node_modules/wrangler/bin/wrangler.js");

/** Runs one SELECT through Wrangler and returns its rows. */
function query(source: Exclude<ResultsArgs["source"], { kind: "file" }>, sql: string): Record<string, unknown>[] {
  const where = source.kind === "local" ? ["--local"] : ["--remote", "--env", source.env];
  const result = spawnSync(
    process.execPath,
    [WRANGLER, "d1", "execute", "DB", ...where, "--config", "wrangler.jsonc", "--json", "--command", sql],
    {
      cwd: resolve(import.meta.dirname, ".."),
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    },
  );
  if (result.status !== 0) throw new Error(`wrangler d1 execute failed:\n${result.stderr || result.stdout}`);
  const output = result.stdout.slice(result.stdout.indexOf("["));
  const parsed = JSON.parse(output) as { results?: Record<string, unknown>[] }[];
  return parsed[0]?.results ?? [];
}

export function readCounts(args: ResultsArgs): ResultCounts {
  if (args.source.kind === "file") {
    const raw = JSON.parse(readFileSync(args.source.path, "utf8")) as Partial<ResultCounts>;
    return countsFromRows({
      views: [{ total: raw.views ?? 0 }],
      signups: [{ total: raw.signups ?? 0 }],
      clicks: raw.clicks ?? [],
    });
  }
  const queries = resultQueries(args);
  return countsFromRows({
    views: query(args.source, queries.views),
    signups: query(args.source, queries.signups),
    clicks: args.utmSource ? [] : query(args.source, queries.clicks),
  });
}

function main(): void {
  let args: ResultsArgs;
  try {
    args = parseResultsArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`results: ${(error as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  let counts: ResultCounts;
  try {
    counts = readCounts(args);
  } catch (error) {
    console.error(`results: couldn't read the counts: ${(error as Error).message}`);
    process.exit(1);
  }
  const label =
    args.source.kind === "file"
      ? args.source.path
      : args.source.kind === "local"
        ? "the local database"
        : `${args.source.env}`;
  console.log(formatResults(counts, args.marks, label, args).join("\n"));
}

if (isMain(import.meta.url)) main();
