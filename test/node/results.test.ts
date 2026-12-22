/** The results script (B2): a test page's counts against the pass mark from its test plan. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { formatResults, parseResultsArgs, type ResultCounts } from "../../scripts/results.ts";

const repoRoot = resolve(import.meta.dirname, "../..");

const COUNTS: ResultCounts = {
  views: 412,
  signups: 30,
  clicks: [
    { plan: "Solo", monthlyCents: 1900, clicks: 3 },
    { plan: "Crew", monthlyCents: 4950, clicks: 1 },
  ],
};

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** Runs the script as Zach would, from a saved counts file, and returns what it printed and its exit code. */
function run(args: string[]): { out: string; status: number | null } {
  const result = spawnSync(process.execPath, [resolve(repoRoot, "scripts/results.ts"), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return { out: `${result.stdout}${result.stderr}`, status: result.status };
}

function countsFile(counts: ResultCounts): string {
  dir = mkdtempSync(join(tmpdir(), "results-test-"));
  const path = join(dir, "counts.json");
  writeFileSync(path, JSON.stringify(counts), "utf8");
  return path;
}

describe("results script", () => {
  it("passes 30 sign-ups against a mark of 25, fails 4 clicks against 6, and prints the caveat", () => {
    const { out, status } = run(["--counts", countsFile(COUNTS), "--signups", "25", "--clicks", "6"]);
    expect(out).toMatch(/^PASS {2}Waitlist sign-ups: 30, mark 25 or more$/m);
    expect(out).toMatch(/^FAIL {2}Price clicks: 4, mark 6 or more$/m);
    expect(out).toMatch(/^Sample-size caveat: /m);
    expect(out).not.toMatch(/validated/i);
    // Exit 0 either way: a fail is a result, not an error.
    expect(status).toBe(0);
  });

  it("prints every count: views, sign-ups and clicks by plan", () => {
    const lines = formatResults(COUNTS, { signups: 25, clicks: 6 }, "counts.json").join("\n");
    expect(lines).toContain("Page views (home page, not unique visitors): 412");
    expect(lines).toContain("Waitlist sign-ups: 30");
    expect(lines).toContain("Price clicks (once per plan, visitor and day): 4");
    expect(lines).toContain("  Solo ($19 a month): 3");
    expect(lines).toContain("  Crew ($49.50 a month): 1");
  });

  it("never says the word, whatever is in the data", () => {
    const counts = { ...COUNTS, clicks: [{ plan: "Validated plan", monthlyCents: 1900, clicks: 9 }] };
    const lines = formatResults(counts, { clicks: 6, views: 1000, signups: 1 }, "VALIDATED.json").join("\n");
    expect(lines).not.toMatch(/validated/i);
    expect(lines).toMatch(/^Sample-size caveat: /m);
  });

  it("marks a count equal to the mark as a pass", () => {
    const lines = formatResults({ ...COUNTS, signups: 25 }, { signups: 25 }, "x");
    expect(lines).toContain("PASS  Waitlist sign-ups: 25, mark 25 or more");
  });

  it("reads where the counts come from, the marks and the dates", () => {
    expect(parseResultsArgs(["--local", "--signups", "25", "--clicks", "6", "--views", "300"])).toEqual({
      source: { kind: "local" },
      marks: { signups: 25, clicks: 6, views: 300 },
      since: undefined,
      until: undefined,
    });
    expect(
      parseResultsArgs(["--env", "preview", "--clicks", "6", "--since", "2027-01-05", "--until", "2027-01-19"]),
    ).toEqual({
      source: { kind: "remote", env: "preview" },
      marks: { clicks: 6 },
      since: "2027-01-05",
      until: "2027-01-19",
    });
  });

  it("reads one link's source, and then says which link and leaves price clicks out", () => {
    const args = parseResultsArgs(["--env", "preview", "--signups", "2", "--utm-source", "direct-note"]);
    expect(args.utmSource).toBe("direct-note");
    const out = formatResults({ views: 40, signups: 1, clicks: [] }, args.marks, "preview", args).join("\n");
    expect(out).toContain("only visits and sign-ups from ?utm_source=direct-note");
    expect(out).toContain("FAIL  Waitlist sign-ups: 1, mark 2 or more");
    expect(out).not.toMatch(/price click/i);
  });

  it.each([
    [["--local", "--signups", "2", "--utm-source", "direct_note"], "--utm-source must be one of"],
    [["--local", "--signups", "2", "--utm-source"], "--utm-source must be one of"],
    [["--local", "--clicks", "6", "--utm-source", "direct-note"], "--clicks"],
    [["--counts", "x.json", "--signups", "2", "--utm-source", "direct-note"], "--counts"],
    [["--signups", "25"], "one of --local, --env"],
    [["--local"], "at least one mark"],
    [["--local", "--signups", "many"], "--signups"],
    [["--env", "staging", "--signups", "5"], "--env"],
    [["--local", "--signups", "5", "--since", "Jan 5"], "--since"],
  ])("refuses %j", (args, message) => {
    expect(() => parseResultsArgs(args)).toThrow(message);
  });
});
