/** The home page's markup: the "who runs this" line under the waitlist form. */
import { renderToString } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { describe, expect, it } from "vitest";

import { WHO_RUNS_THIS_URL } from "~/components/who-runs-this";
import Home from "~/routes/home";

function renderHome(waitlist: { source: string; turnstileSiteKey: null } | null) {
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ user: null, publicSignup: false }),
      HydrateFallback: () => null,
      children: [{ id: "home", index: true, Component: Home as never, loader: () => ({ waitlist, indexable: false }) }],
    },
  ]);
  return renderToString(
    <Stub
      hydrationData={{
        loaderData: { root: { user: null, publicSignup: false }, home: { waitlist, indexable: false } },
      }}
    />,
  );
}

describe("home page", () => {
  it("says who runs it under the waitlist form, with a link to the lab's page", () => {
    const html = renderHome({ source: "none", turnstileSiteKey: null });
    expect(html).toContain("Autoshed is run by Zach Gebhardt, a developer in Columbus, Ohio.");
    expect(html).toMatch(new RegExp(`<a [^>]*href="${WHO_RUNS_THIS_URL}"[^>]*>Who runs this</a>`));
    expect(html.indexOf("Who runs this")).toBeGreaterThan(html.indexOf('type="submit"'));
    expect(html.indexOf("Who runs this")).toBeLessThan(html.indexOf('id="privacy"'));
  });

  it("leaves the line off when there is no waitlist", () => {
    expect(renderHome(null)).not.toContain("Who runs this");
  });
});
