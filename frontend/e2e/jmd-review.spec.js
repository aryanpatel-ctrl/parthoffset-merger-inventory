/**
 * A Job Card's MR is reviewed item by item on Inventory › Review, as every MR (owner 2026-11-11): Edit, each item Approve /
 * Hold / Reject, Submit decision. Its quantities are the Job Card's: an approved item is approved for all it asks, no
 * quantity typed. Every item approved, it is approved; an item rejected (with its reason), it goes back for the Job Card
 * to be corrected.
 */
import { test, expect } from "./fixtures";

const jobCardMr = async (api, seed) => {
  await api.put("/inventory/system-settings/production.demand_review", { value: true });
  const card = await seed.seedJobCard();
  const mrs = await api.get(`/inventory/material-requisition/by-job-card/${card.id}`);
  const list = Array.isArray(mrs) ? mrs : mrs?.data ?? [];
  const demand = list.find((m) => /^JMD-/.test(m.requisitionNo)) ?? list[0];
  const full = await api.get(`/inventory/material-requisition/${demand._id}`);
  return { card, demand, items: (full?.data ?? full).items };
};

test("a Job Card's MR is approved item by item on Review, each for all the Job Card asks", async ({ page, api, seed }) => {
  const { demand, items } = await jobCardMr(api, seed);
  expect(demand.mrStatus).toBe("pending_approval");
  expect(demand.systemDemand).toBe(true);

  await page.goto("/admin/inventory/review");
  await expect(page.locator("tbody tr").filter({ hasText: demand.requisitionNo }).first()).toBeVisible({ timeout: 30_000 });
  await page.goto(`/admin/inventory/review/${demand._id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Submit decision" })).toBeDisabled();
  for (const item of items) await page.getByRole("button", { name: `Approve ${item.itemName}`, exact: true }).click();
  // No quantity to type: all of it, as the Job Card asks
  await expect(page.getByTestId("approve-fixed").first()).toContainText("as the Job Card asks");
  await expect(page.getByRole("spinbutton", { name: /^Approved quantity/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Submit decision" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByTestId("decision-summary")).toHaveText(`${items.length} approved`);
  await dialog.getByRole("button", { name: "Submit" }).click();
  await expect.poll(async () => (await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus, { timeout: 30_000 }).toMatch(/approved|partially_fulfilled/);
});

test("an item of a Job Card's MR rejected with its reason sends it back; the others stay approved", async ({ page, api, seed }) => {
  const { demand, items } = await jobCardMr(api, seed);
  const [first, ...rest] = items;
  await page.goto(`/admin/inventory/review/${demand._id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: `Reject ${first.itemName}`, exact: true }).click();
  await page.getByRole("textbox", { name: `Reason ${first.itemName}` }).fill("Extra sheets too few for the die-cut");
  for (const item of rest) await page.getByRole("button", { name: `Approve ${item.itemName}`, exact: true }).click();
  await page.getByRole("button", { name: "Submit decision" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Submit" }).click();
  await expect.poll(async () => (await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus, { timeout: 30_000 }).toBe("sent_back");
  const after = await api.get(`/inventory/material-requisition/${demand._id}`);
  const decisionOf = (name) => after.items.find((l) => l.itemName === name).review.decision;
  expect(decisionOf(first.itemName)).toBe("rejected");
  for (const item of rest) expect(decisionOf(item.itemName)).toBe("approved");
});
