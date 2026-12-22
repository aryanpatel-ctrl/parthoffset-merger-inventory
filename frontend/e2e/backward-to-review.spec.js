/**
 * Backward from the buying side (user decision 2026-10-23, plan "flow till PO"): the buyer sends an item on
 * "Waiting to buy" back to Review with a reason; the approver decides it again; the approver can also take a send
 * back before any RFQ / PO. Neither is possible while an RFQ / PO holds the item (the server names it).
 */
import { test, expect, rowMenu } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("buyer sends back to Review; approver decides again and sends; undo send", async ({ page, pageAs, api, apiAs, seed }) => {
  const approverApi = await apiAs(seed.approver.token);
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Backward board", quantity: 10, unit: "Kg" }],
  });
  const mrId = idOf(mr);
  const number = mr.data?.requisitionNo || mr.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await approverApi.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await approverApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`);

  // RFQ page: "Waiting to buy"; the row has Send back; a reason is required
  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  await expect(page.getByRole("button", { name: /^Waiting to buy/ }).first()).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: number });
  await (await rowMenu(page, row)).getByRole("button", { name: "Send back" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("price doubled, confirm quantity");
  await dialog.getByRole("button", { name: "Send back" }).click();
  await expect(page.getByRole("row").filter({ hasText: number })).toHaveCount(0);

  // Review: step 3, under "Waiting for your decision", marked as sent back by the buyer
  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  await expect(approver.getByText("Waiting for your decision (1)")).toBeVisible();
  await expect(approver.locator("#mr-held")).toContainText("Sent back by buyer");
  await expect(approver.locator("#mr-held")).toContainText("price doubled, confirm quantity");
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await approver.getByRole("button", { name: "Approve Backward board" }).click();
  await approver.getByRole("spinbutton", { name: "Approved quantity Backward board" }).fill("6");
  await approver.getByRole("textbox", { name: "Reason Backward board" }).fill("six at the new price");
  await approver.getByRole("button", { name: "Save", exact: true }).click();
  await expect(approver.getByText(/Waiting for your decision/)).toHaveCount(0);

  // Sent again from its line; then taken back (no RFQ / PO yet), then sent again
  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await approver.getByRole("button", { name: "Send Backward board for RFQ" }).click();
  await expect(approver.getByRole("button", { name: "Undo send Backward board" })).toBeVisible();
  await approver.getByRole("button", { name: "Undo send Backward board" }).click();
  await expect(approver.getByRole("button", { name: "Send Backward board for RFQ" })).toBeVisible();
  expect((await api.get(`/inventory/material-requisition/${mrId}`)).items[0]).toMatchObject({ rfqSendPending: true, review: { decision: "approved", approvedQty: 6 } });
});
