/**
 * The Job Sheet's paper is picked from the paper master (owner 2026-11-11), not typed as a size: a popup (owner
 * 2026-12-02) lists the papers of the sheet's Paper Type and GSM with their size, mill and stock by warehouse, with a
 * search bar; the one picked is the sheet's paper on the server.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);

const pendingSheet = async (api, m, tag) => {
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] };
  const back = { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] };
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `PP/PO/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobRes = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", printingFrontSide: front, printingBackSide: back, frontLamination: [], backLamination: [], foilsFrontSide: "no", foilsBackSide: "no",
    dieCut: "yes", emboss: "no", cutting: "no", folding: "no", salesOrderBookingStatus: "complete",
  });
  const awRes = await api.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await api.patch(`/art-work/${idOf(artWork)}`, {
    nvz: ["No"], artworkImage: "https://res.cloudinary.com/demo/image/upload/final-artwork.jpg", artWorkStatus: "complete", sendForApproval: { status: "no" }, correctionInformation: { correctionRequire: "no", markAsFinalRevision: true },
  });
  return idOf(await api.post("/job-sheet-preparation", {
    jobCardNo: `PP-${tag}`, category: m.box, paperType: m.artCard, artWork: [idOf(artWork)], jobPaperSize: "23x36", quality: "Art Card", mill: "ITC", wastage: 100,
    frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg",
    artWorkDetails: [{ artWorkId: idOf(artWork), ups: 2, productionQty: 1000, gsm: 300 }],
  }));
};

test("the Job Sheet's paper is picked from the paper master by its size, and the one picked is saved", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  const sheet = await pendingSheet(api, m, tag);
  // A second size of the same quality and GSM in the master, from another mill (a paper's name is its quality, GSM and
  // mill since the item variants: the same three again would be the paper already there)
  const other = await api.post("/paper", { paperType: ((t) => t?._id ?? t?.id)(await api.post("/paper-type", { name: "PT Picker Art", status: 1 })), quality: "Art Card", gsm: 300, mill: "JK", hsnCode: "4810", sizeWidth: "25", sizeLength: "37", status: "1" });
  const otherCode = (other?.data ?? other).code;

  await page.goto(`/admin/job-sheet-preparation/update/${sheet}`);
  const picker = page.getByTestId("paper-picker");
  // The sheet's paper is shown by its size; the list says what it is drawn from
  await expect(picker).toContainText("23 × 36 in", { timeout: 30_000 });
  await expect(picker).toContainText("Art Card · 300 GSM papers from the paper master");

  // The popup (owner 2026-12-02): both sizes with their mill and stock; the search narrows it; the other one is picked
  await page.getByTestId("paper-picker-open").click();
  const popup = page.getByTestId("paper-picker-modal");
  await expect(popup).toContainText("Select Paper");
  await expect(popup).toContainText("The sheet asks Art Card · 300 GSM");
  const otherRow = popup.getByTestId(`paper-row-${otherCode}`);
  await expect(otherRow).toContainText("25 × 37");
  await expect(otherRow).toContainText("63.5 × 94.0");
  await expect(otherRow).toContainText("JK");
  await expect(popup.locator("tbody tr").filter({ hasText: "23 × 36" }).first()).toBeVisible();
  await page.getByTestId("paper-search").fill("25x37");
  await expect(popup.locator("tbody tr").filter({ hasText: "23 × 36" })).toHaveCount(0);
  await otherRow.click();
  await expect(popup).toBeHidden();
  await expect(picker).toContainText("25 × 37 in");
  // The size in cm follows the picked paper
  await expect(page.getByText("Job Paper Size (cm)").locator("xpath=ancestor::div[contains(@class,'chakra-form-control')][1]").locator("input").first()).toHaveValue("63.50");

  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/job-sheet-preparation/${sheet}`), { timeout: 60_000 });
  await page.getByRole("button", { name: "Update Job Sheet Preparation" }).click();
  expect((await saved).ok()).toBe(true);
  const after = await api.get(`/job-sheet-preparation/${sheet}`);
  expect((after?.data ?? after).paperCode).toBe(otherCode);
  expect((after?.data ?? after).jobPaperSize).toBe("25x37");
});
