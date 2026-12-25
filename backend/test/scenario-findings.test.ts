/**
 * The buying gaps the ten-order scenario found (docs/scenario-10-orders-findings.md), each on the database:
 *   2. the HSN code kept on every buying line (PO, purchase return, debit note) and the least digits an item's HSN has
 *   3. the job's MR line names the re-order MR that asks again for what a debit note settled
 *   6. the GRN QC's reject reasons from the Reasons master (the ten built in until a company adds its own)
 *   8. a PO made without a mode of transport takes its supplier's last, else the plant's default
 *   9. the rejected goods' review: Return all
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { SettingsService } from '../src/core/settings/settings.service';
import { HSN_MIN_DIGITS, ItemsService } from '../src/modules/masters/items.service';
import { ReasonsService } from '../src/modules/masters/reasons.service';
import { DEFAULT_TRANSPORT, PoService } from '../src/modules/purchasing/po.service';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { DebitNoteService } from '../src/modules/receiving/debit-note.service';
import { GrnService, QcInput } from '../src/modules/receiving/grn.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { MrService } from '../src/modules/stock/mr.service';
import { FLOOR_TOP_UP, FloorTopUpService } from '../src/modules/stock/floor-top-up.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StoragePolicyService } from '../src/modules/stock/storage-policy.service';
import { OrgService } from '../src/core/org/org.service';
import { ProcurementHooks } from '../src/modules/stock/procurement-hooks';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const pos = () => app.get(PoService);
const returns = () => app.get(PurchaseReturnService);

/** The paper and ink of a new MR awarded to a supplier and sent for PO: the draft as Send for PO leaves it */
const draftPo = async (supplier: 'local' | 'mumbai') => {
  const { rfq } = await s.sentRfq({ paperIn: supplier === 'mumbai' ? 'Ream' : undefined });
  const [paper, ink] = rfq.lines;
  const supplierId = supplier === 'local' ? s.t.local : s.t.mumbai;
  if (supplier === 'local') await s.quote(rfq.id, { supplierId, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9.2, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
  else await s.quote(rfq.id, { supplierId, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, quantity: 6, uom: 'Ream', rate: 4500, gstPercent: 12 }] });
  const reviews = app.get(QuotationReviewService);
  const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
  await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, paper.id, [{ supplierId }]), 'kavya');
  const { poIds } = await s.inT(async (ctx) => reviews.sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
  return s.inT((ctx) => pos().get(ctx, poIds[0]));
};

/** The local PO received in full, the QC rejecting 300 sheets of paper for `reason`; its draft purchase return */
const rejected = async (reason = 'gsm_not_matching') => {
  const { mr, po } = await s.sentPo('local');
  const grns = app.get(GrnService);
  const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
  const qc = (lines: QcInput['lines']) => s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines }), 'qadir');
  return { mr, po, grn, qc, lines: grn.lines, reason };
};
const rejectedReturn = async () => {
  const r = await rejected();
  const done = await r.qc([{ lineId: r.lines[0].id, rejected: 300, reason: r.reason }, { lineId: r.lines[1].id, accepted: 5 }]);
  return { ...r, pr: await s.inT((ctx) => returns().get(ctx, done.purchaseReturnId as string)) };
};

describe('2. HSN on the buying lines', () => {
  test('the PO line keeps the item\'s HSN when made; the purchase return and the debit note take it from the PO line, and keep it when the item changes', async () => {
    const { mr, po, pr } = await rejectedReturn();
    expect(po.lines.map((l) => l.hsnCode)).toEqual(['4810', '3215']);
    expect(pr.lines.map((l) => l.hsnCode)).toEqual(['4810']);
    // The item's HSN changed later: what was bought keeps its own
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.paper, { hsnCode: '481013' }));
    expect((await s.inT((ctx) => pos().get(ctx, po.id))).lines[0].hsnCode).toBe('4810');
    await s.inT(async (ctx) => returns().send(ctx, await s.who('mohan'), pr.id, { via: 'manual' }), 'mohan');
    const d = await s.inT(async (ctx) => returns().decide(ctx, await s.who('mohan'), pr.id, { decision: 'debit_note' }), 'mohan');
    const dn = await s.inT((ctx) => app.get(DebitNoteService).get(ctx, d.debitNote?.id as string));
    expect(dn.lines.map((l) => [l.kind, l.hsnCode])).toEqual([['goods', '4810'], ['charges', null]]);
    // The current screens see it too
    const old = await http().get(`/compat/admin/inventory/purchase-order/${legacyId(po.id)}`).set(as('nita'));
    expect(old.body.data.items.map((l: { hsnCode: string }) => l.hsnCode)).toEqual(['4810', '3215']);
    expect(mr.lines).toHaveLength(2);
  });

  test('the least digits of an item\'s HSN (setting masters.hsn_min_digits): 4 by default; at 6 a new 4-digit code is refused, an old item still edits', async () => {
    const items = app.get(ItemsService);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, HSN_MIN_DIGITS, 6));
    expect(await refusal(s.inT((ctx) => items.create(ctx, { itemType: 'ink', name: 'Process Magenta', hsnCode: '3215', gstRate: 18, stockSection: 'store' })))).toBe('HSN code "3215" has 4 digits: this company gives 6 or more (System Settings › HSN digits)');
    const made = await s.inT((ctx) => items.create(ctx, { itemType: 'ink', name: 'Process Magenta', hsnCode: '321511', gstRate: 18, stockSection: 'store' }));
    expect(made.hsnCode).toBe('321511');
    // The ink made before keeps its 4 digits through an edit of something else; a new code must have 6
    const renamed = await s.inT((ctx) => items.update(ctx, s.t.ink, { name: 'Process Cyan HD' }));
    expect(renamed.hsnCode).toBe('3215');
    expect(await refusal(s.inT((ctx) => items.update(ctx, s.t.ink, { hsnCode: '3214' })))).toBe('HSN code "3214" has 4 digits: this company gives 6 or more (System Settings › HSN digits)');
    await s.inT((ctx) => app.get(SettingsService).set(ctx, HSN_MIN_DIGITS, 5)).then(() => { throw new Error('5 was taken'); }, () => null);
  });
});

describe('3. the job\'s MR names the re-order', () => {
  test('after the debit note, the original line says what is asked again and on which MR', async () => {
    const { mr, pr } = await rejectedReturn();
    await s.inT(async (ctx) => returns().send(ctx, await s.who('mohan'), pr.id, { via: 'manual' }), 'mohan');
    const d = await s.inT(async (ctx) => returns().decide(ctx, await s.who('mohan'), pr.id, { decision: 'debit_note' }), 'mohan');
    const original = await s.inT((ctx) => app.get(MrService).get(ctx, mr.id));
    expect(original.lines[0].reorderedOn).toEqual([{ mrId: d.reorderMrs[0].id, number: d.reorderMrs[0].number, status: 'pending_approval', quantity: 300 }]);
    expect(original.lines[1].reorderedOn).toEqual([]);
    const old = await http().get(`/compat/admin/inventory/material-requisition/${legacyId(mr.id)}`).set(as('ravi'));
    expect(old.body.data.items[0].reorderedOn).toMatchObject([{ number: d.reorderMrs[0].number, quantity: 300 }]);
  });
});

describe('6. GRN reject reasons from the Reasons master', () => {
  test('the ten built in until the company adds one; adding one keeps the ten as its own; an inactive one is refused; the screens list the company\'s', async () => {
    const reasons = app.get(ReasonsService);
    const before = await http().get('/compat/admin/inventory/settings/enums').set(as('sunil'));
    expect(before.body.data.rejectionReasons).toHaveLength(10);
    const wavy = await s.inT((ctx) => reasons.create(ctx, { kind: 'grn_reject', code: 'WAVY', label: 'Wavy sheets' }));
    const listed = await s.inT((ctx) => reasons.list(ctx, { kind: 'grn_reject' }));
    expect(listed.map((r) => r.code)).toContain('MOISTURE_HIGH');
    expect(listed).toHaveLength(11);
    const after = await http().get('/compat/admin/inventory/settings/enums').set(as('sunil'));
    expect(after.body.data.rejectionReasons).toContainEqual({ value: 'wavy', label: 'Wavy sheets', needsNote: false, active: true });
    await s.inT((ctx) => reasons.setStatus(ctx, listed.find((r) => r.code === 'MOISTURE_HIGH')?.id as string, 0));
    // An inactive reason is still sent, marked, so older GRNs show its words (BUYING-22)
    const inactive = await http().get('/compat/admin/inventory/settings/enums').set(as('sunil'));
    expect(inactive.body.data.rejectionReasons.find((o: { value: string }) => o.value === 'moisture_high')).toMatchObject({ active: false });

    const r = await rejected();
    expect(await refusal(r.qc([{ lineId: r.lines[0].id, rejected: 300, reason: 'moisture_high' }, { lineId: r.lines[1].id, accepted: 5 }]))).toMatch(/^Line 1: choose the rejection reason \(.*wavy.*\)$/);
    expect(await refusal(r.qc([{ lineId: r.lines[0].id, rejected: 300, reason: 'other' }, { lineId: r.lines[1].id, accepted: 5 }]))).toBe('Line 1: describe the rejection reason');
    const done = await r.qc([{ lineId: r.lines[0].id, rejected: 300, reason: 'WAVY' }, { lineId: r.lines[1].id, accepted: 5 }]);
    const grn = await s.inT((ctx) => app.get(GrnService).get(ctx, done.grn.id));
    expect(grn.lines[0].qc?.reason).toBe('wavy');
    expect(wavy.kindLabel).toBe('GRN QC reject');
  });
});

describe('8. the mode of transport of a PO sent for PO', () => {
  test('the plant\'s default (road) when its supplier has no PO yet; then the supplier\'s last PO\'s; another supplier the changed default', async () => {
    const first = await draftPo('local');
    expect(first.modeOfTransport).toBe('road');
    await s.inT((ctx) => pos().update(ctx, first.id, { modeOfTransport: 'courier' }), 'nita');
    await s.inT((ctx) => app.get(SettingsService).set(ctx, DEFAULT_TRANSPORT, 'rail', { plantId: s.t.ahd }));
    expect((await draftPo('local')).modeOfTransport).toBe('courier');
    expect((await draftPo('mumbai')).modeOfTransport).toBe('rail');
    // No default: the buyer fills it in, as before
    await s.inT((ctx) => app.get(SettingsService).set(ctx, DEFAULT_TRANSPORT, null, { plantId: s.t.ahd }));
    await owner.query(`update purchase_orders set mode_of_transport = null where supplier_id = $1`, [s.t.mumbai]);
    expect((await draftPo('mumbai')).modeOfTransport).toBeNull();
  });
});

describe('9. Return all', () => {
  test('nothing kept, retested or scrapped: the note in the change log, the goods still to go back; refused with lines or without a note', async () => {
    const { pr } = await rejectedReturn();
    expect(await refusal(s.inT(async (ctx) => returns().review(ctx, await s.who('mohan'), pr.id, { returnAll: true }), 'mohan'))).toBe('Write the review note: why the goods are kept, retested or scrapped');
    expect(await refusal(s.inT(async (ctx) => returns().review(ctx, await s.who('mohan'), pr.id, { returnAll: true, note: 'all wet', lines: [{ lineId: pr.lines[0].id, keep: 1 }] }), 'mohan'))).toBe('Return all keeps, retests and scraps nothing: send it without lines');
    const res = await http().post(`/compat/admin/inventory/purchase-return/${legacyId(pr.id)}/review`).set(as('mohan')).send({ note: 'the whole lot is wet', returnAll: true });
    expect([res.status, res.body.message]).toEqual([200, 'Reviewed: everything goes back to the supplier']);
    const after = await s.inT((ctx) => returns().get(ctx, pr.id));
    expect([after.status, after.lines[0].toReturn]).toEqual(['draft', 300]);
    const log = (await owner.query(`select reason, changes from change_log where doc_id = $1 and action = 'update' order by at desc limit 1`, [pr.id])).rows[0];
    expect(log).toEqual({ reason: 'the whole lot is wet', changes: [{ field: 'line 1', from: null, to: { returnAll: 300, uom: 'Sheets' } }] });
  });
});

describe('1. a cancelled job\'s buying', () => {
  test('its open PO lines are named, line by line, with what is still due; the PO marks them; nothing is cancelled for the buyer', async () => {
    const { mr, po } = await s.sentPo('local');
    const open = await s.inT((ctx) => app.get(ProcurementHooks).openLines(ctx, mr.lines.map((l) => l.id)));
    expect(open.map((o) => [o.docType, o.number, o.lineNo, o.open, o.uom])).toEqual([['PO', po.number, 1, 3000, 'Sheets'], ['PO', po.number, 2, 5, 'Kg']]);
    const before = await http().get(`/compat/admin/inventory/purchase-order/${legacyId(po.id)}`).set(as('nita'));
    expect(before.body.data.items.map((l: { jobCancelled: unknown }) => l.jobCancelled)).toEqual([null, null]);
    // The job cancelled (its MR with it)
    await owner.query(`update documents set status = 'cancelled' where id = $1`, [mr.jobDocId]);
    const after = await http().get(`/compat/admin/inventory/purchase-order/${legacyId(po.id)}`).set(as('nita'));
    expect(after.body.data.items.map((l: { jobCancelled: { mr: string } | null }) => l.jobCancelled?.mr)).toEqual([mr.number, mr.number]);
    expect(after.body.data.poStatus).toBe('sent_to_vendor');
  });
});

describe('4. the floor kept between its Min and Max', () => {
  test('a floor item used below its floor Min asks the store by itself (a draft transfer up to the Max, from the store\'s lots); nothing asked twice; off: by hand only', async () => {
    const ledger = app.get(StockLedgerService);
    const floor = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'FLOOR', name: 'Press floor', kind: 'production' }));
    const magenta = (await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Process Magenta', hsnCode: '3215', gstRate: 18, stockSection: 'floor' }))).id;
    await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: magenta, issueLocationId: floor.id, floorMin: 4, floorMax: 10, replenishFromLocationId: s.t.store }));
    const post = (lines: object[]) => s.inT((ctx) => ledger.post(ctx, { lines } as never), 'ravi');
    await post([{ movementType: 'opening', itemId: magenta, storageLocationId: s.t.store, quantity: 20, rate: 900 }, { movementType: 'opening', itemId: magenta, storageLocationId: floor.id, quantity: 5, rate: 900 }]);
    const drafts = () => owner.query(`select d.number, t.from_location_id, t.to_location_id, l.quantity::float8 as q from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines l on l.transfer_id = t.id where d.status = 'draft' and l.item_id = $1`, [magenta]).then((r) => r.rows);
    expect(await drafts()).toEqual([]);

    // 2 Kg used on the floor: 3 left, below the Min of 4 → the store is asked for 7 (up to the Max of 10)
    await post([{ movementType: 'issue', itemId: magenta, storageLocationId: floor.id, quantity: 2 }]);
    expect((await drafts()).map((d) => [d.from_location_id, d.to_location_id, d.q])).toEqual([[s.t.store, floor.id, 7]]);
    const short = await s.inT((ctx) => app.get(FloorTopUpService).shortages(ctx, s.t.ahd));
    expect(short).toEqual([]);
    // More used while it is asked: the draft counts as coming (3 − 1 + 7 = 9 ≥ 4), nothing asked twice
    await post([{ movementType: 'issue', itemId: magenta, storageLocationId: floor.id, quantity: 1 }]);
    expect(await drafts()).toHaveLength(1);
    // Another floor item below its Min later goes on the same open request (the second run made one draft an ink)
    const black = (await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Process Black', hsnCode: '3215', gstRate: 18, stockSection: 'floor' }))).id;
    await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: black, issueLocationId: floor.id, floorMin: 2, floorMax: 5, replenishFromLocationId: s.t.store }));
    await post([{ movementType: 'opening', itemId: black, storageLocationId: s.t.store, quantity: 10, rate: 800 }, { movementType: 'opening', itemId: black, storageLocationId: floor.id, quantity: 3, rate: 800 }]);
    await post([{ movementType: 'issue', itemId: black, storageLocationId: floor.id, quantity: 2 }]);
    const open = (await owner.query(`select d.number, count(l.*)::int as lines, t.reason from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines l on l.transfer_id = t.id where d.status = 'draft' group by 1, 3`)).rows;
    expect(open).toEqual([{ number: expect.stringMatching(/^TRF-/), lines: 2, reason: 'Floor top-up: Process Magenta, Process Black below the floor Min' }]);
    await owner.query(`delete from stock_transfer_lines where item_id = $1`, [black]);
    // The screen lists what is short and asks by hand (the setting off: nothing by itself)
    await owner.query(`update documents set status = 'cancelled' where doc_type = 'TRF'`);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, FLOOR_TOP_UP, 'off'));
    await post([{ movementType: 'issue', itemId: magenta, storageLocationId: floor.id, quantity: 1 }]);
    expect(await drafts()).toEqual([]);
    const listed = await http().get('/compat/admin/inventory/storage-policies/floor-top-up').set(as('ravi'));
    expect(listed.body.data.data.filter((x: { itemName: string }) => x.itemName === 'Process Magenta')).toMatchObject([{ itemName: 'Process Magenta', onFloor: 1, floorMin: 4, floorMax: 10, coming: 0, toMove: 9, inSource: 20 }]);
    const asked = await http().post('/compat/admin/inventory/storage-policies/floor-top-up').set(as('ravi')).send({ plantId: legacyId(s.t.ahd) });
    expect(asked.body.message).toMatch(/^Asked the store: TRF-/);
    expect((await drafts()).map((d) => d.q)).toEqual([9]);
    // The store short (2 Kg left): asked for those 2, still below the Min; a second ask never asks the same 2 again
    await owner.query(`update documents set status = 'cancelled' where doc_type = 'TRF'`);
    await post([{ movementType: 'issue', itemId: magenta, storageLocationId: s.t.store, quantity: 18 }]);
    await http().post('/compat/admin/inventory/storage-policies/floor-top-up').set(as('ravi')).send({ plantId: legacyId(s.t.ahd) });
    expect((await drafts()).map((d) => d.q)).toEqual([2]);
    const still = await http().get('/compat/admin/inventory/storage-policies/floor-top-up').set(as('ravi'));
    expect(still.body.data.data.filter((x: { itemName: string }) => x.itemName === 'Process Magenta')).toMatchObject([{ onFloor: 1, coming: 2, toMove: 0, inSource: 0 }]);
    const again = await http().post('/compat/admin/inventory/storage-policies/floor-top-up').set(as('ravi')).send({ plantId: legacyId(s.t.ahd) });
    expect(again.body.message).toMatch(/^Nothing to ask/);
    expect((await drafts()).map((d) => d.q)).toEqual([2]);
  });
});
