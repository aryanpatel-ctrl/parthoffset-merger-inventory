// The live run (e2e/live): new jobs driven end to end through the screens of an app that is already running (the
// owner's dev app by default: screens on 3604, API on 4604). It starts no server and resets nothing; every job it
// makes stays in that database. Watch it:
//
//   LIVE_PASSWORD=… LIVE_HEADED=1 npx playwright test -c playwright.live.config.js
//
// LIVE_WEB (screens), LIVE_API (…/compat/admin), LIVE_USER, LIVE_PASSWORD, LIVE_COUNT (jobs, default 20),
// LIVE_HEADED=1 (a visible Chrome window), LIVE_SLOWMO (ms between actions, default 300).
/* global process */
import { defineConfig } from "@playwright/test";

const headed = process.env.LIVE_HEADED === "1";

export default defineConfig({
  testDir: "./e2e/live",
  outputDir: "test-results-live",
  // One job is one test, and a job takes minutes on the screens (slowed down for watching)
  timeout: 30 * 60_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.LIVE_WEB || "http://localhost:3604",
    headless: !headed,
    channel: process.env.LIVE_CHANNEL || undefined,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
    launchOptions: { slowMo: Number(process.env.LIVE_SLOWMO ?? 300) },
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    trace: "retain-on-failure",
  },
});
