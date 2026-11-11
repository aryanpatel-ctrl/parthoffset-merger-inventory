/**
 * The Job Card's Sheet Size follows its Paper Cut (owner 2026-11-11: it showed the Paper Size whatever the cut): the
 * Paper Size divided as the cut's picture shows it (its columns divide L, its rows B); the L-shape has no one size; the
 * size picked is saved and shown again.
 */
import { test, expect } from "./fixtures";

const sizeInputs = (page, label) => page.getByText(label, { exact: false }).first()
  .locator("xpath=ancestor::div[contains(@class,'chakra-form-control')][1]").locator("input");

test("the Sheet Size is the Paper Size divided by the cut picked, and is saved", async ({ page, seed }) => {
  const card = await seed.seedJobCard();
  await page.goto(`/admin/job-card-generate/update/${card.id}`);
  const paper = sizeInputs(page, "Paper Size (Inch)");
  const sheet = sizeInputs(page, "Sheet Size");
  await expect(paper.nth(0)).toHaveValue("23", { timeout: 30_000 });
  await expect(paper.nth(1)).toHaveValue("36");

  const cut = async (label, subLabel) => {
    const tile = subLabel ? page.getByText(subLabel, { exact: true }).locator("xpath=..") : page.getByText(label, { exact: true }).locator("xpath=..");
    await tile.click();
  };
  await cut("1/2 (1 cut)");
  await expect(sheet.nth(0)).toHaveValue("11.5");
  await expect(sheet.nth(1)).toHaveValue("36");
  await cut(null, "Horizontal");
  await expect(sheet.nth(0)).toHaveValue("23");
  await expect(sheet.nth(1)).toHaveValue("12");
  // The L-shape gives two sizes: no one Sheet Size
  await page.getByText("1/3 (3 cuts)", { exact: true }).nth(0).locator("xpath=..").click();
  await expect(sheet.nth(0)).toHaveValue("");
  await cut("1/4 (3 cuts)");
  await expect(sheet.nth(0)).toHaveValue("11.5");
  await expect(sheet.nth(1)).toHaveValue("18");

  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/job-card-generate/${card.id}`), { timeout: 60_000 });
  await page.getByRole("button", { name: "Update", exact: true }).click();
  expect((await saved).ok()).toBe(true);
  // Saved, the form goes back to the list: opened again, the size picked is shown
  await page.goto(`/admin/job-card-generate/update/${card.id}`);
  await expect(paper.nth(0)).toHaveValue("23", { timeout: 30_000 });
  await expect(sheet.nth(0)).toHaveValue("11.5");
  await expect(sheet.nth(1)).toHaveValue("18");
});
