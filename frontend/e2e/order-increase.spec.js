/**
 * The sales order grows after its Job Card (user decision 2026-10-23), through the screens. The job runs on its Job
 * Material Demand, so no MR is raised: SOB 10,000 → 16,000 → the SOB page shows the increase → "Update the Job Card"
 * (the Job Card grows by 1,000 sheets of paper and its demand with it; what stock can't cover is sent for RFQ from its review) →
 * back to 10,000: "Undo the increase" puts the Job Card and its demand back → 16,000 again.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);

test("order increase on a demand job: SOB panel → Update the Job Card → its demand grows; back down → Undo puts both back", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `OI${Date.now() % 100000}`;

  // Order Received → SOB → ArtWork → Job Sheet → Job Card (the API the screens use)
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id],
    category: m.box, paperType: m.artCard, poNo: `MPPL/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm: 300, totalQuantity: 10000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false",
    artWorkNumber: `AW-${tag}`, extraNotes: "Paracetamol carton",
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobRes = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [m.p186] };
  const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", printingFrontSide: front, printingBackSide: back,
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
  const sheet = await api.post("/job-sheet-preparation", {
    jobCardNo: `JC-${tag}`, category: m.box, paperType: m.artCard, artWork: [idOf(artWork)],
    jobPaperSize: "23x36", jobSheetQuantity: "1667", quality: "Art Card", mill: "ITC", totalSheet: 1750, wastage: 83,
    printingFrontSide: front, printingBackSide: back,
    frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg", // required since the merge (team rule)
    artWorkDetails: [{
      productId: m.product.id, sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: m.client.name, poNo: `MPPL/PO/${tag}`,
      productName: m.product.name, paper: "Art Card", gsm: 300, ups: 6, orderQuantity: 10000, productionQty: 10000, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [m.p186], backPantoneInkCode: [], artWorkStatus: "complete",
    }],
  });
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "complete", withoutPdfReason: "No imposed PDF in this test" });
  const made = await api.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  const jobCard = made.jobCard || made;

  // The job's demand, made with the Job Card: its paper as the Job Card asks it
  const demandOf = async () => (await api.get(`/inventory/material-requisition/by-job-card/${idOf(jobCard)}`)).find((x) => /^JMD-/.test(x.requisitionNo));
  const paperOf = (d) => d.items.filter((l) => l.itemType === "paper").reduce((t, l) => t + Number(l.quantity), 0);
  const demand = await demandOf();
  expect(demand.mrStatus).toBe("approved");
  const paperBefore = paperOf(demand);
  expect(paperBefore).toBeGreaterThan(0);
  const jcQty = async () => (await api.get(`/job-card-generate/${idOf(jobCard)}`)).artWorkDetails?.find((a) => a.sobNo === sob.sobNo)?.orderQuantity;

  // 1. The sales order grows; the SOB page shows the increase (nothing before it)
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  const totalQty = page.getByText("Total Quantity", { exact: true }).first().locator("xpath=ancestor::div[contains(@class,'chakra-form-control')][1]").locator("input");
  await expect(totalQty).toHaveValue(/^10,?000$/, { timeout: 30000 });
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0);
  await api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "e2e" });
  expect((await api.get(`/order-received/${idOf(order)}`)).totalQuantity).toBe(16000);
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await expect(totalQty).toHaveValue(/^16,?000$/, { timeout: 30000 });
  const panel = page.getByRole("region", { name: "Order increase" });
  await expect(panel).toContainText("Order increased: 10,000 → 16,000 (+6,000)");
  await expect(panel).toContainText(`(UPS 6) needs 1,000 more sheets; its demand is ${demand.requisitionNo}`);
  await expect(panel).toContainText("its MR grows with it");
  await expect(panel).toContainText("No new MR is made");

  // 2. Update the Job Card: it and its demand grow; no MR is raised
  await panel.getByRole("button", { name: "Update the Job Card" }).click();
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0, { timeout: 15_000 });
  expect(await jcQty()).toBe(16000);
  expect(paperOf(await demandOf())).toBe(paperBefore + 1000);
  const mrs = await api.get(`/inventory/material-requisition/by-job-card/${idOf(jobCard)}`);
  expect(mrs.filter((x) => x.mrType === "supplementary")).toHaveLength(0);

  // 3. Back down to 10,000: Undo puts the Job Card and its demand back
  await api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 10000, batches: [], reason: "Client Change Request", remark: "e2e" });
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  const downPanel = page.getByRole("region", { name: "Order increase" });
  await expect(downPanel).toContainText("Order back down: 16,000 → 10,000");
  await expect(downPanel).toContainText("Undo puts");
  await expect(downPanel).toContainText("its Job Material Demand back to 10,000");
  await downPanel.getByRole("button", { name: "Undo the increase" }).click();
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0, { timeout: 15_000 });
  expect(await jcQty()).toBe(10000);
  expect(paperOf(await demandOf())).toBe(paperBefore);

  // 4. Forward again: the same button grows them again
  await api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "e2e" });
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await page.getByRole("region", { name: "Order increase" }).getByRole("button", { name: "Update the Job Card" }).click();
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0, { timeout: 15_000 });
  expect(await jcQty()).toBe(16000);
  expect(paperOf(await demandOf())).toBe(paperBefore + 1000);
});
