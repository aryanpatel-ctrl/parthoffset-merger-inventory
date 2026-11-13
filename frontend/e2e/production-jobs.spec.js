/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list and form): a ready job is
 * submitted to production from its page, its Operation Cards made; it is stopped with a reason, opened again, and taken
 * back to open with a reason, its Operation Cards cancelled. Every control is used through the screen.
 */
import { test, expect } from "./fixtures";

const status = (page) => page.getByTestId("job-status");

test("a ready job is submitted to production, stopped, opened again and taken back to open, all from its page", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();

  // The list: under To submit, with its count; the row opens its page
  await page.goto("/admin/manufacturing/jobs");
  const row = page.getByTestId(`job-${job.jobCardNo}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("Open");
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/jobs/${job.id}`));
  await expect(status(page)).toHaveText("Open");
  await expect(page.getByTestId("submit-check")).toContainText("Artworks approved");
  await expect(page.getByTestId("check-plan")).toHaveAttribute("data-state", "ok");
  await expect(page.getByRole("tab", { name: "Operation Cards" })).toBeVisible();

  // Submit: a warning asks its reason first; then the Operation Cards are made
  await page.getByRole("button", { name: "Submit to production" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await expect(page.getByTestId("submitted-check")).toBeVisible();
  await page.getByRole("tab", { name: /Operation Cards \(\d+\)/ }).click();
  await expect(page.getByTestId("opc-1")).toContainText(/OPC-\d{4}-\d{4}/);
  await expect(page.getByTestId("opc-1")).toContainText("Open");

  // Stop with a reason, then Re-open
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Stop…" }).click();
  await page.getByRole("alertdialog").getByRole("textbox").fill("client payment pending");
  await page.getByRole("alertdialog").getByRole("button", { name: "Stop" }).click();
  await expect(status(page)).toHaveText("Stopped", { timeout: 30_000 });
  await expect(page.getByText("Stopped: client payment pending. Re-open it to go on.")).toBeVisible();
  await page.getByRole("button", { name: "Re-open" }).click();
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });

  // Back to open with a reason: open again, its Operation Cards gone from its page
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Back to open…" }).click();
  await page.getByRole("alertdialog").getByRole("textbox").fill("press 1 is down this week");
  await page.getByRole("alertdialog").getByRole("button", { name: "Back to open" }).click();
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("tab", { name: "Operation Cards" }).click();
  await expect(page.getByTestId("operation-cards")).toContainText("made when it is submitted to production");

  // The list again: it waits under To submit; the Not started tab is empty of it
  await page.goto("/admin/manufacturing/jobs?tab=not_started");
  await expect(page.getByTestId(`job-${job.jobCardNo}`)).toHaveCount(0);
});
