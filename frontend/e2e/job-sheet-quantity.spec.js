/**
 * The printing sheets' rule on the screens (owner decision 2026-10-30): a sheet prints the most sheets any row needs,
 * ceil(production ÷ UPS), never total production ÷ total UPS.
 *  - The Job Sheet page shows the server's Job Sheet Quantity in a box that is worked out, not typed (the server never
 *    read a typed one), and works it out again by the same rule when a row's UPS changes.
 *  - An order increase on a ganged card: the small order's extra copies are already printed, so the SOB page's panel
 *    offers "Update the Job Card" (the card grows, no paper, no MR).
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
const gangedSheet = (api, m, rows, jobSheetQuantity, head = {}, perRow = {}) => api.post("/job-sheet-preparation", {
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

/** An imposed side as a PDF: these process colours on the page */
const sidePdf = (code) => Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 1000 1000]/Contents 4 0 R/Resources<<>>>>endobj
4 0 obj<</Length ${code.length}>>stream
${code}
endstream
endobj
trailer<</Root 1 0 R>>
%%EOF
`);

/** A sheet's imposed PDFs, read on its page as a person uploads them */
const uploadSides = async (page, sheet) => {
  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  const sides = { front: "1 0 0 0 k 0 0 250 1000 re f 0 1 0 0 k 250 0 250 1000 re f 0 0 1 0 k 500 0 250 1000 re f 0 0 0 1 k 750 0 250 1000 re f", back: "0 0 0 1 k 0 0 500 1000 re f" };
  for (const [side, code] of Object.entries(sides)) {
    const kept = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/job-sheet-preparation/"), { timeout: 60000 });
    await page.locator(`#${side}`).setInputFiles({ name: `${side}.pdf`, mimeType: "application/pdf", buffer: sidePdf(code) });
    expect((await kept).ok()).toBe(true);
  }
};

test("Job Sheet Quantity: the most sheets any row needs, worked out on the page, never typed", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const t = `JQ${Date.now() % 100000}`;
  const a = { ...(await orderToArtWork(api, m, `${t}A`, 10000)), ups: 4 };
  const b = { ...(await orderToArtWork(api, m, `${t}B`, 6000)), ups: 1 };
  // The current form's total ÷ total said 16,000 ÷ 5 = 3,200; B alone needs 6,000 sheets
  const sheet = await gangedSheet(api, m, [a, b], "3200");
  expect((await api.get(`/job-sheet-preparation/${idOf(sheet)}`)).jobSheetQuantity).toBe("6000");

  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  const qty = page.getByPlaceholder("From UPS and production");
  await expect(qty).toHaveValue("6000");
  await expect(qty).toHaveAttribute("readonly", "");
  // B at 2 UPS needs 3,000, A 2,500: the page shows 3,000 (total ÷ total would say 2,667)
  // B's row (its PO No.); its first number box is the Ups column
  const bUps = page.getByRole("row").filter({ hasText: `MPPL/PO/${t}B` }).getByRole("spinbutton").first();
  await expect(bUps).toHaveValue("1");
  await bUps.fill("2");
  await expect(qty).toHaveValue("3000");
});

test("order increase on a ganged card: the small order's extra copies are already printed, the panel updates the Job Card without paper", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const t = `JG${Date.now() % 100000}`;
  // A 12,000 at 6 UPS runs the sheet (2,000 sheets); B 3,000 at 6 UPS needs 500
  const a = { ...(await orderToArtWork(api, m, `${t}A`, 12000)), ups: 6 };
  const b = { ...(await orderToArtWork(api, m, `${t}B`, 3000)), ups: 6 };
  await api.post("/machine", { machineName: `Komori ${t}`, machineType: "Printing Machine" });
  const sheet = await gangedSheet(api, m, [a, b], "2000", { machineName: `Komori ${t}` }, { separatedWidthIn: 11, separatedLengthIn: 18, separatedSheetsPerParent: 1 });
  await uploadSides(page, sheet);
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "complete", withoutPdfReason: "No imposed PDF in this test" });
  // Two products on a sheet: their approved Gang Job comes before the Job Card
  const gang = await api.post("/gang-jobs", { jobSheetId: idOf(sheet) });
  expect((await api.post(`/gang-jobs/${idOf(gang)}/submit`, {})).status).toBe("approved");
  const made = await api.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  const jobCard = made.jobCard || made;
  const rowOfB = async () => (await api.get(`/job-card-generate/${idOf(jobCard)}`)).artWorkDetails?.find((r) => r.sobNo === b.sob.sobNo);

  // B 3,000 → 4,500 (750 sheets): inside the card's 2,000
  await api.put(`/sales-order-booking/${idOf(b.sob)}/update-quantity`, { newQuantity: 4500, batches: [], reason: "Client Change Request", remark: "e2e" });
  await page.goto(`/admin/sales-order-booking/update/${idOf(b.sob)}`);
  const panel = page.getByRole("region", { name: "Order increase" });
  await expect(panel).toContainText("Order increased: 3,000 → 4,500 (+1,500)");
  await expect(panel).toContainText("already prints the extra copies");
  await expect(panel).toContainText("no more paper is needed, so no MR is made");
  await panel.getByRole("button", { name: "Update the Job Card" }).click();
  await expect(page.getByText("Job Card updated").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0, { timeout: 15_000 });
  await expect(page).toHaveURL(/\/sales-order-booking\/update\//);
  expect(await rowOfB()).toMatchObject({ orderQuantity: 4500 });
  const card = await api.get(`/job-card-generate/${idOf(jobCard)}`);
  expect(Number(card.jobSheetQuantity)).toBe(2000);
});
