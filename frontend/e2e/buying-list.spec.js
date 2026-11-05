/**
 * Floor material is bought by the factory, not by a job (owner 2026-11-05): a job's ink shortage never goes to RFQ. It shows
 * on one Buying List row per item, however many jobs, and that row makes one Advance MR. Typed key by key, as a person works.
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const button = (page, name) => page.getByRole("button", { name, exact: true });

test("two jobs short of one ink: To RFQ 0 on the MR, one Buying List row, one Advance MR, then nothing left to buy", async ({ page, pageAs, api, seed }) => {
  await seed.seedStock({ itemName: "Buying Cyan", quantity: 1, rate: 450, unit: "Kg", batchNumber: "B1", itemType: "ink" });
  const jobMr = async (quantity) => {
    const card = await seed.seedJobCard();
    const made = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: card.id, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "ink", itemName: "Buying Cyan", quantity, unit: "Kg" }] });
    await api.post(`/inventory/material-requisition/${idOf(made)}/submit`);
    await api.post(`/inventory/material-requisition/${idOf(made)}/approve`, { comment: "as asked" });
    return idOf(made);
  };
  await jobMr(5);
  const second = await jobMr(3);

  await test.step("The MR says what is on the Buying List, and asks no RFQ", async () => {
    const approver = await pageAs(seed.approver.token);
    await approver.goto(`/admin/inventory/review/${second}`);
    await expect(approver.getByTestId("on-buying-list")).toHaveText("3 on Buying List", { timeout: 30000 });
    await expect(approver.getByRole("button", { name: /Send for RFQ/ })).toHaveCount(0);
  });

  await test.step("One row for both jobs: 5 + 3 less the 1 Kg in stock", async () => {
    await page.goto("/admin/inventory/low-stock");
    await expect(page.getByRole("heading", { name: "Buying List" })).toBeVisible();
    const row = page.getByTestId("low-stock-row").filter({ hasText: "Buying Cyan" });
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId("short-for-jobs")).toBeVisible();
    await expect(row.getByRole("spinbutton", { name: "Quantity Buying Cyan" })).toHaveValue("7");
  });

  let mrId;
  await test.step("The buyer raises it to 50 and makes one draft Advance MR", async () => {
    const qty = page.getByRole("spinbutton", { name: "Quantity Buying Cyan" });
    await qty.selectText();
    await qty.pressSequentially("50");
    await page.getByRole("checkbox", { name: "Tick Buying Cyan" }).check({ force: true });
    await button(page, "Create MR (1 item)").click();
    await expect(page).toHaveURL(/\/admin\/inventory\/material-requisition\/[0-9a-f]{24}/);
    mrId = page.url().match(/material-requisition\/([0-9a-f]{24})/)[1];
    const mr = await api.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.origin).toBe("advance_purchase");
    expect(mr.items).toHaveLength(1);
    expect(mr.items[0]).toMatchObject({ itemName: "Buying Cyan", quantity: 50 });
  });

  await test.step("The list is empty: the draft already asks for it, so nothing is bought twice", async () => {
    await page.goto("/admin/inventory/low-stock");
    await expect(button(page, "To buy (0)")).toBeVisible();
    await expect(page.getByTestId("low-stock-row")).toHaveCount(0);
    await expect(page.getByText(/Nothing to buy/)).toBeVisible();
  });
});
