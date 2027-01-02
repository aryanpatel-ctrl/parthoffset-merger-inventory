/**
 * Manufacturing masters of 2027-01-01, by clicking: QC's instruments with their calibration dates, one chosen on a QC
 * template; a process's drying time; the machine efficiency tab
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("an instrument past its calibration, chosen on a QC template; drying time; machine efficiency", async ({ page }) => {
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/admin/qc-instruments");
  const fill = async (v) => { for (const [label, value] of Object.entries(v)) await page.getByRole("dialog").getByLabel(label, { exact: true }).fill(value); await page.getByRole("dialog").getByRole("button", { name: "Save" }).click(); };
  await page.getByRole("button", { name: "Create" }).click();
  await fill({ Code: "GB-1", Name: "GSM balance", "Calibrated on": day(-366), "Due again": day(-1), "Certificate number": "CAL/1" });
  const row = page.getByRole("row").filter({ hasText: "GB-1" });
  await expect(row).toContainText("Calibration due");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await row.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).last().click();
  await fill({ "Calibrated on": day(0), "Due again": day(365) });
  await expect(row).toContainText("Active");

  await page.goto("/admin/qc-check-lists");
  await page.getByRole("button", { name: "Create" }).click();
  const form = page.getByTestId("check-list-dialog");
  await form.getByLabel("Check list name").fill("Board check");
  await form.getByLabel("Parameter 1", { exact: true }).fill("Board GSM");
  await form.getByLabel("Kind 1", { exact: true }).selectOption("number");
  await form.getByLabel("Min 1", { exact: true }).fill("340");
  await form.getByLabel("Max 1", { exact: true }).fill("360");
  await form.getByLabel("Instrument 1", { exact: true }).selectOption({ label: "GSM balance (GB-1)" });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "Board check" })).toContainText("GSM balance");

  await page.goto("/admin/process-master");
  const coating = page.getByRole("row").filter({ hasText: "Coating" }).first();
  await coating.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Drying time").fill("240");
  await page.getByRole("button", { name: /^Save/ }).last().click();
  await expect(page.getByLabel("Drying time")).toHaveCount(0);
  await coating.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByLabel("Drying time")).toHaveValue("240");

  await page.goto("/admin/manufacturing/time-report");
  await page.getByTestId("time-tabs").getByText("Machine efficiency").click();
  await expect(page.getByTestId("efficiency-table")).toContainText("No machine ran in these days");
  expect(errors).toEqual([]);
});
