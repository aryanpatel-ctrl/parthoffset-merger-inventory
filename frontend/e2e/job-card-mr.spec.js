/**
 * A Job Card's MR is made by its Create MR (owner 2026-11-11; on its Production Plan since 2026-11-19): with the switch
 * on (System Settings), a Job Card has no MR until Create MR is pressed; made, it holds all the material the Job Card
 * works out, is on the one MR page, and waits on Review. The Production Planning row's icon then opens it.
 */
import { test, expect } from "./fixtures";

const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);

test("a Job Card's Create MR makes its MR, on the MR page and waiting on Review", async ({ page, api, seed }) => {
  await api.put("/inventory/system-settings/production.demand_on_button", { value: true });
  await api.put("/inventory/system-settings/production.demand_review", { value: true });
  const card = await seed.seedJobCard();
  const number = card.jobCardNo;
  expect(rowsOf(await api.get(`/inventory/material-requisition/by-job-card/${card.id}`))).toHaveLength(0);
  const doc = await api.get(`/job-card-generate/${card.id}`);
  expect((doc?.data ?? doc).demandStatus).toBe("draft");

  await page.goto(`/admin/manufacturing/production-planning/edit/${card.id}`);
  await expect(page.getByTestId("plan-steps")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create MR" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "MR made" }).first()).toBeVisible();
  // One step, one button: made, Create MR is gone and the plan names its MR
  await expect(page.getByRole("button", { name: "Create MR" })).toHaveCount(0);
  await expect(page.getByTestId("plan-steps")).toHaveAttribute("data-step", "2");
  const mrs = rowsOf(await api.get(`/inventory/material-requisition/by-job-card/${card.id}`));
  expect(mrs).toHaveLength(1);
  expect(mrs[0].mrStatus).toBe("pending_approval");
  expect(mrs[0].items.length).toBeGreaterThan(0);

  // Made: the Production Planning row opens it (the list makes none)
  await page.goto("/admin/manufacturing/production-planning");
  const row = page.locator("tbody tr").filter({ hasText: number }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row.getByRole("button", { name: "Create MR" })).toHaveCount(0);
  await row.getByRole("button", { name: "Open its MR" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/inventory/material-requisition/${mrs[0]._id}$`));
  // On the one MR page, and on Review
  await page.goto("/admin/inventory/material-requisition");
  await page.getByRole("group", { name: "MR status" }).getByRole("button", { name: /^Submitted for approval/ }).click();
  await expect(page.locator("tbody tr").filter({ hasText: mrs[0].requisitionNo }).first()).toBeVisible({ timeout: 30_000 });
  await page.goto("/admin/inventory/review");
  await expect(page.locator("tbody tr").filter({ hasText: mrs[0].requisitionNo }).first()).toBeVisible({ timeout: 30_000 });
});
