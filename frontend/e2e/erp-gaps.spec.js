/**
 * The global-ERP gaps fixed on 2026-10-24, through the screens: Cancel an approved MR from the MR list; remove a
 * recorded quotation (the supplier waits for a quote again); remove a line from a draft RFQ; remove a line from a
 * draft PO made from an RFQ (its award is selected again on the RFQ); an overdue PO (Overdue button, "N days late",
 * Remind supplier); attachments on a PO (attach, download, remove).
 */
import { test, expect, pillOf, noticeOf, reviewAward, rowMenu } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => String(d?.data?._id || d?._id || d);

// An advance-purchase MR, approved and sent for RFQ
const approvedMr = async (api, apiAs, seed, items) => {
  const approver = await apiAs(seed.approver.token);
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "gaps" }, requestingDepartment: "production", requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: "other", itemName, quantity, unit: "Kg" })) });
  await api.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  await approver.post(`/inventory/material-requisition/${idOf(mr)}/approve`, { comment: "approved for the e2e run" });
  await approver.post(`/inventory/material-requisition/${idOf(mr)}/send-for-rfq`).catch(() => {});
  return api.get(`/inventory/material-requisition/${idOf(mr)}`);
};
const rfqFor = async (api, seed, mr, { send = true } = {}) => {
  const rfq = await api.post("/inventory/rfq", { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: mr.items.map((l, i) => ({ itemType: "other", itemName: l.itemName, quantity: l.quantity, unit: l.unit, mrItemIndex: i })) });
  if (send) await api.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: "manual" });
  return api.get(`/inventory/rfq/${idOf(rfq)}`);
};
const quoteOn = async (api, seed, rfq) => (await api.post(`/inventory/rfq/${idOf(rfq)}/quote`, {
  supplier: seed.supplier.id, validUntil: day(30), items: rfq.items.map((it, i) => ({ rfqItemIndex: i, itemName: it.itemName, quotedQty: it.quantity, unit: it.unit, rate: 12 })),
})).quote;

test("Cancel an approved MR from the MR list (reason needed); refused while an RFQ is open on it", async ({ page, api, apiAs, seed }) => {
  const mr = await approvedMr(api, apiAs, seed, [["Gap board", 50]]);
  const busy = await approvedMr(api, apiAs, seed, [["Gap glue", 20]]);
  await rfqFor(api, seed, busy);

  await page.goto("/admin/inventory/material-requisition?view=all"); // every MR, every status (one MR list, owner 2026-11-11)
  await (await rowMenu(page, page.getByRole("row").filter({ hasText: mr.requisitionNo }))).getByRole("button", { name: "Cancel MR" }).click();
  const dialog = page.getByRole("alertdialog", { name: `Cancel ${mr.requisitionNo}?` });
  await dialog.getByRole("textbox").fill("Job dropped by the client");
  await dialog.getByRole("button", { name: "Cancel MR" }).click();
  await expect(dialog).toBeHidden();
  expect((await api.get(`/inventory/material-requisition/${idOf(mr)}`)).mrStatus).toBe("cancelled");

  // An RFQ is open on the other one: refused in the dialog, naming it
  await (await rowMenu(page, page.getByRole("row").filter({ hasText: busy.requisitionNo }))).getByRole("button", { name: "Cancel MR" }).click();
  const second = page.getByRole("alertdialog", { name: `Cancel ${busy.requisitionNo}?` });
  await second.getByRole("textbox").fill("Not needed after all");
  await second.getByRole("button", { name: "Cancel MR" }).click();
  await expect(second).toContainText(/already being purchased/);
  expect((await api.get(`/inventory/material-requisition/${idOf(busy)}`)).mrStatus).toBe("approved");
});

test("Remove a recorded quotation on the RFQ page: the supplier waits for a quote again", async ({ page, api, apiAs, seed }) => {
  const mr = await approvedMr(api, apiAs, seed, [["Quote board", 40]]);
  const rfq = await rfqFor(api, seed, mr);
  const quote = await quoteOn(api, seed, rfq);
  await page.goto(`/admin/inventory/vendor-rfq/${idOf(rfq)}`);
  await expect(pillOf(page)).toHaveText("All quotes in");
  // Compare is view-only with Quotation Review (no Edit there): the quotation's ⋮ menu is on the grid itself
  await page.getByRole("button", { name: /^Actions for .*'s quotation$/ }).first().click();
  await page.getByRole("menuitem", { name: "Remove quotation…" }).click();
  const dialog = page.getByRole("alertdialog", { name: `Remove ${quote.quoteNumber}?` });
  await dialog.getByRole("textbox").fill("Rates typed wrong");
  await dialog.getByRole("button", { name: "Remove quotation" }).click();
  await expect(dialog).toBeHidden();
  const after = await api.get(`/inventory/rfq/${idOf(rfq)}`);
  expect(after.rfqStatus).toBe("sent");
  expect(after.suppliers[0]).toMatchObject({ responseStatus: "pending", quoteReceived: false });
  await expect(pillOf(page)).not.toHaveText("All quotes in");
});

test("Remove a line from a draft RFQ (it stays to buy on the MR)", async ({ page, api, apiAs, seed }) => {
  const mr = await approvedMr(api, apiAs, seed, [["Line board", 30], ["Line glue", 10]]);
  const rfq = await rfqFor(api, seed, mr, { send: false });
  await page.goto(`/admin/inventory/vendor-rfq/edit/${idOf(rfq)}`);
  await page.getByRole("button", { name: "Remove Line glue" }).click();
  await expect(page.getByRole("button", { name: "Remove Line board" })).toBeDisabled(); // an RFQ keeps one item
  await page.getByRole("button", { name: /Save Draft/ }).click();
  await expect.poll(async () => (await api.get(`/inventory/rfq/${idOf(rfq)}`)).items.map((i) => i.itemName)).toEqual(["Line board"]);
  const plan = await api.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`);
  expect(plan.items.find((p) => p.itemName === "Line glue")).toMatchObject({ rfqQty: 0, toRfq: 10 });
});

test("Remove a line from a draft PO made from an RFQ: its award is selected again; Send for PO makes a draft for it", async ({ page, api, apiAs, pageAs, seed }) => {
  const mr = await approvedMr(api, apiAs, seed, [["Po board", 30], ["Po glue", 10]]);
  const rfq = await rfqFor(api, seed, mr);
  const quote = await quoteOn(api, seed, rfq);
  // Quotation Review: the buyer sends it, the approver (another user) selects and sends it for PO
  const { csId, purchaseOrder: po } = await reviewAward(api, await apiAs(seed.approver.token), idOf(rfq), { quoteId: idOf(quote), selectionReason: "only quote" }, { toPo: true });
  await page.goto(`/admin/inventory/purchase-order/${idOf(po)}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select row 2" }).check({ force: true });
  await page.getByRole("button", { name: "Delete row" }).click();
  await page.getByLabel("Mode of transport").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await api.get(`/inventory/purchase-order/${idOf(po)}`)).items.map((l) => l.itemName)).toEqual(["Po board"]);
  const after = await api.get(`/inventory/rfq/${idOf(rfq)}`);
  expect(after.rfqStatus).toBe("closed");
  expect(after.awards.map((a) => [a.rfqItemIndex, !!a.purchaseOrder]).sort()).toEqual([[0, true], [1, false]]);
  // Its Quotation Review offers Send for PO again for the glue (the reviewer); the new draft PO opens
  const reviewer = await pageAs(seed.approver.token);
  await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
  await reviewer.getByRole("button", { name: "Send for PO" }).click();
  await reviewer.getByRole("alertdialog", { name: "Send for PO?" }).getByRole("button", { name: "Send for PO" }).click();
  await expect(reviewer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/);
  expect((await api.get(`/inventory/rfq/${idOf(rfq)}`)).awards.every((a) => a.purchaseOrder)).toBe(true);
  await page.goto(`/admin/inventory/vendor-rfq/${idOf(rfq)}`);
  await expect(pillOf(page)).toHaveText("Sent for Quotation Review");
});

test("Overdue PO: Overdue button on the PO list, days late on the PO, Remind supplier", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Late board", quantity: 20, unit: "Kg", rate: 10 }] });
  await api.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: "manual" });
  await seed.agePo(idOf(po), 3);
  const { poNumber } = await api.get(`/inventory/purchase-order/${idOf(po)}`);

  await page.goto("/admin/inventory/purchase-order?view=all"); // every status (a bare URL opens the first filter)
  await page.getByRole("button", { name: "Overdue", exact: true }).click(); // the SOB-style tabs carry no counts
  await expect(page.getByRole("row").filter({ hasText: poNumber })).toBeVisible();

  await page.goto(`/admin/inventory/purchase-order/${idOf(po)}`);
  await expect(noticeOf(page)).toContainText("Overdue: due");
  await expect(noticeOf(page)).toContainText("3 days late");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Remind supplier…" }).click();
  const dialog = page.getByRole("alertdialog", { name: new RegExp(`Remind .* about ${poNumber}`) });
  await expect(dialog).toContainText("handed over by hand");
  await dialog.getByRole("textbox").fill("Phoned: they send on Friday");
  await dialog.getByRole("button", { name: "Send reminder" }).click();
  await expect(dialog).toBeHidden();
  await expect(noticeOf(page)).toContainText("Last reminded");
  const log = (await api.get(`/inventory/purchase-order/${idOf(po)}`)).communicationLog || [];
  expect(log.some((e) => e.type === "delivery_reminder_noted" && /Friday/.test(e.detail))).toBe(true);
});

test("Attachments on a PO: attach, download, remove", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Files board", quantity: 5, unit: "Kg", rate: 10 }] });
  await page.goto(`/admin/inventory/purchase-order/${idOf(po)}`);
  const panel = page.getByRole("region", { name: "Attachments" });
  // (ERPNext's attachments row on the PO page, owner 2026-11-16: no "No files yet" line, just no file)
  await expect(panel.getByRole("group")).toHaveCount(0);
  await panel.getByTestId("attach-input").setInputFiles({ name: "Artwork spec.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 artwork") });
  await expect(panel.getByRole("group", { name: "Artwork spec.pdf" })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download Artwork spec.pdf" }).click();
  expect((await downloading).suggestedFilename()).toBe("Artwork spec.pdf");
  await panel.getByRole("button", { name: "Remove Artwork spec.pdf" }).click();
  // The app's own confirm (no browser pop-up)
  await page.getByRole("alertdialog", { name: "Remove Artwork spec.pdf?" }).getByRole("button", { name: "Remove" }).click();
  await expect(panel.getByRole("group")).toHaveCount(0);
  expect((await api.get(`/inventory/purchase-order/${idOf(po)}`)).attachments).toEqual([]);
});

test("MR list: Close (reason) → Re-open; a cancelled MR → Amend opens its draft copy", async ({ page, api, apiAs, seed }) => {
  const mr = await approvedMr(api, apiAs, seed, [["Close board", 25]]);
  await page.goto("/admin/inventory/material-requisition?view=all"); // every MR, every status (one MR list, owner 2026-11-11)
  const row = () => page.getByRole("row").filter({ hasText: mr.requisitionNo }).first();
  await (await rowMenu(page, row())).getByRole("button", { name: "Close MR" }).click();
  const close = page.getByRole("alertdialog", { name: `Close ${mr.requisitionNo}?` });
  await expect(close).toContainText("POs already with the supplier stay");
  await close.getByRole("textbox").fill("Job needs no more board");
  await close.getByRole("button", { name: "Close MR" }).click();
  await expect(close).toBeHidden();
  expect((await api.get(`/inventory/material-requisition/${idOf(mr)}`)).mrStatus).toBe("closed");
  expect((await api.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items[0]).toMatchObject({ toRfq: 0 });

  await (await rowMenu(page, row())).getByRole("button", { name: "Re-open MR" }).click();
  const reopen = page.getByRole("alertdialog", { name: `Re-open ${mr.requisitionNo}?` });
  await expect(reopen).toContainText("Job needs no more board");
  await reopen.getByRole("button", { name: "Re-open MR" }).click();
  await expect(reopen).toBeHidden();
  expect((await api.get(`/inventory/material-requisition/${idOf(mr)}`)).mrStatus).toBe("approved");

  // Cancel it, then Amend: the draft copy -1 opens in edit mode
  await (await rowMenu(page, row())).getByRole("button", { name: "Cancel MR" }).click();
  const cancel = page.getByRole("alertdialog", { name: `Cancel ${mr.requisitionNo}?` });
  await cancel.getByRole("textbox").fill("Wrong board size");
  await cancel.getByRole("button", { name: "Cancel MR" }).click();
  await expect(cancel).toBeHidden();
  await (await rowMenu(page, row())).getByRole("button", { name: "Amend MR" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-requisition\/[0-9a-f]{24}\?edit=1/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: `${mr.requisitionNo}-1` })).toBeVisible();
  await expect(pillOf(page)).toContainText(/Draft|Not saved/);
});

test("Draft PO: Save works with Mode of transport empty; Send to supplier marks it and lists it", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Save board", quantity: 5, unit: "Kg", rate: 10 }] });
  await page.goto(`/admin/inventory/purchase-order/${idOf(po)}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Freight (₹)").fill("25");
  // The draft came with the default mode of transport (road); taken off, Save still works
  await expect(page.getByLabel("Mode of transport")).toHaveValue("road");
  await page.getByLabel("Mode of transport").selectOption({ index: 0 });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("The draft PO is saved").first()).toBeVisible();
  await expect(page.getByText("Mode of transport is required")).toHaveCount(0);
  expect(Number((await api.get(`/inventory/purchase-order/${idOf(po)}`)).freightCharges)).toBe(25);
  // Send: now it is checked, marked on the field and listed in the notice
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  await expect(noticeOf(page)).toContainText("To send this PO, complete: Mode of transport");
  await expect(page.getByText("Mode of transport is required to send").first()).toBeVisible();
});
