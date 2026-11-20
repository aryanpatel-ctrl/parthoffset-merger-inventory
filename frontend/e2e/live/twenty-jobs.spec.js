/**
 * The live run: N new jobs (LIVE_COUNT, default 20), one after another, from a new order to close-out, through the
 * screens of a running app, slowed down in a visible window for the owner to watch (playwright.live.config.js).
 *
 *   cd frontend
 *   LIVE_PASSWORD=… LIVE_HEADED=1 npx playwright test -c playwright.live.config.js
 *
 * Each job (a test of its own, in order, so a failure names its job and stage):
 *   Order Received (new) → its SOB (CMYK front, die cut, pasting; complete) → its ArtWork (prepress checks, NVZ, final
 *   revision with its image: approved) → Job Sheet Preparation (the artwork, the FBB paper, UPS, the press, its front PDF;
 *   complete) → its Job Card (made from the sheet's list; Extra Sheet for the steps' waste; Create MR) → Inventory ›
 *   Review (each item approved) → Process Approval (Move to Process on the sheet; Printing Plate and Die Drawing marked
 *   received) → Manufacturing › 1 Work Orders (Edit, Send for material issue) → 2 Issue Material (Edit, Confirm Issue) →
 *   3 Operation Cards (each step: Edit, New entry, final) → 4 Production Receipts (Receive pieces, final) → FG Quality
 *   Checks (Inspect, Save decision) → 5 Leftovers to Return (when the job holds any).
 *
 * Before the jobs, "setup" loads the opening stock they need (the paper, the four process inks in the store and on the
 * production floor) through the API (see loadOpeningStock: the screens cannot bring in stock of an item that has none).
 * The API is otherwise used only to read ids and numbers, so a later stage finds its job's rows.
 */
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

test.describe.serial(`Live run: ${LIVE.count} jobs, order to close-out`, () => {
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

  test("setup: the settings checked, the opening stock the jobs need", async ({ page }, testInfo) => {
    const settings = Object.fromEntries(((await api.get("/inventory/system-settings"))?.settings ?? []).map((s) => [s.key, s.value]));
    if (settings["production.demand_on_button"] !== true) throw new Error("System Settings: production.demand_on_button must be on (a Job Card's MR is made by its Create MR)");
    const sheets = jobs.reduce((t, j) => t + j.sheets + j.extraSheets, 0);
    // The inks: the floor kept above its Min (Storage Policy: 6 Kg) for the whole run, since a use that takes it below
    // drafts a store-to-floor top-up and the entry is refused when the store can't fill it; the store enough for one
    const lines = [
      { itemType: "paper", itemName: PAPER.name, unit: "Sheets", quantity: Math.ceil(sheets * 1.05), rate: PAPER.rate, at: "STORE" },
      ...INKS.flatMap((name) => [
        { itemType: "ink", itemName: name, unit: "Kg", quantity: 20, rate: 900, at: "STORE" },
        { itemType: "ink", itemName: name, unit: "Kg", quantity: 8 + Math.ceil(jobs.length * 0.25), rate: 900, at: "FLOOR" },
      ]),
    ];
    await stage(page, null, "Opening stock", () => S.loadOpeningStock(page, api, lines, `LIVE-${TAG}`), testInfo);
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
      await run("5 Job Card and its Create MR", S.makeJobCard);
      await run("6 Inventory › Review", S.reviewMr);
      await run("7 Process Approval: plate and die", S.toolSteps);
      await run("8 Work Order sent for material issue", S.sendWorkOrder);
      await run("9 Issue Material", S.issueMaterial);
      await run("10 Operation Cards", S.runOperationCards);
      await run("11 Production Receipt", S.receivePieces);
      await run("12 FG Quality Check", S.inspectPieces);
      await run("13 Leftovers to Return", S.returnLeftovers);
      say(job, `■ done in ${Math.round((Date.now() - t0) / 1000)} s: ${job.orderNo} → ${job.cardNo} → ${job.receiptNo} → ${job.qcNo}`);
      testInfo.annotations.push({ type: "job", description: `${job.orderNo} ${job.cardNo} ${job.received} pieces` });
    });
  }
});
