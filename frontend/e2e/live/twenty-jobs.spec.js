/**
 * The live run: N new jobs (LIVE_COUNT, default 20), one after another, from a new order to its Job Sheet, through the
 * screens of a running app, slowed down in a visible window for the owner to watch (playwright.live.config.js).
 *
 *   cd frontend
 *   LIVE_PASSWORD=… LIVE_HEADED=1 npx playwright test -c playwright.live.config.js
 *
 * Each job (a test of its own, in order, so a failure names its job and stage):
 *   Order Received (new) → its SOB (CMYK front, die cut, pasting; complete) → its ArtWork (NVZ, final
 *   revision with its image: approved) → Job Sheet Preparation (the artwork, the FBB paper, UPS, the press, its front PDF;
 *   complete). What came after the Job Sheet (Job Card to close-out) was removed with production (2026-12-24) and waits
 *   for the rebuilt production step.
 *
 * The API is used only to read ids and numbers, so a later stage finds its job's rows.
 */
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
  if (picked.length < count) throw new Error(`Only ${picked.length} active 350 GSM Box products of different clients in the masters (${count} asked)`);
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
      poNo: `LIVE/${TAG}/${n}`, artworkNo: `LIVE-${TAG}-${n}`, sheetRef: `LV${TAG}-${String(n).padStart(2, "0")}`,
    };
  });
};

test.describe.serial(`Live run: ${LIVE.count} jobs, order to Job Sheet`, () => {
  let token;
  let api;
  let jobs = [];
  const started = Date.now();

  test.beforeAll(async () => {
    token = await signIn();
    api = await apiClient(token);
    jobs = await planJobs(api, LIVE.count);
    say(null, `Live run ${TAG}: ${jobs.length} jobs on ${LIVE.web} as ${LIVE.user}`);
    for (const j of jobs) say(null, `  Job ${j.n}: ${j.product.code} ${j.product.name} (${j.client.name}), ${j.quantity} pieces at ${j.ups} UPS on ${j.press}`);
  });
  test.afterAll(async () => {
    say(null, `Live run ${TAG} done in ${Math.round((Date.now() - started) / 60000)} min`);
    await api?.dispose();
  });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  });

  for (let n = 1; n <= LIVE.count; n += 1) {
    test(`job ${n} of ${LIVE.count}`, async ({ page }, testInfo) => {
      const job = jobs[n - 1];
      const t0 = Date.now();
      say(job, `— ${job.product.name} for ${job.client.name}, ${job.quantity} pieces —`);
      const run = (name, fn) => stage(page, job, name, () => fn(page, api, job), testInfo);
      await run("1 Order Received", S.createOrder);
      await run("2 Sales Order Booking", S.completeSob);
      await run("3 ArtWork approved", S.approveArtwork);
      await run("4 Job Sheet Preparation", S.prepareJobSheet);
      say(job, `■ done in ${Math.round((Date.now() - t0) / 1000)} s: ${job.orderNo} → ${job.sobNo} → ${job.sheetNo}`);
      testInfo.annotations.push({ type: "job", description: `${job.orderNo} ${job.sheetNo}` });
    });
  }
});
