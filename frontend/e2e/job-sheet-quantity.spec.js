/**
 * The printing sheets' rule on the screens (owner decision 2026-10-30): a sheet prints the most sheets any row needs,
 * ceil(production ÷ UPS), never total production ÷ total UPS.
 *  - The Job Sheet page shows the server's Job Sheet Quantity in a box that is worked out, not typed (the server never
 *    read a typed one), and works it out again by the same rule when a row's UPS changes.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const front = (m) => ({ colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [m.p186] });
const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };

/** Order Received → SOB → ArtWork (complete), through the API the screens use */
const orderToArtWork = async (api, m, tag, quantity) => {
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id],
    category: m.box, paperType: m.artCard, poNo: `MPPL/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm: 300, totalQuantity: quantity, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false",
    artWorkNumber: `AW-${tag}`, extraNotes: "Paracetamol carton",
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobRes = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", printingFrontSide: front(m), printingBackSide: back,
    frontLamination: ["Gloss Thermal"], backLamination: [], foilsFrontSide: "no", foilsBackSide: "no",
    dieCut: "yes", emboss: "no", cutting: "yes", folding: "yes", pesting: "Side+Bottom", salesOrderBookingStatus: "complete",
  });
  const awRes = await api.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  // The platform approves an ArtWork without the client only with its NVZ and its final design
  await api.patch(`/art-work/${idOf(artWork)}`, {
    nvz: ["No"], artworkImage: "https://res.cloudinary.com/demo/image/upload/final-artwork.jpg",
    artWorkStatus: "complete", sendForApproval: { status: "no" }, correctionInformation: { correctionRequire: "no", markAsFinalRevision: true },
  });
  return { order, sob, artWork, tag, quantity };
};

/** A Job Sheet of these orders' artworks; `jobSheetQuantity` is what a page would send (the server works out its own) */
const sheetOf = (api, m, rows, jobSheetQuantity, head = {}, perRow = {}) => api.post("/job-sheet-preparation", {
  ...head,
  jobCardNo: `JC-${rows[0].tag}`, category: m.box, paperType: m.artCard, artWork: rows.map((r) => idOf(r.artWork)),
  jobPaperSize: "23x36", jobSheetQuantity, quality: "Art Card", mill: "ITC", wastage: 100,
  printingFrontSide: front(m), printingBackSide: back, frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg",
  artWorkDetails: rows.map((r) => ({
    productId: m.product.id, sobNo: r.sob.sobNo, artWorkNo: `AW-${r.tag}`, clientName: m.client.name, poNo: `MPPL/PO/${r.tag}`,
    productName: m.product.name, paper: "Art Card", gsm: 300, ups: r.ups, orderQuantity: r.quantity, productionQty: r.quantity, pendingQty: 0,
    printingFrontSide: front(m), printingBackSide: back, frontPantoneInkCode: [m.p186], backPantoneInkCode: [], artWorkStatus: "complete", ...perRow,
  })),
});

test("Job Sheet Quantity: the sheets its row needs, worked out on the page, never typed", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const t = `JQ${Date.now() % 100000}`;
  const a = { ...(await orderToArtWork(api, m, `${t}A`, 10000)), ups: 4 };
  // A typed 3,200 is not read: 10,000 at 4 UPS needs 2,500 sheets
  const sheet = await sheetOf(api, m, [a], "3200");
  expect((await api.get(`/job-sheet-preparation/${idOf(sheet)}`)).jobSheetQuantity).toBe("2500");

  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  const qty = page.getByPlaceholder("From UPS and production");
  await expect(qty).toHaveValue("2500");
  await expect(qty).toHaveAttribute("readonly", "");
  // At 5 UPS it needs 2,000; the row's first number box is the Ups column
  const ups = page.getByRole("row").filter({ hasText: `MPPL/PO/${t}A` }).getByRole("spinbutton").first();
  await expect(ups).toHaveValue("4");
  await ups.fill("5");
  await expect(qty).toHaveValue("2000");
});

test("a saved Job Sheet: never an empty form while it is read; not read, it says so and Try again reads it", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const t = `JL${Date.now() % 100000}`;
  const sheet = await sheetOf(api, m, [{ ...(await orderToArtWork(api, m, `${t}A`, 10000)), ups: 4 }], "");
  const saved = page.getByRole("button", { name: "Update Job Sheet Preparation" });
  let answer = "wait";
  let letGo;
  const held = new Promise((r) => { letGo = r; });
  await page.route(new RegExp(`/job-sheet-preparation/${idOf(sheet)}\\?`), async (route) => {
    if (answer === "wait") await held;
    if (answer === "fail") return route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ status: false, message: "The Job Sheet could not be read" }) });
    return route.continue();
  });
  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  await expect(page.getByTestId("job-sheet-loading")).toBeVisible({ timeout: 30_000 });
  await expect(saved).toHaveCount(0);
  answer = "fail";
  letGo();
  await expect(page.getByTestId("job-sheet-not-read")).toContainText("The Job Sheet could not be read");
  await expect(saved).toHaveCount(0);
  answer = "send";
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByPlaceholder("From UPS and production")).toHaveValue("2500");
  await expect(saved).toBeVisible();
});
