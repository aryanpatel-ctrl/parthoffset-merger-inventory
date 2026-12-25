/**
 * GRNs and QC on the database: made against a sent PO only (not a draft, cancelled or held one), its lines PO lines,
 * never more than still open (other GRNs not yet checked count), challan differences explained; sent to QC into
 * quality-inspection stock at a store location, batch = the GRN number or the supplier's, valued at the PO line's
 * taxable value per stock unit; cancelled before QC (posting reversed), never after. The QC by an inspector (the
 * receiver needs grn_qc_own): accepted + rejected = received, accepted → usable and received on the PO (statuses
 * follow), rejected → blocked and into a draft purchase return priced like the PO; frozen; MR figures follow; two at
 * once never over-receive.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../src/core/documents/documents.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { GrnInput, GrnService, QcInput } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { GST_INPUT_CREDIT, PoService, VALUE_INCLUDES_CHARGES } from '../src/modules/purchasing/po.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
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

const grns = () => app.get(GrnService);
const pos = () => app.get(PoService);
const ledger = () => app.get(StockLedgerService);
const create = (input: GrnInput, by = 'sunil') => s.inT(async (ctx) => grns().create(ctx, input, await s.who(by)), by);
const sendToQc = (id: string, by = 'sunil') => s.inT(async (ctx) => grns().sendToQc(ctx, id, await s.who(by)), by);
const qc = (id: string, input: QcInput, by = 'qadir') => s.inT(async (ctx) => grns().recordQc(ctx, await s.who(by), id, input), by);
const po = (id: string) => s.inT((ctx) => pos().get(ctx, id));
const balances = (itemId: string) => s.inT(async (ctx) => (await ledger().balances(ctx, { itemId })).map((b) => [b.location, b.batch, b.stockType, b.quantity, b.value]));
const reconcile = () => s.inT((ctx) => ledger().reconcile(ctx));
/** [onOrder, toRfq] of each MR line */
const mrFigures = async (mrId: string) => (await s.inT((ctx) => app.get(MrService).figures(ctx, mrId))).map((f) => [f.figures.onOrder, f.figures.toRfq]);
/** Paper (and ink) of the PO received as ordered, sent to QC */
const received = async (supplier: 'local' | 'mumbai' = 'local') => {
  const { mr, po: p } = await s.sentPo(supplier);
  const lines = p.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity }));
  const grn = await create({ poId: p.id, storageLocationId: s.t.store, challanNo: 'DC-881', vehicleNo: 'GJ01AB1234', lines });
  await sendToQc(grn.id);
  return { mr, po: p, grn: await s.inT((ctx) => grns().get(ctx, grn.id)) };
};

describe('GRN', () => {
  test('against a sent PO only: a draft, cancelled or held PO is refused; a store location of its plant; lines are its own lines', async () => {
    const { po: sent } = await s.sentPo('mumbai');
    const line = sent.lines[0];
    const base = { poId: sent.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 6 }] };
    await s.inT((ctx) => pos().hold(ctx, sent.id, 'client payment pending'));
    expect(await refusal(create(base))).toBe(`${sent.number} is on hold (client payment pending); goods cannot be received against it until it is resumed.`);
    await s.inT((ctx) => pos().resume(ctx, sent.id));
    expect(await refusal(create({ ...base, storageLocationId: s.t.qc }))).toBe('QC area is a quarantine location: goods are received into a store location');
    expect(await refusal(create({ ...base, lines: [{ poLineId: line.id, quantity: 6 }, { poLineId: line.id, quantity: 1 }] }))).toBe('Line 2 repeats line 1 (the same PO line): change the quantity there instead');
    expect(await refusal(create({ ...base, lines: [{ poLineId: s.t.paper, quantity: 6 }] }))).toBe(`Line 1 is not a line of ${sent.number}`);
    expect(await refusal(create({ ...base, receiptDate: '2999-01-01' }))).toBe("The receipt date can't be in the future (2999-01-01)");
    // Not before the PO was sent (today here)
    expect(await refusal(create({ ...base, receiptDate: inDays(-1) }))).toBe(`The receipt date ${inDays(-1)} is before ${sent.number} was sent (${inDays(0)}): goods are received against a sent order; check the date on the challan`);
    // A draft GRN on the PO: the PO can't be cancelled under it; once it is cancelled, the PO can, and then takes no GRN
    const draft = await create(base);
    expect(draft).toMatchObject({ number: expect.stringMatching(/^GRN-\d{4}-0001$/), status: 'draft', poNumber: sent.number });
    expect(await refusal(s.inT((ctx) => pos().cancel(ctx, sent.id, 'order dropped')))).toBe(`Can't cancel ${sent.number}: ${draft.number} (draft) is still open. Deal with it first.`);
    await s.inT(async (ctx) => grns().cancel(ctx, draft.id, 'entered on the wrong PO', await s.who('sunil')), 'sunil');
    await s.inT((ctx) => pos().cancel(ctx, sent.id, 'order dropped'));
    expect(await refusal(create(base))).toBe(`${sent.number} is cancelled: nothing can be received against it`);

    // A PO not sent yet
    const { po: unsent } = await s.sentPo('mumbai', { send: false });
    expect(await refusal(create({ ...base, poId: unsent.id, lines: [{ poLineId: unsent.lines[0].id, quantity: 6 }] }))).toBe('Draft PO is not sent yet: goods are received against a sent PO');
  });

  test('never more than a line still has open (other GRNs not yet checked count, in stock units); counted ≠ challan needs a reason', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const line = p.lines[0];
    expect(line).toMatchObject({ quantity: 6, uom: 'Ream', quantityStock: 3000 });
    expect(await refusal(create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 6.002 }] }))).toBe(`Line 1: only 6 Ream are still open on ${p.number}`);
    expect(await refusal(create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 3.8, challanQuantity: 4 }] })))
      .toBe('Line 1: the challan says 4, 3.8 were counted: give the reason (transit_shortage, transit_damage, excess_supplied, counting_error, other)');
    const first = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 3.8, challanQuantity: 4, varianceReason: 'transit_damage', varianceNote: 'two bundles wet', batch: 'MILL-77' }] });
    // 3.8 Ream = 1900 Sheets, in the PO line's unit as counted
    expect(first.lines[0]).toMatchObject({ quantity: 3.8, uom: 'Ream', receivedStock: 1900, challanQuantity: 4, varianceReason: 'transit_damage', supplierBatch: 'MILL-77', batch: 'MILL-77' });
    expect(await refusal(create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 2.5 }] })))
      .toBe(`Line 1: only 2.2 Ream are still open on ${p.number} (3.8 Ream in ${first.number}, not checked yet)`);
    // The draft is edited (quantities checked again, its own claim left out)
    const edited = await s.inT(async (ctx) => grns().update(ctx, first.id, { lines: [{ poLineId: line.id, quantity: 6 }], vehicleNo: 'MH04XY9876' }, await s.who('sunil')), 'sunil');
    expect(edited).toMatchObject({ vehicleNo: 'MH04XY9876', lines: [{ quantity: 6, receivedStock: 3000, batch: first.number, varianceReason: null }] });
  });

  test('the PO line\'s own conversion: the item\'s Ream changed after the PO was made, the delivery still counts 500 Sheets a Ream (SAP: the PO item\'s conversion)', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const line = p.lines[0];
    expect(line).toMatchObject({ quantity: 6, uom: 'Ream', quantityStock: 3000, factor: 500 });
    // The paper's Ream changed on the item (a new factor) while the PO is open
    await s.inT(async (ctx) => app.get(ItemsService).update(ctx, s.t.paper, { purchaseUoms: [{ uom: 'Ream', factor: 400 }, { uom: 'Kg', factor: 5 }] }), 'sunil');
    // All 6 Ream delivered: 3000 Sheets, the whole line (not 2400 with 600 left open)
    const grn = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 6 }] });
    expect(grn.lines[0]).toMatchObject({ quantity: 6, uom: 'Ream', receivedStock: 3000 });
    expect((await s.inT((ctx) => pos().get(ctx, p.id), 'sunil')).lines[0].factor).toBe(500);
  });

  test('sent to QC: into quality inspection at the store, valued at the PO line\'s landed cost per stock unit (discount in, its share of the freight in, GST out); the MR still sees it on order', async () => {
    const { mr, po: p, grn } = await received('local');
    expect(grn).toMatchObject({ status: 'sent_to_qc', challanNo: 'DC-881', vehicleNo: 'GJ01AB1234' });
    // Paper 3000 × 9.20 less 5% = 26220, ink 5 × 800 less 5% = 3800; the 500 freight shared by taxable value: paper
    // 436.71 (26220 of 30020) → 8.88557 a sheet = 26656.71; ink 63.29 → 3863.29 (GST is claimed back: not in the value)
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'quality', 3000, 26656.71]]);
    expect(await balances(s.t.ink)).toEqual([['Main store', grn.number, 'quality', 5, 3863.2911]]);
    expect((await po(p.id)).lines.map((l) => [l.receivedStock, l.status])).toEqual([[0, 'open'], [0, 'open']]);
    expect(await mrFigures(mr.id)).toEqual([[3000, 0], [5, 0]]);
    const flow = await s.inT((ctx) => app.get(DocumentService).flow(ctx, grn.id));
    // Where it came from (the job, its MR, the RFQ, the review, the PO) and what was made from it (the receipt posting)
    expect(flow.map((f) => [f.docType, f.relation, f.depth])).toEqual([['TJOB', 'material_for', -5], ['MR', 'quoted_in', -4], ['RFQ', 'reviewed_in', -3], ['QR', 'ordered_as', -2], ['PO', 'received_as', -1], ['MATDOC', 'posted_as', 1]]);
    expect(await refusal(s.inT(async (ctx) => grns().update(ctx, grn.id, { remarks: 'x' }, await s.who('sunil')), 'sunil'))).toBe(`${grn.number} is sent to qc: only a draft GRN is edited`);
    expect(await refusal(sendToQc(grn.id))).toBe(`${grn.number} is sent to qc: only a draft GRN is sent to QC`);
    expect(await reconcile()).toEqual([]);
  });

  test('landed cost follows the company\'s settings: charges left out when it says so; GST in the value when it can\'t claim it back', async () => {
    const set = (key: string, value: boolean) => s.inT((ctx) => app.get(SettingsService).set(ctx, key, value, { companyId: s.t.companyId }));
    await set(VALUE_INCLUDES_CHARGES, false);
    const { grn } = await received('local');
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'quality', 3000, 26220]]);
    await set(VALUE_INCLUDES_CHARGES, true);
    await set(GST_INPUT_CREDIT, false);
    const { po: p } = await s.sentPo('local');
    // (26220 + 436.71 freight + 12% GST 3146.40) / 3000
    expect((await s.inT(async (ctx) => pos().landedRates(ctx, await pos().get(ctx, p.id)))).get(p.lines[0].id)).toBe(9.93437);
  });

  test('two deliveries of one supplier batch in QC together share its lot: what leaves it leaves at the lot\'s average; balances always equal their movements', async () => {
    const { po: a } = await s.sentPo('mumbai');
    const { po: b } = await s.sentPo('local');
    const first = await create({ poId: a.id, storageLocationId: s.t.store, lines: [{ poLineId: a.lines[0].id, quantity: 2, batch: 'B1' }] });
    await sendToQc(first.id);
    const second = await create({ poId: b.id, storageLocationId: s.t.store, lines: [{ poLineId: b.lines[0].id, quantity: 1000, batch: 'B1' }] });
    await sendToQc(second.id);
    const [[, , , inQc, worth]] = await balances(s.t.paper);
    expect(inQc).toBe(2000);
    // The first accepted at the lot's average; the second cancelled takes what is left
    await qc(first.id, { lines: [{ lineId: first.lines[0].id, accepted: 1000 }] });
    await s.inT(async (ctx) => grns().cancel(ctx, second.id, 'wrong PO', await s.who('sunil')), 'sunil');
    expect(await balances(s.t.paper)).toEqual([['Main store', 'B1', 'unrestricted', 1000, Math.round((worth as number) * 5000) / 10000]]);
    expect(await reconcile()).toEqual([]);
  });

  test('a held PO takes no new deliveries (GRN, receipt into QC); goods already in QC are checked as usual', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const half = { poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 3 }] };
    const inQc = await create(half);
    await sendToQc(inQc.id);
    const waiting = await create(half);
    await s.inT((ctx) => pos().hold(ctx, p.id, 'client payment pending'));
    expect(await refusal(sendToQc(waiting.id))).toBe(`${p.number} is on hold (client payment pending); goods cannot be received against it until it is resumed.`);
    const done = await qc(inQc.id, { lines: [{ lineId: inQc.lines[0].id, accepted: 1500 }] });
    expect(done.grn.status).toBe('qc_done');
    expect((await po(p.id)).lines[0].receivedStock).toBe(1500);
  });

  test('cancelled before its QC: the posting into quality inspection is reversed and the PO line is open again', async () => {
    const { po: p, grn } = await received('mumbai');
    expect(await refusal(s.inT(async (ctx) => grns().cancel(ctx, grn.id, '', await s.who('sunil')), 'sunil'))).toBe(`A reason is required to cancel ${grn.number}`);
    const cancelled = await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'wrong supplier challan', await s.who('sunil')), 'sunil');
    expect(cancelled.status).toBe('cancelled');
    expect(await balances(s.t.paper)).toEqual([]);
    const receipt = await s.inT((ctx) => ledger().get(ctx, grn.receiptDocId as string));
    expect(receipt.status).toBe('reversed');
    expect(await reconcile()).toEqual([]);
    const again = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] });
    expect(again.lines[0].receivedStock).toBe(3000);
  });
});

describe('QC', () => {
  test('its own right: the receiver needs grn_qc_own, someone without grn_qc is refused', async () => {
    const { grn } = await received('mumbai');
    const lines = [{ lineId: grn.lines[0].id, accepted: 3000 }];
    expect(await refusal(qc(grn.id, { lines }, 'sunil'))).toBe(`You received ${grn.number}: recording its QC needs the right grn_qc_own (the receiver is not the inspector)`);
    const asRavi = await http().post(`/admin/grns/${grn.id}/qc`).set('Authorization', `Bearer ${s.t.users.ravi.token}`).send({ lines });
    expect([asRavi.status, asRavi.body]).toEqual([403, { status: false, message: 'You do not have the right to do this (grn_qc)' }]);
    // With the own right, the receiver may check his own receipt
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'QC own', $2) returning id`, [s.t.tenantId, ['grn_qc_own']])).rows;
    await owner.query(`insert into user_roles (tenant_id, user_id, role_id, plant_id, company_id) values ($1, $2, $3, $4, $5)`, [s.t.tenantId, s.t.users.sunil.id, roleId, s.t.ahd, s.t.companyId]);
    expect((await qc(grn.id, { lines }, 'sunil')).grn.status).toBe('qc_done');
  });

  test('accepted → usable and received on the PO; rejected → blocked in quarantine and a draft purchase return priced like the PO; MR figures follow', async () => {
    const { mr, po: p, grn } = await received('local');
    const [paper, ink] = grn.lines;
    expect(await refusal(qc(grn.id, { lines: [{ lineId: paper.id, accepted: 2700, rejected: 200, reason: 'gsm_not_matching' }, { lineId: ink.id, accepted: 5 }] })))
      .toBe('Line 1: accepted (2700) + rejected (200) must be the 3000 Sheets received');
    expect(await refusal(qc(grn.id, { lines: [{ lineId: paper.id, rejected: 300 }, { lineId: ink.id, accepted: 5 }] }))).toMatch(/^Line 1: choose the rejection reason/);
    expect(await refusal(qc(grn.id, { inspectedOn: '2020-01-01', lines: [{ lineId: paper.id, accepted: 3000 }, { lineId: ink.id, accepted: 5 }] })))
      .toBe(`The QC of ${grn.number} can't be dated 2020-01-01: the goods were received on ${grn.receiptDate}`);

    const done = await qc(grn.id, { notes: 'GSM 280 on 3 bundles', lines: [{ lineId: paper.id, rejected: 300, reason: 'gsm_not_matching', note: 'measured 280' }, { lineId: ink.id, accepted: 5 }] });
    expect(done.grn).toMatchObject({ status: 'qc_done', inspection: { inspectedBy: s.t.users.qadir.id, notes: 'GSM 280 on 3 bundles', rejectLocationId: s.t.qc } });
    expect(done.grn.lines.map((l) => l.qc)).toEqual([
      { accepted: 2700, rejected: 300, acceptedQty: 2700, rejectedQty: 300, reason: 'gsm_not_matching', note: 'measured 280', remarks: null },
      { accepted: 5, rejected: 0, acceptedQty: 5, rejectedQty: 0, reason: null, note: null, remarks: null },
    ]);
    // Paper 2700 usable at its landed 8.88557 (23991.04), 300 blocked in the QC area (2665.67); nothing left in quality
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'unrestricted', 2700, 23991.039], ['QC area', `QC-${grn.number}`, 'blocked', 300, 2665.671]]);
    expect(await balances(s.t.ink)).toEqual([['Main store', grn.number, 'unrestricted', 5, 3863.2911]]);
    expect(await reconcile()).toEqual([]);
    const after = await po(p.id);
    expect(after.status).toBe('partially_received');
    expect(after.lines.map((l) => [l.receivedStock, l.closedShortStock, l.status])).toEqual([[2700, 0, 'partially_received'], [5, 0, 'received']]);
    // The rejected 300 sheets are still on order (replacement or debit note decides); the accepted stock is the job's
    expect(await mrFigures(mr.id)).toEqual([[300, 0], [0, 0]]);
    const live = await s.inT((ctx) => app.get(MrService).figures(ctx, mr.id));
    expect(live.map((f) => [f.figures.reserved, f.figures.available])).toEqual([[2700, 2700], [5, 5]]);

    // The return: 300 sheets at 8.74 = 2622, CGST + SGST 6% each, as the PO (same state)
    const pr = await s.inT((ctx) => app.get(PurchaseReturnService).get(ctx, done.purchaseReturnId as string));
    expect(pr).toMatchObject({ number: expect.stringMatching(/^PR-\d{4}-0001$/), status: 'draft', grnNumber: grn.number, poNumber: p.number, isInterState: false, taxableAmount: 2622, cgstAmount: 157.32, sgstAmount: 157.32, igstAmount: 0, totalAmount: 2936.64 });
    expect(pr.lines).toEqual([expect.objectContaining({ itemName: paper.itemName, rejected: 300, toReturn: 300, inBlocked: 300, owed: 300, replaced: 0, unitValue: 8.74, gstPercent: 12, rejectionReason: 'gsm_not_matching', blockedBatch: `QC-${grn.number}` })]);
    const flow = await s.inT((ctx) => app.get(DocumentService).flow(ctx, p.id));
    expect(flow.filter((f) => f.depth > 0).map((f) => [f.docType, f.depth])).toEqual([['GRN', 1], ['MATDOC', 2], ['MATDOC', 2], ['PR', 2]]);

    // Frozen: once checked, never again; cancelled once posted only while its rejected goods are untouched (S5b: SAP 102,
    // test/s5b-receiving.test.ts); a QC never rewritten
    expect(await refusal(qc(grn.id, { lines: [{ lineId: paper.id, accepted: 3000 }, { lineId: ink.id, accepted: 5 }] }))).toBe(`${grn.number} was already checked on ${done.grn.inspection?.inspectedOn}`);
    expect(await refusal(s.inT((ctx) => ctx.tx.execute(`update grn_inspection_lines set accepted_stock = 3000` as never)))).toMatch(/permission denied/);
  });

  test('the hold history (owner 2026-11-17): goods bought for a job line accepted at QC are its own, said received on its MR; the GRN reversed (a wrong receipt) says what the job lost, with the reason', async () => {
    const { mr, grn } = await received('local');
    const [paper, ink] = grn.lines;
    const log = async () => (await owner.query(`select user_id, reason, meta from change_log where doc_id = $1 and kind = 'hold' order by seq`, [mr.id])).rows
      .map((r) => [r.meta.hold.item, r.user_id, r.meta.text, r.reason]);
    const PAPER = 'Art Card - 300 GSM - ITC';
    expect(await log()).toEqual([
      [PAPER, s.t.users.meena.id, `held 0 Sheets of ${PAPER}; 3,000 short`, null],
      ['Process Cyan', s.t.users.meena.id, 'held 0 Kg of Process Cyan; 5 short', null],
    ]);
    await qc(grn.id, { lines: [{ lineId: paper.id, accepted: 3000 }, { lineId: ink.id, accepted: 5 }] });
    expect((await log()).slice(2)).toEqual([
      [PAPER, s.t.users.qadir.id, `received 3,000 Sheets of ${PAPER} bought for it on ${grn.number}: holds 3,000; 0 short; 3,000 its own`, null],
      ['Process Cyan', s.t.users.qadir.id, `received 5 Kg of Process Cyan bought for it on ${grn.number}: holds 5; 0 short; 5 its own`, null],
    ]);
    await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'wrong lorry', await s.who('sunil')), 'sunil');
    expect((await log()).slice(4)).toEqual([
      [PAPER, s.t.users.sunil.id, `reversed ${grn.number} (a wrong receipt): 3,000 Sheets of ${PAPER} lost; holds 0; 3,000 short`, 'wrong lorry'],
      ['Process Cyan', s.t.users.sunil.id, `reversed ${grn.number} (a wrong receipt): 5 Kg of Process Cyan lost; holds 0; 5 short`, 'wrong lorry'],
    ]);
  });

  test('bought by weight and counted (catch weight, owner 2026-11-03): the PO, QC and return go by the weight; the accepted goods take the count at the weight\'s value; the job sees what is short', async () => {
    const { mr, po: p } = await s.sentPo('mumbai');
    const line = p.lines[0];
    const at = (countedQuantity: number) => create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 6, countedQuantity }] });
    // 6 Ream = 3000 Sheets by the PO's conversion; a count far off is a typing mistake (10 % allowed); whole sheets
    expect(await refusal(at(2500))).toBe('Line 1: 2500 Sheets counted is 16.7% off the 3000 Sheets the weight gives (10% allowed): check the count');
    expect(await refusal(at(2970.5))).toBe('Line 1: 2970.5 is not a quantity of Sheets (whole numbers only)');
    const grn = await at(2970);
    expect(grn.lines[0]).toMatchObject({ quantity: 6, uom: 'Ream', receivedStock: 3000, countedStock: 2970 });
    await sendToQc(grn.id);
    // In quality inspection as the weight gives, at the PO's 9 a sheet (4500 a Ream)
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'quality', 3000, 27000]]);
    // The 30 short come out of the accepted goods: they must be more
    const id = grn.lines[0].id;
    expect(await refusal(qc(grn.id, { lines: [{ lineId: id, accepted: 30, rejected: 2970, reason: 'gsm_not_matching' }] })))
      .toBe('Line 1: the count is 30 Sheets short of what the weight gives, and that comes out of the accepted goods: accept more than 30 Sheets, or check the count');
    const done = await qc(grn.id, { lines: [{ lineId: id, rejected: 100, reason: 'gsm_not_matching' }] });
    // Usable: 2900 by the weight, 2870 counted, worth the 2900's 26100 (9.09 a sheet); 100 blocked at the weight's 9
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'unrestricted', 2870, 26100], ['QC area', `QC-${grn.number}`, 'blocked', 100, 900]]);
    expect(await reconcile()).toEqual([]);
    // The PO goes by the weight (2900 received; the rejected 100 wait for a replacement or a debit note) …
    expect((await po(p.id)).lines.map((l) => [l.receivedStock, l.status])).toEqual([[2900, 'partially_received']]);
    // … and so does the return: 100 sheets at 9
    const pr = await s.inT((ctx) => app.get(PurchaseReturnService).get(ctx, done.purchaseReturnId as string));
    expect([pr.taxableAmount, pr.lines[0].unitValue, pr.lines[0].rejected]).toEqual([900, 9, 100]);
    // The job's MR: 3000 asked, 2870 in its reservation, 100 still on order, so 30 to buy
    expect((await mrFigures(mr.id))[0]).toEqual([100, 30]);
    // A line bought in the unit it is stocked in has no count of its own
    const local = await s.sentPo('local');
    expect(await refusal(create({ poId: local.po.id, storageLocationId: s.t.store, lines: [{ poLineId: local.po.lines[0].id, quantity: 3000, countedQuantity: 2990 }] })))
      .toBe('Line 1: it is bought in Sheets, the unit it is stocked in: the quantity received is the count');
  });

  test('a count above the weight\'s figure adds sheets, never value; cancelling the GRN takes the count back with it', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const grn = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6, countedQuantity: 3030 }] });
    await sendToQc(grn.id);
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 3000 }] });
    // 3030 sheets worth the 3000's 27000 (8.91 a sheet); the PO received as ordered
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'unrestricted', 3030, 27000]]);
    expect((await po(p.id)).lines.map((l) => [l.receivedStock, l.status])).toEqual([[3000, 'received']]);
    const [count] = (await owner.query(`select movement_type, quantity::float8 as q, value::float8 as v from stock_movements where movement_type like 'receipt_count%'`)).rows;
    expect(count).toEqual({ movement_type: 'receipt_count_more', q: 30, v: 0 });
    await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'wrong lorry', await s.who('sunil')), 'sunil');
    expect((await balances(s.t.paper)).filter((b) => (b[3] as number) !== 0)).toEqual([]);
    expect(await reconcile()).toEqual([]);
  });

  test('an MR closes while the Purchase Return of its rejected goods is a draft (the supplier\'s matter; run 2026-12-25 S05); an open PO still holds it', async () => {
    const { mr, po: p, grn } = await received('local');
    const [paper, ink] = grn.lines;
    const done = await qc(grn.id, { lines: [{ lineId: paper.id, accepted: 2700, rejected: 300, reason: 'gsm_not_matching' }, { lineId: ink.id, accepted: 5 }] });
    const close = () => s.inT((ctx) => app.get(MrService).close(ctx, mr.id, 'Job done: nothing more needed'));
    expect(await refusal(close())).toMatch(new RegExp(`^Can't close ${mr.number}: ${p.number} \\(partially received\\)`));
    // The 300 sent again and accepted: the PO is received; the return of the first 300 is still a draft
    const again = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 300 }] });
    await sendToQc(again.id);
    await qc(again.id, { lines: [{ lineId: again.lines[0].id, accepted: 300 }] });
    expect((await po(p.id)).status).toBe('received');
    expect((await s.inT((ctx) => app.get(PurchaseReturnService).get(ctx, done.purchaseReturnId as string))).status).toBe('draft');
    expect((await close()).status).toBe('closed');
  });

  test('everything accepted on two deliveries: the PO is received, nothing more can come; IGST supplier, nothing rejected → no return', async () => {
    const { mr, po: p } = await s.sentPo('mumbai');
    const line = p.lines[0];
    const first = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 2 }] });
    await sendToQc(first.id);
    const one = await qc(first.id, { lines: [{ lineId: first.lines[0].id, accepted: 1000 }] });
    expect(one.purchaseReturnId).toBeNull();
    expect((await po(p.id)).status).toBe('partially_received');
    expect(await mrFigures(mr.id)).toEqual([[2000, 0], [0, 5]]);
    const second = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 4 }] });
    await sendToQc(second.id);
    await qc(second.id, { lines: [{ lineId: second.lines[0].id, accepted: 2000 }] });
    const done = await po(p.id);
    expect([done.status, done.lines[0].receivedStock, done.lines[0].status]).toEqual(['received', 3000, 'received']);
    expect(await refusal(create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 1 }] }))).toBe(`${p.number} is received: nothing more is expected on it`);
    expect(await mrFigures(mr.id)).toEqual([[0, 0], [0, 5]]);
    // 9 a sheet (6 Ream at 4500), each delivery in its own batch
    expect(await balances(s.t.paper)).toEqual([['Main store', first.number, 'unrestricted', 1000, 9000], ['Main store', second.number, 'unrestricted', 2000, 18000]]);
  });

  test('two receipts at once for the same PO line: one waits for the other and is refused; two QCs at once: one is recorded', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const input = { poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 4 }] };
    const results = await Promise.allSettled([create(input), create(input)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason.message).toMatch(new RegExp(`^Line 1: only 2 Ream are still open on ${p.number} \\(4 Ream in GRN-\\d{4}-000\\d, not checked yet\\)$`));

    const grn = (results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof create>>>).value;
    await sendToQc(grn.id);
    const lines = [{ lineId: grn.lines[0].id, accepted: 2000 }];
    const both = await Promise.allSettled([qc(grn.id, { lines }), qc(grn.id, { lines })]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toMatch(new RegExp(`^${grn.number} was already checked on \\d{4}-\\d{2}-\\d{2}$`));
    expect((await po(p.id)).lines[0].receivedStock).toBe(2000);
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'unrestricted', 2000, 18000]]);
  });

  test('over HTTP: the store keeper makes and sends the GRN, the inspector records the QC', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
    const made = await http().post('/admin/grns').set(as('sunil')).send({ poId: p.id, storageLocationId: s.t.store, challanNo: 'DC-1', lines: [{ poLineId: p.lines[0].id, quantity: 6 }] });
    expect([made.status, made.body.status, made.body.message, made.body.data.status]).toEqual([201, true, 'GRN saved as draft', 'draft']);
    const id = made.body.data.id;
    const byInspector = await http().post(`/admin/grns/${id}/send-to-qc`).set(as('qadir')).send({});
    expect([byInspector.status, byInspector.body.message]).toEqual([403, 'You do not have the right to do this (grn_create)']);
    expect((await http().post(`/admin/grns/${id}/send-to-qc`).set(as('sunil')).send({})).body.data.grn.status).toBe('sent_to_qc');
    const lineId = made.body.data.lines[0].id;
    const bad = await http().post(`/admin/grns/${id}/qc`).set(as('qadir')).send({ lines: [{ lineId, accepted: 2900, rejected: 100 }] });
    expect([bad.status, bad.body.message]).toEqual([422, expect.stringMatching(/^Line 1: choose the rejection reason/)]);
    const done = await http().post(`/admin/grns/${id}/qc`).set(as('qadir')).send({ lines: [{ lineId, accepted: 2900, rejected: 100, reason: 'physical_damage' }] });
    expect([done.status, done.body.message, done.body.data.grn.status]).toEqual([201, 'QC recorded', 'qc_done']);
    const pr = await http().get(`/admin/purchase-returns/${done.body.data.purchaseReturnId}`).set(as('qadir'));
    // IGST for the Maharashtra supplier: 100 sheets at 9 = 900, 12% IGST
    expect(pr.body.data).toMatchObject({ isInterState: true, taxableAmount: 900, igstAmount: 108, cgstAmount: 0, totalAmount: 1008 });
    const seen = await http().get(`/admin/grns/${id}`).set(as('ravi'));
    expect([seen.status, seen.body.message]).toEqual([403, 'You do not have the right to do this (grn_read)']);
  });
});
