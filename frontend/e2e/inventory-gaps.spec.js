/* global process */
/**
 * The inventory gaps of the architecture PDFs (owner 2027-01-01), by clicking: racks with a limit and the floor map;
 * pallets moved by scanning, without internet too; the records of refused scans and printed labels; a save whose answer
 * was lost sent again; a transfer to another plant; another paper signed for; a customer's own scrap. Pictures in
 * <PW_OUT>/screens
 */
import path from "node:path";
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const shot = async (page, name) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(process.env.PW_OUT || "test-results", "screens", `gaps-${name}.png`) }); };
const said = (page, words) => expect(page.getByText(words).first()).toBeVisible();
const close = (page) => page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
const watch = (page) => { const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.setDefaultTimeout(15_000); return errors; };
const pallets = async (seed, list) => { for (const [batchNumber, quantity] of list) await seed.seedStock({ itemName: "Kraft roll", quantity, rate: 10, unit: "Nos", batchNumber }); };

test("racks with a limit, the floor map, scan to move with and without internet, scan records, a lost answer", async ({ page, pageAs, context, seed, api }) => {
  test.setTimeout(240_000);
  const errors = watch(page);
  await pallets(seed, [["K1", 60], ["K2", 50], ["K3", 40]]);
  const binB = await seed.seedBin();

  // A rack for one pallet; the answer of its save is lost: pressed again, there is still one rack
  await page.goto("/admin/manufacturing/tracking");
  await page.getByTestId("stock-racks").click();
  const racks = page.getByTestId("racks-dialog");
  const add = async (name, holds) => {
    const store = racks.getByLabel("Store", { exact: true });
    if (await store.count()) await store.selectOption({ label: seed.bin.name });
    await page.getByTestId("rack-name").fill(name);
    await page.getByTestId("rack-holds").fill(holds);
    await page.getByTestId("rack-add").click();
  };
  await expect(page.getByTestId("rack-name")).toBeVisible();
  const keys = [];
  await page.route("**/inventory-desk/racks", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.continue();
    await route.fetch();
    return route.abort();
  });
  await add("A1", "1");
  await said(page, "Not done");
  await page.getByTestId("rack-add").click();
  await expect(racks.getByRole("cell", { name: "A1", exact: true })).toHaveCount(1);
  expect(keys[1]).toBe(keys[0]);
  await add("A2", "");
  await expect(racks.getByRole("cell", { name: "A2", exact: true })).toBeVisible();
  expect(keys[2]).not.toBe(keys[0]);
  await page.unroute("**/inventory-desk/racks");
  await expect(racks).toContainText("0 of 1");
  // The limit changed
  await page.getByTestId("rack-edit-A2").click();
  await racks.getByLabel("A2 holds").fill("5");
  await racks.getByRole("button", { name: "Save" }).click();
  await expect(racks).toContainText("0 of 5");
  await shot(page, "1-racks");
  // Labels: printed twice, the second says so
  const printed = [];
  for (let i = 0; i < 2; i += 1) {
    const popup = page.waitForEvent("popup");
    await racks.getByRole("button", { name: "Print labels" }).click();
    printed.push(await (await popup).content());
    await (await popup).close();
  }
  expect([printed[0].includes("Reprint 1"), printed[1].includes("Reprint 1")]).toEqual([false, true]);
  await close(page);

  // Scan to move: into the rack; the full rack refuses the next
  await page.goto("/admin/inventory/stock-transfer");
  await page.getByTestId("scan-move-open").click();
  const list = page.getByTestId("scan-move-list");
  const scan = async (code, to, quantity) => {
    await page.getByTestId("scan-move-pallet").fill(code);
    await page.getByTestId("scan-move-pallet").press("Enter");
    if (quantity) await page.getByTestId("scan-move-quantity").fill(quantity);
    await page.getByTestId("scan-move-to").fill(to);
    await page.getByTestId("scan-move-to").press("Enter");
  };
  await expect(page.getByTestId("scan-move-go")).toBeDisabled();
  await scan("K1", "A1");
  await expect(list).toContainText("K1 is in A1");
  await scan("K2", "A1");
  await expect(list).toContainText("A1 is full");
  // A part to another store, then it is in two places: which one is asked
  await scan("K2", binB.name, "20");
  await expect(list).toContainText(`K2 is in ${binB.name}`);
  await scan("K2", "A2");
  await page.getByTestId("scan-move-choose").getByRole("button", { name: new RegExp(seed.bin.name) }).click();
  await expect(list).toContainText("K2 is in A2");
  await shot(page, "2-scan-move");

  // No internet: kept here, not said to be moved; sent by itself when it is back; the refused one stays with why
  await context.setOffline(true);
  await expect(page.getByTestId("scan-offline")).toBeVisible();
  await scan("K3", "A2");
  await scan("NOT-HERE", "A2");
  await expect(list.getByText("Waiting to be sent")).toHaveCount(2);
  await expect(page.getByTestId("moves-waiting")).toContainText("2 scans waiting");
  await shot(page, "3-no-internet");
  await context.setOffline(false);
  await expect(page.getByTestId("moves-waiting")).toHaveText("1 refused", { timeout: 20_000 });
  await expect(list).toContainText("NOT-HERE is not in stock here");
  await expect(list.getByText("Waiting to be sent")).toHaveCount(0);
  // Opened from the top bar
  await close(page);
  await page.getByTestId("moves-waiting").click();
  await list.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("moves-waiting")).toHaveCount(0);
  await close(page);

  // Scan records
  await page.getByTestId("scan-records-open").click();
  const records = page.getByTestId("scan-records");
  await expect(records).toContainText("A1 is full");
  await expect(records).toContainText("NOT-HERE to A2");
  await shot(page, "4-refused");
  await page.getByTestId("scan-records-tabs").getByText("Printed again").click();
  await expect(records).toContainText("Reprint 1");
  await close(page);

  // The floor map: drawn, dragged, saved; the rack shows its pallets
  await page.goto("/admin/manufacturing/tracking");
  await page.getByTestId("stock-floor-map").click();
  await page.getByTestId("map-edit").click();
  for (const name of ["A1", "A2"]) {
    await page.getByLabel("Which").selectOption({ label: `${name}, ${seed.bin.name}` });
    await page.getByTestId("map-add").click();
  }
  await page.getByLabel("What to add").selectOption("place");
  await page.getByLabel("Which").selectOption({ label: binB.name });
  await page.getByTestId("map-add").click();
  await page.getByLabel("What to add").selectOption("label");
  await page.getByLabel("Words").fill("Gate");
  await page.getByTestId("map-add").click();
  const box = page.getByTestId("map-rack-A2");
  const from = await box.boundingBox();
  await page.mouse.move(from.x + 10, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + 210, from.y + 260, { steps: 6 });
  await page.mouse.up();
  const to = await box.boundingBox();
  expect(Math.abs(to.x - from.x - 200)).toBeLessThan(30);
  expect(Math.abs(to.y - from.y - 250)).toBeLessThan(30);
  await shot(page, "5-map-edit");
  await page.getByTestId("map-save").click();
  await said(page, /Floor map saved/);
  // Not in use until another person approves it: who drew it can't
  await expect(page.getByTestId("map-waiting")).toContainText("waits for approval");
  await expect(page.getByTestId("map-approve")).toBeDisabled();
  await shot(page, "5b-map-waits");
  const second = await seed.createUser({ name: "Kiran Stores", permissions: ["inventoryStock_read", "stockAdjustment_read", "stockAdjustment_approve", "stockTransfer_read"] });
  const theirs = await pageAs(second.token);
  theirs.setDefaultTimeout(15_000);
  await theirs.goto("/admin/manufacturing/tracking");
  await theirs.getByTestId("stock-floor-map").click();
  if (await theirs.getByTestId("map-see").textContent() === "See the new map") await theirs.getByTestId("map-see").click();
  await theirs.getByTestId("map-approve").click();
  await expect(theirs.getByTestId("map-waiting")).toHaveCount(0);
  await page.reload();
  await page.getByTestId("stock-floor-map").click();
  await expect(page.getByTestId("map-rack-A1")).toContainText("1 of 1");
  await page.getByTestId("map-rack-A2").click();
  await expect(page.getByTestId("map-rack")).toContainText("K2");
  await expect(page.getByTestId("map-rack")).toContainText("K3");
  await shot(page, "6-map");
  const after = await box.boundingBox();
  expect(Math.abs(after.x - to.x)).toBeLessThan(3);
  expect((await api.reconcile())?.mismatches ?? []).toEqual([]);
  expect(errors).toEqual([]);
});

test("a transfer to another plant is sent, never posted at once; the other plant confirms it", async ({ page, seed, api }) => {
  test.setTimeout(120_000);
  const errors = watch(page);
  await pallets(seed, [["K1", 60]]);
  const plant = await seed.seedPlant({ name: "Vatva plant" });
  await page.goto("/admin/inventory/stock-transfer/create");
  await page.getByRole("combobox", { name: "Purpose" }).selectOption({ label: "Transfer between bins" });
  const to = page.getByRole("combobox", { name: "To bin" });
  const there = to.locator("option").filter({ hasText: /^Vatva plant store.*, Vatva plant$/ });
  await expect(there).toHaveCount(1);
  await to.selectOption(await there.getAttribute("value"));
  await expect(page.getByTestId("transfer-scan")).toBeVisible();
  await page.waitForTimeout(1200);
  await page.getByTestId("transfer-scan").fill("K1");
  await page.getByTestId("transfer-scan").press("Enter");
  await page.getByLabel("Quantity K1").fill("25");
  await expect(page.getByRole("button", { name: "Post", exact: true })).toBeDisabled();
  await shot(page, "7-other-plant");
  await page.getByTestId("transfer-send").click();
  await expect(page).toHaveURL(/\/stock-transfer$/);
  const row = page.getByRole("row").filter({ hasText: `${plant.store}, Vatva plant` });
  await expect(row).toContainText("On the way");
  await shot(page, "8-sent");
  const sent = (await api.get("/inventory/stock-transfers", { limit: 5 }));
  const t = (Array.isArray(sent) ? sent : sent.data).find((x) => x.onWay);
  await page.goto(`/admin/inventory/stock-transfer/edit/${t._id}`);
  await expect(page.getByLabel("Arrived K1")).toHaveValue("25");
  await page.getByTestId("transfer-received").click();
  await expect(page).toHaveURL(/\/stock-transfer$/);
  await page.goto("/admin/inventory/stock-transfer?view=posted");
  await expect(row).toContainText("Posted");
  expect((await api.reconcile())?.mismatches ?? []).toEqual([]);
  expect(errors).toEqual([]);
});

test("another paper used instead is signed for by someone else before it is issued", async ({ page, pageAs, apiAs, seed, api }) => {
  test.setTimeout(120_000);
  const errors = watch(page);
  const masters = await seed.seedOrderMasters();
  const other = await seed.seedOtherPaper({ itemId: masters.paper.id });
  const mr = idOf(await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "paper", item: masters.paper.id, itemModel: "Paper", itemName: masters.paper.name, quantity: 500, unit: "Sheets" }] }));
  await api.post(`/inventory/material-requisition/${mr}/submit`);
  await seed.mrForJob(mr);
  const reviewer = await seed.createUser({ name: "Meena Reviewer", permissions: ["materialRequisition_read", "materialRequisition_approve", "materialRequisition_substitute_signoff", "inventoryStock_read"] });
  const hers = await pageAs(reviewer.token);
  hers.setDefaultTimeout(15_000);
  // Chosen in Stock ▸
  await hers.goto(`/admin/inventory/review/${mr}`);
  const stock = hers.getByTestId("line-stock-open");
  await expect(hers.getByRole("button", { name: "Approve all" })).toBeVisible({ timeout: 20_000 });
  await stock.click();
  const popup = hers.getByTestId("line-stock-popup");
  await popup.getByTestId("line-stock-choice").getByLabel("From stock").fill("0");
  await popup.getByLabel(`Take ${other.name}`).fill("500");
  await popup.getByLabel("Why another paper").selectOption({ index: 1 });
  await popup.getByRole("button", { name: "Use this" }).click();
  await expect(popup).toHaveCount(0);
  await shot(hers, "9-chosen");
  // Approve all keeps the choice; who chose it can't sign
  await hers.getByRole("button", { name: "Approve all" }).click();
  await expect.poll(async () => (await api.get(`/inventory/material-requisition/${mr}`)).mrStatus).toBe("approved");
  const line = (await api.get(`/inventory/material-requisition/${mr}`)).items.find((l) => l.alternativeOf);
  expect([line.itemName, line.quantity, line.substitute.ok]).toEqual([other.name, 500, false]);
  await hers.goto(`/admin/inventory/review/${mr}`);
  await expect(hers.getByTestId("substitute-sign").first()).toBeDisabled();
  await page.goto(`/admin/inventory/review/${mr}`);
  await shot(page, "10-not-signed");
  await page.getByTestId("substitute-sign").first().click();
  await page.getByRole("alertdialog").getByRole("textbox").fill("The customer said yes on the phone");
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign" }).click();
  await expect(page.getByTestId("substitute-signed").first()).toContainText("The customer said yes on the phone");
  await shot(page, "11-signed");
  void apiAs;
  expect(errors).toEqual([]);
});

test("a customer's own scrap: declared as theirs, given back to them at no price", async ({ page }) => {
  // The job with a customer's own paper is answered here (its server side: backend test/production.suite.ts)
  const errors = watch(page);
  const sent = {};
  const stock = [{ itemId: "aaaaaaaaaaaaaaaaaaaaaaaa", itemName: "Paper scrap, Cipla", uom: "Kg", owner: "Cipla", plantId: "p", quantity: 40 }];
  const answer = (data) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ status: true, message: "ok", data }) });
  await page.route(/\/scrap\/estimate\//, (r) => r.fulfill(answer({ woId: "w", woNumber: "WO-1", owner: { clientId: "c", name: "Cipla", all: false }, weighable: true, lines: [], totalKg: 12, declaredKg: 0, leftKg: 12 })));
  await page.route(/\/scrap\/options/, (r) => r.fulfill(answer({ items: [{ id: "b", name: "Paper scrap", uom: "Kg", owner: null }], defaultItemId: "b", stock })));
  await page.route(/\/scrap\/(notes|sales)$/, (r) => { sent[r.request().url().split("/").pop()] = r.request().postDataJSON(); return r.fulfill(answer({})); });
  await page.route(/compat\/admin\/scrap\?/, (r) => r.fulfill(answer({ data: [], pagination: { total: 0, page: 1, limit: 1, totalPages: 0 }, counts: {}, stock })));
  await page.goto("/admin/manufacturing/scrap?wo=w");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByLabel("Scrap", { exact: true })).toBeVisible();
  await dialog.getByLabel("Scrap belongs to").selectOption({ label: "Cipla" });
  await expect(dialog.getByLabel("Scrap", { exact: true })).toHaveCount(0);
  await shot(page, "12-scrap-theirs");
  await dialog.getByRole("button", { name: "Into the scrap yard" }).click();
  await expect.poll(() => sent.notes).toMatchObject({ theirs: true, itemId: null, quantity: 12 });
  await page.getByTestId("scrap-sell").click();
  await expect(dialog.getByLabel("Buyer")).toHaveValue("Cipla");
  await expect(dialog.getByLabel("Buyer")).not.toBeEditable();
  await expect(dialog.getByLabel("Price a unit")).toHaveCount(0);
  await shot(page, "13-give-back");
  await dialog.getByRole("button", { name: "Given back" }).click();
  await expect.poll(() => sent.sales).toMatchObject({ buyer: "Cipla", quantity: 40, rate: null });
  expect(errors).toEqual([]);
});
