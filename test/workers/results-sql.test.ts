/** The results script's SQL (scripts/lib/results-sql.ts), run against a real local D1 with the app's migrations. */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { pageView, priceClick, waitlist } from "~/db/schema";

import { countsFromRows, resultQueries } from "../../scripts/lib/results-sql";
import { createAppContext } from "./helpers";

async function runQueries(range: { since?: string; until?: string }) {
  const queries = resultQueries(range);
  const [views, signups, clicks] = await Promise.all(
    [queries.views, queries.signups, queries.clicks].map(async (sql) => (await env.DB.prepare(sql).all()).results),
  );
  return countsFromRows({ views: views ?? [], signups: signups ?? [], clicks: clicks ?? [] });
}

describe("results queries", () => {
  it("count views, sign-ups and clicks by plan, within the dates given", async () => {
    const { db } = createAppContext().app;
    await db.insert(pageView).values([
      { day: "2027-01-04", utmSource: "none", views: 100 },
      { day: "2027-01-05", utmSource: "none", views: 7 },
      { day: "2027-01-05", utmSource: "ads", views: 3 },
      { day: "2027-01-19", utmSource: "group", views: 5 },
    ]);
    await db.insert(waitlist).values([
      { email: "a@example.test", utmSource: "none", createdAt: new Date("2027-01-04T23:59:59Z") },
      { email: "b@example.test", utmSource: "none", createdAt: new Date("2027-01-05T00:00:00Z") },
      { email: "c@example.test", utmSource: "ads", createdAt: new Date("2027-01-19T23:59:59Z") },
      { email: "d@example.test", utmSource: "ads", createdAt: new Date("2027-01-20T00:00:00Z") },
    ]);
    await db.insert(priceClick).values([
      { day: "2027-01-04", plan: "Solo", monthlyCents: 1900, clicks: 50 },
      { day: "2027-01-05", plan: "Solo", monthlyCents: 1900, clicks: 2 },
      { day: "2027-01-06", plan: "Solo", monthlyCents: 1900, clicks: 1 },
      { day: "2027-01-06", plan: "Crew", monthlyCents: 4950, clicks: 1 },
    ]);

    expect(await runQueries({ since: "2027-01-05", until: "2027-01-19" })).toEqual({
      views: 15,
      signups: 2,
      clicks: [
        { plan: "Crew", monthlyCents: 4950, clicks: 1 },
        { plan: "Solo", monthlyCents: 1900, clicks: 3 },
      ],
    });
    expect(await runQueries({})).toEqual({
      views: 115,
      signups: 4,
      clicks: [
        { plan: "Crew", monthlyCents: 4950, clicks: 1 },
        { plan: "Solo", monthlyCents: 1900, clicks: 53 },
      ],
    });
  });

  it("are reads only", () => {
    for (const sql of Object.values(resultQueries({ since: "2027-01-05" }))) {
      expect(sql.trim().toLowerCase()).toMatch(/^select /);
      expect(sql).not.toMatch(/\b(insert|update|delete|drop|alter|create)\b/i);
    }
  });
});
