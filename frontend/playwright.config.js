// Browser tests of the screens: a real Chromium against the screens and the platform (../backend, NestJS +
// PostgreSQL) through its compatibility layer (/compat/admin): backend/scripts/e2e-platform-server.mjs serves it on a
// throwaway local PostgreSQL database with the tests' control endpoints. `npx playwright test` starts both servers.
import { defineConfig } from "@playwright/test";

// PW_API_PORT runs a second suite at the same time on its own servers (web = API − 1000, control = API + 1). A server
// already listening on the port is reused
const API_PORT = Number(process.env.PW_API_PORT || 4104);
const WEB_PORT = API_PORT - 1000;
const API_BASE = `http://localhost:${API_PORT}/compat/admin`;
// The specs that answer differently on the current app read this (the platform is the only target here)
process.env.PW_TARGET = "platform";
const apiServer = {
  command: `E2E_PORT=${API_PORT} node scripts/e2e-platform-server.mjs`,
  cwd: "../backend",
  url: `http://localhost:${API_PORT}/health`,
  reuseExistingServer: !process.env.CI,
  // It builds the platform and migrates a new database first (the shards take turns migrating: e2e-platform-server.mjs)
  timeout: 600_000,
  // SIGTERM: it drops its database before it stops
  gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
};

export default defineConfig({
  // PW_TEST_DIR: another folder of specs on the same servers (the compatibility layer's sign-in, navigation, admin and
  // orders specs: ../backend/e2e-compat)
  testDir: process.env.PW_TEST_DIR || "./e2e",
  // e2e/live drives the owner's running dev app (playwright.live.config.js): never this suite's test servers. The status
  // matrix is a report, not a test (it checks nothing, it writes what each screen says): only when asked, PW_REPORTS=1
  testIgnore: ["**/live/**", ...(process.env.PW_REPORTS ? [] : ["**/zz-status-matrix.spec.js"])],
  // A second suite at the same time keeps its own results folder (a run empties its folder when it starts)
  outputDir: process.env.PW_OUT || "test-results",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
    // Watch mode (npm run test:e2e:journey:watch): every action slowed down and a video of each test
    launchOptions: { slowMo: Number(process.env.PW_SLOWMO || 0) },
    video: process.env.PW_VIDEO ? "on" : "off",
  },
  webServer: [
    apiServer,
    {
      command: `VITE_SERVER_URL=${API_BASE} VITE_PHOTO_URL=http://localhost:${API_PORT}/uploads npx vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
