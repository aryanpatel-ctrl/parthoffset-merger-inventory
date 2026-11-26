/**
 * Production Planning (owner 2026-11-19: Job Card Scheduling becomes Production Planning, Manufacturing's first stage):
 * a job's operations with what each needs and its machines; no operator (owner 2026-11-23: the Shop Floor's Start asks who
 * runs it). Every control used in a real browser: the menu, the list's Edit, Move up / down, a refusal in the floor's order, Add a process, Remove, Save
 * plan; the view reads only; the old Job Card Scheduling address opens Planning.
 */
import { test, expect } from "./fixtures";

const said = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const order = async (page) => (await page.locator('[data-testid^="plan-step-"]').evaluateAll((rows) => rows.map((r) => r.getAttribute("data-testid").replace("plan-step-", ""))));

test("a job planned: no operator to choose, its steps moved, a process added and removed, the floor's order kept; the view reads only", async ({ page, api, seed }) => {
  const job = await seed.seedFloorJob();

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
  // No process chosen in Material for this job (owner 2026-11-23): the glue goes where its type is used, pasting
  await expect(page.getByTestId("job-materials").getByRole("columnheader", { name: "For process" })).toHaveCount(0);
  // Changed (its quantity), it stays pasting's: no process to choose in its form
  await glue.getByTestId("job-material-edit").click();
  const form = page.getByTestId("job-material-form");
  await expect(form.getByLabel("For process")).toHaveCount(0);
  await form.getByTestId("job-material-quantity").fill("45");
  await form.getByTestId("job-material-save").click();
  await said(page, "Material changed");
  await expect(page.getByTestId("need-pasting-other")).toHaveAttribute("data-tone", "ok");

  // No operator here (owner 2026-11-23): who runs a step is chosen at its Start on the Shop Floor
  await expect(page.getByRole("columnheader", { name: "Operator" })).toHaveCount(0);
  await expect(page.getByLabel("Pasting operator")).toHaveCount(0);

  // Folding moved before pasting (both the pieces'); Spot UV added to the sheet
  await page.getByRole("button", { name: "Move Folding up" }).click();
  await page.getByLabel(/^Add a process to/).first().selectOption({ label: "Spot UV" });
  expect(await order(page)).toEqual(["printing", "spot_uv", "guillotine", "folding", "pasting", "packing"]);
  await page.getByRole("button", { name: "Save plan" }).click();
  await said(page, "Production plan saved");
  await expect(page.getByTestId("plan-step-spot_uv")).toContainText("added");
  expect(await order(page)).toEqual(["printing", "spot_uv", "guillotine", "folding", "pasting", "packing"]);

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
  // Its MR made, the view opens on it (owner 2026-11-24); step 1 is the plan
  await expect(page.getByTestId("plan-steps")).toBeVisible({ timeout: 30_000 });
  if (await page.getByTestId("plan-mr").count()) await page.getByTestId("plan-steps").getByText("Planning", { exact: true }).click();
  await expect(page.getByTestId("plan-step-pasting")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("columnheader", { name: "Operator" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
});

test("Spot UV's film (owner 2026-11-26): a kept tool, chosen on the plan from the Tool master; its chip says choose one, then ready", async ({ page, api, seed }) => {
  const job = await seed.seedFloorJob();
  const tag = `${Date.now() % 100000}`;
  await api.put("/process-master/spot_uv", { needsTools: ["spot_uv_film"] });
  try {
    await api.post("/inventory/tools", { kind: "spot_uv_film", code: `SUV-${tag}`, name: "Spot UV positive", productId: job.productId });
    await page.goto(`/admin/manufacturing/production-planning/edit/${job.id}`);
    await expect(page.getByTestId("plan-step-printing")).toBeVisible({ timeout: 30_000 });
    await page.getByLabel(/^Add a process to/).first().selectOption({ label: "Spot UV" });
    await page.getByRole("button", { name: "Save plan" }).click();
    await said(page, "Production plan saved");
    const chip = page.getByTestId("need-spot_uv-spot_uv_film");
    await expect(chip).toContainText("Spot UV film: choose one", { timeout: 30_000 });
    await page.getByLabel("Spot UV Spot UV film from the Tool master").selectOption({ label: `SUV-${tag}` });
    await expect(chip).toContainText("Spot UV film: ready");
    await page.getByRole("button", { name: "Save plan" }).click();
    await said(page, "Production plan saved");
    await page.reload();
    await expect(page.getByTestId("need-spot_uv-spot_uv_film")).toContainText("Spot UV film: ready", { timeout: 30_000 });
  } finally {
    await api.put("/process-master/spot_uv", { needsTools: [] });
  }
});
