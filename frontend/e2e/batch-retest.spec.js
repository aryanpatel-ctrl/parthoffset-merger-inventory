/**
 * A batch's Retest / Extend expiry on the stock item page (the owner's list 2026-10-26: "Retest / Extend expiry with a
 * QC result"): QC extends a batch's expiry; the server's refusal shows in the dialog in its words; a failed retest
 * blocks the batch (its stock quarantine, no Extend any more); a retest that passes puts the stock back in usable stock
 * with its new date. The figures are checked against the stock the backend holds.
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("Extend expiry, a refusal in words, a failed retest blocks the batch, a pass puts its stock back", async ({ page, api, seed }) => {
  const item = "Retest glue";
  const { item: itemId } = await seed.seedStock({ itemName: item, quantity: 20, rate: 90, batchNumber: "RG-1", expiryDate: day(10) });
  // The batch's lot with stock (a lot emptied by a move between stock types stays listed with 0)
  const lotNow = async () => ((await api.get(`/inventory/stock/items/other/${itemId}`))?.lots || []).find((l) => l.batchNumber === "RG-1" && l.quantity > 0);
  await page.goto(`/admin/inventory/stock/item/other/${itemId}`);
  await expect(page.getByRole("heading", { name: item })).toBeVisible({ timeout: 15_000 });
  const row = () => page.getByRole("row").filter({ hasText: "RG-1" }).filter({ has: page.getByRole("button", { name: "Retest" }) }); // the lot's row, not its place's
  const dialog = page.getByRole("dialog");

  // Extend expiry: an earlier date is refused by the server, in its words; a later one is saved
  await row().getByRole("button", { name: "Extend expiry" }).click();
  await expect(dialog).toContainText("batch RG-1");
  await dialog.getByLabel("New expiry date").fill(day(5));
  await dialog.getByLabel("Extension reason").fill("supplier confirmed the shelf life");
  await dialog.getByLabel("QC result").fill("viscosity 18 s, within 16-20 s");
  await dialog.getByRole("button", { name: "Extend expiry" }).click();
  await expect(dialog.getByRole("alert")).toContainText(`An extension gives a later expiry date than ${day(10)}`);
  await dialog.getByLabel("New expiry date").fill(day(40));
  await dialog.getByRole("button", { name: "Extend expiry" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await lotNow())?.expiryDate).toBe(day(40));

  // A failed retest: the batch is blocked, its 20 Kg quarantine; only Retest is offered now
  await row().getByRole("button", { name: "Retest" }).click();
  await dialog.getByText("Failed", { exact: true }).click();
  await expect(dialog.getByRole("radio", { name: "Failed" })).toBeChecked();
  await expect(dialog.getByLabel("New expiry date")).toHaveCount(0);
  await dialog.getByLabel("Retest notes").fill("skin formed on the glue");
  await dialog.getByRole("button", { name: "Save retest" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row()).toContainText("Quarantine");
  await expect(row().getByRole("button", { name: "Extend expiry" })).toHaveCount(0);
  expect(await lotNow()).toMatchObject({ quantity: 20, state: "quarantine", batchStatus: "blocked", stockType: "blocked" });

  // A retest that passes: a new expiry date, the 20 Kg usable again
  await row().getByRole("button", { name: "Retest" }).click();
  await expect(dialog).toContainText("Blocked by a failed retest");
  await dialog.getByLabel("New expiry date").fill(day(30));
  await dialog.getByLabel("Retest notes").fill("stirred, viscosity back in limits");
  await dialog.getByRole("button", { name: "Save retest" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row()).toContainText("Usable");
  await expect(row().getByRole("button", { name: "Extend expiry" })).toBeVisible();
  expect(await lotNow()).toMatchObject({ quantity: 20, state: "usable", batchStatus: "usable", stockType: "unrestricted", expiryDate: day(30) });
});
