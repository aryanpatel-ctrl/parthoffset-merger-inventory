/**
 * The client demo's pages, opened one by one on the running dev app, READ ONLY (owner 2026-11-18): every page of the
 * MIX JOB 261030-F's path (orders → SOBs → ArtWorks → Job Sheet → Gang Job → Job Card → MR → Review → RFQ → quotation
 * review → PO → GRN → QC → Work Order) and the lists, each checked for a page crash, a failed call (4xx/5xx) and a red
 * message, and kept as a screenshot. No action button is pressed; on the demo Work Order "Send for material issue" is
 * only seen. The pages come from DEMO_PAGES (a JSON file of { name, url, demoWo? }).
 *
 *   DEMO_PAGES=…/pages.json DEMO_SHOTS=…/shots LIVE_PASSWORD=… LIVE_HEADED=1 npx playwright test -c playwright.live.config.js e2e/live/demo-walk.spec.js
 */
/* global process */
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { signIn } from "./live-support.js";

const pages = JSON.parse(readFileSync(process.env.DEMO_PAGES, "utf8"));
const shots = process.env.DEMO_SHOTS;

test("the demo's pages open cleanly, read only", async ({ page }) => {
  test.setTimeout(30 * 60_000);
  mkdirSync(shots, { recursive: true });
  const token = await signIn();
  expect(typeof token === "string" && token.length > 20, "signed in").toBe(true);
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  let problems = [];
  page.on("pageerror", (e) => problems.push(`page crash: ${e.message.slice(0, 200)}`));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|DevTools|Download the React/.test(m.text())) problems.push(`console: ${m.text().slice(0, 200)}`); });
  page.on("response", (r) => { if (r.status() >= 400 && /compat\/admin|\/admin\//.test(r.url()) && !r.url().endsWith("/health")) problems.push(`call ${r.status()}: ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, "").slice(0, 140)}`); });
  const report = [];
  for (const [i, p] of pages.entries()) {
    problems = [];
    await page.goto(p.url);
    await page.waitForLoadState("domcontentloaded");
    // Settled: no spinner left, then a moment for late calls
    await page.locator(".chakra-spinner").first().waitFor({ state: "detached", timeout: 30_000 }).catch(() => problems.push("still loading after 30 s"));
    await page.waitForTimeout(1500);
    const red = await page.locator('.chakra-alert[data-status="error"]').allTextContents().catch(() => []);
    for (const t of red) problems.push(`red message: ${t.trim().slice(0, 200)}`);
    const body = await page.locator("body").innerText().catch(() => "");
    if (/Something went wrong|Page not found|not found \(removed|Could not load/i.test(body)) problems.push(`page says: ${(body.match(/(Something went wrong|Page not found|not found \(removed[^\n]*|Could not load[^\n]*)/i) || [""])[0].slice(0, 160)}`);
    if (p.demoWo) {
      const send = page.getByRole("button", { name: "Send for material issue" });
      if (!(await send.isVisible().catch(() => false))) problems.push("the demo Work Order has no Send for material issue button");
    }
    const file = `${shots}/${String(i + 1).padStart(2, "0")}-${p.name.replace(/[^A-Za-z0-9-]+/g, "_").slice(0, 60)}.png`;
    await page.screenshot({ path: file, fullPage: true });
    report.push({ n: i + 1, name: p.name, url: p.url, problems: [...new Set(problems)], shot: file });
    console.log(`${problems.length ? "✗" : "✓"} ${String(i + 1).padStart(2)} ${p.name}${problems.length ? `\n     ${[...new Set(problems)].join("\n     ")}` : ""}`);
  }
  writeFileSync(`${shots}/report.json`, JSON.stringify(report, null, 1));
  expect(report.filter((r) => r.problems.length).map((r) => r.name)).toEqual([]);
});
