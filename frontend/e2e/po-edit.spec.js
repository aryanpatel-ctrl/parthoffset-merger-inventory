/**
 * The Purchase Order page (user decisions 2026-10-23): Draft PO → Sent to supplier, view mode first with only Edit.
 * The draft is changed in edit mode (Save keeps it there), Send to supplier gives the PO number; no approval and no
 * confirmation step. The list pencil and the old /edit/:id link open edit mode. A PO from an RFQ keeps item, rate
 * and GST and cannot order more than the quotation; Cancel drops the changes. Every save is read back.
 */
import { test, expect, pillOf, noticeOf, reviewAward } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const field = (page, name) => page.locator(`[data-field="${name}"]`);
const firstLine = (page) => page.locator("#po-items tbody tr").first();
const directPo = (api, seed, itemName, extra = {}) => api.post("/inventory/purchase-order", {
  supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName, quantity: 100, unit: "Kg", rate: 10 }], ...extra,
});

test("draft PO: every field shown, Cancel drops edits, Edit → Save returns to the page with the new totals", async ({ page, api, seed }) => {
  const po = await directPo(api, seed, "Edit board");
  const poId = idOf(po);
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pillOf(page)).toHaveText("Draft");

  // Read mode: the fields the old page hid are there, an empty one shows "—"
  for (const name of ["contactPhone", "authorizedSignatory", "jobCard", "linkedRfq", "deliveryAddress", "termsAndConditions", "specialInstructions", "freightCharges", "packingCharges", "otherCharges"]) {
    await expect(field(page, name)).toBeVisible();
  }
  for (const name of ["jobCard", "authorizedSignatory", "specialInstructions", "freightCharges"]) {
    await expect(field(page, name)).toContainText("—");
  }
  // How the PO was made, instead of an empty RFQ field (2026-10-28)
  await expect(field(page, "linkedRfq")).toContainText("No RFQ · made by hand");
  await expect(page.getByRole("columnheader", { name: "Delivery" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "HSN" })).toBeVisible();
  await expect(firstLine(page)).toContainText("Edit board");

  // Cancel drops what was typed
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(/\?edit=1$/);
  await page.getByLabel("Contact person").fill("Not kept");
  await expect(pillOf(page)).toHaveText("Not saved");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).not.toHaveURL(/edit=1/);
  // View mode: only Edit (no Submit / Send / menus)
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Submit|Send to supplier|Actions/ })).toHaveCount(0);
  await expect(field(page, "contactPerson")).not.toContainText("Not kept");
  expect((await api.get(`/inventory/purchase-order/${poId}`)).contactPerson || "").not.toBe("Not kept");

  // Edit: contact, transport, quantity, rate and freight; the totals follow as typed
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Contact person").fill("Ramesh Patel");
  await page.getByLabel("Contact phone").fill("9876543210");
  const transport = page.getByLabel("Mode of transport");
  await transport.selectOption({ index: 1 });
  const transportValue = await transport.inputValue();
  await firstLine(page).getByLabel("Qty").fill("120");
  await firstLine(page).getByLabel("Rate").fill("12.5");
  await page.getByLabel("Freight (₹)").fill("150");
  // 120 × ₹12.50 = ₹1,500 + GST at the line's rate (the server's, kept on the edit) + freight ₹150
  const gst = Number((await api.get(`/inventory/purchase-order/${poId}`)).items[0].gstPercent) || 0;
  const total = 1500 + (1500 * gst) / 100 + 150;
  const totalText = `₹${total.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  await expect(page.getByText(totalText).first()).toBeVisible();
  await expect(firstLine(page)).toContainText("₹1,500.00");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  // Saved: still in edit mode, ready to send
  await expect(page.getByText("The draft PO is saved").first()).toBeVisible();
  await expect(page).toHaveURL(/edit=1/);
  await expect(page.getByRole("button", { name: "Send to supplier…" })).toBeEnabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).not.toHaveURL(/edit=1/);
  await expect(pillOf(page)).toHaveText("Draft");
  await expect(field(page, "contactPerson")).toContainText("Ramesh Patel");
  await expect(field(page, "contactPhone")).toContainText("9876543210");
  await expect(field(page, "freightCharges")).toContainText("₹150.00");
  await expect(page.getByText(totalText).first()).toBeVisible();
  const saved = await api.get(`/inventory/purchase-order/${poId}`);
  expect(saved).toMatchObject({ contactPerson: "Ramesh Patel", contactPhone: "9876543210", modeOfTransport: transportValue, freightCharges: 150, totalAmount: total, poStatus: "draft" });
  expect(saved.items[0]).toMatchObject({ itemName: "Edit board", quantity: 120, rate: 12.5 });
});

test("the list pencil and the old edit link open the same page in edit mode", async ({ page, api, seed }) => {
  // A sent PO (it has its number, so its row can be found): the pencil opens step 2 in edit mode
  const sent = await directPo(api, seed, "Pencil board", { modeOfTransport: "road" });
  const sentId = idOf(sent);
  await api.post(`/inventory/purchase-order/${sentId}/send-to-vendor`, { sendVia: "manual" });
  const poNumber = (await api.get(`/inventory/purchase-order/${sentId}`)).poNumber;
  await page.goto("/admin/inventory/purchase-order?view=all"); // every status (a bare URL opens the first filter)
  const row = page.getByRole("row").filter({ hasText: poNumber });
  // The pencil: the row action right after "View" (the shared table gives it no name)
  await row.getByRole("button", { name: "View" }).locator("xpath=following::button[1]").click();
  await expect(page).toHaveURL(new RegExp(`/inventory/purchase-order/${sentId}\\?edit=1$`));
  await expect(page.getByRole("heading", { name: poNumber })).toBeVisible();
  await expect(page.getByRole("button", { name: "Revise…" })).toBeVisible();

  // The old edit link of a draft: the draft in edit mode
  const draft = await directPo(api, seed, "Old link board");
  await page.goto(`/admin/inventory/purchase-order/edit/${idOf(draft)}`);
  await expect(page).toHaveURL(new RegExp(`/inventory/purchase-order/${idOf(draft)}\\?edit=1$`));
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(page.getByLabel("Contact person")).toBeEditable();
});

test("Send to supplier from the draft: the PO number is given, step 2; the draft step is read-only after", async ({ page, api, seed }) => {
  const po = await directPo(api, seed, "Sent board", { modeOfTransport: "road" });
  const poId = idOf(po);
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(page.getByRole("heading", { name: "Draft PO" })).toBeVisible();
  await expect(noticeOf(page)).toContainText("Draft PO (no number yet)");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  const send = page.getByRole("dialog", { name: /Send the PO to/ });
  await expect(send).toContainText("The draft gets its PO number now");
  await send.getByRole("button", { name: "Mark as sent" }).click();
  await expect(send).toBeHidden();
  const saved = await api.get(`/inventory/purchase-order/${poId}`);
  expect(saved.poStatus).toBe("sent_to_vendor");
  expect(saved.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
  await expect(page.getByRole("heading", { name: saved.poNumber })).toBeVisible();
  await expect(pillOf(page)).toHaveText("Sent to supplier");
  await expect(page.getByRole("button", { name: "View Sent to supplier" })).toHaveAttribute("aria-current", "step");
  // No approval and no confirmation step; the supplier tools come with Edit
  await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "PDF" })).toBeVisible();
  // The draft step, viewed back: Edit greyed out
  await page.getByRole("button", { name: "View Draft PO" }).click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
});

test("PO from an RFQ: item, rate and GST locked; the quantity cannot go above the quotation", async ({ page, api, apiAs, seed }) => {
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "board buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Quoted board", quantity: 100, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", itemName: "Quoted board", quantity: 100, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const quote = await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: seed.supplier.id, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Quoted board", quotedQty: 100, unit: "Kg", rate: 11 }] });
  // Quotation Review: the approver (another user) selects and sends it for PO
  const { poId } = await reviewAward(api, await apiAs(seed.approver.token), rfqId, { quoteId: idOf(quote.quote || quote), selectionReason: "only quote" }, { toPo: true });

  await page.goto(`/admin/inventory/purchase-order/${poId}?edit=1`);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(page.getByTestId("po-edit-hint")).toContainText("item, rate and GST come from the quotation");
  const line = firstLine(page);
  await expect(line).toContainText("Quoted board");
  await expect(line).toContainText("₹11.00");
  await expect(line.getByLabel("Rate")).toHaveCount(0);
  await expect(line.getByLabel("GST")).toHaveCount(0);
  await expect(line.getByLabel("Item")).toHaveCount(0);
  await expect(line.getByLabel("Type")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add item" })).toHaveCount(0);
  // The supplier is the quotation's (read-only)
  await expect(field(page, "supplier")).toContainText(seed.supplier.name);

  const transport = page.getByLabel("Mode of transport");
  if (!(await transport.inputValue())) await transport.selectOption({ index: 1 });
  await line.getByLabel("Qty").fill("150");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Row 1: the supplier quoted 100 Kg; the PO cannot order more/).first()).toBeVisible();
  // Send to supplier checks the same and lists it; the dialog does not open
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  await expect(noticeOf(page)).toContainText("To send this PO, complete: Items: Row 1: the supplier quoted 100 Kg");
  await expect(page.getByRole("dialog", { name: /Send the PO to/ })).toHaveCount(0);
  await expect(page).toHaveURL(/edit=1/);
  expect((await api.get(`/inventory/purchase-order/${poId}`)).items[0].quantity).toBe(100);

  await line.getByLabel("Qty").fill("80");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("The draft PO is saved").first()).toBeVisible();
  const saved = await api.get(`/inventory/purchase-order/${poId}`);
  expect(saved.items[0]).toMatchObject({ itemName: "Quoted board", quantity: 80, rate: 11 });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(firstLine(page)).toContainText("80");
});

test("sent PO: no confirmation step; Revise opens a revision on the Draft PO step in edit mode", async ({ page, api, seed }) => {
  const po = await directPo(api, seed, "Revised board", { modeOfTransport: "road" });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pillOf(page)).toHaveText("Sent to supplier");
  await expect(noticeOf(page)).toContainText("Goods can be received against it");
  await expect(page.getByRole("button", { name: /Record supplier confirmation|Actions/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
  await page.getByRole("button", { name: "Revise…" }).click();
  const dialog = page.getByRole("alertdialog", { name: /Revise PO-/ });
  await dialog.getByRole("textbox").fill("Rate agreed lower by phone");
  await dialog.getByRole("button", { name: "Open revision" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "View Draft PO" })).toHaveAttribute("aria-current", "step");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Discard this revision" })).toBeVisible();
  expect((await api.get(`/inventory/purchase-order/${poId}`))).toMatchObject({ poStatus: "draft", revision: 1 });
});

test("PO list: one filter button per status after the search bar, with its count; the chosen one again shows all", async ({ page, api, seed }) => {
  const po = await directPo(api, seed, "Filter board", { modeOfTransport: "road" });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNumber = (await api.get(`/inventory/purchase-order/${poId}`)).poNumber;
  const stats = await api.get("/inventory/purchase-order/stats");

  await page.goto("/admin/inventory/purchase-order?view=all");
  const group = page.getByRole("group", { name: "PO status" });
  const button = (name) => group.getByRole("button", { name: new RegExp(`^${name} \\(\\d+\\)$`) });
  await expect(group.getByRole("button")).toHaveText([
    `Draft (${stats.views.draft})`, `Sent to supplier (${stats.views.sent})`, `Partly received (${stats.views.partlyReceived})`, `On hold (${stats.views.onHold})`, `Overdue (${stats.views.overdue})`, `Received (${stats.views.received})`, `Cancelled (${stats.views.cancelled})`,
  ]);
  await expect(group.getByRole("button", { pressed: true })).toHaveCount(0);
  // Right after the search box, on the same line
  const search = await page.getByPlaceholder("Search").boundingBox();
  const first = await button("Draft").boundingBox();
  expect(Math.abs(first.y - search.y)).toBeLessThan(12);
  expect(first.x).toBeGreaterThan(search.x + search.width - 1);

  await button("Sent to supplier").click();
  await expect(page).toHaveURL(/view=sent/);
  await expect(page.getByRole("row").filter({ hasText: poNumber })).toHaveCount(1);
  await button("Draft").click();
  await expect(page).toHaveURL(/view=draft/);
  await expect(page.getByRole("row").filter({ hasText: poNumber })).toHaveCount(0);
  // The chosen button again: every PO
  await button("Draft").click();
  await expect(page).toHaveURL(/view=all/);
  await expect(page.getByRole("row").filter({ hasText: poNumber })).toHaveCount(1);
});

test("Send to supplier by email: To is the supplier's email, CC takes more addresses (checked) and goes with the send", async ({ page, api, seed }) => {
  const po = await directPo(api, seed, "Cc board", { modeOfTransport: "road" });
  // The test server has no email set up: the page is told it is, to show the email part of the popup
  await page.route("**/inventory/rfq/email-status", (route) => route.fulfill({ json: { status: true, data: { emailConfigured: true, canEmail: true, canWhatsApp: false, whatsappConfigured: false, publicUrlConfigured: true } } }));
  await page.goto(`/admin/inventory/purchase-order/${idOf(po)}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  const dialog = page.getByRole("dialog", { name: /Send the PO to/ });
  await dialog.getByRole("radio", { name: /Email only/ }).check({ force: true });
  await expect(dialog.getByTestId("po-email-to")).toHaveText("supplier@test.local");
  const cc = dialog.getByRole("textbox", { name: "CC" });
  await cc.fill("accounts@supplier.com, not-an-email");
  await expect(dialog).toContainText("Not a valid email: not-an-email");
  await expect(dialog.getByRole("button", { name: "Send email" })).toBeDisabled();
  await cc.fill("accounts@supplier.com; store@ourcompany.com");
  await expect(dialog.getByRole("button", { name: "Send email" })).toBeEnabled();
  // The CC goes with the send (the test server then refuses the email itself: not set up)
  const request = page.waitForRequest((r) => r.url().includes("/send-to-vendor") && r.method() === "POST");
  await dialog.getByRole("button", { name: "Send email" }).click();
  expect((await request).postDataJSON()).toMatchObject({ sendVia: "email", cc: ["accounts@supplier.com", "store@ourcompany.com"] });
});
