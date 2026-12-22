/**
 * Store Inventory and Floor Inventory (owner 2026-11-05): an ink is Floor Inventory on its master, the mark can be
 * changed there and a Store Inventory item is refused the floor; Stock Balance has one section for each, each with its
 * own quantity, value and KPIs, and Item total stays the whole item. Typed key by key, as a person works.
 */
import { test, expect, pickBin } from "./fixtures";

const stockRow = (page, name) => page.getByRole("row", { name: new RegExp(name) });
const section = (page, name) => page.getByRole("tab", { name, exact: true }).click();

test("an ink is Floor Inventory on its master, and the mark changes there", async ({ page, api, seed }) => {
  await seed.seedStock({ itemName: "Marked Cyan", quantity: 1, rate: 450, unit: "Kg", batchNumber: "M1", itemType: "ink" });
  const list = await api.get("/ink-and-chemical", { limit: 50 });
  const ink = (list.data || list).find((i) => i.materialName === "Marked Cyan");
  expect(ink.stockSection).toBe("floor");

  // A new ink starts as Floor Inventory
  await page.goto("/admin/ink-and-chemical/create");
  await expect(page.getByRole("button", { name: "Floor Inventory" })).toBeVisible();

  await page.goto("/admin/ink-and-chemical");
  await expect(stockRow(page, "Marked Cyan")).toContainText("Floor Inventory");

  await page.goto(`/admin/ink-and-chemical/update/${ink._id}`);
  await page.getByRole("button", { name: "Floor Inventory" }).click();
  await page.getByRole("menuitem", { name: "Store Inventory" }).click();
  await page.getByRole("button", { name: "Update Ink And Chemical" }).click();
  await expect(page).toHaveURL(/\/admin\/ink-and-chemical$/, { timeout: 15000 });
  await expect(stockRow(page, "Marked Cyan")).toContainText("Store Inventory");
  await expect.poll(async () => (await api.get(`/ink-and-chemical/${ink._id}`)).stockSection).toBe("store");
});

test("a paper from the old app saves with only what it holds: nothing asks for a field the master does not keep", async ({ page, api }) => {
  const made = await api.post("/paper", { paperType: ((t) => t?._id ?? t?.id)(await api.post("/paper-type", { name: "PT Moved", status: 1 })), quality: "Moved Board", gsm: 300, hsnCode: "4810", sizeWidth: "23", sizeLength: "36", status: "1" });
  const id = made?.data?._id || made?._id;
  // From the list, as a person comes: the form goes back there when saved
  await page.goto("/admin/paper");
  await page.goto(`/admin/paper/update/${id}`);
  // The HSN code is chosen from the GST HSN Codes master now; the paper's own is shown, and it saves as it is
  await expect(page.getByRole("group").filter({ hasText: "GST HSN Code" }).getByRole("button", { name: "4810" })).toBeVisible();
  // Update Paper waits for a change: a Finish typed in
  await page.getByPlaceholder("Enter Finish").fill("Gloss");
  await page.getByRole("button", { name: "Update Paper" }).click();
  await expect(page).toHaveURL(/\/admin\/paper$/, { timeout: 15000 });
  await expect.poll(async () => (await api.get(`/paper/${id}`)).hsnCode).toBe("4810");
});

test("Stock Balance has two sections; a floor item moves to the floor, a store item is refused it", async ({ page, api, seed }) => {
  await seed.seedStock({ itemName: "Process Cyan", quantity: 200, rate: 450, unit: "Kg", batchNumber: "C1", itemType: "ink" });
  await seed.seedStock({ itemName: "Kraft board", quantity: 60, rate: 10, unit: "Kg", batchNumber: "K1" });
  const floor = await seed.seedBin({ locationType: "production" });

  // All of it stands in the store: the floor has no row until empty rows are asked for, and then says where it is
  await page.goto("/admin/manufacturing/tracking");
  await expect(stockRow(page, "Process Cyan")).toContainText("200");
  await expect(stockRow(page, "Kraft board")).toContainText("60");
  await section(page, "Floor Inventory");
  await expect(page.getByText("Process Cyan")).toHaveCount(0);
  await page.getByText("Show zero stock").click();
  await expect(stockRow(page, "Process Cyan")).toContainText("Only in store");
  await expect(page.getByText("Kraft board")).toHaveCount(0);
  await page.getByText("Show zero stock").click();

  const send = async (item, lotStart, quantity) => {
    await page.goto("/admin/inventory/stock-transfer/create");
    await page.getByRole("combobox", { name: "Purpose" }).selectOption({ label: "Transfer between bins" });
    await pickBin(page.getByRole("combobox", { name: "From bin" }), seed.bin.name);
    await pickBin(page.getByRole("combobox", { name: "To bin" }), floor.name);
    await page.getByRole("button", { name: "Add a lot" }).click();
    const lot = page.getByRole("row", { name: /Choose a lot/ });
    const label = (await lot.getByRole("option").allTextContents()).find((t) => t.startsWith(lotStart));
    expect(label).toBeTruthy();
    await lot.getByRole("combobox").selectOption({ label });
    const qty = page.getByRole("row", { name: new RegExp(item) }).getByRole("spinbutton");
    await qty.selectText();
    await qty.pressSequentially(String(quantity));
    await page.getByRole("textbox", { name: "Reason / remarks" }).pressSequentially("Sent to the press");
    await page.getByRole("button", { name: "Post" }).click();
  };

  // Paper-like stock stays in the store: refused, nothing moved
  await send("Kraft board", `Kraft board · ${seed.bin.name} · K1`, 10);
  await expect(page.getByText(/is Store Inventory: it stays in the store/).first()).toBeVisible();
  await expect(page).toHaveURL(/\/stock-transfer\/create/);

  await send("Process Cyan", `Process Cyan · ${seed.bin.name} · C1`, 75);
  await expect(page).toHaveURL(/\/inventory\/stock-transfer$/);

  // Each section shows what stands there; Item total stays the whole item
  await page.goto("/admin/manufacturing/tracking");
  const cyan = stockRow(page, "Process Cyan");
  await expect(cyan).toContainText("125");
  await expect(cyan).toContainText("200");
  await expect(stockRow(page, "Kraft board")).toContainText("60");
  await expect(page.getByText(/Stock value \(now\)\s*₹56,850\.00/).first()).toBeVisible();
  await section(page, "Floor Inventory");
  await expect(cyan).toContainText("75");
  await expect(cyan).toContainText("125");
  await expect(cyan).toContainText("In stock");
  // The floor keeps what it uses: no Item Total or Value per row, no Low stock or By type tabs; the store keeps them
  const headers = page.getByRole("columnheader");
  await expect(headers.filter({ hasText: "In Store" })).toHaveCount(1);
  await expect(headers.filter({ hasText: "Item Total" })).toHaveCount(0);
  await expect(headers.filter({ hasText: /^Value/ })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Low stock" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "By type" })).toHaveCount(0);
  await expect(page.getByText("Kraft board")).toHaveCount(0);
  await expect(page.getByText(/Items in stock\s*1\s*Items with/).first()).toBeVisible();
  await expect(page.getByText(/Stock value \(now\)\s*₹33,750\.00/).first()).toBeVisible();

  // The past day follows the section too
  await page.getByRole("textbox", { name: /as on/i }).or(page.getByLabel(/as on/i)).first().fill(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }));
  await expect(page.getByRole("row", { name: /Process Cyan/ })).toContainText("75");
  await expect(page.getByText("Kraft board")).toHaveCount(0);
  await section(page, "Store Inventory");
  await expect(page.getByRole("tab", { name: "Low stock" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Process Cyan/ })).toContainText("125");
  await expect(page.getByRole("row", { name: /Kraft board/ })).toContainText("60");

  expect((await api.reconcile()).mismatches || []).toEqual([]);
});
