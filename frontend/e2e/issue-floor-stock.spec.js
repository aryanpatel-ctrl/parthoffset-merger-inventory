/**
 * Floor stock is used at the Production Entry, not issued (owner 2026-11-11, the SAP production supply area): with the
 * switch on, the Material Issue form shows a job's ink as "Used at Production Entry", with no quantity and no From, and
 * issues only the store items; the server refuses an ink on a slip.
 */
import { test, expect } from "./fixtures";

const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const idOf = (d) => d?.data?._id || d?._id;
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("a job's ink is used at the Production Entry: the Material Issue form issues only its store items", async ({ page, api, apiAs, seed }) => {
  await api.put("/inventory/system-settings/stock.floor_use_at_entry", { value: true });
  const ink = `Floor Cyan ${Date.now() % 100000}`;
  await seed.seedStock({ itemName: ink, quantity: 5, rate: 450, unit: "Kg", batchNumber: "FC1", itemType: "ink" });
  await seed.seedStock({ itemName: "Floor test board", quantity: 50, rate: 10, unit: "Kg", batchNumber: "FB1" });
  const jc = await seed.seedJobCard();
  await seed.jobCardStage(jc.id, "released");
  // Extra material for the running job: an ink (the Floor tick, as every ink) and a store item
  const made = await api.post("/inventory/material-requisition", {
    origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "colour correction" }, requestingDepartment: "production", requiredDate: day(5),
    items: [{ itemType: "ink", itemName: ink, quantity: 1, unit: "Kg" }, { itemType: "other", itemName: "Floor test board", quantity: 10, unit: "Kg" }],
  });
  const mrId = idOf(made); const mrNumber = made.data?.requisitionNo || made.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "for the e2e run" });
  const places = rowsOf(await api.get(`/inventory/material-issue/places?materialRequisition=${mrId}`));
  expect(places.map((p) => p.atEntry)).toEqual([true, false]);

  await page.goto("/admin/inventory/material-issue/new");
  await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
  await page.getByRole("menuitem", { name: jc.jobCardNo }).click();
  await page.getByRole("button", { name: "Select MR" }).click();
  await page.getByRole("menuitem", { name: mrNumber }).click();
  const inkRow = page.getByRole("row", { name: new RegExp(ink) }).first();
  await expect(inkRow).toContainText("Used at Production Entry", { timeout: 30_000 });
  await expect(inkRow.getByRole("spinbutton")).toHaveCount(0);
  await expect(inkRow.getByRole("combobox")).toHaveCount(0);
  await expect(inkRow).toContainText("On the floor");
  const boardRow = page.getByRole("row", { name: /Floor test board/ }).first();
  await expect(boardRow.getByRole("spinbutton")).toHaveCount(1);
  await expect(boardRow.getByRole("combobox", { name: "Issue Floor test board from" })).toHaveCount(1);
});
