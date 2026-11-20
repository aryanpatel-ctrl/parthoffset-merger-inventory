/**
 * Production Planning (owner 2026-11-19: Job Card Scheduling becomes Production Planning, Manufacturing's first stage):
 * a job's operations with what each needs, its machines and operators. Every control used in a real browser: the menu,
 * the list's Edit, a machine's operator, Move up / down, a refusal in the floor's order, Add a process, Remove, Save
 * plan; the view reads only; the old Job Card Scheduling address opens Planning.
 */
import { test, expect } from "./fixtures";

const said = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const order = async (page) => (await page.locator('[data-testid^="plan-step-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute("data-testid").replace("plan-step-", ""))));

test("a job planned: its operator chosen, its steps moved, a process added and removed, the floor's order kept; the view reads only", async ({ page, api, seed }) => {
  const job = await seed.seedFloorJob();
  const options = await api.get("/inventory/floor-people/options");
  const bench = options.workCentres.find((w) => w.name === "Finishing Bench E2E");
  await api.post("/inventory/floor-people", { name: "Ravi E2E", workCentreIds: [bench._id], role: "operator" });

  // The menu: Manufacturing › 1 Production Planning; the old Job Card Scheduling address opens it too
  await page.goto("/admin/job-card-generate");
  await expect(page).toHaveURL(/\/admin\/manufacturing\/production-planning$/);
  const row = page.getByRole("row").filter({ hasText: job.jobCardNo });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit" }).click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/production-planning/edit/${job.id}$`));

  // Its steps from its routing, each with its machine and what it needs
  await expect(page.getByTestId("plan-step-printing")).toBeVisible({ timeout: 30_000 });
  expect(await order(page)).toEqual(["printing", "guillotine", "pasting", "folding", "packing"]);
  await expect(page.getByTestId("plan-step-printing")).toContainText("Heidelberg E2E");
  await expect(page.getByTestId("need-printing-printing_plate")).toContainText("ready");
  // Its glue is kept as Other, and this factory's Process Master says pasting needs Other: the glue counts for pasting
  await expect(page.getByTestId("need-pasting-other")).toHaveAttribute("data-tone", "ok");
  const glue = page.getByTestId("job-material").filter({ hasText: "Carton Glue" });
  await expect(glue.getByTestId("job-material-for")).toContainText("Pasting (by its type)");
  // Chosen for folding in Material for this job: pasting misses it (said), folding shows it
  await glue.getByTestId("job-material-edit").click();
  const form = page.getByTestId("job-material-form");
  await form.getByRole("button", { name: /By its type/ }).click();
  await page.locator(".chakra-menu__menuitem:visible").filter({ hasText: "Folding" }).first().click();
  await form.getByTestId("job-material-save").click();
  await said(page, "Material changed");
  await expect(page.getByTestId("material-folding")).toContainText("Carton Glue");
  await expect(page.getByTestId("need-pasting-other")).toHaveAttribute("data-tone", "missing");
  await expect(page.getByTestId("plan-headline")).toContainText("Pasting needs Other");
  // Back to pasting
  await glue.getByTestId("job-material-edit").click();
  await page.getByTestId("job-material-form").getByRole("button", { name: "Folding" }).click();
  await page.locator(".chakra-menu__menuitem:visible").filter({ hasText: "Pasting" }).first().click();
  await page.getByTestId("job-material-form").getByTestId("job-material-save").click();
  await expect(page.getByTestId("need-pasting-other")).toHaveAttribute("data-tone", "ok");

  // The operator: only who runs the step's machine
  const pastingOperator = page.getByLabel("Pasting operator");
  await expect(pastingOperator.locator("option", { hasText: "Ravi E2E" })).toHaveCount(1);
  await pastingOperator.selectOption({ label: "Ravi E2E · Operator" });

  // Folding moved before pasting (both the pieces'); Spot UV added to the sheet
  await page.getByRole("button", { name: "Move Folding up" }).click();
  await page.getByLabel(/^Add a process to/).first().selectOption({ label: "Spot UV" });
  expect(await order(page)).toEqual(["printing", "spot_uv", "guillotine", "folding", "pasting", "packing"]);
  await page.getByRole("button", { name: "Save plan" }).click();
  await said(page, "Production plan saved");
  await expect(page.getByTestId("plan-step-spot_uv")).toContainText("added");
  expect(await order(page)).toEqual(["printing", "spot_uv", "guillotine", "folding", "pasting", "packing"]);
  await expect(page.getByLabel("Pasting operator")).toHaveValue(/.+/);

  // Out of the floor's order: refused in words, nothing saved
  await page.getByRole("button", { name: "Move Guillotine cutting up" }).click();
  await page.getByRole("button", { name: "Move Guillotine cutting up" }).click();
  await page.getByRole("button", { name: "Save plan" }).click();
  await said(page, "Printing can't come after Guillotine cutting");
  await page.reload();
  await expect(page.getByTestId("plan-step-printing")).toBeVisible({ timeout: 30_000 });
  expect(await order(page)).toEqual(["printing", "spot_uv", "guillotine", "folding", "pasting", "packing"]);

  // The planner's own step removed; a routing's step has no Remove
  await expect(page.getByRole("button", { name: "Remove Pasting" })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Spot UV" }).click();
  await page.getByRole("button", { name: "Save plan" }).click();
  await said(page, "Production plan saved");
  expect(await order(page)).toEqual(["printing", "guillotine", "folding", "pasting", "packing"]);

  // The view reads only: no dropdowns, an Edit button
  await page.goto(`/admin/manufacturing/production-planning/${job.id}`);
  await expect(page.getByTestId("plan-step-pasting")).toContainText("Ravi E2E", { timeout: 30_000 });
  await expect(page.getByLabel("Pasting operator")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
});
