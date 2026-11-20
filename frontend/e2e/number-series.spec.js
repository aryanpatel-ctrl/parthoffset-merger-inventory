/**
 * Number Series (Settings, owner 2026-11-17; SAP number ranges, ERPNext Naming Series): each document's pattern, when
 * it starts again, the next number. Edit shows the next number as a pattern is typed, refuses a wrong one, saves the
 * factory's own; Use default goes back.
 */
import { test, expect } from "./fixtures";

const fy = () => {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const start = now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
};

test("Number Series: the Job Card's pattern, a wrong one refused as it is typed, one by financial year saved and shown, then back to the default", async ({ page, api }) => {
  await page.goto("/admin/number-series");
  await page.getByPlaceholder("Search").first().fill("Job Card");
  const row = page.getByRole("row", { name: /^Job Card JC-\{YYYY\}/ });
  await expect(row).toContainText("Each calendar year", { timeout: 30_000 });
  await expect(row).toContainText("Default");
  await row.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Job Card numbers" });
  const pattern = dialog.getByLabel("Pattern");
  // A wrong pattern: said as it is typed, Save held
  await pattern.fill("JC-{FY}");
  await expect(dialog.getByTestId("series-next")).toContainText("needs exactly one running number", { timeout: 30_000 });
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  // By the financial year: the next number shown, then saved
  await pattern.fill("JC/{FY}/{####}");
  await expect(dialog.getByTestId("series-next")).toContainText(`The next Job Card will be JC/${fy()}/`, { timeout: 30_000 });
  await dialog.getByLabel("Why").fill("numbers by financial year");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const saved = page.getByRole("row", { name: /^Job Card JC\/\{FY\}/ });
  await expect(saved).toContainText("Each financial year", { timeout: 30_000 });
  await expect(saved).toContainText("You");
  expect((await api.get("/inventory/number-series")).find((r) => r.docType === "JC")).toMatchObject({ pattern: "JC/{FY}/{####}", own: true });
  // Back to the default
  await saved.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog", { name: "Job Card numbers" }).getByRole("button", { name: "Use default" }).click();
  await expect(page.getByRole("row", { name: /^Job Card JC-\{YYYY\}/ })).toContainText("Default", { timeout: 30_000 });
});
