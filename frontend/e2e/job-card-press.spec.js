/**
 * The press is chosen on the Job Card form (owner 2026-11-11: "we are not going to the floor at this step"): the header's
 * Press lists the printing machines; a choice is saved at once on the job, which is planned on it.
 */
import { test, expect } from "./fixtures";

test("the Job Card form's Press lists the printing machines and saves the one chosen on the job", async ({ page, api, seed }) => {
  const t = `${Date.now() % 100000}`;
  const name = `Heidel ${t}`;
  await api.post("/machine", { machineName: name, machineType: "Printing Machine" });
  const card = await seed.seedJobCard();

  await page.goto(`/admin/job-card-generate/update/${card.id}`);
  const press = page.getByTestId("job-card-press").getByLabel("Press");
  await expect(press).toBeVisible({ timeout: 30_000 });
  // Printing machines only
  await expect(press.locator("option", { hasText: name })).toHaveCount(1);
  await press.selectOption({ label: name });
  await expect(page.getByText(`Press: ${name}`).first()).toBeVisible({ timeout: 30_000 });

  // Saved on the job: its own read names it
  const job = await api.get(`/job-card-generate/${card.id}`);
  expect((job?.data ?? job).machineName).toBe(name);
  // The form shows it when opened again
  await page.reload();
  await expect(page.getByTestId("job-card-press").getByLabel("Press")).toHaveValue(/.+/, { timeout: 30_000 });
  await expect(page.getByTestId("job-card-press").getByLabel("Press").locator("option:checked")).toHaveText(new RegExp(name));
});
