/**
 * Moving stock between bins through the transfer form: part of a lot moves (the source keeps the rest at the same
 * rate, the destination gets a row of its own), more than is left is refused, and cancelling the transfer puts
 * every kilo back where it was. The stock list and the ledger agree at each step.
 */
import { test, expect } from "./fixtures";

const rowsOf = async (api, itemName) => {
  const res = await api.get("/inventory/stock", { limit: 100, search: itemName });
  return (Array.isArray(res) ? res : res.data || res.rows || []).filter((r) => r.itemName === itemName);
};
const qtyIn = (rows, binName) => rows.filter((r) => (r.locationName || r.location?.fullName) === binName).reduce((t, r) => t + r.quantity, 0);

test("transfer form: 20 of 60 Kg to another bin, an over-transfer refused, then cancelled back", async ({ page, api, seed }) => {
  await seed.seedStock({ itemName: "Kraft paper", quantity: 60, rate: 10, unit: "Kg", batchNumber: "K1" });
  const binB = await seed.seedBin();

  const fill = async (qty) => {
    await page.goto("/admin/inventory/stock-transfer/create");
    await page.getByRole("combobox", { name: "Purpose" }).selectOption({ label: "Transfer between bins" });
    await page.getByRole("combobox", { name: "From bin" }).selectOption({ label: seed.bin.name });
    await page.getByRole("combobox", { name: "To bin" }).selectOption({ label: binB.name });
    await page.getByRole("button", { name: "Add a lot" }).click();
    const lot = page.getByRole("row", { name: /Choose a lot/ });
    // The lot's label carries what is left in it ("… · K1 · 60 Kg"): pick it by its item, bin and batch
    const labels = await lot.getByRole("option").allTextContents();
    const label = labels.find((t) => t.startsWith(`Kraft paper · ${seed.bin.name} · K1`));
    expect(label).toBeTruthy();
    await lot.getByRole("combobox").selectOption({ label });
    await page.getByRole("row", { name: /Kraft paper/ }).getByRole("spinbutton").fill(String(qty));
    await page.getByRole("textbox", { name: "Reason / remarks" }).fill("Move to the press side");
    await page.getByRole("button", { name: "Post" }).click();
  };

  await fill(20);
  await expect(page).toHaveURL(/\/inventory\/stock-transfer$/);
  let rows = await rowsOf(api, "Kraft paper");
  expect(qtyIn(rows, seed.bin.name)).toBe(40);
  expect(qtyIn(rows, binB.name)).toBe(20);
  rows.forEach((r) => expect(r).toMatchObject({ rate: 10, value: r.quantity * 10 }));
  expect((await api.reconcile()).mismatches || []).toEqual([]);

  // Only 40 left in the first bin: 50 is refused and nothing moves
  await fill(50);
  await expect(page).toHaveURL(/\/stock-transfer\/create/);
  await expect(page.getByText(/only 40|available|more than/i).first()).toBeVisible();
  rows = await rowsOf(api, "Kraft paper");
  expect(qtyIn(rows, seed.bin.name)).toBe(40);

  // Cancel the posted transfer from its page: the 20 go back
  const list = await api.get("/inventory/stock-transfers", { limit: 10 });
  const posted = (list.data || list).find((t) => t.transferStatus === "submitted");
  expect(posted).toBeTruthy();
  await page.goto(`/admin/inventory/stock-transfer/edit/${posted._id}`);
  await expect(page.getByText(posted.transferNumber).first()).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("Wrong bin chosen");
  await dialog.getByRole("button", { name: "Cancel transfer" }).click();
  await expect.poll(async () => qtyIn(await rowsOf(api, "Kraft paper"), seed.bin.name)).toBe(60);
  rows = await rowsOf(api, "Kraft paper");
  expect(qtyIn(rows, binB.name)).toBe(0);
  expect((await api.reconcile()).mismatches || []).toEqual([]);
});
