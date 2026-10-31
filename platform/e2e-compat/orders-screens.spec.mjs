/**
 * The order and production screens of the current app (phase S3), on the current app AND on the platform (its
 * compatibility layer): the order flow made through the current app's API (as frontend/e2e/order-increase.spec.js
 * makes it), then its screens: the Order Received, SOB, ArtWork, Job Sheet and Job Card lists, the SOB page with its
 * quantity before and after Update Quantity, the Client and Product masters. Run from frontend/:
 *
 *   PW_TEST_DIR=../platform/e2e-compat PW_API_PORT=4664 npx playwright test orders-screens                       the current app
 *   PW_TEST_DIR=../platform/e2e-compat PW_TARGET=platform PW_API_PORT=4634 npx playwright test orders-screens    the platform
 *
 * Every window is watched: an uncaught page error or a 5xx answer fails the test. Routes of other phases the app shell
 * calls (S2's items and suppliers, S4's users) may answer 404 on the platform: listed on the test, not failures.
 * The ArtWork is approved without the client with its NVZ and its final design (the platform asks for both).
 */
import { test, expect, API } from "../../frontend/e2e/fixtures.js";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [] };
const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };

test("orders and production: the flow's documents on their lists and pages, Update Quantity on the SOB page, the masters", async ({ page, api, seed }) => {
  test.setTimeout(180_000);
  const log = { pageerror: [], server5xx: [], notFound: [] };
  // A screen's unhandled refusal of a route another phase has not built yet on the platform ("Cannot GET /compat/admin/supplier"): not yet, not a failure
  page.on("pageerror", (e) => (/^Cannot (GET|POST|PUT|PATCH|DELETE) \/compat\/admin\//.test(e.message) ? log.notFound.push(e.message.slice(0, 160)) : log.pageerror.push(e.message.slice(0, 300))));
  page.on("response", (r) => {
    if (!r.url().startsWith(API)) return;
    if (r.status() >= 500) log.server5xx.push(`${r.request().method()} ${r.url().replace(API, "")} → ${r.status()}`);
    else if (r.status() === 404) log.notFound.push(`${r.request().method()} ${r.url().replace(API, "").replace(/\?.*$/, "")}`);
  });

  const m = await seed.seedOrderMasters();
  const tag = `OS${Date.now() % 100000}`;
  const p186 = { ...front, pantoneInkCodes: [m.p186] };
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard,
    poNo: `MPPL/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 10000, deliveryAt: "office",
    deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`, extraNotes: "Paracetamol carton",
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobRes = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", printingFrontSide: p186, printingBackSide: back, frontLamination: ["Gloss Thermal"], backLamination: [],
    foilsFrontSide: "no", foilsBackSide: "no", dieCut: "yes", emboss: "no", cutting: "yes", folding: "yes", pesting: "Side+Bottom", salesOrderBookingStatus: "complete",
  });
  const awRes = await api.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await api.patch(`/art-work/${idOf(artWork)}`, {
    nvz: ["No"], artworkImage: "https://res.cloudinary.com/demo/image/upload/final-artwork.jpg",
    artWorkStatus: "complete", sendForApproval: { status: "no" }, correctionInformation: { correctionRequire: "no", markAsFinalRevision: true },
  });
  const sheet = await api.post("/job-sheet-preparation", {
    jobCardNo: `JC-${tag}`, category: m.box, paperType: m.artCard, artWork: [idOf(artWork)], jobPaperSize: "23x36", jobSheetQuantity: "1667", quality: "Art Card", mill: "ITC",
    totalSheet: 1750, wastage: 83, printingFrontSide: p186, printingBackSide: back, frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg",
    artWorkDetails: [{ productId: m.product.id, sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: m.client.name, poNo: `MPPL/PO/${tag}`, productName: m.product.name, paper: "Art Card",
      gsm: 300, ups: 6, orderQuantity: 10000, productionQty: 10000, pendingQty: 0, printingFrontSide: p186, printingBackSide: back, frontPantoneInkCode: [m.p186], backPantoneInkCode: [], artWorkStatus: "complete" }],
  });
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "complete" });
  const made = await api.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  const jobCard = await api.get(`/job-card-generate/${idOf(made.jobCard || made)}`);
  const orderNo = (await api.get(`/order-received/${idOf(order)}`)).orderNo;

  // The lists show the flow's documents
  // A list opens on its first tab (Pending): the document is looked for there, then on the tab its status is on
  const listed = async (path, text) => {
    await page.goto(path);
    const row = page.getByRole("row").filter({ hasText: text }).first();
    for (const tab of [null, "All", "Completed", "Complete", "Approved"]) {
      if (tab) {
        const button = page.getByRole("button", { name: tab, exact: true }).first();
        if (!(await button.count())) continue;
        await button.click();
      }
      if (await row.isVisible({ timeout: tab ? 8_000 : 12_000 }).catch(() => false)) return;
      await row.waitFor({ state: "visible", timeout: tab ? 8_000 : 12_000 }).then(() => true, () => false).then((seen) => seen && Promise.resolve());
      if (await row.isVisible()) return;
    }
    await expect(row, `${text} on ${path}`).toBeVisible();
  };
  await listed("/admin/order-received", orderNo);
  await listed("/admin/sales-order-booking", sob.sobNo);
  await listed("/admin/art-work", `AW-${tag}`); // its "Art Work No" column is the design number
  await listed("/admin/job-card-generate", jobCard.jobCardNo?.jobCardNo || jobCard.jobCardNumber);
  await listed("/admin/client", m.client.name);
  await listed("/admin/product", m.product.name);

  // The SOB page: its quantity, then Update Quantity reaches the order and the page
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await expect(page.getByPlaceholder("Enter total quantity")).toHaveValue("10,000", { timeout: 20_000 });
  await api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "e2e" });
  expect((await api.get(`/order-received/${idOf(order)}`)).totalQuantity).toBe(16000);
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await expect(page.getByPlaceholder("Enter total quantity")).toHaveValue("16,000", { timeout: 20_000 });

  if (log.notFound.length) test.info().annotations.push({ type: "not yet (other phases)", description: [...new Set(log.notFound)].join(", ") });
  expect(log.pageerror, "uncaught errors in the page").toEqual([]);
  expect(log.server5xx, "server errors").toEqual([]);
});
