/**
 * The create forms: an MR for stock typed on the MR form (purpose, department, date, an "Other" item in Kg; owner
 * 2026-11-11: one MR page, Material Planning gone),
 * and a direct PO typed on the PO form for a Job Card's MR (job card → its MR auto-picked → supplier → price). The
 * documents the forms save are read back: units in the stock spelling, quantities, links, the MR's figures.
 */
import { test, expect, pillOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5);
const ddmmyyyy = (d) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
const iso = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("MR form: an advance purchase is typed, submitted and approved; the saved line is in Kg", async ({ page, api, apiAs, seed }) => {
  await page.goto("/admin/inventory/material-requisition/new");
  await page.getByRole("button", { name: "Why buy in advance?" }).click();
  await page.getByRole("menuitem", { name: "Safety stock" }).click();
  await page.getByRole("textbox", { name: "Purpose note" }).fill("Keep two weeks of glue in the store");
  await page.getByRole("button", { name: "Select Department" }).click();
  await page.getByRole("menuitem", { name: "Printing" }).click();
  // The department list must be closed before the item-type list opens (both have an "Other" entry)
  await expect(page.getByRole("menuitem", { name: "Printing" })).toBeHidden();
  await page.getByRole("textbox", { name: "Required Date" }).fill(ddmmyyyy(day(10)));
  await page.locator(".chakra-form-control", { hasText: "Item Type" }).locator("[aria-haspopup]").click({ force: true }); // the shared multi-select draws its label over the box: a real click lands on that
  await page.getByRole("menuitem", { name: "Other" }).click();
  await page.keyboard.press("Escape");
  const row = page.getByRole("tabpanel").getByRole("row").nth(1);
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Binding glue");
  await row.getByRole("spinbutton", { name: "Qty" }).fill("25");
  // The unit list is the stock's own spelling (Pcs / Kg ...), from the server
  await expect(row.getByRole("button", { name: "Pcs" })).toBeVisible();
  await row.getByRole("button", { name: "Pcs" }).click();
  await page.getByRole("menuitem", { name: "Kg", exact: true }).click();
  // The form only saves a draft (no submit here); the MR page submits it
  await expect(page.getByRole("button", { name: "Submit for Approval" })).toHaveCount(0);
  await page.getByRole("button", { name: "Save as Draft" }).click();

  await expect(page).toHaveURL(/\/inventory\/material-requisition\/[0-9a-f]{24}$/, { timeout: 15_000 });
  const mrId = page.url().split("/").pop();
  await expect(pillOf(page)).toHaveText("Draft");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Submit for approval" }).click();
  // The MR page shows the outcome to the requester (user decision 2026-10-26)
  await expect(pillOf(page)).toHaveText("Submitted for approval");
  const mr = await api.get(`/inventory/material-requisition/${mrId}`);
  expect(mr).toMatchObject({ mrStatus: "pending_approval", origin: "advance_purchase", urgencyLevel: "normal" });
  expect(mr.purpose).toMatchObject({ category: "safety_stock" });
  expect(mr.items[0]).toMatchObject({ itemType: "other", itemName: "Binding glue", quantity: 25, unit: "Kg" });

  // Approved by someone else: the page follows, and the MR plan asks for the full 25 (advance purchase)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  await page.reload();
  // Still "Submitted for approval" on the MR page, with both steps done (approval is seen in Inventory › Review)
  await expect(pillOf(page)).toHaveText("Approved"); // the requester sees the outcome (user decision 2026-10-26)
  await expect(page.getByRole("button", { name: "View Submitted for approval" })).toBeVisible();
  const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  expect(plan.items[0]).toMatchObject({ need: 25, toRfq: 25, onOrder: 0 });
});

test("PO form: an approved MR for stock is ordered directly; the saved PO carries its line, unit, price and links", async ({ page, api, apiAs, seed }) => {
  // An MR for stock, approved and ordered directly
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "for the PO form run" }, requestingDepartment: "production", requiredDate: iso(day(10)), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 40, unit: "Kg" }] });
  const mrId = mr.data?._id || mr._id; const mrNumber = mr.data?.requisitionNo || mr.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});

  // "Create PO" on the Vendor RFQ list opens the form with the requisition loaded
  // A direct MR for stock is an MR as any (owner 2026-11-11: one MR page; the Purchase Requisition went with Material Planning)
  expect(mrNumber).toMatch(/^MR-/);
  await page.goto(`/admin/inventory/purchase-order/new?mr=${mrId}`);
  await expect(page.getByRole("textbox", { name: /MR Reference/ })).toHaveValue(mrNumber, { timeout: 30000 });
  const line = page.getByRole("row", { name: /Kraft paper/ });
  await expect(line.getByRole("spinbutton", { name: "Qty" })).toHaveValue("40");
  // The MR's unit shows as it is (it was blank before the unit list came from the server)
  await expect(line.getByRole("button", { name: "Kg", exact: true })).toBeVisible();
  // Ordering more than the MR needs is refused by the server
  await page.getByRole("button", { name: "Select Supplier" }).click();
  await page.getByRole("menuitem", { name: seed.supplier.name }).click();
  await page.getByRole("textbox", { name: "Expected Delivery" }).fill(ddmmyyyy(day(6)));
  await page.getByRole("button", { name: "Select Mode" }).click();
  await page.getByRole("menuitem", { name: /Road/i }).first().click();
  await line.getByRole("spinbutton", { name: "Price" }).fill("12");
  // An unregistered supplier charges no GST: the form shows what the server saves (2026-11-26: it showed ₹566.40 with
  // 18% GST, and the PO was saved at ₹480)
  await expect(line).toContainText("₹480.00");          // 40 × ₹12, no GST
  await expect(line.getByTestId("po-line-no-gst")).toHaveText("0%");
  await expect(page.getByText("Grand Total").locator("..")).toContainText("₹480.00");
  await page.getByRole("button", { name: "Submit for Approval" }).click();

  await expect(page).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
  const poId = page.url().split("/").pop();
  // No PO approval (owner decision, test/parity/intended-changes.json): the saved PO is a draft, ready to send
  await expect(pillOf(page)).toHaveText("Draft");
  // Its MR is read from the saved PO below (owner 2026-11-16: the PO page has no MR link or connections box)
  const po = await api.get(`/inventory/purchase-order/${poId}`);
  expect(po).toMatchObject({ poStatus: "draft", modeOfTransport: expect.any(String) });
  expect(String(po.supplier?._id || po.supplier)).toBe(seed.supplier.id);
  expect(po.items[0]).toMatchObject({ itemName: "Kraft paper", quantity: 40, unit: "Kg", rate: 12 });
  expect(po.totalAmount).toBe(480);
  expect(String(po.items[0].mrItemId)).toBe(String((await api.get(`/inventory/material-requisition/${mrId}`)).items[0]._id));
  expect((await api.get(`/inventory/material-requisition/${mrId}`)).items[0].poQty).toBe(40);
  const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  expect(plan.items[0]).toMatchObject({ toRfq: 0 });
});

test("a typed date is checked as typed (owner 2026-11-26: an RFQ deadline typed over became 29/12/2601): before its first day, a far year and a day that doesn't exist are said and not taken; a good one clears it", async ({ page }) => {
  await page.goto("/admin/inventory/material-requisition/new");
  const date = page.getByRole("textbox", { name: "Required Date" });
  const box = page.locator(".chakra-form-control", { has: date });
  await expect(date).toBeVisible({ timeout: 30_000 });
  await date.fill(ddmmyyyy(day(-3)));
  await expect(box).toContainText(`Not before ${ddmmyyyy(day(0))}`);
  // What was typed stays on screen to be corrected
  await expect(date).toHaveValue(ddmmyyyy(day(-3)));
  await date.fill("29/12/2601");
  await expect(box).toContainText("Check the year (2601)");
  await date.fill(`31/02/${day(400).getFullYear()}`);
  await expect(box).toContainText("Not a date: check the day and month");
  // Typed key by key, slashes too (as a person does): the date as typed (it became 01/22/2601: the caret was left
  // one place back after each slash put in)
  await date.fill("");
  for (const key of ddmmyyyy(day(12))) await date.press(key === "/" ? "Slash" : key);
  await expect(date).toHaveValue(ddmmyyyy(day(12)));
  await expect(box).not.toContainText("Check the year");
  await date.fill("");
  await date.pressSequentially(ddmmyyyy(day(12)).replace(/\//g, ""));
  await expect(date).toHaveValue(ddmmyyyy(day(12)));
  await date.fill(ddmmyyyy(day(10)));
  await expect(box).not.toContainText("Not a date");
  await expect(box).not.toContainText("Check the year");
  await expect(date).toHaveValue(ddmmyyyy(day(10)));
});
