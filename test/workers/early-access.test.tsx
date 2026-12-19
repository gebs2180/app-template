/** EARLY_ACCESS_BANNER, and keeping invite codes out of logs and Referer headers. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EarlyAccessBanner, MaintenanceBanner } from "~/components/site-notices";
import { parseConfig } from "~/lib/config.server";
import { site } from "~/lib/site";
import { loader as rootLoader } from "~/root";
import * as signUp from "~/routes/sign-up";

import { createFetchHandler } from "../../workers/handler";
import { APP_URL, createAppContext, get, routeArgs, testEnv } from "./helpers";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the early-access banner", () => {
  const base = {
    APP_ENV: "local",
    APP_URL,
    EMAIL_FROM: "App <onboarding@resend.dev>",
    BETTER_AUTH_SECRET: "a".repeat(32),
  };

  it('is off by default, on with "true", and refuses anything else', () => {
    expect(parseConfig(base).earlyAccessBanner).toBe(false);
    expect(parseConfig({ ...base, EARLY_ACCESS_BANNER: "false" }).earlyAccessBanner).toBe(false);
    expect(parseConfig({ ...base, EARLY_ACCESS_BANNER: "true" }).earlyAccessBanner).toBe(true);
    expect(() => parseConfig({ ...base, EARLY_ACCESS_BANNER: "yes" })).toThrow(/EARLY_ACCESS_BANNER/);
  });

  it("reaches every page through the root loader", async () => {
    const off = await rootLoader(routeArgs(get("/"), createAppContext().context));
    expect(off).toMatchObject({ earlyAccess: false });
    const on = await rootLoader(
      routeArgs(get("/"), createAppContext(testEnv({ EARLY_ACCESS_BANNER: "true" })).context),
    );
    expect(on).toMatchObject({ earlyAccess: true });
  });

  it("renders a labelled notice when on, nothing when off, and sits beside the maintenance banner", () => {
    expect(renderToString(<EarlyAccessBanner on={false} />)).toBe("");
    expect(renderToString(<EarlyAccessBanner on={undefined} />)).toBe("");
    const banner = renderToString(<EarlyAccessBanner on />);
    expect(banner).toContain('aria-label="Early access"');
    expect(banner).toContain("Free early access.");
    expect(banner).toContain(site.name);
    // Theme tokens only, so it follows DESIGN.md in both palettes.
    expect(banner).toContain("bg-accent text-accent-foreground");
    const both = renderToString(
      <>
        <MaintenanceBanner message="Back at 9 PM." />
        <EarlyAccessBanner on />
      </>,
    );
    expect(both.indexOf("Back at 9 PM.")).toBeLessThan(both.indexOf("Free early access."));
  });
});

describe("invite codes", () => {
  const code = "abcdefghjkmnpqrstuvwxyz234";

  it("never reach the request log, whatever the response", async () => {
    const lines: string[] = [];
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((entry: unknown) => void lines.push(JSON.stringify(entry)));
    }
    for (const status of [200, 404, 500]) {
      const ctx = createExecutionContext();
      const handler = createFetchHandler(() => Promise.resolve(new Response("page", { status })));
      await handler(new Request(`${APP_URL}/sign-up?invite=${code}&redirectTo=%2Fdashboard`), testEnv(), ctx);
      await waitOnExecutionContext(ctx);
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(code);
    expect(lines.join("\n")).not.toContain("invite=");
  });

  it("aren't sent on in a Referer from the sign-up page", () => {
    const tags = signUp.meta({} as Parameters<typeof signUp.meta>[0]);
    expect(tags).toContainEqual({ name: "referrer", content: "no-referrer" });
  });
});
