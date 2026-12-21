/**
 * The disclosed price click (landing-page stack, PRICE_CLICK_PLANS): "Choose plan" counted once per plan, visitor
 * and UTC day, a honeypot and rate limits in front of it, and a dialog that says nothing is for sale.
 */
import { env } from "cloudflare:workers";
import { renderToString } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";

import { formRateLimit, priceClick, priceClickVisitor } from "~/db/schema";
import { ConfigError, parseConfig } from "~/lib/config.server";
import { HONEYPOT_FIELD } from "~/lib/waitlist";
import { NotForSaleMessage } from "~/components/price-click";
import { formatMonthly, NOT_FOR_SALE_PHRASES, parsePriceClickPlans, type PriceClickPlan } from "~/lib/price-click";
import {
  PRICE_CLICKS_PER_NETWORK_PER_HOUR,
  priceClickTotals,
  recordPriceClick,
  deleteOldPriceClickKeys,
} from "~/lib/price-click.server";
import * as admin from "~/routes/admin";
import * as home from "~/routes/home";
import Home from "~/routes/home";
import * as priceClickRoute from "~/routes/price-click";

import { paymentLinksIn } from "../../scripts/lib/payment-links";
import { createAppContext, createSignedInUser, get, post, routeArgs, testEnv, thrownBy } from "./helpers";

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";
const PLANS = "Solo:19,Crew:49.50";
const on = () => testEnv({ PRICE_CLICK_PLANS: PLANS, CHECKOUT_ENABLED: "false" });

/** A visitor is a network address and a browser; each test uses its own addresses, since storage is per file. */
function click(plan: string, ip: string, extra: Record<string, string> = {}, userAgent = BROWSER): Request {
  const request = post("/price-click", { plan, ...extra });
  request.headers.set("cf-connecting-ip", ip);
  request.headers.set("user-agent", userAgent);
  return request;
}

function formFor(plan: string): FormData {
  const form = new FormData();
  form.set("plan", plan);
  return form;
}

async function choose(request: Request, appEnv = on()) {
  const { context } = createAppContext(appEnv);
  return priceClickRoute.action(routeArgs(request, context));
}

async function clicksFor(plan: string, day = new Date().toISOString().slice(0, 10)) {
  const rows = await priceClickTotals(createAppContext(on()).app.db);
  return rows.filter((row) => row.plan === plan && row.day === day).reduce((total, row) => total + row.clicks, 0);
}

async function totalClicks(plan: string) {
  const rows = await priceClickTotals(createAppContext(on()).app.db);
  return rows.filter((row) => row.plan === plan).reduce((total, row) => total + row.clicks, 0);
}

function problemsFor(values: Record<string, unknown>): string[] {
  try {
    parseConfig(values);
    return [];
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
}

describe("counting “Choose plan”", () => {
  it("counts the same visitor once for plan A on one UTC day, however often they click", async () => {
    await choose(click("solo", "198.51.100.1"));
    await choose(click("solo", "198.51.100.1"));
    expect(await clicksFor("Solo")).toBe(1);
  });

  it("counts the same visitor again on the next UTC day: 2 in total", async () => {
    const { app } = createAppContext(on());
    const today = new Date("2026-12-20T23:59:00Z");
    const tomorrow = new Date("2026-12-21T00:01:00Z");
    const visitor = () => click("crew", "198.51.100.2");
    await recordPriceClick(app, visitor(), formFor("crew"), today);
    await recordPriceClick(app, visitor(), formFor("crew"), today);
    await recordPriceClick(app, visitor(), formFor("crew"), tomorrow);
    expect(await clicksFor("Crew", "2026-12-20")).toBe(1);
    expect(await clicksFor("Crew", "2026-12-21")).toBe(1);
    expect(await totalClicks("Crew")).toBe(2);
  });

  it("counts plan A and plan B once each for one visitor on one day", async () => {
    const { app } = createAppContext(on());
    const day = new Date("2026-11-02T12:00:00Z");
    for (const plan of ["solo", "crew", "solo", "crew"]) {
      await recordPriceClick(app, click(plan, "198.51.100.3"), formFor(plan), day);
    }
    expect(await clicksFor("Solo", "2026-11-02")).toBe(1);
    expect(await clicksFor("Crew", "2026-11-02")).toBe(1);
  });

  it("counts two visitors on plan A on the same day as 2", async () => {
    const { app } = createAppContext(on());
    const day = new Date("2026-11-03T12:00:00Z");
    await recordPriceClick(app, click("solo", "198.51.100.4"), formFor("solo"), day);
    await recordPriceClick(app, click("solo", "198.51.100.5"), formFor("solo"), day);
    expect(await clicksFor("Solo", "2026-11-03")).toBe(2);
  });

  it("records nothing when the honeypot is filled in, and answers exactly as for a counted click", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const before = await clicksFor("Crew", day);
    const bot = await choose(click("crew", "198.51.100.6", { [HONEYPOT_FIELD]: "https://spam.example" }));
    expect(await clicksFor("Crew", day)).toBe(before);
    const person = await choose(click("crew", "198.51.100.7"));
    expect(await clicksFor("Crew", day)).toBe(before + 1);

    expect(bot).toBeInstanceOf(Response);
    expect(person).toBeInstanceOf(Response);
    const [botResponse, personResponse] = [bot, person];
    expect(botResponse.status).toBe(personResponse.status);
    expect(botResponse.status).toBe(200);
    expect(await botResponse.text()).toBe(await personResponse.text());
    expect([...botResponse.headers]).toEqual([...personResponse.headers]);
  });

  it("stores no network address, browser or email: only a keyed hash, kept until the day is over", async () => {
    await choose(click("solo", "203.0.113.77", { email: "someone@example.test" }));
    const { db } = createAppContext(on()).app;
    const stored = JSON.stringify([await db.select().from(priceClickVisitor), await db.select().from(priceClick)]);
    expect(stored).not.toContain("203.0.113");
    expect(stored).not.toContain("Mozilla");
    expect(stored).not.toContain("someone@example.test");

    await deleteOldPriceClickKeys(db, new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect(await db.select().from(priceClickVisitor)).toEqual([]);
    expect((await db.select().from(priceClick)).length).toBeGreaterThan(0);
  });

  it("doesn't count bots, signed-in visitors or other sites' forms", async () => {
    const day = new Date("2026-11-04T12:00:00Z");
    const { app } = createAppContext(on());
    const form = formFor("solo");
    await recordPriceClick(
      app,
      click("solo", "198.51.100.8", {}, "Googlebot/2.1 (+http://www.google.com/bot.html)"),
      form,
      day,
    );
    const signedIn = click("solo", "198.51.100.9");
    signedIn.headers.set("cookie", "__Secure-better-auth.session_token=x");
    await recordPriceClick(app, signedIn, form, day);
    expect(await clicksFor("Solo", "2026-11-04")).toBe(0);

    const elsewhere = click("solo", "198.51.100.10");
    elsewhere.headers.set("Origin", "https://other.example");
    expect(await thrownBy(() => choose(elsewhere))).toMatchObject({ init: { status: 403 } });
  });

  it("stops counting a flood from one network, and the answer doesn't change", async () => {
    const { app } = createAppContext(on());
    const day = new Date("2026-11-05T12:00:00Z");
    for (let index = 0; index < PRICE_CLICKS_PER_NETWORK_PER_HOUR + 5; index++) {
      await recordPriceClick(
        app,
        click("solo", "198.51.100.11", {}, `${BROWSER} visitor-${index}`),
        formFor("solo"),
        day,
      );
    }
    expect(await clicksFor("Solo", "2026-11-05")).toBe(PRICE_CLICKS_PER_NETWORK_PER_HOUR);
    const limited = await choose(click("solo", "198.51.100.11", {}, `${BROWSER} one-more`));
    expect(limited.status).toBe(200);
    await app.db.delete(formRateLimit);
  });

  it("refuses a plan that isn't on the page", async () => {
    expect(await thrownBy(() => choose(click("enterprise", "198.51.100.12")))).toMatchObject({
      init: { status: 400 },
    });
  });
});

describe("with the price click off", () => {
  it("shows no plan card and the route answers 404", async () => {
    const { context } = createAppContext(testEnv());
    expect(home.loader(routeArgs(get("/"), context)).waitlist).not.toHaveProperty("plans");
    expect(await thrownBy(() => choose(click("solo", "198.51.100.13"), testEnv()))).toMatchObject({
      init: { status: 404 },
    });
  });

  it("is off with the landing-page stack off, even when plans are set", async () => {
    const offEnv = testEnv({ PRICE_CLICK_PLANS: PLANS, CHECKOUT_ENABLED: "false", WAITLIST_ENABLED: "false" });
    const { context } = createAppContext(offEnv);
    expect(home.loader(routeArgs(get("/"), context)).waitlist).toBeNull();
    expect(await thrownBy(() => choose(click("solo", "198.51.100.14"), offEnv))).toMatchObject({
      init: { status: 404 },
    });
  });
});

describe("with the price click on", () => {
  it("puts the plans on the home page", () => {
    const { context } = createAppContext(on());
    expect(home.loader(routeArgs(get("/"), context)).waitlist?.plans).toEqual([
      { id: "solo", name: "Solo", monthlyCents: 1900 },
      { id: "crew", name: "Crew", monthlyCents: 4950 },
    ]);
  });

  it("is refused while checkout is on, so no payment sits beside it", () => {
    const problems = problemsFor({ ...env, PRICE_CLICK_PLANS: PLANS, CHECKOUT_ENABLED: "true" });
    expect(problems.join("\n")).toContain('PRICE_CLICK_PLANS needs CHECKOUT_ENABLED "false"');
  });
});

describe("the owner's view", () => {
  it("lists clicks by day and plan while the price click is on, and nothing while it is off", async () => {
    const { cookie } = await createSignedInUser("admin@example.test");
    const { context, app } = createAppContext(on());
    await app.db.insert(priceClick).values([
      { day: "2026-10-01", plan: "Solo", monthlyCents: 1900, clicks: 4 },
      { day: "2026-10-02", plan: "Crew", monthlyCents: 4950, clicks: 1 },
    ]);
    const page = await admin.loader(routeArgs(get("/admin", cookie), context));
    expect(page.priceClicks?.rows).toContainEqual({ day: "2026-10-01", plan: "Solo", monthlyCents: 1900, clicks: 4 });
    expect(page.priceClicks?.rows).toContainEqual({ day: "2026-10-02", plan: "Crew", monthlyCents: 4950, clicks: 1 });

    // Totals cover every row, beyond the 200 the table shows, and earlier prices too.
    const older = Array.from({ length: 205 }, (_, index) => ({
      day: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10),
      plan: "Archive",
      monthlyCents: 1500,
      clicks: 1,
    }));
    for (let start = 0; start < older.length; start += 20) {
      await app.db.insert(priceClick).values(older.slice(start, start + 20));
    }
    const again = await admin.loader(routeArgs(get("/admin", cookie), context));
    expect(again.priceClicks?.rows).toHaveLength(200);
    // Other tests in this file count Solo and Crew too (storage is per file), so only the archived plan is exact.
    expect(again.priceClicks?.totals).toContainEqual({ plan: "Archive", monthlyCents: 1500, clicks: 205 });

    const off = createAppContext(testEnv()).context;
    expect((await admin.loader(routeArgs(get("/admin", cookie), off))).priceClicks).toBeNull();
  });
});

describe("the plans setting", () => {
  it("reads name:price pairs in dollars a month", () => {
    expect(parsePriceClickPlans("Solo:19, Two vans:49.5 ,Crew:120.00")).toEqual({
      plans: [
        { id: "solo", name: "Solo", monthlyCents: 1900 },
        { id: "two-vans", name: "Two vans", monthlyCents: 4950 },
        { id: "crew", name: "Crew", monthlyCents: 12000 },
      ],
    });
    expect(parsePriceClickPlans("")).toEqual({ plans: [] });
  });

  it.each([
    ["Solo", "no price"],
    ["Solo:$19", "a dollar sign"],
    ["Solo:19.999", "fractions of a cent"],
    ["Solo:0", "a free plan"],
    ["Solo:19,solo:29", "two plans with one name"],
    [":19", "no name"],
    ["A:1,B:2,C:3,D:4,E:5", "more than four plans"],
    [`${"x".repeat(41)}:19`, "a name over 40 characters"],
  ])("refuses %j (%s)", (raw) => {
    expect(parsePriceClickPlans(raw)).toHaveProperty("error");
    expect(problemsFor({ ...env, PRICE_CLICK_PLANS: raw, CHECKOUT_ENABLED: "false" }).join()).toContain(
      "PRICE_CLICK_PLANS",
    );
  });

  it("formats a monthly price", () => {
    expect(formatMonthly(1900)).toBe("$19");
    expect(formatMonthly(4950)).toBe("$49.50");
  });
});

describe("the dialog after a click", () => {
  it("says nothing is for sale yet and nothing was charged, in those words", () => {
    expect(NOT_FOR_SALE_PHRASES).toEqual(["nothing is for sale yet", "nothing was charged"]);
    const html = renderToString(<NotForSaleMessage planName="Solo" />);
    expect(html).toContain("nothing is for sale yet");
    expect(html).toContain("nothing was charged");
  });
});

describe("the home page with plans", () => {
  it("shows each plan with a “Choose plan” button and no checkout or payment link", () => {
    const html = renderHome([
      { id: "solo", name: "Solo", monthlyCents: 1900 },
      { id: "crew", name: "Crew", monthlyCents: 4950 },
    ]);
    expect(html.match(/>Choose plan</g)).toHaveLength(2);
    expect(html).toContain("$19");
    expect(html).toContain("$49.50");
    expect(paymentLinksIn(html)).toEqual([]);
  });

  it("shows no plan card without plans", () => {
    expect(renderHome(null)).not.toContain("Choose plan");
  });
});

function renderHome(plans: PriceClickPlan[] | null) {
  const waitlist = { source: "none", turnstileSiteKey: null, ...(plans ? { plans } : {}) };
  const root = { user: null, publicSignup: false };
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => root,
      HydrateFallback: () => null,
      children: [{ id: "home", index: true, Component: Home as never, loader: () => ({ waitlist, indexable: false }) }],
    },
  ]);
  return renderToString(<Stub hydrationData={{ loaderData: { root, home: { waitlist, indexable: false } } }} />);
}
