/**
 * The Job Sheet as the technical gate (final flow step 5): the block under the rows, every control used. A separated size
 * given in part is refused and the reason shown; all three save and come back; what the process asks with no material
 * answer is shown before Complete; Complete goes through with its warning, and the sheet then shows the ArtWork revision
 * it was completed on, keeps what was said, and its boxes no longer change.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const front = (m) => ({ colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [m.p186] });
const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };

const toArtWork = async (api, m, tag, quantity) => {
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
  await api.patch(`/art-work/${idOf(artWork)}`, {
    nvz: ["No"], artworkImage: "https://res.cloudinary.com/demo/image/upload/final-artwork.jpg",
    artWorkStatus: "complete", sendForApproval: { status: "no" }, correctionInformation: { correctionRequire: "no", markAsFinalRevision: true },
  });
  return { sob, artWork, tag, quantity };
};

test("a ganged sheet's checks: refused in part, saved whole, Complete warns and keeps it on record", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const t = `TC${Date.now() % 100000}`;
  const a = await toArtWork(api, m, `${t}A`, 10000);
  const b = await toArtWork(api, m, `${t}B`, 6000);
  const sheet = await api.post("/job-sheet-preparation", {
    jobCardNo: `JC-${t}`, category: m.box, paperType: m.artCard, artWork: [a, b].map((r) => idOf(r.artWork)),
    jobPaperSize: "23x36", quality: "Art Card", mill: "ITC", wastage: 100, printingFrontSide: front(m), printingBackSide: back,
    frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg", backImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-back.jpg",
    artWorkDetails: [a, b].map((r) => ({
      productId: m.product.id, sobNo: r.sob.sobNo, artWorkNo: `AW-${r.tag}`, clientName: m.client.name, poNo: `MPPL/PO/${r.tag}`,
      productName: m.product.name, paper: "Art Card", gsm: 300, ups: 2, orderQuantity: r.quantity, productionQty: r.quantity, pendingQty: 0,
      printingFrontSide: front(m), printingBackSide: back, frontPantoneInkCode: [m.p186], backPantoneInkCode: [], artWorkStatus: "complete",
    })),
  });
  const url = `/admin/job-sheet-preparation/update/${idOf(sheet)}`;
  const block = page.getByTestId("sheet-checks");
  const update = page.getByRole("button", { name: "Update Job Sheet Preparation" });

  // In from the list as a person does: the form goes back after a save
  const open = async () => {
    await page.goto("/admin/job-sheet-preparation");
    await page.evaluate((to) => { window.history.pushState({}, "", to); window.dispatchEvent(new PopStateEvent("popstate")); }, url);
    await expect(block).toBeVisible();
  };

  await open();
  await expect(block).toContainText("At Complete");
  // No material rules since 2026-11-17 (owner): a laminated sheet no longer warns that no rule says what it uses; as
  // saved this sheet has nothing to look at, and Complete warns of its unread PDF (below)
  await expect(block).toContainText("Nothing to look at on this sheet as it is saved");
  await page.getByLabel("Pieces in one pack row 1").fill("250");

  // One box of the three: refused, the reason shown, and the page stays
  await page.getByLabel("Separated width row 1").fill("11.5");
  await update.click();
  // Said under the empty boxes (the form checks it before it asks the server)
  await expect(page.getByText("Give all three, or leave all three empty.").first()).toBeVisible();

  await page.getByLabel("Separated length row 1").fill("18");
  await page.getByLabel("Sheets from one printed sheet row 1").fill("2");
  await update.click();
  // Saved: a success toast (its words are the server's, the title "Success" no longer shown)
  await expect(page.locator('.chakra-alert[data-status="success"]').first()).toBeVisible();

  await open();
  await expect(page.getByLabel("Separated width row 1")).toHaveValue("11.5");
  await expect(page.getByLabel("Separated length row 1")).toHaveValue("18");
  await expect(page.getByLabel("Sheets from one printed sheet row 1")).toHaveValue("2");
  await expect(page.getByLabel("Separated width row 2")).toHaveValue("");
  await expect(page.getByLabel("Pieces in one pack row 1")).toHaveValue("250");

  // Complete goes through with its warning
  await page.locator(".chakra-form-control").filter({ hasText: "Job Sheet Status" }).getByRole("button").first().click();
  await page.locator(".chakra-menu__menuitem:visible").filter({ hasText: /^Complete/ }).first().click();
  await update.click();
  // No imposed PDF read for the front it prints: Complete asks why (its inks would be asked at 1 Kg a colour)
  const ask = page.getByRole("alertdialog", { name: "Complete without the PDF?" });
  await expect(ask).toContainText("the front has no PDF read");
  await ask.getByRole("textbox", { name: "Reason" }).fill("The client sends the PDF with the next proof");
  await ask.getByRole("button", { name: "Complete with the reason" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Completed with warnings" }).first()).toBeVisible();

  await open();
  await expect(block).toContainText(/R\d\d/);
  await expect(block).toContainText("no PDF read");
  await expect(page.getByLabel("Separated width row 1")).toHaveAttribute("readonly", "");
});
