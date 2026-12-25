/**
 * The demo data (owner 2026-12-03, "20-30 entries in every step for today's demo"): DEMO_COUNT new orders (default 30)
 * through the screens of the owner's dev app, each stopping at another stage, so every page has entries in every status:
 * orders only, SOBs done, artworks approved, job sheets. What came after the Job Sheet (Job Card to leftovers) was
 * removed with production (2026-12-24) and waits for the rebuilt production step.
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
const PRESSES = ["KOMORI LITHRONE 640", "ManRoland-300"];
const BOX_STYLES = ["Crash Lock Bottom", "Auto Lock Bottom", "RTI", "Universal"];
const PASTINGS = ["Side+Bottom", "Four Corner"];
const UPS = [6, 8, 9, 10, 12];
// Extra sheets on each job for the steps' waste allowances (about 9% at printing, more after it)
const EXTRA = 0.12;

// The run's own tag: its numbers (PO, artwork, Job Sheet) never meet an earlier run's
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
  ["4 Job Sheet Preparation", S.prepareJobSheet],
];
// Where each demo job stops (its last stage)
const PLAN = [
  ...Array(7).fill({ stop: 1 }), ...Array(7).fill({ stop: 2 }), ...Array(8).fill({ stop: 3 }), ...Array(8).fill({ stop: 4 }),
];
// DEMO_STOPS (owner 2026-12-04, "more than 5 in every status"): where each job stops, e.g. "1,1,2,3,4"
if (process.env.DEMO_STOPS) {
  PLAN.splice(0, PLAN.length, ...process.env.DEMO_STOPS.split(",").map((x) => {
    return { stop: Math.min(Number(x.trim()), STAGES.length) };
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

  for (let n = 1; n <= COUNT; n += 1) {
    test(`job ${n} of ${COUNT}`, async ({ page }, testInfo) => {
      test.skip(ONLY.length > 0 && !ONLY.includes(n), "not asked");
      const job = jobs[n - 1];
      const t0 = Date.now();
      say(job, `— ${job.product.name} for ${job.client.name}, ${job.quantity} pieces; stops after stage ${job.stop} —`);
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
