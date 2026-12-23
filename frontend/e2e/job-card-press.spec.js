/**
 * The press is chosen on Production Planning (owner 2026-11-23: the Job Card page merged into it): The job's Press lists
 * the printing machines; saved with the plan (one Save), the job is planned on it and its printing step shows it.
 */
import { test, expect } from "./fixtures";

test("Production Planning's Press lists the printing machines and saves the one chosen on the job", async ({ page, api, seed }) => {
  const t = `${Date.now() % 100000}`;
  const name = `Heidel ${t}`;
  await api.post("/machine", { machineName: name, machineType: "Printing Machine", operationKinds: ["printing"], maxColours: 4 });
  const card = await seed.seedJobCard();

  await page.goto(`/admin/manufacturing/production-planning/edit/${card.id}`);
  const press = page.getByTestId("job-card-press").getByLabel("Press");
  await expect(press).toBeVisible({ timeout: 30_000 });
  await expect(press.locator("option", { hasText: name })).toHaveCount(1);
  await press.selectOption({ label: name });
  await page.getByRole("button", { name: "Save plan" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Production plan saved" }).first()).toBeVisible();

  // Saved on the job: its own read names it, and the page shows it
  await expect.poll(async () => { const job = await api.get(`/job-card-generate/${card.id}`); return (job?.data ?? job).machineName; }, { timeout: 30_000 }).toBe(name);
  await page.reload();
  await expect(page.getByTestId("plan-job")).toContainText(name, { timeout: 30_000 });
  await expect(page.getByTestId("job-card-press").getByLabel("Press").locator("option:checked")).toHaveText(name);
});
