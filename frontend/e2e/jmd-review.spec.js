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

test("Review: each line's Stock ▸ opens what the reviewer needs to decide (owner 2026-11-19): where the item is, coming, other jobs, usage; it holds nothing", async ({ page, api, seed }) => {
  const { demand, items } = await jobCardMr(api, seed);
  await page.goto(`/admin/inventory/review/${demand._id}`);
  await page.getByRole("button", { name: `Stock of ${items[0].itemName}` }).click({ timeout: 30_000 });
  const popup = page.getByTestId("line-stock-popup");
  await expect(popup.getByTestId("line-stock-head")).toContainText(demand.requisitionNo);
  await expect(popup.getByTestId("line-stock-totals")).toContainText("Free now");
  for (const part of ["line-stock-lots", "line-stock-coming", "line-stock-others", "line-stock-usage"]) await expect(popup.getByTestId(part)).toBeVisible();
  await expect(popup.getByTestId("line-stock-lots")).toContainText(/Store|None of it in stock/);
  // 5. The reviewer's decision: all of it bought (none from stock); the buy fills in; saved, it is kept
  const choice = popup.getByTestId("line-stock-choice");
  await choice.getByLabel("Take from stock").fill("0");
  await expect(choice.getByTestId("line-stock-buy")).toContainText(Number(items[0].quantity).toLocaleString("en-IN"));
  await popup.getByRole("button", { name: "Use this" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Your choice is saved" }).first()).toBeVisible();
  await expect(popup).toHaveCount(0);
  await page.getByRole("button", { name: `Stock of ${items[0].itemName}` }).click();
  await expect(page.getByTestId("line-stock-choice").getByLabel("Take from stock")).toHaveValue("0");
  await page.getByTestId("line-stock-popup").getByRole("button", { name: "Cancel" }).click();
  // Looking and choosing held nothing: the MR is still waiting for its review
  expect((await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus).toBe("pending_approval");
});
