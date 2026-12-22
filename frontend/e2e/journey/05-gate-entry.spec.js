/**
 * Gate entry, as the storekeeper (Sanjay) records lorries at the gate: a delivery nobody ordered (linked to the
 * supplier's PO, never to another supplier's), a delivery refused at the gate, and one entry received only once.
 */
import { test, expect, day, idOf, rowsOf, toast, expectActivity, sentPo } from "./support";

test.use({ actionTimeout: 15_000 });

const supplierOf = async (admin, supplierName) => idOf(await admin.post("/supplier", { supplierName, itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
const line = (itemName, quantity = 100) => ({ itemType: "other", itemName, quantity, unit: "Kg", rate: 10 });
const gatesOf = async (client) => rowsOf(await client.get("/inventory/gate-entries", { limit: 100 }));

test("Unordered delivery: recorded without a PO, no GRN from it; Link PO offers only that supplier's POs; linked, it can be received", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Goods nobody ordered are held at the gate until they are tied to the supplier's own PO; another supplier's PO is refused." });
  const delta = await supplierOf(admin, "Delta Glue Works");
  const epsilon = await supplierOf(admin, "Epsilon Tapes");
  const deltaPo = await sentPo(admin, { supplier: delta, items: [line("Delta glue")] });
  const epsilonPo = await sentPo(admin, { supplier: epsilon, items: [line("Epsilon tape")] });
  const store = await team.page("storekeeper");
  const storeApi = await team.api("storekeeper");
  const sanjay = await team.user("storekeeper");
  let gate;
  await test.step("Gate entry with no PO: supplier Delta, the challan line typed → Record at gate → 'unordered delivery'", async () => {
    await store.goto("/admin/inventory/gate-entry/create");
    await expect(store.getByRole("combobox", { name: "Purchase Order" })).toHaveValue("");
    await store.getByRole("combobox", { name: "Supplier" }).selectOption({ label: "Delta Glue Works" });
    await store.getByRole("textbox", { name: "Vehicle no." }).fill("GJ05UN0001");
    await store.getByRole("textbox", { name: "Challan no." }).fill("DG-77");
    await store.getByRole("button", { name: "Add line" }).click();
    const row = store.getByRole("row").nth(1);
    await row.getByRole("textbox").nth(0).fill("Delta glue");
    await row.getByRole("textbox").nth(1).fill("Kg");
    await row.getByRole("spinbutton").fill("40");
    await store.getByRole("button", { name: "Record at gate" }).click();
    await expect(toast(store, "unordered delivery — link a PO or send it back")).toBeVisible();
    await expect(store).toHaveURL(/\/inventory\/gate-entry$/);
    gate = (await gatesOf(storeApi)).find((g) => g.challanNumber === "DG-77");
    expect(gate).toMatchObject({ entryStatus: "open", unordered: true, vehicleNumber: "GJ05UN0001" });
    await expect(store.getByRole("row").filter({ hasText: gate.gateEntryNumber })).toContainText("Unordered");
    await expectActivity(storeApi, "gateEntry", idOf(gate), { name: sanjay.name, text: "created this" });
  });
  await test.step("No GRN from it: the page has no Make GRN, the API refuses with the reason", async () => {
    await store.goto(`/admin/inventory/gate-entry/edit/${idOf(gate)}`);
    await expect(store.getByText("Unordered", { exact: true })).toBeVisible();
    await expect(store.getByRole("button", { name: "Make GRN" })).toHaveCount(0);
    const res = await storeApi.try.post("/inventory/grn", { purchaseOrder: deltaPo.poId, gateEntry: idOf(gate), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 40, storageLocation: seed.bin.id, batchNumber: "U1" }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe(`${gate.gateEntryNumber} is an unordered delivery; link it to a PO first, or send it back.`);
  });
  await test.step("Link PO lists Delta's PO only; Epsilon's PO is refused by the API ('with another supplier')", async () => {
    const choose = store.getByRole("combobox").filter({ has: store.getByRole("option", { name: "Choose PO" }) });
    await expect(choose.getByRole("option", { name: deltaPo.poNumber })).toHaveCount(1);
    await expect(choose.getByRole("option", { name: epsilonPo.poNumber })).toHaveCount(0);
    const res = await storeApi.try.post(`/inventory/gate-entries/${idOf(gate)}/link-po`, { purchaseOrder: epsilonPo.poId, items: [{ poItemId: String(epsilonPo.po.items[0]._id), challanQty: 40 }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe(`${epsilonPo.poNumber} is with another supplier`);
  });
  await test.step("Link Delta's PO: linked, ordered now, Make GRN offered", async () => {
    const choose = store.getByRole("combobox").filter({ has: store.getByRole("option", { name: "Choose PO" }) });
    await choose.selectOption({ label: deltaPo.poNumber });
    await store.getByRole("button", { name: "Link PO" }).click();
    await expect(toast(store, "Linked")).toBeVisible();
    await expect(store.getByRole("button", { name: "Make GRN" })).toBeVisible();
    const linked = await storeApi.get(`/inventory/gate-entries/${idOf(gate)}`);
    expect(linked).toMatchObject({ entryStatus: "open", unordered: false });
    expect(String(linked.purchaseOrder?._id || linked.purchaseOrder)).toBe(deltaPo.poId);
    expect(linked.items[0]).toMatchObject({ challanQty: 40, poItemId: String(deltaPo.po.items[0]._id) });
  });
});

test("Sent back at the gate: a reason is required; the entry is 'Sent back' with it, nothing received, no GRN from it", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "A refused lorry leaves a record with the reason; the PO still expects everything and no receipt can be made from that entry." });
  const supplier = await supplierOf(admin, "Wet Carton Co");
  const po = await sentPo(admin, { supplier, items: [line("Wet carton", 50)] });
  const storeApi = await team.api("storekeeper");
  const gate = await storeApi.post("/inventory/gate-entries", { purchaseOrder: po.poId, vehicleNumber: "GJ01WET01", challanNumber: "WC-1", items: [{ poItemId: String(po.po.items[0]._id), challanQty: 50 }] });
  const store = await team.page("storekeeper");
  await store.goto(`/admin/inventory/gate-entry/edit/${idOf(gate)}`);
  await store.getByRole("button", { name: "Send back" }).click();
  const dialog = store.getByRole("alertdialog", { name: `Send ${gate.gateEntryNumber} back?` });
  await dialog.getByRole("button", { name: "Send back" }).click();
  await expect(dialog).toContainText("A reason is required");
  await dialog.getByRole("textbox").fill("cartons wet from the rain, refused");
  await dialog.getByRole("button", { name: "Send back" }).click();
  await expect(dialog).toBeHidden();
  await expect(store.getByText("Sent back: cartons wet from the rain, refused")).toBeVisible();
  await expect(store.locator("#root").getByText("Sent back", { exact: true })).toBeVisible(); // the page's badge (the toast says it too)
  await expect(store.getByRole("button", { name: "Make GRN" })).toHaveCount(0);
  const saved = await storeApi.get(`/inventory/gate-entries/${idOf(gate)}`);
  expect(saved).toMatchObject({ entryStatus: "returned", returnReason: "cartons wet from the rain, refused" });
  const grn = await storeApi.try.post("/inventory/grn", { purchaseOrder: po.poId, gateEntry: idOf(gate), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: seed.bin.id, batchNumber: "W1" }] });
  expect(grn.status).toBe(400);
  expect(grn.message).toBe(`${gate.gateEntryNumber} is returned; a GRN cannot be made from it.`);
  const after = await admin.get(`/inventory/purchase-order/${po.poId}`);
  expect(after.items[0]).toMatchObject({ receivedQty: 0, pendingQty: 50 });
});

test("One gate entry, one GRN: after Make GRN → Send to QC the entry is Received; a second GRN (and two at the same instant) is refused", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "The same lorry can never be received twice, from the screen or by two clerks at once." });
  const supplier = await supplierOf(admin, "Once Only Co");
  const po = await sentPo(admin, { supplier, items: [line("Once glue", 100)] });
  const storeApi = await team.api("storekeeper");
  const store = await team.page("storekeeper");
  const gate = await storeApi.post("/inventory/gate-entries", { purchaseOrder: po.poId, vehicleNumber: "GJ01ONE01", challanNumber: "OO-1", items: [{ poItemId: String(po.po.items[0]._id), challanQty: 30 }] });
  await test.step("Make GRN → 30 received → Send to QC: the gate entry shows 'Received (GRN)' and offers no second GRN", async () => {
    await store.goto(`/admin/inventory/gate-entry/edit/${idOf(gate)}`);
    await store.getByRole("button", { name: "Make GRN" }).click();
    await expect(store.getByRole("textbox", { name: "Challan Number" })).toHaveValue("OO-1");
    const row = store.getByRole("row", { name: /Once glue/ });
    await expect(row.getByRole("spinbutton").first()).toHaveValue("30");
    await row.getByRole("spinbutton").nth(1).fill("30");
    await row.getByRole("textbox", { name: /^Batch/ }).fill("OG1");
    await row.getByRole("button", { name: "Select location" }).click();
    await store.getByRole("menuitem", { name: seed.bin.name }).click();
    // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
    await store.getByRole("button", { name: "Save Draft" }).click();
    await expect(store).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
    await store.getByRole("button", { name: "Send to QC" }).click();
    await expect(store.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
    await store.goto(`/admin/inventory/gate-entry/edit/${idOf(gate)}`);
    await expect(store.getByText("Received (GRN)")).toBeVisible();
    await expect(store.getByRole("button", { name: "Make GRN" })).toHaveCount(0);
  });
  await test.step("API: a second GRN from the same entry is refused 'is received'", async () => {
    const res = await storeApi.try.post("/inventory/grn", { purchaseOrder: po.poId, gateEntry: idOf(gate), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 30, storageLocation: seed.bin.id, batchNumber: "OG2" }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe(`${gate.gateEntryNumber} is received; a GRN cannot be made from it.`);
  });
  await test.step("A fresh entry with two GRNs created at the same instant: one 201, one refused", async () => {
    const gate2 = await storeApi.post("/inventory/gate-entries", { purchaseOrder: po.poId, vehicleNumber: "GJ01ONE02", challanNumber: "OO-2", items: [{ poItemId: String(po.po.items[0]._id), challanQty: 20 }] });
    const body = { purchaseOrder: po.poId, gateEntry: idOf(gate2), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 20, storageLocation: seed.bin.id, batchNumber: "OG3" }] };
    const [a, b] = await Promise.all([storeApi.try.post("/inventory/grn", body), storeApi.try.post("/inventory/grn", body)]);
    expect([a.status, b.status].sort()).toEqual([201, 400]);
    expect([a, b].find((r) => r.status === 400).message).toBe(`${gate2.gateEntryNumber} is received; a GRN cannot be made from it.`);
    const grns = rowsOf(await storeApi.get("/inventory/grn", { limit: 50 })).filter((g) => String(g.gateEntry?._id || g.gateEntry) === idOf(gate2));
    expect(grns).toHaveLength(1);
  });
});
