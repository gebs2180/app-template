/**
 * End-to-end journeys (`npm run e2e`): Chromium against the built app and a fresh local D1, both started here.
 * No login, no network, no manual service. See "End-to-end tests" in AGENTS.md before adding or changing one.
 */
import { defineConfig, devices } from "@playwright/test";

import { APPS, appUrl, type AppName, FAKES_ORIGIN } from "./e2e/harness/env.ts";

/** A phone: the apps are used mostly on phones, so every journey runs at this width. */
const mobile = { ...devices["Desktop Chrome"], viewport: { width: 375, height: 812 }, hasTouch: true };
const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } };

const appServer = (app: AppName) => ({
  command: `node e2e/harness/start.ts app ${app}`,
  url: `${appUrl(app)}/healthz`,
  reuseExistingServer: false,
  timeout: 120_000,
});

export default defineConfig({
  testDir: "e2e/journeys",
  outputDir: ".e2e/results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // A flaky journey is a bug: no retries, here or in CI.
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"], ["html", { open: "never", outputFolder: ".e2e/report" }]] : "list",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    trace: "retain-on-failure",
    // Dates on the pages are formatted in UTC or from the device's day; pin both so a run reads the same anywhere.
    timezoneId: "UTC",
    locale: "en-US",
  },
  projects: [
    { name: "open", testDir: "e2e/journeys/open", use: { ...mobile, baseURL: appUrl("open") } },
    { name: "invite", testDir: "e2e/journeys/invite", use: { ...mobile, baseURL: appUrl("invite") } },
    // One desktop run of the sign-up and worst-case journeys.
    {
      name: "open-desktop",
      testDir: "e2e/journeys/open",
      testMatch: /(sign-up|worst-case)\.spec\.ts$/,
      use: { ...desktop, baseURL: appUrl("open") },
    },
  ],
  webServer: [
    {
      command: "node e2e/harness/start.ts fakes",
      url: `${FAKES_ORIGIN}/__e2e/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    ...(Object.keys(APPS) as AppName[]).map(appServer),
  ],
});
