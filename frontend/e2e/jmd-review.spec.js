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
  // Approved as the Job Card asks unless the reviewer approves less (owner 2026-11-23: with why, in Stock ▸ or here)
  await expect(page.getByRole("spinbutton", { name: /^Approved quantity/ }).first()).toHaveValue(String(items[0].quantity));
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

test("Review: Stock ▸ shows only this item in the store and decides the line (owner 2026-11-23): approve less than asked with why, from stock and buy adding up, each figure checked; saved, the line's decision follows; it holds nothing", async ({ page, api, seed }) => {
  const { demand, items } = await jobCardMr(api, seed);
  const first = items[0];
  const asked = Number(first.quantity);
  const less = Math.max(1, Math.floor(asked * 0.8));
  await page.goto(`/admin/inventory/review/${demand._id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: `Stock of ${first.itemName}` }).click({ timeout: 30_000 });
  const popup = page.getByTestId("line-stock-popup");
  await expect(popup.getByTestId("line-stock-head")).toContainText(demand.requisitionNo);
  // Only this item in the store: no other jobs, nothing coming, no usage
  await expect(popup.getByTestId("line-stock-totals")).toContainText("In the store");
  await expect(popup.getByTestId("line-stock-totals")).toContainText("Free to take for this line");
  for (const gone of ["line-stock-coming", "line-stock-others", "line-stock-usage"]) await expect(popup.getByTestId(gone)).toHaveCount(0);
  // The decision: Approve starts at what was asked; more than asked is said
  const choice = popup.getByTestId("line-stock-choice");
  await expect(choice.getByLabel("Approve")).toHaveValue(String(asked));
  await choice.getByLabel("Approve").fill(String(asked + 1));
  await expect(choice.getByTestId("line-stock-problems")).toContainText("no more than the");
  // Less than asked: why is asked; none from stock, all of it bought (Buy follows)
  await choice.getByLabel("Approve").fill(String(less));
  await choice.getByLabel("From stock").fill("0");
  await expect(choice.getByLabel("Buy")).toHaveValue(String(less));
  await expect(choice.getByTestId("line-stock-problems")).toContainText("Choose a reason");
  // Use this waits until what is listed in red is put right (blocked buttons explain on hover)
  await expect(popup.getByRole("button", { name: "Use this" })).toBeDisabled();
  await expect(popup).toBeVisible();
  await choice.getByLabel("Why less").selectOption({ label: "Enough for the job" });
  await expect(choice.getByTestId("line-stock-problems")).toHaveCount(0);
  await popup.getByRole("button", { name: "Use this" }).click();
  await expect(popup).toHaveCount(0, { timeout: 30_000 });
  // The line's decision follows: approved for that much
  await expect(page.getByRole("spinbutton", { name: `Approved quantity ${first.itemName}` })).toHaveValue(String(less));
  // Opened again: the choice is kept
  await page.getByRole("button", { name: `Stock of ${first.itemName}` }).click();
  await expect(page.getByTestId("line-stock-choice").getByLabel("Approve")).toHaveValue(String(less));
  await expect(page.getByTestId("line-stock-choice").getByLabel("From stock")).toHaveValue("0");
  await page.getByTestId("line-stock-popup").getByRole("button", { name: "Cancel" }).click();
  // Looking and choosing held nothing: the MR is still waiting for its review
  expect((await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus).toBe("pending_approval");
});

test("Review: Stock ▸ lists the other papers of the line's Paper Type in stock (owner 2026-11-23); one taken, with why, is its own line that follows the line; approved together", async ({ page, api, seed }) => {
  const { demand, items } = await jobCardMr(api, seed);
  const paper = items.find((l) => l.itemType === "paper");
  const other = await seed.seedOtherPaper({ itemId: paper.item?._id ?? paper.item });
  expect(other.id).toBeTruthy();
  const asked = Number(paper.quantity);
  const take = Math.max(1, Math.min(300, Math.floor(asked / 2)));
  await page.goto(`/admin/inventory/review/${demand._id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: `Stock of ${paper.itemName}` }).click({ timeout: 30_000 });
  const popup = page.getByTestId("line-stock-popup");
  const list = popup.getByTestId("line-stock-others-paper");
  await expect(list).toContainText("in the store", { timeout: 30_000 });
  await expect(list.getByTestId("line-stock-other-paper").filter({ hasText: other.name })).toBeVisible();
  // Taken: this paper's own part follows (nothing from stock, the rest bought); why is asked
  const choice = popup.getByTestId("line-stock-choice");
  await choice.getByLabel("From stock").fill("0");
  await list.getByLabel(`Take ${other.name}`).fill(String(take));
  await expect(choice.getByTestId("line-stock-alt-total")).toContainText(String(take));
  await expect(choice.getByLabel("Buy")).toHaveValue(String(asked - take));
  await expect(choice.getByTestId("line-stock-problems")).toContainText("Why another paper? Choose a reason");
  await list.getByLabel("Why another paper").selectOption({ label: "Same paper, bigger size (cut down)" });
  await expect(choice.getByTestId("line-stock-problems")).toHaveCount(0);
  await popup.getByRole("button", { name: "Use this" }).click();
  await expect(popup).toHaveCount(0, { timeout: 30_000 });
  // The line approved for its own part; the other paper a line of its own that follows it
  await expect(page.getByRole("spinbutton", { name: `Approved quantity ${paper.itemName}` })).toHaveValue(String(asked - take));
  await expect(page.getByTestId("decision-instead").filter({ hasText: `Instead of ${paper.itemName}` })).toBeVisible({ timeout: 30_000 });
  for (const item of items.filter((l) => l !== paper)) await page.getByRole("button", { name: `Approve ${item.itemName}`, exact: true }).click();
  await page.getByRole("button", { name: "Submit decision" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Submit" }).click();
  await expect.poll(async () => (await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus, { timeout: 30_000 }).toMatch(/approved|partially_fulfilled/);
  const after = await api.get(`/inventory/material-requisition/${demand._id}`);
  const taken = after.items.find((l) => l.alternativeOf);
  expect(taken).toMatchObject({ itemName: other.name, quantity: take });
  expect(taken.review.decision).toBe("approved");
});

test("Review: Stock ▸ Coming in (owner 2026-11-23) shows a PO promised to another job with that job; taking part of it asks why, then counts for this job and the rest stays the other job's", async ({ page, api, seed }) => {
  const a = await jobCardMr(api, seed);
  const b = await jobCardMr(api, seed);
  const aPaper = a.items.find((l) => l.itemType === "paper");
  const bPaper = b.items.find((l) => l.itemType === "paper");
  const po = await seed.seedIncoming({ itemId: aPaper.item?._id ?? aPaper.item, mrLineId: aPaper._id, quantity: 500, days: 3 });
  expect(po.number).toBeTruthy();
  await page.goto(`/admin/inventory/review/${b.demand._id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: `Stock of ${bPaper.itemName}` }).click({ timeout: 30_000 });
  const popup = page.getByTestId("line-stock-popup");
  const coming = popup.getByTestId("line-stock-coming-in");
  await expect(coming).toContainText("Coming in (next 7 days)", { timeout: 30_000 });
  const row = coming.getByTestId("line-stock-incoming").filter({ hasText: po.number });
  await expect(row).toContainText(a.card.jobCardNo);
  await expect(row).toContainText("500");
  // Another job's: why is asked first
  await row.getByRole("spinbutton").fill("200");
  await row.getByRole("button", { name: "Take for this job" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Say why it is taken from" }).first()).toBeVisible();
  await coming.getByLabel("Why take it").selectOption({ label: "Urgent order for the client" });
  await row.getByRole("button", { name: "Take for this job" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Taken for this job" }).first()).toBeVisible({ timeout: 30_000 });
  // Now 200 for this job, 300 still the other job's
  await expect(coming.getByTestId("line-stock-incoming").filter({ has: page.getByText("for this job", { exact: true }) })).toContainText("200");
  await expect(coming.getByTestId("line-stock-incoming").filter({ hasText: a.card.jobCardNo })).toContainText("300");
});

test("an item the Job Card adds after its MR is approved (owner 2026-11-23): the MR stays approved, the item waits on Review, said as from the Job Card; approved there, the MR is still approved", async ({ page, api, seed }) => {
  const { card, demand, items } = await jobCardMr(api, seed);
  await api.post(`/inventory/material-requisition/${demand._id}/review-lines`, { lines: items.map((l) => ({ lineId: l._id, decision: "approved" })) });
  expect((await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus).toBe("approved");
  const options = await api.get("/job-card-generate/material-options");
  const pick = (Array.isArray(options) ? options : options?.data ?? []).find((o) => !items.some((l) => String(l.item?._id ?? l.item) === String(o._id)) && o.itemType !== "paper");
  await api.post(`/job-card-generate/${card.id}/materials`, { itemId: pick._id, quantity: 2 });
  const after = await api.get(`/inventory/material-requisition/${demand._id}`);
  expect(after.mrStatus).toBe("approved");
  expect(after.items.find((l) => l.itemName === pick.name).review).toMatchObject({ decision: "pending", jobCard: true });

  await page.goto("/admin/inventory/review");
  await page.getByText(/^In process/).first().click();
  await expect(page.locator("tbody tr").filter({ hasText: demand.requisitionNo }).first()).toBeVisible({ timeout: 30_000 });
  await page.goto(`/admin/inventory/review/${demand._id}`);
  const row = page.getByRole("row", { name: new RegExp(pick.name) }).first();
  await expect(row).toContainText("From the Job Card", { timeout: 30_000 });
  await expect(page.locator("[data-notice]")).toContainText("The Job Card added or asks more of 1 item after this MR was approved");
  await expect(page.locator("[data-notice]")).not.toContainText("rejected item");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: `Approve ${pick.name}`, exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await api.get(`/inventory/material-requisition/${demand._id}`)).items.find((l) => l.itemName === pick.name).review.decision, { timeout: 30_000 }).toBe("approved");
  expect((await api.get(`/inventory/material-requisition/${demand._id}`)).mrStatus).toBe("approved");
});
