/**
 * Reorder levels, Low stock and projected stock (user decision 2026-10-26), end to end through the HTTP API:
 *   1. rule CRUD: the stock unit is enforced, levels above 0, one rule per item (a second one refused)
 *   2. projected figures of a paper stocked in Sheets with on hand (quarantine and expired lots left out), held for an
 *      approved Job Card MR, a draft and a sent PO (one in Ream), an open RFQ, advance MRs still to buy (requested), an
 *      approved Job Card MR (wanted) and a pending one (waiting, not subtracted); Ream → Sheets conversion; excludeMrId
 *   3. the low list and the suggested quantity (ERPNext rule as the owner gave it, whole units rounded up)
 *   4. create-mr: ONE draft advance-purchase MR for the ticked items (purpose Reorder level, store, Required by = today
 *      + the longest lead time, India date); its quantities then count as requested, so the items are no longer low
 *   5. the projected stock is frozen at the review (point-in-time) while the live figure moves on
 *   6. the same item twice in one MR: refused on create, edit, submit and resubmit; an old MR with duplicates stays
 *      readable
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

const { InventoryStock, MaterialRequisition } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const istDayOf = (v) => new Date(new Date(v).getTime() + 5.5 * 36e5).toISOString().slice(0, 10);
let A; let B; let supplier; let bin; let paper;
const PAPER = 'Reorder Maplitho - 70 GSM';
const paperLine = (quantity, unit = 'Sheets') => ({ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: PAPER, quantity, unit });

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Owner', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Reorder Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
  paper = await Paper.create({ quality: 'Reorder Maplitho', gsm: 70, sizeLength: '23', sizeWidth: '36', stockUom: 'Sheets', unitPerPacking: '500', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
});

/** A stock row of the paper (or of a named item) straight in the database */
const row = (over = {}) => InventoryStock.create({
  itemType: 'paper', item: paper._id, itemModel: 'Paper', itemName: PAPER, unit: 'Sheets', stockUom: 'Sheets', location: bin._id, quantity: 0, status: 1, ...over,
});
const advanceMr = async (items, { submit = false, approve = false, send = false } = {}) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10), items,
  });
  if (submit || approve) await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  if (approve) await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  if (send) await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const jobCardMr = async (items, { approve = false } = {}) => {
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const mr = await A.ok.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc._id), requestingDepartment: 'production', requiredDate: day(10), items });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  if (approve) await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const po = async (items, { send = false } = {}) => {
  const made = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(5), items: items.map((l) => ({ rate: 2, ...l })) });
  if (send) {
    await A.ok.post(`/inventory/purchase-order/${made._id}/submit`);
    const p = await A.ok.get(`/inventory/purchase-order/${made._id}`);
    if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${made._id}/approve`);
    await A.ok.post(`/inventory/purchase-order/${made._id}/send-to-vendor`, { sendVia: 'manual' });
  }
  return A.ok.get(`/inventory/purchase-order/${made._id}`);
};
const projected = (query) => A.ok.get('/inventory/reorder/projected', query);
const numbers = (p) => ({
  onHand: p.onHand, heldForMrs: p.heldForMrs, freeNow: p.freeNow, onOrder: p.onOrder, inRfq: p.inRfq, requested: p.requested,
  wantedByApproved: p.wantedByApproved, waitingApproval: p.waitingApproval, projected: p.projected,
});
const docNumbers = (docs) => docs.map((d) => [d.number, d.qty]);

describe('reorder levels, low stock and projected stock', () => {
  const ctx = {};

  test('1. rule CRUD: stock unit enforced, levels above 0, one rule per item', async () => {
    // Paper is stocked in Sheets: a level in Ream is refused
    const inReam = await A.post('/inventory/reorder/rules', { itemType: 'paper', item: idOf(paper), unit: 'Ream', reorderLevel: 10, reorderQty: 8 });
    expect(inReam.status).toBe(400);
    expect(inReam.body.message).toMatch(/is stocked in Sheets: its reorder level is kept in Sheets, not Ream/);
    const zero = await A.post('/inventory/reorder/rules', { itemType: 'paper', item: idOf(paper), reorderLevel: 0, reorderQty: 8 });
    expect(zero.status).toBe(400);
    expect(zero.body.message).toMatch(/Reorder level must be more than 0/);
    const badLead = await A.post('/inventory/reorder/rules', { itemType: 'paper', item: idOf(paper), reorderLevel: 1, reorderQty: 1, leadTimeDays: 400 });
    expect(badLead.status).toBe(400);
    const missing = await A.post('/inventory/reorder/rules', { itemType: 'paper', item: idOf(fx.userId()), reorderLevel: 1, reorderQty: 1 });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/no longer exists in the item master/);

    const rule = await A.ok.post('/inventory/reorder/rules', { itemType: 'paper', item: idOf(paper), reorderLevel: 6000, reorderQty: 4000, leadTimeDays: 10 });
    expect(rule).toMatchObject({ itemName: PAPER, unit: 'Sheets', reorderLevel: 6000, reorderQty: 4000, leadTimeDays: 10, itemModel: 'Paper', status: 'active' });
    ctx.paperRule = rule;
    // A second rule for the same item is refused, with the level it has
    const twice = await A.post('/inventory/reorder/rules', { itemType: 'paper', item: idOf(paper), reorderLevel: 100, reorderQty: 100 });
    expect(twice.status).toBe(400);
    expect(twice.body.message).toMatch(/already has a reorder level \(6,000 Sheets, reorder 4,000 Sheets\)\. Edit that one instead\./);

    // An item without a master: by type + name (case and spaces ignored), in the unit its stock rows keep
    await row({ itemType: 'other', item: undefined, itemModel: undefined, itemName: 'Reorder glue', unit: 'Kg', stockUom: 'Kg', quantity: 20 });
    const wrongUnit = await A.post('/inventory/reorder/rules', { itemType: 'other', itemName: 'Reorder glue', unit: 'Ltr', reorderLevel: 100, reorderQty: 30 });
    expect(wrongUnit.status).toBe(400);
    expect(wrongUnit.body.message).toMatch(/is stocked in Kg/);
    ctx.glueRule = await A.ok.post('/inventory/reorder/rules', { itemType: 'other', itemName: 'Reorder glue', unit: 'kgs', reorderLevel: 100, reorderQty: 30, leadTimeDays: 3 });
    expect(ctx.glueRule.unit).toBe('Kg');
    const sameName = await A.post('/inventory/reorder/rules', { itemType: 'other', itemName: '  reorder   GLUE ', unit: 'Kg', reorderLevel: 5, reorderQty: 5 });
    expect(sameName.status).toBe(400);
    ctx.boxRule = await A.ok.post('/inventory/reorder/rules', { itemType: 'packing', itemName: 'Reorder box', unit: 'Nos', reorderLevel: 10.5, reorderQty: 2.2, leadTimeDays: 0 });
    expect(ctx.boxRule.unit).toBe('Pcs');

    // Edit, delete (a deleted rule frees the item for a new one)
    const edited = await A.ok.put(`/inventory/reorder/rules/${idOf(rule)}`, { reorderLevel: 7000 });
    expect(edited).toMatchObject({ reorderLevel: 7000, reorderQty: 4000, unit: 'Sheets' });
    const temp = await A.ok.post('/inventory/reorder/rules', { itemType: 'films', itemName: 'Reorder film', unit: 'Roll', reorderLevel: 2, reorderQty: 2 });
    await A.ok.delete(`/inventory/reorder/rules/${idOf(temp)}`);
    expect((await A.delete(`/inventory/reorder/rules/${idOf(temp)}`)).status).toBe(404);
    await A.ok.post('/inventory/reorder/rules', { itemType: 'films', itemName: 'Reorder film', unit: 'Roll', reorderLevel: 2, reorderQty: 2 }).then((r) => A.ok.delete(`/inventory/reorder/rules/${idOf(r)}`));
    // Needs the stock update right
    const reader = api(await makeUser({ name: 'Reader', permissions: ['inventoryStock_read'] }));
    expect((await reader.post('/inventory/reorder/rules', { itemType: 'other', itemName: 'X', unit: 'Kg', reorderLevel: 1, reorderQty: 1 })).status).toBe(403);
    const list = await reader.ok.get('/inventory/reorder/rules');
    expect(list.data.map((r) => r.itemName).sort()).toEqual([PAPER, 'Reorder box', 'Reorder glue'].sort());
  });

  test('2. projected: on hand, held, POs (draft + sent, Ream → Sheets), RFQ, requested, wanted, waiting (not subtracted)', async () => {
    // On hand 3,000 usable; quarantine and an expired lot are not
    await row({ quantity: 3000, batchNumber: 'P-OK' });
    const quarantine = await fx.location({ locationType: 'quarantine', fullName: 'Quarantine' });
    await row({ quantity: 999, location: quarantine._id, batchNumber: 'P-Q' });
    await row({ quantity: 777, batchNumber: 'P-EXP', expiryDate: new Date(`${day(-3)}T00:00:00.000Z`) });

    // Approved Job Card MR for 1,000 Sheets: held 1,000 and wanted 1,000; pending one for 2 Ream (1,000 Sheets): waiting
    ctx.approvedJc = await jobCardMr([paperLine(1000)], { approve: true });
    ctx.pendingJc = await jobCardMr([paperLine(2, 'Ream')]);
    // A draft PO of 2 Ream (1,000 Sheets) and a sent PO of 1,500 Sheets: on order 2,500
    ctx.draftPo = await po([paperLine(2, 'Ream')]);
    ctx.sentPo = await po([paperLine(1500)], { send: true });
    // An approved advance MR of 2 Ream, 1 Ream of it in an open RFQ: in RFQ 500, requested 500; a draft advance MR of 300
    ctx.rfqMr = await advanceMr([paperLine(2, 'Ream')], { approve: true, send: true });
    ctx.rfq = await A.ok.post('/inventory/rfq', {
      materialRequisition: ctx.rfqMr._id, validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }],
      items: [{ ...paperLine(1, 'Ream'), mrItemIndex: 0 }],
    });
    ctx.draftAdvance = await advanceMr([paperLine(300)]);

    const p = await projected({ itemType: 'paper', item: idOf(paper), unit: 'Ream' });
    expect(numbers(p)).toEqual({
      onHand: 3000, heldForMrs: 1000, freeNow: 2000, onOrder: 2500, inRfq: 500, requested: 800,
      wantedByApproved: 1000, waitingApproval: 1000,
      // 3,000 + 2,500 + 500 + 800 − 1,000 (the pending MR is shown, not subtracted)
      projected: 5800,
    });
    expect(p.unit).toBe('Sheets');
    // The documents behind each figure (tooltips)
    expect(docNumbers(p.docs.held)).toEqual([[ctx.approvedJc.requisitionNo, 1000]]);
    expect(docNumbers(p.docs.onOrder).sort()).toEqual([['Draft PO', 1000], [ctx.sentPo.poNumber, 1500]].sort());
    expect(docNumbers(p.docs.inRfq)).toEqual([[ctx.rfq.rfqNumber, 500]]);
    expect(docNumbers(p.docs.requested)).toEqual([[ctx.rfqMr.requisitionNo, 500], [ctx.draftAdvance.requisitionNo, 300]]);
    expect(docNumbers(p.docs.wanted)).toEqual([[ctx.approvedJc.requisitionNo, 1000]]);
    expect(docNumbers(p.docs.waiting)).toEqual([[ctx.pendingJc.requisitionNo, 1000]]);
    // In the asked unit (the MR line's): Ream = 500 Sheets
    expect(p.line).toEqual({ unit: 'Ream', factor: 500, freeNow: 4, coming: 7.6, projected: 11.6 });
    expect(p.rule).toMatchObject({ reorderLevel: 7000, isLow: true, suggestedQty: 4000 });

    // Without the approved Job Card MR (what Review shows for it): its 1,000 is not wanted
    const without = await projected({ itemType: 'paper', item: idOf(paper), excludeMrId: ctx.approvedJc._id });
    expect(without.wantedByApproved).toBe(0);
    expect(without.projected).toBe(6800);
    // Without an advance MR: its own "requested" is left out
    expect((await projected({ itemType: 'paper', item: idOf(paper), excludeMrId: ctx.draftAdvance._id })).requested).toBe(500);

    // The MR's own rfq-plan carries the same figures, without the MR itself
    const plan = await A.ok.get(`/inventory/material-requisition/${ctx.pendingJc._id}/rfq-plan`);
    expect(plan.items[0].projected).toMatchObject({ unit: 'Sheets', waitingApproval: 0, wantedByApproved: 1000, projected: 5800, inLineUnit: 11.6 });
  });

  test('3. low list and the suggested quantity', async () => {
    const low = await A.ok.get('/inventory/reorder/low');
    const byName = Object.fromEntries(low.data.map((r) => [r.itemName, r]));
    // Paper: 5,800 ≤ 7,000; 5,800 + 4,000 is above the level, so the reorder quantity
    expect(byName[PAPER]).toMatchObject({ isLow: true, suggestedQty: 4000, leadTimeDays: 10 });
    expect(byName[PAPER].projected.projected).toBe(5800);
    // Glue: 20 Kg on hand; 20 + 30 is still ≤ 100, so 30 + (100 − 20) = 110 (Kg is not rounded)
    expect(byName['Reorder glue']).toMatchObject({ suggestedQty: 110 });
    // Box: nothing; 0 + 2.2 ≤ 10.5 → 2.2 + 10.5 = 12.7, rounded up to 13 Pcs (a whole unit)
    expect(byName['Reorder box']).toMatchObject({ suggestedQty: 13, severity: 'critical' });
    expect(low.counts).toEqual({ below: 3, all: 3 });
    expect(await A.ok.get('/inventory/reorder/count')).toEqual({ total: 3, critical: 2, high: 0, medium: 1 });
    // The Inventory dashboard counts the same
    const dash = await A.ok.get('/inventory/dashboard');
    expect(dash.lowStockCount).toEqual({ total: 3, critical: 2, high: 0, medium: 1 });
  });

  test('4. create-mr: one draft advance MR for the ticked items; then requested covers them', async () => {
    const zero = await A.post('/inventory/reorder/create-mr', { lines: [{ ruleId: idOf(ctx.paperRule), quantity: 0 }] });
    expect(zero.status).toBe(400);
    expect(zero.body.message).toMatch(/quantity must be more than 0/);
    const twice = await A.post('/inventory/reorder/create-mr', { lines: [{ ruleId: idOf(ctx.paperRule), quantity: 5 }, { ruleId: idOf(ctx.paperRule), quantity: 5 }] });
    expect(twice.status).toBe(400);
    expect(twice.body.message).toMatch(/is ticked twice/);
    // Needs the MR create right
    const reader = api(await makeUser({ name: 'Reader2', permissions: ['inventoryStock_read'] }));
    expect((await reader.post('/inventory/reorder/create-mr', { lines: [{ ruleId: idOf(ctx.glueRule), quantity: 5 }] })).status).toBe(403);

    const res = await A.post('/inventory/reorder/create-mr', { lines: [{ ruleId: idOf(ctx.paperRule), quantity: 4000 }, { ruleId: idOf(ctx.glueRule), quantity: 110 }] });
    expect(res.status).toBe(201);
    const mr = await A.ok.get(`/inventory/material-requisition/${res.body.data._id}`);
    expect(mr).toMatchObject({ mrStatus: 'draft', origin: 'advance_purchase', requestingDepartment: 'store', purpose: { category: 'reorder_level', text: 'Reorder: below reorder level' } });
    // Required by: today + the longest lead time (paper 10 days), India date
    expect(istDayOf(mr.requiredDate)).toBe(day(10));
    expect(mr.items.map((l) => [l.itemType, l.itemName, l.quantity, l.unit, l.stockUom, l.conversionFactor])).toEqual([
      ['paper', PAPER, 4000, 'Sheets', 'Sheets', 1],
      ['other', 'Reorder glue', 110, 'Kg', 'Kg', 1],
    ]);
    expect(idOf(mr.items[0].item)).toBe(idOf(paper));
    expect(mr.items[0]).toMatchObject({ itemModel: 'Paper', gsm: 70, length: '23', width: '36' });
    ctx.reorderMr = mr;

    // The draft MR is "requested" now: neither item is suggested again; the box still is
    const low = await A.ok.get('/inventory/reorder/low');
    expect(low.data.map((r) => r.itemName)).toEqual(['Reorder box']);
    const rules = await A.ok.get('/inventory/reorder/rules');
    const paperRow = rules.data.find((r) => r.itemName === PAPER);
    expect(paperRow).toMatchObject({ isLow: false });
    expect(paperRow.projected.requested).toBe(4800);
    expect(paperRow.projected.projected).toBe(9800);
    expect(paperRow.openReorderMrs.map((d) => d.number)).toEqual([mr.requisitionNo]);
    expect((await A.ok.get('/inventory/reorder/count')).total).toBe(1);
  });

  test('5. Review freezes the projected stock at the decision; the live figure moves on', async () => {
    const mr = await jobCardMr([paperLine(600)]);
    const before = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
    const live = before.items[0].projected;
    // Without itself: the approved Job Card MR is wanted, this pending one is not counted at all
    expect(live).toMatchObject({ wantedByApproved: 1000, waitingApproval: 1000, projected: 9800 });
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'approved' }] });
    const decided = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
    expect(decided.items[0].stockAtReview).toMatchObject({
      projected: 9800,
      projection: { unit: 'Sheets', onHand: 3000, onOrder: 2500, inRfq: 500, requested: 4800, wantedByApproved: 1000, waitingApproval: 1000, projected: 9800 },
    });
    // Later: another 1,000 Sheets ordered. The live figure has it, the review's stays as decided
    await po([paperLine(1000)]);
    const after = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
    expect(after.items[0].projected.projected).toBe(10800);
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].stockAtReview.projected).toBe(9800);
  });

  test('6. the same item twice in one MR: refused on create, edit, submit and resubmit', async () => {
    // Create: the same master item twice
    const dup = await A.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requestingDepartment: 'production', requiredDate: day(5),
      items: [paperLine(100), { itemType: 'other', itemName: 'Dup tape', quantity: 1, unit: 'Pcs' }, paperLine(2, 'Ream'), { itemType: 'other', itemName: ' dup  TAPE', quantity: 3, unit: 'Pcs' }],
    });
    expect(dup.status).toBe(400);
    // Every duplicate is named (the name as typed on the later line)
    expect(dup.body.message).toBe(`${PAPER} is already on line 1. Change its quantity instead. dup  TAPE is already on line 2. Change its quantity instead.`);
    // A Job Card MR too
    const { JobCardGenerate } = require('../../modules/process_approval/models');
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const jcDup = await A.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc._id), requestingDepartment: 'production', requiredDate: day(5), items: [paperLine(10), paperLine(20)] });
    expect(jcDup.status).toBe(400);
    expect(jcDup.body.message).toMatch(/is already on line 1\. Change its quantity instead\./);
    // Different specifications are different items (an item without a master)
    const ok = await advanceMr([
      { itemType: 'ink', itemName: 'Dup varnish', specification: 'Gloss', quantity: 5, unit: 'Kg' },
      { itemType: 'ink', itemName: 'Dup varnish', specification: 'Matt', quantity: 5, unit: 'Kg' },
    ]);
    // Edit: the second line made the same as the first
    const edit = await A.put(`/inventory/material-requisition/${ok._id}`, {
      __v: ok.__v,
      items: [
        { _id: idOf(ok.items[0]._id), itemType: 'ink', itemName: 'Dup varnish', specification: 'Gloss', quantity: 5, unit: 'Kg' },
        { _id: idOf(ok.items[1]._id), itemType: 'ink', itemName: 'Dup varnish', specification: ' gloss ', quantity: 7, unit: 'Kg' },
      ],
    });
    expect(edit.status).toBe(400);
    expect(edit.body.message).toBe(`${ok.requisitionNo}: Dup varnish is already on line 1. Change its quantity instead.`);

    // An old MR saved with duplicates (before the rule) is still readable, its submit refused
    await MaterialRequisition.updateOne({ _id: ok._id }, { $set: { 'items.1.specification': 'Gloss' } });
    const old = await A.ok.get(`/inventory/material-requisition/${ok._id}`);
    expect(old.items).toHaveLength(2);
    expect((await A.ok.get(`/inventory/material-requisition/${ok._id}/rfq-plan`)).items).toHaveLength(2);
    const submit = await A.post(`/inventory/material-requisition/${ok._id}/submit`);
    expect(submit.status).toBe(400);
    expect(submit.body.message).toMatch(/Dup varnish is already on line 1\. Change its quantity instead\./);
    expect((await A.ok.get(`/inventory/material-requisition/${ok._id}`)).mrStatus).toBe('draft');

    // Resubmit: an approved MR whose rejected line is resubmitted as the same item as the other line
    const mr = await advanceMr([
      { itemType: 'ink', itemName: 'Resub varnish', specification: 'Gloss', quantity: 5, unit: 'Kg' },
      { itemType: 'ink', itemName: 'Resub varnish', specification: 'Matt', quantity: 5, unit: 'Kg' },
    ], { submit: true });
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [
      { lineId: idOf(mr.items[0]._id), decision: 'approved' },
      { lineId: idOf(mr.items[1]._id), decision: 'rejected', reason: 'matt is not needed' },
    ] });
    const resub = await A.post(`/inventory/material-requisition/${mr._id}/rejected-lines`, { lines: [{ lineId: idOf(mr.items[1]._id), action: 'resubmit', quantity: 4, specification: 'GLOSS' }] });
    expect(resub.status).toBe(400);
    expect(resub.body.message).toBe(`${mr.requisitionNo}: Resub varnish is already on line 1. Change its quantity instead.`);
    // Resubmitted as a different item it goes back to Review
    await A.ok.post(`/inventory/material-requisition/${mr._id}/rejected-lines`, { lines: [{ lineId: idOf(mr.items[1]._id), action: 'resubmit', quantity: 4, specification: 'Satin' }] });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[1].review.decision).toBe('pending');
  });

  test('7. script: rules proposed from the old stock-row levels (dry run writes nothing; --apply writes; items with a rule skipped)', async () => {
    const script = require('../../scripts/add-reorder-rules-from-stock-levels');
    await row({ itemType: 'other', item: undefined, itemModel: undefined, itemName: 'Script ink tin', unit: 'Pcs', stockUom: 'Pcs', quantity: 3, reorderLevel: 10, maxLevel: 40 });
    await row({ itemType: 'other', item: undefined, itemModel: undefined, itemName: 'Script ink tin', unit: 'Pcs', stockUom: 'Pcs', quantity: 1, reorderLevel: 12, batchNumber: 'S2' });
    await row({ itemType: 'other', item: undefined, itemModel: undefined, itemName: 'Script solvent', unit: 'Ltr', stockUom: 'Ltr', quantity: 1, minLevel: 4 });
    // The paper already has a rule (test 1): skipped
    await row({ quantity: 0, batchNumber: 'P-LEVEL', reorderLevel: 999 });
    const ItemReorderRule = require('../../modules/inventory/models/itemReorderRule.model');
    const before = await ItemReorderRule.countDocuments({ status: 'active' });
    const dry = await script.run({ write: false, log: () => {} });
    expect(dry.proposed.map((r) => [r.itemName, r.unit, r.reorderLevel, r.reorderQty, r.leadTimeDays]).sort()).toEqual([
      // the largest level of the rows; reorder qty = max level − level when a row has a larger max, else the level
      ['Script ink tin', 'Pcs', 12, 28, 7],
      ['Script solvent', 'Ltr', 4, 4, 7],
    ]);
    expect(dry.skipped).toBe(1);
    expect(await ItemReorderRule.countDocuments({ status: 'active' })).toBe(before);
    const applied = await script.run({ write: true, log: () => {} });
    expect(applied.written).toBe(2);
    expect(await ItemReorderRule.countDocuments({ status: 'active' })).toBe(before + 2);
    // Again: nothing more
    expect((await script.run({ write: true, log: () => {} })).written).toBe(0);
  });

  test('8. an approved Job Card MR\'s still-to-buy counts as requested (owner decision): never suggested twice', async () => {
    const item = { itemType: 'other', itemName: 'Indent card', unit: 'Kg' };
    await row({ ...item, item: undefined, itemModel: undefined, stockUom: 'Kg', quantity: 10, batchNumber: 'IC1' });
    const mr = await jobCardMr([{ ...item, quantity: 50 }], { approve: true });
    await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    const p = await projected({ itemType: 'other', itemName: 'Indent card', unit: 'Kg' });
    // 10 held for the MR, 40 still to buy on it
    expect(numbers(p)).toMatchObject({ onHand: 10, heldForMrs: 10, onOrder: 0, inRfq: 0, requested: 40, wantedByApproved: 50, projected: 0 });
    expect(p.docs.requested).toEqual([expect.objectContaining({ number: mr.requisitionNo, qty: 40, kind: 'to_buy' })]);
    // 40 on a PO for the MR: no longer to buy, on order instead
    await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ ...item, quantity: 40, rate: 2, mrItemIndex: 0 }] });
    const after = await projected({ itemType: 'other', itemName: 'Indent card', unit: 'Kg' });
    expect(numbers(after)).toMatchObject({ onHand: 10, onOrder: 40, requested: 0, wantedByApproved: 50, projected: 0 });
    // Review / the MR hint leave the MR itself out: its demand and its to-buy both go
    const without = await projected({ itemType: 'other', itemName: 'Indent card', excludeMrId: mr._id });
    expect(numbers(without)).toMatchObject({ requested: 0, wantedByApproved: 0, onOrder: 40, projected: 50 });
  });
});
