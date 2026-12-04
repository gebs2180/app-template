import { describe, expect, it } from "vitest";

import { DEFAULT_REDIRECT, safeRedirectPath, verifyEmailCallbackURL, withRedirectTo } from "~/lib/redirects";

describe("safeRedirectPath", () => {
  it.each([
    ["/dashboard", "/dashboard"],
    ["/dashboard?tab=notes#top", "/dashboard?tab=notes#top"],
    ["/checkout/success?session_id=cs_test_1", "/checkout/success?session_id=cs_test_1"],
  ])("keeps the same-site path %s", (value, expected) => {
    expect(safeRedirectPath(value)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    "",
    "dashboard",
    "//evil.example",
    "//evil.example/path",
    "/\\evil.example",
    "/\\/evil.example",
    "\\\\evil.example",
    "https://evil.example/",
    "javascript:alert(1)",
    "/\t/evil.example",
    "/\n/evil.example",
    "/%0d%0aSet-Cookie:x=1".replace("%0d%0a", "\r\n"),
  ])("rejects %j", (value) => {
    expect(safeRedirectPath(value)).toBe(DEFAULT_REDIRECT);
  });

  it("uses the given fallback", () => {
    expect(safeRedirectPath("//evil.example", "/")).toBe("/");
  });
});

describe("redirect helpers", () => {
  it("only adds redirectTo when it isn't the default", () => {
    expect(withRedirectTo("/sign-in", DEFAULT_REDIRECT)).toBe("/sign-in");
    expect(withRedirectTo("/sign-in", "/dashboard?tab=notes")).toBe("/sign-in?redirectTo=%2Fdashboard%3Ftab%3Dnotes");
  });

  it("builds the email confirmation callback", () => {
    expect(verifyEmailCallbackURL(DEFAULT_REDIRECT)).toBe("/verify-email");
    expect(verifyEmailCallbackURL("/checkout/success?x=1")).toBe(
      "/verify-email?redirectTo=%2Fcheckout%2Fsuccess%3Fx%3D1",
    );
  });
});
