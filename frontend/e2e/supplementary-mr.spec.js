/**
 * Extra material for a Job Card (wastage in make-ready): the approved main MR offers Create ▸ Supplementary MR,
 * which opens the MR form for the same Job Card in supplementary mode (linked to the main MR, reason required).
 */
import { test, expect, pillOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("approved Job Card MR → Create ▸ Supplementary MR → the form opens linked to the main MR", async ({ page, api, apiAs, seed }) => {
  const jc = await seed.seedJobCard();
  const mr = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr); const mrNumber = mr.data?.requisitionNo || mr.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});

  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Approved"); // the requester sees the outcome (user decision 2026-10-26)
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("menuitem", { name: "Supplementary MR (extra material)" }).click();

  await expect(page).toHaveURL(new RegExp(`/material-requisition/new\\?jobCardId=${jc.id}`));
  // The form knows this Job Card already has its main MR and asks why the extra material is needed
  await expect(page.getByText(`This Job Card already has ${mrNumber}`)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Why is it needed?")).toBeVisible();
});

test("supplementary MR asks only the extra quantity: 150 wastage sheets of the Job Card's own paper", async ({ page, api, apiAs, seed }) => {
  const jc = await seed.seedJobCard({ sheets: 1000 });
  // The main MR, made from the Job Card as on Job Card Scheduling: the paper named and linked like every receipt
  const main = await api.post(`/inventory/material-requisition/simple-from-job-card/${jc.id}`, {});
  const mainId = idOf(main);
  await api.post(`/inventory/material-requisition/${mainId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mainId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mainId}/send-for-rfq`).catch(() => {});

  await page.goto(`/admin/inventory/material-requisition/${mainId}`);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("menuitem", { name: "Supplementary MR (extra material)" }).click();
  await expect(page.getByText("From Job Card · enter the extra quantity")).toBeVisible({ timeout: 15_000 });

  // The Job Card's line is there, its quantity blank and typed (the main MR's 1,000 are not asked again)
  const qty = page.getByPlaceholder("Qty").first();
  await expect(qty).toHaveValue("");
  await expect(qty).toBeEditable();
  await qty.fill("150");
  await page.getByRole("button", { name: "Select reason" }).click();
  await page.getByRole("menuitem", { name: /Wastage/ }).click();
  await page.getByPlaceholder("e.g. 300 sheets spoiled in make-ready on the press").fill("150 sheets spoiled in make-ready");
  await page.getByRole("button", { name: "Select Department" }).click();
  await page.getByRole("menuitem", { name: /Production/ }).first().click();
  await page.getByRole("button", { name: "Save as Draft" }).click();

  // Saved: a supplementary MR of 150 sheets of the same paper item as the main MR (so it meets the same stock)
  await expect.poll(async () => {
    const list = await api.get(`/inventory/material-requisition/by-job-card/${jc.id}`);
    const mrs = Array.isArray(list.data) ? list.data : list.data?.data || list;
    const supp = (Array.isArray(mrs) ? mrs : []).find((m) => m.mrType === "supplementary");
    return supp ? `${supp.items.length}|${supp.items[0].itemName}|${supp.items[0].quantity}|${supp.supplementaryReason?.category}` : "none";
  }, { timeout: 15_000 }).toBe("1|Art Card - 300 GSM - ITC|150|wastage");
});
