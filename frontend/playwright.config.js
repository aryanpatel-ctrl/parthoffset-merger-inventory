// Browser tests of the inventory module: a real Chromium against the real app and a backend on an in-memory
// database (backend/scripts/e2e-server.js). `npx playwright test` starts both servers itself.
import { defineConfig } from "@playwright/test";

// PW_API_PORT runs a second suite at the same time on its own servers (web = API − 1000, control = API + 1)
const API_PORT = Number(process.env.PW_API_PORT || 4104);
const WEB_PORT = API_PORT - 1000;

export default defineConfig({
  testDir: "./e2e",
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
    {
      command: `E2E_PORT=${API_PORT} node scripts/e2e-server.js`,
      cwd: "../backend",
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: `VITE_SERVER_URL=http://localhost:${API_PORT}/admin VITE_PHOTO_URL=http://localhost:${API_PORT}/uploads npx vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
