// Browser tests of the inventory module: a real Chromium against the real app and a backend on an in-memory
// database (backend/scripts/e2e-server.js). `npx playwright test` starts both servers itself.
import { defineConfig } from "@playwright/test";

// PW_API_PORT runs a second suite at the same time on its own servers (web = API − 1000, control = API + 1)
const API_PORT = Number(process.env.PW_API_PORT || 4104);
const WEB_PORT = API_PORT - 1000;

// PW_TARGET=platform: the same screens and tests on the new platform (../platform, NestJS + PostgreSQL) through its
// compatibility layer: platform/scripts/e2e-platform-server.mjs (a throwaway local PostgreSQL database, the same
// control endpoints) instead of backend/scripts/e2e-server.js, and the screens' VITE_SERVER_URL ending in /compat/admin.
// Without PW_TARGET everything is as before. Give it a port no current-app server uses (e.g. PW_API_PORT=4614): a
// server already listening on the port is reused.
const PLATFORM = process.env.PW_TARGET === "platform";
const API_BASE = PLATFORM ? `http://localhost:${API_PORT}/compat/admin` : `http://localhost:${API_PORT}/admin`;
const apiServer = PLATFORM
  ? {
      command: `E2E_PORT=${API_PORT} node scripts/e2e-platform-server.mjs`,
      cwd: "../platform",
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      // It builds the platform and migrates a new database first
      timeout: 240_000,
      // SIGTERM: it drops its database before it stops
      gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    }
  : {
      command: `E2E_PORT=${API_PORT} node scripts/e2e-server.js`,
      cwd: "../backend",
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    };

export default defineConfig({
  // PW_TEST_DIR: another folder of specs on the same servers (the compatibility layer's sign-in and navigation specs,
  // ../platform/e2e-compat, run on both targets)
  testDir: process.env.PW_TEST_DIR || "./e2e",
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
