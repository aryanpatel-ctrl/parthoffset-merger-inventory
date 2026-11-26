/**
 * Process Inks (owner 2026-11-06): the Settings screen links each process colour to its ink item, per plant. Without it a
 * Job Card's demand can't ask C, M, Y or K, and its calculation says so where a person can fix it.
 */
import { test, expect } from "./fixtures";

test("Settings, Process Inks: a colour is linked to its ink, saved and kept after a refresh", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/process-inks");
  const cyan = page.getByTestId("ink-c").getByRole("button");
  await expect(cyan).toContainText("No ink set");
  await cyan.click();
  await page.getByPlaceholder("Search...").fill("Process Cyan");
  await page.getByRole("menuitem", { name: /Process Cyan/ }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Process inks saved" })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("ink-c").getByRole("button")).toContainText("Process Cyan");
  await expect(page.getByTestId("ink-m").getByRole("button")).toContainText("No ink set");
});

test("a Job Card's calculation says a printed colour with no ink, never skipped silently", async ({ page, seed }) => {
  const card = await seed.seedJobCard({ sheets: 500 });
  // A job's material is calculated with its Job Card (its demand follows): its Material for this job box says what was
  // not asked (the calculation box went with the material rules, 2026-11-17)
  await page.goto(`/admin/manufacturing/production-planning/edit/${card.id}`);
  await expect(page.getByTestId("job-material-warning").filter({ hasText: /no ink is set for it \(Settings, Process Inks\)/ }).first()).toBeVisible({ timeout: 30000 });
});
