/**
 * The Job Card's header on Production Planning, as the floor knows it (owner 2026-11-23: the Job Card page merged into
 * Production Planning, its header the same): the Sheet Size is the Paper Size divided as the cut's picture shows it (its
 * columns divide L, its rows B; the L-shape has no one size); Extra Sheet on, its sheets give the Total Job Sheet Qty and
 * the Paper Sheet Qty; one Save plan keeps them; the old Job Card address opens it.
 */
import { test, expect } from "./fixtures";

const said = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const inputsOf = (page, label) => page.getByTestId("plan-job-header").getByText(label, { exact: false }).first()
  .locator("xpath=ancestor::div[contains(@class,'chakra-form-control')][1]").locator("input");

test("Production Planning shows the Job Card's header: the cut gives the Sheet Size, Extra Sheet the totals; one Save plan keeps them; the old address opens it", async ({ page, api, seed }) => {
  const card = await seed.seedJobCard();
  await page.goto(`/admin/job-card-generate/update/${card.id}`);
  await expect(page).toHaveURL(new RegExp(`/manufacturing/production-planning/edit/${card.id}$`));
  await expect(page.getByTestId("edit-job-card")).toHaveCount(0);

  const paper = inputsOf(page, "Paper Size (Inch)");
  const sheet = inputsOf(page, "Sheet Size");
  await expect(paper.nth(0)).toHaveValue("23", { timeout: 30_000 });
  await expect(paper.nth(1)).toHaveValue("36");
  // The paper is the Job Sheet's: shown, not typed here
  await expect(paper.nth(0)).toHaveAttribute("readonly", "");
  await expect(inputsOf(page, "Job Sheet Qty").first()).toHaveValue("1000");
  // No repeated sections (owner 2026-11-23): no Printing and finishing, no Ink calculator here
  await expect(page.getByTestId("plan-process")).toHaveCount(0);
  await expect(page.getByTestId("job-card-ink")).toHaveCount(0);

  const tile = (label, n = 0) => page.getByTestId("plan-job-header").getByText(label, { exact: true }).nth(n).locator("xpath=..");
  await tile("1/2 (1 cut)").click();
  await expect(sheet.nth(0)).toHaveValue("11.5");
  await expect(sheet.nth(1)).toHaveValue("36");
  await page.getByTestId("plan-job-header").getByText("Horizontal", { exact: true }).locator("xpath=..").click();
  await expect(sheet.nth(0)).toHaveValue("23");
  await expect(sheet.nth(1)).toHaveValue("12");

  // Extra Sheet on: the cut is chosen again (as on the Job Card page), the totals follow
  await page.getByTestId("plan-job-header").locator("label.chakra-switch").click();
  await inputsOf(page, "Extra Sheet").and(page.locator("input[type=number]")).fill("100");
  await tile("1/4 (3 cuts)").click();
  await expect(sheet.nth(0)).toHaveValue("11.5");
  await expect(sheet.nth(1)).toHaveValue("18");
  await expect(inputsOf(page, "Total Job Sheet Qty").first()).toHaveValue("1100");
  await expect(inputsOf(page, "Paper Sheet Qty").first()).toHaveValue("275");
  await page.getByLabel("Notes").fill("Cut on the guillotine before printing");

  await page.getByRole("button", { name: "Save plan" }).click();
  await said(page, "Production plan saved");
  const saved = await api.get(`/job-card-generate/${card.id}`);
  expect([Number((saved?.data ?? saved).wastage), Number((saved?.data ?? saved).paperCut), (saved?.data ?? saved).jobSize]).toEqual([100, 4, "11.5x18"]);
  // Opened again: as saved
  await page.reload();
  await expect(inputsOf(page, "Paper Sheet Qty").first()).toHaveValue("275", { timeout: 30_000 });
  await expect(inputsOf(page, "Extra Sheet").and(page.locator("input[type=number]"))).toHaveValue("100");
  await expect(sheet.nth(0)).toHaveValue("11.5");
  await expect(page.getByLabel("Notes")).toHaveValue("Cut on the guillotine before printing");
  // The view (not editing) shows the same header, read only
  await page.goto(`/admin/manufacturing/production-planning/${card.id}`);
  // Its MR is made: the view opens on its MR; step 1 is the plan
  await page.getByTestId("plan-steps").getByText("Planning", { exact: true }).click({ timeout: 30_000 });
  await expect(inputsOf(page, "Total Job Sheet Qty").first()).toHaveValue("1100", { timeout: 30_000 });
});

test("Extra Sheet on with no sheets, or no cut chosen: Save plan says so on the header, nothing saved", async ({ page, api, seed }) => {
  const card = await seed.seedJobCard();
  await page.goto(`/admin/manufacturing/production-planning/edit/${card.id}`);
  await expect(page.getByTestId("plan-job-header")).toContainText("Paper Sheet Qty", { timeout: 30_000 });
  await page.getByTestId("plan-job-header").locator("label.chakra-switch").click();
  await page.getByRole("button", { name: "Save plan" }).click();
  await expect(page.getByTestId("plan-job-header")).toContainText("Type the extra sheets.");
  await expect(page.getByTestId("plan-job-header")).toContainText("Choose the paper cut.");
  const job = await api.get(`/job-card-generate/${card.id}`);
  expect(Number((job?.data ?? job).wastage || 0)).toBe(0);
});

test("once its MR is made, Production Planning opens on step 2: only the items of its MR, Open MR for the rest; step 1 is the plan; Edit opens on the plan", async ({ page, seed }) => {
  const card = await seed.seedJobCard();
  await page.goto(`/admin/manufacturing/production-planning/${card.id}`);
  const mr = page.getByTestId("plan-mr");
  await expect(mr).toBeVisible({ timeout: 30_000 });
  // Its items only (owner 2026-11-24): No., Item, Qty, with its number and status; not the MR page (no Activity, no Remarks)
  await expect(page.getByTestId("plan-mr-number")).toContainText(/JMD-/);
  const items = page.getByTestId("plan-mr-items");
  await expect(items).toContainText(/Items \(\d+\)/);
  await expect(items.getByRole("columnheader", { name: "Qty" })).toBeVisible();
  expect(await items.getByRole("row").count()).toBeGreaterThan(1);
  await expect(mr.getByText("Activity", { exact: true })).toHaveCount(0);
  await expect(mr.getByText("Remarks", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("plan-job")).toHaveCount(0);
  await expect(page.getByTestId("plan-operations")).toHaveCount(0);
  await expect(page.getByTestId("plan-headline")).toHaveCount(0);
  // Step 1: the plan
  await page.getByTestId("plan-steps").getByText("Planning", { exact: true }).click();
  await expect(page.getByTestId("plan-job")).toBeVisible();
  await expect(page.getByTestId("plan-mr")).toHaveCount(0);
  // Edit opens on the plan
  await page.goto(`/admin/manufacturing/production-planning/edit/${card.id}`);
  await expect(page.getByTestId("plan-job-header")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("plan-mr")).toHaveCount(0);
  // Open MR: the MR page, for everything else
  await page.goto(`/admin/manufacturing/production-planning/${card.id}`);
  await page.getByTestId("plan-mr-open").click();
  await expect(page).toHaveURL(/\/inventory\/material-requisition/);
});
