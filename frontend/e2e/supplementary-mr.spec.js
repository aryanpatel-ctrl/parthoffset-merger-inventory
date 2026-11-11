/**
 * Extra material for a Job Card (wastage in make-ready): the job's own material is its Job Material Demand, made by the
 * system with the Job Card. Its page offers Create ▸ Supplementary MR, which opens the MR form for the same Job Card in
 * supplementary mode (linked to the demand, reason required).
 */
import { test, expect, pillOf } from "./fixtures";


const demandOf = async (api, jobCardId) => (await api.get(`/inventory/material-requisition/by-job-card/${jobCardId}`)).find((m) => /^JMD-/.test(m.requisitionNo));

test("a Job Card's demand → Create ▸ Supplementary MR → the form opens linked to it", async ({ page, api, seed }) => {
  const jc = await seed.seedJobCard();
  const demand = await demandOf(api, jc.id);
  const mrId = demand._id; const mrNumber = demand.requisitionNo;

  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(pillOf(page)).toHaveText("Approved"); // the requester sees the outcome (user decision 2026-10-26)
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("menuitem", { name: "Supplementary MR (extra material)" }).click();

  await expect(page).toHaveURL(new RegExp(`/material-requisition/new\\?jobCardId=${jc.id}`));
  // The form knows this Job Card already has its demand and asks why the extra material is needed
  await expect(page.getByText(`This Job Card already has ${mrNumber}`)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Why is it needed?")).toBeVisible();
});

test("supplementary MR asks only the extra quantity: 150 wastage sheets of the Job Card's own paper", async ({ page, api, seed }) => {
  const jc = await seed.seedJobCard({ sheets: 1000 });
  // The job's demand, made with the Job Card: its paper named and linked like every receipt
  const mainId = (await demandOf(api, jc.id))._id;

  await page.goto(`/admin/inventory/material-requisition/${mainId}`);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("menuitem", { name: "Supplementary MR (extra material)" }).click();
  await expect(page.getByText("From Job Card · enter the extra quantity")).toBeVisible({ timeout: 15_000 });

  // The Job Card's line is there, its quantity blank and typed (the demand's 1,000 are not asked again)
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

  // Saved: a supplementary MR of 150 sheets of the same paper item as the demand (so it meets the same stock)
  await expect.poll(async () => {
    const list = await api.get(`/inventory/material-requisition/by-job-card/${jc.id}`);
    const mrs = Array.isArray(list.data) ? list.data : list.data?.data || list;
    const supp = (Array.isArray(mrs) ? mrs : []).find((m) => m.mrType === "supplementary");
    return supp ? `${supp.items.length}|${supp.items[0].itemName}|${supp.items[0].quantity}|${supp.supplementaryReason?.category}` : "none";
  }, { timeout: 15_000 }).toBe("1|Art Card - 300 GSM - ITC|150|wastage");
});
