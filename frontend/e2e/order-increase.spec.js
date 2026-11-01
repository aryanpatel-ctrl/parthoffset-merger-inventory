/**
 * The sales order grows after its Job Card and MR (user decision 2026-10-23), through the screens:
 * Order Received 10,000 → 16,000 (its form: only the quantity is editable once booked) → the SOB page shows the increase → "Create supplementary MR" (the Job Card grows
 * by 1,000 sheets, a supplementary MR asks for them) → back to 10,000: "Undo the increase" → 16,000 again → Review → the RFQ list row "Order increase · from RFQ-…" →
 * Create PO from the main MR's old quotes: every supplier offered (also the one we bought from), at its rate.
 */
import { test, expect, reviewAward } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);

test("order increase: SOB panel → Create supplementary MR → Review → RFQ list → PO from the main MR's old quote", async ({ page, api, apiAs, seed }) => {
  const m = await seed.seedOrderMasters();
  const approver = await apiAs(seed.approver.token);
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
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "complete" });
  const made = await api.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  const jobCard = made.jobCard || made;

  // The main MR: approved, sent for RFQ; its paper bought on an RFQ (Mill One ₹5 selected, Mill Two ₹6)
  const mr = await api.post(`/inventory/material-requisition/simple-from-job-card/${idOf(jobCard)}`, {});
  await api.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  await approver.post(`/inventory/material-requisition/${idOf(mr)}/approve`, { comment: "approved for production" });
  await approver.post(`/inventory/material-requisition/${idOf(mr)}/send-for-rfq`).catch(() => {});
  const paper = (await api.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items.find((p) => p.itemType === "paper");
  const rfq = await api.post("/inventory/rfq", {
    materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: m.millA.id }, { supplier: m.millB.id }],
    items: [{ itemType: "paper", itemModel: paper.itemModel, item: paper.item ? idOf(paper.item) : undefined, itemName: paper.itemName, quantity: paper.toRfq, unit: paper.unit, mrItemIndex: paper.index }],
  });
  await api.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: "manual" });
  const quote = async (supplierId, rate) => (await api.post(`/inventory/rfq/${idOf(rfq)}/quote`, { supplier: supplierId, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: paper.itemName, quotedQty: paper.toRfq, unit: paper.unit, rate }] })).quote;
  const qA = await quote(m.millA.id, 5);
  await quote(m.millB.id, 6);
  // Quotation Review: the approver (another user) selects mill A and sends it for PO
  await reviewAward(api, approver, idOf(rfq), { quoteId: idOf(qA) }, { toPo: true });

  // 1. The main sales order grows; the SOB page shows the increase (nothing before it)
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await expect(page.getByLabel("Total Quantity").or(page.getByPlaceholder("Enter total quantity"))).toHaveValue("10,000");
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0);
  // The order grows the team's way (since the merge, 2026-10-29): Update Quantity on the SOB; the Order Received
  // follows it and is locked once its Job Card exists
  await api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "e2e" });
  expect((await api.get(`/order-received/${idOf(order)}`)).totalQuantity).toBe(16000);
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await expect(page.getByPlaceholder("Enter total quantity")).toHaveValue("16,000");
  const panel = page.getByRole("region", { name: "Order increase" });
  await expect(panel).toContainText("Order increased: 10,000 → 16,000 (+6,000)");
  await expect(panel).toContainText(`(UPS 6) needs 1,000 more sheets; its MR is ${mr.requisitionNo}`);

  // 2. Create supplementary MR: it opens, asking for the 1,000 sheets, linked to the main MR, reason in words
  await panel.getByRole("button", { name: "Create supplementary MR" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-requisition\/[0-9a-f]{24}/, { timeout: 15_000 });
  let incId = new URL(page.url()).pathname.split("/").pop();
  let inc = await api.get(`/inventory/material-requisition/${incId}`);
  expect(inc).toMatchObject({ mrType: "supplementary", mrStatus: "draft", orderIncrease: { from: 10000, to: 16000, sheets: 1000 } });
  expect(inc.items.map((l) => [l.itemType, l.quantity, l.unit])).toEqual([["paper", 1000, "Sheets"]]);
  await expect(page.getByText(/Order increased 10,000 → 16,000/).first()).toBeVisible();
  await expect(page.getByText(mr.requisitionNo).first()).toBeVisible();
  await expect(page.getByText("order_increase")).toHaveCount(0);
  // Back on the SOB page: done, no panel
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await expect(page.getByPlaceholder("Enter total quantity")).toHaveValue("16,000");
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0);

  // 2b. Backward: the order goes back to 10,000 → the panel offers "Undo the increase": the MR is cancelled, the Job Card back
  const jcQty = async () => (await api.get(`/job-card-generate/${idOf(jobCard)}`)).artWorkDetails?.find((a) => a.sobNo === sob.sobNo)?.orderQuantity;
  await api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 10000, batches: [], reason: "Client Change Request", remark: "e2e" });
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  const downPanel = page.getByRole("region", { name: "Order increase" });
  await expect(downPanel).toContainText("Order back down: 16,000 → 10,000");
  await expect(downPanel).toContainText(`Undo cancels ${inc.requisitionNo}`);
  await downPanel.getByRole("button", { name: "Undo the increase" }).click();
  await expect(page.getByRole("region", { name: "Order increase" })).toHaveCount(0, { timeout: 15_000 });
  expect((await api.get(`/inventory/material-requisition/${incId}`)).mrStatus).toBe("cancelled");
  expect(await jcQty()).toBe(10000);
  // Forward again: 16,000 → the panel offers the increase again → a new supplementary MR
  await api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "e2e" });
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await page.getByRole("region", { name: "Order increase" }).getByRole("button", { name: "Create supplementary MR" }).click();
  await expect(page).toHaveURL((url) => /\/inventory\/material-requisition\/[0-9a-f]{24}/.test(url.pathname) && !url.pathname.endsWith(incId), { timeout: 15_000 });
  incId = new URL(page.url()).pathname.split("/").pop();
  inc = await api.get(`/inventory/material-requisition/${incId}`);
  expect(inc.orderIncrease).toMatchObject({ from: 10000, to: 16000, sheets: 1000 });
  expect(await jcQty()).toBe(16000);

  // 3. Review → Send for RFQ → the RFQ list row points at the main MR's RFQ
  await api.post(`/inventory/material-requisition/${incId}/submit`);
  await approver.post(`/inventory/material-requisition/${incId}/approve`, { comment: "the order grew" });
  await approver.post(`/inventory/material-requisition/${incId}/send-for-rfq`);
  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  const row = page.getByRole("row").filter({ hasText: inc.requisitionNo });
  await expect(row).toContainText(`Order increase · from ${rfq.rfqNumber}`);
  await expect(row).toContainText(`more for ${mr.requisitionNo}`);

  // 4. Create PO: the main MR's quotes, every supplier (Mill One, the one we bought from, too), by rate
  await row.getByRole("button", { name: "Create PO" }).click();
  const dialog = page.getByRole("dialog", { name: /Create PO from the earlier quotes/ });
  await expect(dialog).toContainText("every supplier, at its quoted rate");
  await expect(dialog).toContainText(m.millA.name);
  await expect(dialog).toContainText(m.millB.name);
  // A row is picked by clicking it (its radio, named "Choose QT-…", shows the choice)
  await dialog.getByRole("row", { name: new RegExp(qA.quoteNumber) }).click();
  await expect(dialog.getByRole("radio", { name: `Choose ${qA.quoteNumber}` })).toBeChecked();
  await dialog.getByRole("button", { name: "Create PO" }).click();
  await expect(page).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}/, { timeout: 15_000 });
  const poId = new URL(page.url()).pathname.split("/").pop();
  const po = await api.get(`/inventory/purchase-order/${poId}`);
  expect(String(po.supplier?._id || po.supplier)).toBe(m.millA.id);
  expect(po.items.map((l) => [l.quantity, l.rate])).toEqual([[1000, 5]]);
  expect(po.remarks).toMatch(/^Order increase 10,000 → 16,000/);
});
