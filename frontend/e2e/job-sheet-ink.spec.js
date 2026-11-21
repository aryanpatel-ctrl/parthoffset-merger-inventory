/**
 * The ink calculator on a Job Sheet (owner 2026-11-04): a side takes only a PDF; its result shows beside the images, only
 * once there is one; on a saved sheet it is kept the moment it is read, so a refresh does not lose it.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const front = (m) => ({ colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [m.p186] });
const back = { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] };

/** A job's PDF: black on 10 % of the page, a Pantone as its own colour on 30 % */
const jobPdf = () => Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 1000 1000]/Contents 4 0 R/Resources<</ColorSpace<</S0[/Separation/PANTONE#20289#20C/DeviceCMYK<</FunctionType 2/Domain[0 1]/C0[0 0 0 0]/C1[1 .72 0 .62]/N 1>>]>>>>>>endobj
4 0 obj<</Length 60>>stream
0 0 0 1 k 0 0 100 1000 re f /S0 cs 1 scn 100 0 300 1000 re f
endstream
endobj
trailer<</Root 1 0 R>>
%%EOF
`);

/** A pending Job Sheet of one order, through the API the screens use */
const pendingSheet = async (api, m) => {
  const tag = `INK${Date.now() % 100000}`;
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `PO/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 4000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobRes = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", printingFrontSide: front(m), printingBackSide: back, frontLamination: [], backLamination: [], foilsFrontSide: "no", foilsBackSide: "no",
    dieCut: "yes", emboss: "no", cutting: "yes", folding: "yes", pesting: "Side+Bottom", salesOrderBookingStatus: "complete",
  });
  const awRes = await api.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  return api.post("/job-sheet-preparation", {
    jobCardNo: `JC-${tag}`, category: m.box, paperType: m.artCard, artWork: [idOf(artWork)], jobPaperSize: "23x36", quality: "Art Card", mill: "ITC",
    frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg",
    artWorkDetails: [{ artWorkId: idOf(artWork), ups: 2, productionQty: 4000, gsm: 300 }],
  });
};

test("a side takes only a PDF; the result shows beside the images, stays after a refresh, and goes with the bin", async ({ page, seed, api }) => {
  const m = await seed.seedOrderMasters();
  const sheet = await pendingSheet(api, m);
  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  const box = page.getByTestId("ink-calculator");
  await expect(page.getByText("Front PDF", { exact: false }).first()).toBeVisible();
  // Nothing to show yet
  await expect(box).toHaveCount(0);

  // Not a PDF: refused in words, on the same place
  await page.locator("#front").setInputFiles({ name: "front.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff]) });
  await expect(page.getByTestId("ink-front-error")).toHaveText("Only a PDF can be uploaded");

  // The PDF: its plates on the right, the Pantone its own plate, the picture on the left
  await page.locator("#front").setInputFiles({ name: "job.pdf", mimeType: "application/pdf", buffer: jobPdf() });
  await expect(page.getByTestId("ink-table")).toContainText("PANTONE 289 C", { timeout: 30000 });
  await expect(page.getByTestId("ink-table")).toContainText("Black");
  // The PDF and the SOB are compared: what differs is said, so wrong plates and ink are caught here
  await expect(page.getByTestId("ink-sob-differs").first()).toContainText(/Front: .*(PDF prints|asks for)/);
  await expect(page.getByTestId("ink-total")).toBeVisible();
  await expect(page.getByAltText("Front Image")).toHaveJSProperty("complete", true);

  // Update was not clicked: a refresh keeps it
  await page.reload();
  await expect(page.getByTestId("ink-table")).toContainText("PANTONE 289 C", { timeout: 15000 });

  await page.getByRole("button", { name: "Remove" }).first().click();
  await expect(box).toHaveCount(0);
});

test("the Job Card shows the same ink as its Job Sheet", async ({ page, seed, api }) => {
  const m = await seed.seedOrderMasters();
  const sheet = await pendingSheet(api, m);
  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  await page.locator("#front").setInputFiles({ name: "job.pdf", mimeType: "application/pdf", buffer: jobPdf() });
  await expect(page.getByTestId("ink-total")).toBeVisible({ timeout: 30000 });
  const total = await page.getByTestId("ink-total").innerText();

  const doc = await api.get(`/job-sheet-preparation/${idOf(sheet)}`);
  const artWork = doc.artWorkDetails[0].artWorkId;
  await api.patch(`/art-work/${artWork}`, {
    nvz: ["No"], artworkImage: "https://res.cloudinary.com/demo/image/upload/final-artwork.jpg", artWorkStatus: "complete",
    sendForApproval: { status: "no" }, correctionInformation: { correctionRequire: "no", markAsFinalRevision: true },
  });
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "complete", withoutPdfReason: "No imposed PDF in this test" });
  const made = await api.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  await page.goto(`/admin/job-card-generate/view/${idOf(made.jobCard)}`);
  await expect(page.getByTestId("job-card-ink")).toContainText("PANTONE 289 C", { timeout: 20000 });
  await expect(page.getByTestId("job-card-ink").getByTestId("ink-total")).toHaveText(total);
});

test("a new Job Sheet can't be made without its Front PDF", async ({ page }) => {
  await page.goto("/admin/job-sheet-preparation/create");
  await expect(page.getByTestId("ink-calculator")).toHaveCount(0);
  await page.getByRole("button", { name: /Create Job Sheet Preparation/ }).click();
  await expect(page.getByText("Front PDF is required.")).toBeVisible();
});
