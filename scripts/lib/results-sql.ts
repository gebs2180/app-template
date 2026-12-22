/**
 * The results script's reads (scripts/results.ts): page views, waitlist sign-ups and price clicks by plan, between two
 * UTC days. Kept apart so test/workers/results-sql.test.ts runs the same SQL against a real local D1.
 */

export interface ResultCounts {
  views: number;
  signups: number;
  clicks: { plan: string; monthlyCents: number; clicks: number }[];
}

const SOURCE = /^[a-z]+(-[a-z]+)*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A "YYYY-MM-DD" that is a real date, or undefined. Throws on anything else, so nothing else reaches the SQL. */
export function checkDay(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (
    !DAY.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${name} must be a UTC day, like 2027-01-05`);
  }
  return value;
}

/**
 * Three SELECTs, inclusive of both days, for every source or for one. The days and the source are checked first, so
 * they are safe to put in the text. Price clicks are stored without a source: that SELECT never filters by it.
 */
export function resultQueries(range: { since?: string; until?: string; utmSource?: string }): {
  views: string;
  signups: string;
  clicks: string;
} {
  const since = checkDay(range.since, "since");
  const until = checkDay(range.until, "until");
  const source = range.utmSource;
  if (source !== undefined && !SOURCE.test(source)) throw new Error("--utm-source must be a source's name");
  const from = source ? [`utm_source = '${source}'`] : [];
  const days = (column: string) =>
    [since ? `${column} >= '${since}'` : "", until ? `${column} <= '${until}'` : ""].filter(Boolean);
  const where = (conditions: string[]) => (conditions.length ? ` where ${conditions.join(" and ")}` : "");
  const joined = [
    since ? `created_at >= ${Date.parse(`${since}T00:00:00Z`)}` : "",
    until ? `created_at < ${Date.parse(`${until}T00:00:00Z`) + 24 * 60 * 60 * 1000}` : "",
  ].filter(Boolean);
  return {
    views: `select coalesce(sum(views), 0) as total from page_view${where([...days("day"), ...from])}`,
    signups: `select count(*) as total from waitlist${where([...joined, ...from])}`,
    clicks:
      `select plan, monthly_cents as monthlyCents, sum(clicks) as clicks from price_click${where(days("day"))} ` +
      `group by plan, monthly_cents order by plan, monthly_cents`,
  };
}

/** Turns the three queries' rows into counts. */
export function countsFromRows(rows: {
  views: Record<string, unknown>[];
  signups: Record<string, unknown>[];
  clicks: Record<string, unknown>[];
}): ResultCounts {
  return {
    views: Number(rows.views[0]?.total ?? 0),
    signups: Number(rows.signups[0]?.total ?? 0),
    clicks: rows.clicks.map((row) => ({
      plan: String(row.plan),
      monthlyCents: Number(row.monthlyCents),
      clicks: Number(row.clicks),
    })),
  };
}
