/**
 * The demo data (owner 2026-12-03, "20-30 entries in every step for today's demo"): DEMO_COUNT new orders (default 30)
 * through the screens of the owner's dev app, each stopping at another stage, so every page has entries in every status:
 * orders only, SOBs done, artworks approved, job sheets, job cards with their MR, reviews, process approvals, work
 * orders sent for issue, issued (Ready: In house / Outward asked), a step partly done, a step sent Outward (its draft
 * Subcontracting Order), all steps done, received, and the rest to the end (FG QC, leftovers).
 *
 *   cd frontend
 *   LIVE_TOKEN=… npx playwright test -c playwright.live.config.js demo-jobs     (DEMO_ONLY=3,19 runs those jobs only)
 */
/* global process */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "@playwright/test";
import { LIVE, signIn, apiClient, stage, say, rowsOf, idOf } from "./live-support.js";
import * as S from "./job-stages.js";

const PAPER = { code: "PAPM00005", name: "FBB - 350 GSM - 28 x 20 in", rate: 14 };
const INKS = ["Cyan (C)", "Magenta (M)", "Yellow (Y)", "Black (K)"];
const PRESSES = ["KOMORI LITHRONE 640", "ManRoland-300"];
const BOX_STYLES = ["Crash Lock Bottom", "Auto Lock Bottom", "RTI", "Universal"];
const PASTINGS = ["Side+Bottom", "Four Corner"];
const UPS = [6, 8, 9, 10, 12];
// Extra sheets on each Job Card for the steps' waste allowances (about 9% at printing, more after it)
const EXTRA = 0.12;

// The run's own tag: its numbers (PO, artwork, Job Card) never meet an earlier run's
const TAG = Date.now().toString(36).slice(-5).toUpperCase();

/** Picks N products from the masters: active Box cartons of 350 GSM (the FBB 350 paper) with a size and a rate, each of another client */
const planJobs = async (api, count) => {
  const box = rowsOf(await api.get("/category", { limit: 100 })).find((c) => c.name === "Box");
  if (!box) throw new Error("No Box category in the masters");
  const products = rowsOf(await api.get("/product/dropdown"))
    .filter((p) => String(p.category?._id ?? p.category) === idOf(box) && Number(p.gsm) === 350 && Number(p.status ?? 1) === 1 && p.client && p.productCode && p.size && p.rate);
  const clients = new Map(rowsOf(await api.get("/client", { limit: 10000, status: 1 })).map((c) => [idOf(c), c]));
  // A different order every run (the products shuffled), one product per client
  const shuffled = products.map((p) => [Math.random(), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  const seen = new Set();
  const picked = [];
  for (const p of shuffled) {
    const client = clients.get(String(p.client?._id ?? p.client));
    if (!client || Number(client.status ?? 1) !== 1 || seen.has(idOf(client))) continue;
    seen.add(idOf(client));
    picked.push({ p, client });
    if (picked.length === count) break;
  }
  // More jobs than clients: the products again, their clients repeated
  for (const p of shuffled) {
    if (picked.length >= count) break;
    const client = clients.get(String(p.client?._id ?? p.client));
    if (client && Number(client.status ?? 1) === 1) picked.push({ p, client });
  }
  while (picked.length && picked.length < count) picked.push(picked[picked.length % Math.max(1, picked.length)]);
  if (picked.length < count) throw new Error(`Only ${picked.length} active 350 GSM Box products in the masters (${count} asked)`);
  return picked.map(({ p, client }, i) => {
    const n = i + 1;
    const quantity = 5000 + 500 * Math.floor(Math.random() * 31);
    const ups = UPS[i % UPS.length];
    const sheets = Math.ceil(quantity / ups);
    return {
      n, quantity, ups, sheets, extraSheets: Math.ceil(sheets * EXTRA),
      product: { code: p.productCode, name: p.productName }, client: { name: client.clientName },
      paperType: "FBB", paper: PAPER, press: PRESSES[i % PRESSES.length],
      boxStyle: BOX_STYLES[i % BOX_STYLES.length], pasting: PASTINGS[i % PASTINGS.length],
      poNo: `DEMO/${TAG}/${n}`, artworkNo: `DEMO-${TAG}-${n}`, sheetRef: `DM${TAG}-${String(n).padStart(2, "0")}`,
    };
  });
};


const STAGES = [
  ["1 Order Received", S.createOrder], ["2 Sales Order Booking", S.completeSob], ["3 ArtWork approved", S.approveArtwork],
  ["4 Job Sheet Preparation", S.prepareJobSheet], ["5 Job Card and its Create MR", S.makeJobCard], ["6 Inventory › Review", S.reviewMr],
  ["7 Process Approval: plate and die", S.toolSteps], ["8 Work Order sent for material issue", S.sendWorkOrder], ["9 Issue Material", S.issueMaterial],
  ["10 Operation Cards", S.runOperationCards], ["11 Production Receipt", S.receivePieces], ["12 FG Quality Check", S.inspectPieces],
  ["13 Leftovers to Return", S.returnLeftovers],
];
// Where each demo job stops (its last stage) and, at the operation cards, how far it goes
const PLAN = [
  { stop: 1 }, { stop: 1 }, { stop: 2 }, { stop: 2 }, { stop: 3 }, { stop: 3 }, { stop: 4 }, { stop: 4 }, { stop: 5 }, { stop: 5 },
  { stop: 6 }, { stop: 6 }, { stop: 7 }, { stop: 7 }, { stop: 8 }, { stop: 8 }, { stop: 9 }, { stop: 9 }, { stop: 9 },
  { stop: 10, fullSteps: 1, next: "partial" }, { stop: 10, fullSteps: 2, next: "partial" },
  { stop: 10, fullSteps: 1, next: "outward" }, { stop: 10, fullSteps: 2, next: "outward" },
  { stop: 10 }, { stop: 11 }, { stop: 11 }, { stop: 13 }, { stop: 13 }, { stop: 13 }, { stop: 13 },
];
// DEMO_STOPS (owner 2026-12-04, "more than 5 in every status"): where each job stops, e.g. "1,1,8,10:1:partial,10:2:outward,13"
if (process.env.DEMO_STOPS) {
  PLAN.splice(0, PLAN.length, ...process.env.DEMO_STOPS.split(",").map((x) => {
    const [stop, fullSteps, next] = x.trim().split(":");
    return { stop: Number(stop), ...(fullSteps ? { fullSteps: Number(fullSteps) } : {}), ...(next ? { next } : {}) };
  }));
}
const COUNT = Number(process.env.DEMO_COUNT || PLAN.length);
const ONLY = (process.env.DEMO_ONLY || "").split(",").map(Number).filter(Boolean);

test.describe.serial(`Demo data: ${COUNT} jobs spread over the flow`, () => {
  let token;
  let api;
  let jobs = [];
  const started = Date.now();

  test.beforeAll(async () => {
    token = await signIn();
    api = await apiClient(token);
    jobs = (await planJobs(api, COUNT)).map((j, i) => ({ ...j, ...PLAN[i % PLAN.length] }));
    say(null, `Demo run ${TAG}: ${jobs.length} jobs on ${LIVE.web}`);
  });
  test.afterAll(async () => {
    say(null, `Demo run ${TAG} done in ${Math.round((Date.now() - started) / 60000)} min`);
    await api?.dispose();
  });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  });

  test("setup: the opening stock the jobs need", async ({ page }, testInfo) => {
    test.skip(process.env.DEMO_SKIP_SETUP === "1", "stock loaded already");
    const sheets = jobs.filter((j) => j.stop >= 6).reduce((t, j) => t + j.sheets + j.extraSheets, 0);
    const lines = [
      { itemType: "paper", itemName: PAPER.name, unit: "Sheets", quantity: Math.ceil(sheets * 1.05), rate: PAPER.rate, at: "STORE" },
      ...INKS.flatMap((name) => [
        { itemType: "ink", itemName: name, unit: "Kg", quantity: 30, rate: 900, at: "STORE" },
        { itemType: "ink", itemName: name, unit: "Kg", quantity: 12 + Math.ceil(jobs.length * 0.25), rate: 900, at: "FLOOR" },
      ]),
    ];
    await stage(page, null, "Opening stock", () => S.loadOpeningStock(page, api, lines, `DEMO-${TAG}`), testInfo);
  });

  for (let n = 1; n <= COUNT; n += 1) {
    test(`job ${n} of ${COUNT}`, async ({ page }, testInfo) => {
      test.skip(ONLY.length > 0 && !ONLY.includes(n), "not asked");
      const job = jobs[n - 1];
      const t0 = Date.now();
      say(job, `— ${job.product.name} for ${job.client.name}, ${job.quantity} pieces; stops after stage ${job.stop}${job.next ? ` (${job.fullSteps} step(s) done, the next ${job.next})` : ""} —`);
      // DEMO_STATE (a folder): each job's progress kept after every stage, so a run picks up where it stopped
      const file = process.env.DEMO_STATE ? `${process.env.DEMO_STATE}/job-${n}.json` : null;
      if (file && existsSync(file)) Object.assign(job, JSON.parse(readFileSync(file, "utf8")));
      job.done = job.done ?? 0;
      for (const [i, [name, fn]] of STAGES.slice(0, job.stop).entries()) {
        if (i < job.done) continue;
        await stage(page, job, name, () => fn(page, api, job), testInfo);
        job.done = i + 1;
        if (file) writeFileSync(file, JSON.stringify(job));
      }
      say(job, `■ done in ${Math.round((Date.now() - t0) / 1000)} s`);
    });
  }
});
