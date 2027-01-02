/**
 * Purchase returns on the database, after a QC rejected goods: the manager's review before the supplier's decision
 * (keep: blocked → usable at the value it entered and received on the PO; retest: only before sending, recorded by an
 * inspector; scrap: written off and the PO line closed short, so the need goes back to the MR); sent by hand (by
 * email: mailer.test.ts); the supplier's one decision: replacement (stays open on the PO, the next deliveries replace
 * it counting last, the return closes when it is in) or debit note (PO line closed short, a debit note at the receipt
 * values, a new re-order MR pointing at the original MR line, which is never edited: its cover is derived); dispatch
 * out of blocked stock once; the settled debit note closes the return. The QC result never changes; two decisions at once: one wins.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../src/core/documents/documents.service';
import { AuditService } from '../src/core/audit/audit.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { CHARGES_GST, CHARGES_LINE, DebitNoteService, HANDLING_LINE } from '../src/modules/receiving/debit-note.service';
import { ReviewLineInput } from '../src/modules/receiving/domain/return-rules';
import { GrnInput, GrnService, QcInput } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { DecisionInput, PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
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
const returns = () => app.get(PurchaseReturnService);
const ledger = () => app.get(StockLedgerService);
const mrs = () => app.get(MrService);
const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const receive = async (poId: string, input: Omit<GrnInput, 'poId' | 'storageLocationId'>, result: (lines: { id: string }[]) => QcInput['lines']) => {
  const grn = await s.inT(async (ctx) => grns().create(ctx, { poId, storageLocationId: s.t.store, ...input }, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns().sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
  return s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), grn.id, { lines: result(grn.lines) }), 'qadir');
};
/** The local PO (paper 3000 at 8.74 after discount, 8.88557 landed with its freight; ink 5) received in full; the QC rejects 300 sheets */
const rejected = async () => {
  const { mr, po } = await s.sentPo('local');
  const done = await receive(po.id, { lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, ([paper, ink]) => [
    { lineId: paper.id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: ink.id, accepted: 5 },
  ]);
  const pr = await get(done.purchaseReturnId as string);
  return { mr, po, grn: done.grn, pr, lineId: pr.lines[0].id };
};
const get = (id: string) => s.inT((ctx) => returns().get(ctx, id));
const review = (id: string, input: { lines?: ReviewLineInput[]; note?: string }, by = 'mohan') => s.inT(async (ctx) => returns().review(ctx, await s.who(by), id, input), by);
const retest = (id: string, input: { lines?: { lineId: string; passed?: number; failed?: number }[]; note?: string }, by = 'qadir') => s.inT(async (ctx) => returns().retestResult(ctx, await s.who(by), id, input), by);
/** Recorded as sent by hand (the emails: mailer.test.ts) */
const send = (id: string) => s.inT(async (ctx) => returns().send(ctx, await s.who('mohan'), id, { via: 'manual' }), 'mohan');
const decide = (id: string, decision: string, extra: Omit<DecisionInput, 'decision'> = {}) => s.inT(async (ctx) => returns().decide(ctx, await s.who('mohan'), id, { decision, ...extra }), 'mohan');
const debitNote = (id: string) => s.inT((ctx) => app.get(DebitNoteService).get(ctx, id));
const dispatch = (id: string, input = {}) => s.inT(async (ctx) => returns().dispatch(ctx, await s.who('mohan'), id, input), 'mohan');
const poOf = (id: string) => s.inT((ctx) => app.get(PoService).get(ctx, id));
const balances = (itemId: string) => s.inT(async (ctx) => (await ledger().balances(ctx, { itemId })).map((b) => [b.location, b.batch, b.stockType, b.quantity, b.value]));
const mrFigures = async (mrId: string) => (await s.inT((ctx) => mrs().figures(ctx, mrId))).map((f) => [f.figures.onOrder, f.figures.toRfq]);
const qcOf = async (grnId: string) => (await s.inT((ctx) => grns().get(ctx, grnId))).lines.map((l) => l.qc && [l.qc.accepted, l.qc.rejected, l.qc.reason]);

describe('material review', () => {
  test('keep → usable at the value it entered, received on the PO; scrap → written off, the PO line closed short (the MR needs it again); the rest goes back; the QC result never changes', async () => {
    const { mr, po, grn, pr, lineId } = await rejected();
    const byBuyer = await http().post(`/admin/purchase-returns/${pr.id}/review`).set(as('kavya')).send({ note: 'x', lines: [{ lineId, keep: 1 }] });
    expect([byBuyer.status, byBuyer.body.message]).toEqual([403, 'You do not have the right to do this (purchaseReturn_resolve)']);
    expect(await refusal(review(pr.id, { lines: [{ lineId, keep: 50 }] }))).toBe('Write the review note: why the goods are kept, retested or scrapped');
    expect(await refusal(review(pr.id, { note: 'x', lines: [{ lineId, keep: 200, scrap: 150 }] }))).toBe('Line 1: 350 Sheets is more than the 300 Sheets still to decide');

    const res = await http().post(`/admin/purchase-returns/${pr.id}/review`).set(as('mohan')).send({ note: 'usable for inner cartons; the torn ones scrapped', lines: [{ lineId, keep: 50, scrap: 50, retest: 100 }] });
    expect([res.status, res.body.message]).toEqual([201, 'Review saved']);
    expect(res.body.data.purchaseReturn.lines[0]).toMatchObject({ rejected: 300, kept: 50, scrapped: 50, retestOpen: 100, toReturn: 100, inBlocked: 200, scrapClosed: 50 });
    // Kept at its landed 8.88557 a sheet (its value in blocked stock), scrapped out of blocked stock
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'unrestricted', 2750, 24435.3175], ['QC area', `QC-${grn.number}`, 'blocked', 200, 1777.114]]);
    const p = await poOf(po.id);
    expect([p.lines[0].receivedStock, p.lines[0].closedShortStock, p.lines[0].status]).toEqual([2750, 50, 'partially_received']);
    // 200 still on order (to go back / retest); the 50 scrapped are needed again
    expect((await mrFigures(mr.id))[0]).toEqual([200, 50]);
    // Priced for what still goes back: 100 at 8.74
    expect(await get(pr.id)).toMatchObject({ status: 'draft', taxableAmount: 874, cgstAmount: 52.44, sgstAmount: 52.44, totalAmount: 978.88 });
    expect(await qcOf(grn.id)).toEqual([[2700, 300, 'gsm_not_matching'], [5, 0, null]]);
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('kept at a discount: a debit note of its own for it, the stock and the PO as they were; the rest of the return goes on, with its own debit note', async () => {
    const { mr, po, grn, pr, lineId } = await rejected();
    const say = (line: Omit<ReviewLineInput, 'lineId'>) => refusal(review(pr.id, { note: 'usable, edges damaged', lines: [{ lineId, ...line }] }));
    expect(await say({ scrap: 10, discount: 100 })).toBe('Line 1: a discount is for goods kept: give the quantity to keep');
    expect(await say({ keep: 100, discount: 874.01 })).toBe("Line 1: the discount can't be more than the goods kept are worth (874.00)");
    expect(await say({ keep: 100, discount: -1 })).toBe("Line 1: the supplier's discount must be 0 or more");
    const res = await http().post(`/admin/purchase-returns/${pr.id}/review`).set(as('mohan')).send({ note: 'usable, edges damaged', lines: [{ lineId, keep: 100, discount: 200 }] });
    expect(res.status).toBe(201);
    const off = await debitNote(res.body.data.discountNote.id);
    expect(off).toMatchObject({ isDiscount: true, status: 'raised', returnId: pr.id, taxableAmount: 200, cgstAmount: 12, sgstAmount: 12, totalAmount: 224, goodsAmount: 200, chargesAmount: 0, charges: { proposed: null } });
    expect(off.lines).toEqual([expect.objectContaining({ kind: 'discount', quantity: 100, uom: 'Sheets', unitValue: 2, quantityStock: 0, taxableAmount: 200, itemName: expect.stringMatching(/: discount on damaged goods kept$/) })]);
    // The goods kept stand at what they came in at; the QC result is as it was; nothing is closed short or bought again
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'unrestricted', 2800, 24879.596], ['QC area', `QC-${grn.number}`, 'blocked', 200, 1777.114]]);
    expect((await poOf(po.id)).lines[0]).toMatchObject({ receivedStock: 2800, closedShortStock: 0 });
    expect(await qcOf(grn.id)).toEqual([[2700, 300, 'gsm_not_matching'], [5, 0, null]]);
    expect((await mrFigures(mr.id))[0]).toEqual([200, 0]);
    // The supplier is not one whose goods went back: it may be asked again
    expect([...await s.inT((ctx) => app.get(DebitNoteService).debitedSuppliers(ctx, [mr.lines[0].id]))]).toEqual([]);
    // The return goes on without it: its own debit note for the 200 that go back
    await send(pr.id);
    const own = (await decide(pr.id, 'debit_note')).debitNote as { id: string };
    expect(await debitNote(own.id)).toMatchObject({ isDiscount: false });
    expect(await get(pr.id)).toMatchObject({ debitNoteId: own.id, status: 'debit_note_raised' });
    // Disputed and withdrawn: the goods stay kept, the return as it was
    const D = `/admin/debit-notes/${off.id}`;
    await http().post(`${D}/dispute`).set(as('mohan')).send({ reason: 'the supplier never agreed to it' });
    const gone = await http().post(`${D}/resolve-dispute`).set(as('mohan')).send({ action: 'cancel', reason: 'withdrawn after the call' });
    expect([gone.status, gone.body.data.status]).toEqual([201, 'cancelled']);
    expect(await get(pr.id)).toMatchObject({ debitNoteId: own.id, status: 'debit_note_raised' });
    expect((await get(pr.id)).lines[0]).toMatchObject({ kept: 100, debited: 200 });
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('retest only before sending, recorded by an inspector (not the receiver without grn_qc_own): passed goods become usable and received, failed ones go back; sending waits for it', async () => {
    const { po, grn, pr, lineId } = await rejected();
    await review(pr.id, { note: 'recheck the GSM on 100 sheets', lines: [{ lineId, retest: 100 }] });
    expect(await refusal(send(pr.id))).toBe(`Record the retest result of line 1 first: ${pr.number} is sent once its retests are done`);
    expect(await refusal(retest(pr.id, { lines: [{ lineId, passed: 60, failed: 40 }] }, 'sunil'))).toBe(`You received ${grn.number}: recording the retest of its goods needs the right grn_qc_own`);
    expect(await refusal(retest(pr.id, { lines: [{ lineId, passed: 60 }] }))).toBe('Line 1: passed (60) + failed (0) must be the 100 Sheets sent to retest');
    const done = await retest(pr.id, { lines: [{ lineId, passed: 60, failed: 40 }], note: 'GSM 298 on recheck' });
    expect(done.purchaseReturn.lines[0]).toMatchObject({ retestOpen: 0, retestPassed: 60, toReturn: 240, inBlocked: 240 });
    expect((await poOf(po.id)).lines[0].receivedStock).toBe(2760);
    expect(await balances(s.t.paper)).toEqual([['Main store', grn.number, 'unrestricted', 2760, 24524.1732], ['QC area', `QC-${grn.number}`, 'blocked', 240, 2132.5368]]);
    expect(await refusal(retest(pr.id, { lines: [{ lineId, passed: 1 }] }))).toBe(`Nothing of ${pr.number} is waiting for a retest`);

    expect((await send(pr.id)).status).toBe('sent');
    expect(await refusal(review(pr.id, { note: 'again', lines: [{ lineId, retest: 10 }] })))
      .toBe(`${pr.number} was already sent to the supplier: a retest is chosen before it is sent (keep or scrap the goods instead, or let them go back)`);
    expect(await qcOf(grn.id)).toEqual([[2700, 300, 'gsm_not_matching'], [5, 0, null]]);
  });

  test('nothing left after the review closes the return; a held PO does not stop it (the goods are in hand); nothing to send back', async () => {
    const { mr, po } = await s.sentPo('mumbai');
    // Everything rejected: the PO is still only sent, so it can be held
    const done = await receive(po.id, { lines: [{ poLineId: po.lines[0].id, quantity: 6 }] }, ([l]) => [{ lineId: l.id, rejected: 3000, reason: 'wrong_shade' }]);
    const pr = await get(done.purchaseReturnId as string);
    expect((await poOf(po.id)).status).toBe('sent');
    await s.inT((ctx) => app.get(PoService).hold(ctx, po.id, 'client payment pending'));
    const kept = await review(pr.id, { note: 'shade is fine for this job', lines: [{ lineId: pr.lines[0].id, keep: 3000 }] });
    expect(kept.purchaseReturn).toMatchObject({ status: 'closed', closeReason: 'nothing left to return after review', totalAmount: 0 });
    expect(await poOf(po.id)).toMatchObject({ status: 'received', lines: [{ receivedStock: 3000, status: 'received' }] });
    expect(await mrFigures(mr.id)).toEqual([[0, 0], [0, 5]]);
    expect(await refusal(dispatch(pr.id))).toBe(`Nothing is left to return on ${pr.number}`);
    expect(await balances(s.t.paper)).toEqual([['Main store', done.grn.number, 'unrestricted', 3000, 27000]]);
  });
});

describe('the supplier\'s decision', () => {
  test('debit note: the PO line closed short, a debit note at the receipt values, a new re-order MR for the job pointing at the original MR line (never edited); dispatch once; settled closes the return', async () => {
    const { mr, po, pr } = await rejected();
    expect(await refusal(decide(pr.id, 'debit_note'))).toBe(`Send ${pr.number} to the supplier first`);
    expect(await refusal(dispatch(pr.id))).toBe(`Send ${pr.number} to the supplier first`);
    expect((await send(pr.id)).sentVia).toBe('manual');
    expect(await refusal(decide(pr.id, 'credit'))).toBe("The supplier's decision is replacement or debit_note");
    const before = (await owner.query(`select quantity, approved_qty, issued_qty, decision, sent_for_rfq_at from mr_lines where mr_id = $1 order by line_no`, [mr.id])).rows;

    const d = await decide(pr.id, 'debit_note', { remarks: 'agreed on the phone with Mr Shah' });
    expect(d.purchaseReturn).toMatchObject({ status: 'debit_note_raised', decision: 'debit_note', debitNoteNumber: expect.stringMatching(/^DN-\d{4}-0001$/), lines: [{ debited: 300, owed: 0 }] });
    const dn = await s.inT((ctx) => app.get(DebitNoteService).get(ctx, d.debitNote?.id as string));
    // 300 sheets at 8.74 = 2622, CGST + SGST 6% each (same state, as the PO); the supplier as on the day. With them
    // the PO's freight that belongs to them, as its landed cost shares it: of the 500, the paper's 26,220 of the
    // 30,020 taxable, for 300 of its 3000 sheets = 43.67, its own line at GST 0% (the setting's default)
    expect(dn).toMatchObject({ status: 'raised', taxableAmount: 2665.67, goodsAmount: 2622, chargesAmount: 43.67, chargesLeftOut: null, cgstAmount: 157.32, sgstAmount: 157.32, igstAmount: 0, totalAmount: 2980.31, supplierSnapshot: { name: 'Gujarat Board House' } });
    expect(dn.lines.map((l) => [l.kind, l.itemName, l.quantity, l.uom, l.unitValue, l.taxableAmount, l.gstPercent, l.amount])).toEqual([
      ['goods', pr.lines[0].itemName, 300, 'Sheets', 8.74, 2622, 12, 2936.64], ['charges', CHARGES_LINE, 1, null, 43.67, 43.67, 0, 43.67],
    ]);
    // The PO stops waiting for the 300: closed short (ordered quantity as it was); the PO has everything now
    const p = await poOf(po.id);
    expect([p.status, p.lines[0].quantityStock, p.lines[0].receivedStock, p.lines[0].closedShortStock, p.lines[0].status]).toEqual(['received', 3000, 2700, 300, 'closed_short']);

    // The re-order MR: for the same job, 300 sheets, its line pointing at the original line; it goes for review
    expect(d.reorderMrs).toHaveLength(1);
    const reorder = await s.inT((ctx) => mrs().get(ctx, d.reorderMrs[0].id));
    expect(reorder).toMatchObject({ mrType: 'reorder', status: 'pending_approval', jobDocId: mr.jobDocId, lines: [{ itemId: s.t.paper, quantity: 300, parentLineId: mr.lines[0].id }] });
    // The original MR line is never written; what the re-order covers is derived from it
    expect((await owner.query(`select quantity, approved_qty, issued_qty, decision, sent_for_rfq_at from mr_lines where mr_id = $1 order by line_no`, [mr.id])).rows).toEqual(before);
    const original = await s.inT((ctx) => mrs().get(ctx, mr.id));
    expect([original.lines[0].reorderedQty, original.lines[0].stillToIssue]).toEqual([300, 2700]);
    expect(await mrFigures(mr.id)).toEqual([[0, 0], [0, 0]]);
    const docs = app.get(DocumentService);
    expect((await s.inT((ctx) => docs.flow(ctx, mr.id))).filter((f) => f.docType === 'MR').map((f) => [f.number, f.relation, f.depth])).toContainEqual([reorder.number, 'reordered_as', 1]);
    expect((await s.inT((ctx) => docs.flow(ctx, pr.id))).filter((f) => f.depth === 1).map((f) => [f.docType, f.relation]).sort()).toEqual([['DN', 'debited_as'], ['MR', 'reordered_as']]);
    expect(await refusal(decide(pr.id, 'replacement'))).toBe(`${pr.number} already has the supplier's decision (debit note)`);
    // No manual debit notes
    expect((await http().post('/admin/debit-notes').set(as('mohan')).send({ returnId: pr.id })).status).toBe(404);

    // The goods go back once, out of blocked stock
    const out = await dispatch(pr.id, { challanNo: 'RET-17', vehicleNo: 'GJ01ZZ0001' });
    expect(out.materialDocument.movements.map((m) => [m.movementType, m.stockType, m.quantity])).toEqual([['return_supplier', 'blocked', -300]]);
    expect(out.purchaseReturn).toMatchObject({ dispatchChallanNo: 'RET-17', lines: [{ returned: 300, inBlocked: 0 }] });
    expect(await refusal(dispatch(pr.id))).toBe(`The goods of ${pr.number} were already sent back on ${out.purchaseReturn.dispatchDate}`);
    expect(await balances(s.t.paper)).toEqual([['Main store', expect.stringMatching(/^GRN-/), 'unrestricted', 2700, 23991.039]]);

    // Settled: the return closes
    const settled = await http().post(`/admin/debit-notes/${dn.id}/settle`).set(as('mohan')).send({ reference: 'CN-55', remarks: 'credit note received' });
    expect([settled.status, settled.body.data.debitNote.status, settled.body.data.purchaseReturn.status, settled.body.data.purchaseReturn.closeReason]).toEqual([201, 'settled', 'closed', `debit note ${dn.number} settled`]);
    expect(await refusal(s.inT(async (ctx) => returns().settleDebitNote(ctx, await s.who('mohan'), dn.id), 'mohan'))).toBe(`${dn.number} is already settled`);

    // The re-order MR rejected: it covers nothing, so the original MR needs the 300 again
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), reorder.id, [{ lineId: reorder.lines[0].id, decision: 'reject', reason: 'job cut by the client' }]), 'meena');
    expect(await mrFigures(mr.id)).toEqual([[0, 300], [0, 0]]);
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('a debit note settled before the goods leave: the return stays open until they are sent back', async () => {
    const { pr } = await rejected();
    await send(pr.id);
    const d = await decide(pr.id, 'debit_note');
    const settled = await s.inT(async (ctx) => returns().settleDebitNote(ctx, await s.who('mohan'), d.debitNote?.id as string), 'mohan');
    expect([settled.debitNote.status, settled.purchaseReturn.status, settled.purchaseReturn.debitNoteStatus]).toEqual(['settled', 'debit_note_raised', 'settled']);
    const out = await dispatch(pr.id);
    expect([out.purchaseReturn.status, out.purchaseReturn.closeReason]).toEqual(['closed', 'rejected goods sent back to Gujarat Board House']);
  });

  test('split per line: part replaced, part debited; finished only when the goods are back, the debit note settled and the replacement in', async () => {
    const { mr, po, pr, lineId } = await rejected();
    await send(pr.id);
    const split = (lines: { lineId: string; replacement?: number; debitNote?: number }[], decision?: string) => s.inT(async (ctx) => returns().decide(ctx, await s.who('mohan'), pr.id, { decision, lines }), 'mohan');
    expect(await refusal(split([{ lineId, replacement: 200, debitNote: 50 }]))).toBe('Line 1: 300 Sheets are owed: split them between replacement and debit note (250 given)');
    expect(await refusal(split([]))).toBe('Say how line 1 is settled: every owed quantity is replaced or debited');
    expect(await refusal(split([], 'debit_note'))).toBe('Give the decision for the whole return or per line, not both');
    const d = await split([{ lineId, replacement: 200, debitNote: 100 }]);
    expect(d.purchaseReturn).toMatchObject({ status: 'replacement_pending', decision: 'mixed', debitNoteStatus: 'raised', lines: [{ debited: 100, owed: 200 }] });
    // 100 sheets at 8.74 = 874, CGST + SGST 6% each; the freight on those 100 sheets (a third of the 43.67) on top
    expect(await s.inT((ctx) => app.get(DebitNoteService).get(ctx, d.debitNote?.id as string))).toMatchObject({ taxableAmount: 888.56, goodsAmount: 874, chargesAmount: 14.56, cgstAmount: 52.44, sgstAmount: 52.44, totalAmount: 993.44 });
    // The PO: 100 closed short, 200 still open for the replacement; the re-order MR buys the 100
    expect((await poOf(po.id)).lines[0]).toMatchObject({ receivedStock: 2700, closedShortStock: 100, status: 'partially_received' });
    expect((await s.inT((ctx) => mrs().get(ctx, d.reorderMrs[0].id))).lines.map((l) => [l.quantity, l.parentLineId])).toEqual([[100, mr.lines[0].id]]);

    await s.inT(async (ctx) => returns().settleDebitNote(ctx, await s.who('mohan'), d.debitNote?.id as string), 'mohan');
    expect((await dispatch(pr.id)).purchaseReturn.status).toBe('replacement_pending');
    const replacement = await receive(po.id, { lines: [{ poLineId: po.lines[0].id, quantity: 200 }] }, ([l]) => [{ lineId: l.id, accepted: 200 }]);
    expect(replacement.replacementsClosed).toEqual([pr.number]);
    expect(await get(pr.id)).toMatchObject({ status: 'closed', closeReason: `replacement received (${replacement.grn.number})`, lines: [{ debited: 100, replaced: 200, owed: 0, returned: 300 }] });
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('replacement counts last: the quantity stays open on the PO; deliveries fill its normal balance first; the return closes when the replacement is in', async () => {
    const { mr, po } = await s.sentPo('mumbai');
    const line = po.lines[0];
    const first = await receive(po.id, { lines: [{ poLineId: line.id, quantity: 2 }] }, ([l]) => [{ lineId: l.id, accepted: 800, rejected: 200, reason: 'physical_damage' }]);
    const pr = await get(first.purchaseReturnId as string);
    // IGST (Maharashtra): 200 at 9 = 1800 + 216
    expect(pr).toMatchObject({ isInterState: true, taxableAmount: 1800, igstAmount: 216, totalAmount: 2016 });
    await send(pr.id);
    expect(await refusal(decide(pr.id, 'replacement', { promisedDate: inDays(-1) }))).toBe(`The promised date can't be in the past (${inDays(-1)})`);
    const d = await decide(pr.id, 'replacement', { promisedDate: inDays(5) });
    expect(d.purchaseReturn).toMatchObject({ status: 'replacement_pending', promisedDate: inDays(5), debitNoteId: null, lines: [{ owed: 200, replaced: 0 }] });
    expect(await mrFigures(mr.id)).toEqual([[2200, 0], [0, 5]]);
    await dispatch(pr.id);

    // 1000 more: still the PO's normal balance, nothing replaced
    await receive(po.id, { lines: [{ poLineId: line.id, quantity: 2 }] }, ([l]) => [{ lineId: l.id, accepted: 1000 }]);
    expect((await get(pr.id))).toMatchObject({ status: 'replacement_pending', lines: [{ replaced: 0, owed: 200 }] });
    expect(await refusal(s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: line.id, quantity: 2.6 }] }, await s.who('sunil')), 'sunil')))
      .toBe(`Line 1: only 2.4 Ream are still open on ${po.number}`);
    // 1200: the last 1000 of the normal balance, then the 200 replacement
    const third = await receive(po.id, { lines: [{ poLineId: line.id, quantity: 2.4 }] }, ([l]) => [{ lineId: l.id, accepted: 1200 }]);
    expect(third.replacementsClosed).toEqual([pr.number]);
    expect(await get(pr.id)).toMatchObject({ status: 'closed', closeReason: `replacement received (${third.grn.number})`, lines: [{ replaced: 200, owed: 0, returned: 200 }] });
    expect(await poOf(po.id)).toMatchObject({ status: 'received', lines: [{ receivedStock: 3000, closedShortStock: 0, status: 'received' }] });
    expect(await mrFigures(mr.id)).toEqual([[0, 0], [0, 5]]);
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('a receipt still in progress on the line: keeping needs room on the PO, a debit note waits for its QC', async () => {
    const { po, pr, lineId } = await rejected();
    // The supplier already sent 300 more (a GRN not checked yet): it holds the PO line's open 300
    const early = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 300 }] }, await s.who('sunil')), 'sunil');
    expect(await refusal(review(pr.id, { note: 'use for liners', lines: [{ lineId, keep: 50 }] })))
      .toBe(`Line 1: only 0 Sheets can be kept on ${po.number} (300 Sheets are in ${early.number}, not checked yet)`);
    await send(pr.id);
    expect(await refusal(decide(pr.id, 'debit_note'))).toBe(`${early.number} on ${po.number} for ${pr.lines[0].itemName} is not checked yet: finish its QC or cancel it before a debit note`);
    // Checked: those 300 are the replacement (beyond the PO's normal quantity); nothing is owed, nothing debited
    await s.inT(async (ctx) => grns().sendToQc(ctx, early.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), early.id, { lines: [{ lineId: early.lines[0].id, accepted: 300 }] }), 'qadir');
    expect((await get(pr.id)).lines[0]).toMatchObject({ replaced: 300, owed: 0 });
    const d = await decide(pr.id, 'debit_note');
    // Nothing owed, nothing debited: finished once the rejected goods are back with the supplier
    expect([d.purchaseReturn.status, d.debitNote, d.reorderMrs]).toEqual(['replacement_pending', null, []]);
    const out = await dispatch(pr.id);
    expect([out.purchaseReturn.status, out.purchaseReturn.closeReason]).toEqual(['closed', 'rejected goods sent back to Gujarat Board House']);
  });

  test('re-order cover follows the re-order MR: a line approved for less covers only that; edited after a rejection it keeps its original line', async () => {
    const { mr, pr } = await rejected();
    await send(pr.id);
    const d = await decide(pr.id, 'debit_note');
    const reorder = await s.inT((ctx) => mrs().get(ctx, d.reorderMrs[0].id));
    expect(await refusal(s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', plantId: s.t.ahd, purposeCategory: 'safety_stock', purpose: 'stock', lines: [{ itemId: s.t.paper, quantity: 10, parentLineId: mr.lines[0].id }] }))))
      .toBe("Line 1: only a re-order MR replaces another MR's line");
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), reorder.id, [{ lineId: reorder.lines[0].id, decision: 'approve', quantity: 200, reason: '100 sheets found in stock' }]), 'meena');
    // Covers 200: the original line needs 100 again; the re-order MR buys its 200
    expect(await mrFigures(mr.id)).toEqual([[0, 100], [0, 0]]);
    expect(await mrFigures(reorder.id)).toEqual([[0, 200]]);

    // A second re-order MR, rejected and edited: its line keeps pointing at the original line
    const second = await s.inT((ctx) => mrs().create(ctx, { mrType: 'reorder', plantId: s.t.ahd, lines: [{ itemId: s.t.paper, quantity: 100, parentLineId: mr.lines[0].id }] }), 'ravi');
    await s.inT((ctx) => mrs().submit(ctx, second.id), 'ravi');
    expect(await mrFigures(mr.id)).toEqual([[0, 0], [0, 0]]);
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), second.id, [{ lineId: second.lines[0].id, decision: 'reject', reason: 'raise it for 80' }]), 'meena');
    expect(await mrFigures(mr.id)).toEqual([[0, 100], [0, 0]]);
    const edited = await s.inT((ctx) => mrs().update(ctx, second.id, { lines: [{ id: second.lines[0].id, itemId: s.t.paper, quantity: 80 }] }), 'ravi');
    expect(edited.lines[0]).toMatchObject({ id: second.lines[0].id, quantity: 80, parentLineId: mr.lines[0].id });
    await s.inT((ctx) => mrs().submit(ctx, second.id), 'ravi');
    expect(await mrFigures(mr.id)).toEqual([[0, 20], [0, 0]]);
  });

  test('over HTTP, each step its own right: send, email again, remind and dispatch purchaseReturn_update, the decision purchaseReturn_resolve, the retest grn_qc, settling debitNote_settle', async () => {
    const { pr } = await rejected();
    const post = (name: string, path: string, body: object = {}) => http().post(`/admin/purchase-returns/${pr.id}/${path}`).set(as(name)).send(body);
    expect((await post('qadir', 'send')).body.message).toBe('You do not have the right to do this (purchaseReturn_update)');
    expect((await post('mohan', 'retest-result', { lines: [] })).body.message).toBe('You do not have the right to do this (grn_qc)');
    expect((await post('mohan', 'send', { via: 'fax' })).body.message).toBe('Send the return by email, or record it as sent by hand (manual)');
    // The current screens' field sendVia says the same (owner decision 2026-10-31); both given, they must agree
    expect((await post('mohan', 'send', { sendVia: 'fax' })).body.message).toBe('Send the return by email, or record it as sent by hand (manual)');
    const both = await post('mohan', 'send', { via: 'manual', sendVia: 'email' });
    expect([both.status, both.body]).toEqual([422, { status: false, message: 'via "manual" and sendVia "email" differ: say once how the return is sent (email or manual)' }]);
    // By email (the default, or said by either field) only to a supplier with an email address
    expect((await post('mohan', 'send')).body).toEqual({ status: false, message: 'Gujarat Board House has no email address in the supplier master' });
    expect((await post('mohan', 'send', { sendVia: 'email' })).body.message).toBe('Gujarat Board House has no email address in the supplier master');
    expect((await post('mohan', 'send', { via: 'email', sendVia: 'email' })).body.message).toBe('Gujarat Board House has no email address in the supplier master');
    expect((await get(pr.id)).status).toBe('draft');
    const byHand = await post('mohan', 'send', { sendVia: 'manual' });
    expect([byHand.status, byHand.body.data.status, byHand.body.data.sentVia]).toEqual([201, 'sent', 'manual']);
    expect((await post('mohan', 'resend')).body.message).toBe('Gujarat Board House has no email address in the supplier master');
    expect((await post('qadir', 'remind')).body.message).toBe('You do not have the right to do this (purchaseReturn_update)');
    expect((await post('mohan', 'remind')).body.message).toBe(`${pr.number} is not waiting for a replacement`);
    expect((await post('kavya', 'decision', { decision: 'debit_note' })).status).toBe(403);
    const decided = await post('mohan', 'decision', { decision: 'debit_note' });
    expect([decided.status, decided.body.message, decided.body.data.purchaseReturn.status]).toEqual([201, 'Decision recorded', 'debit_note_raised']);
    expect((await post('qadir', 'dispatch')).status).toBe(403);
    expect((await post('mohan', 'dispatch', { challanNo: 'RET-1' })).body.data.purchaseReturn.lines[0].returned).toBe(300);
    const dnId = decided.body.data.debitNote.id;
    expect((await http().get(`/admin/debit-notes/${dnId}`).set(as('sunil'))).body.message).toBe('You do not have the right to do this (debitNote_read)');
    expect((await http().post(`/admin/debit-notes/${dnId}/settle`).set(as('qadir')).send({})).body.message).toBe('You do not have the right to do this (debitNote_settle)');
    const seen = await http().get(`/admin/debit-notes/${dnId}`).set(as('mohan'));
    expect([seen.status, seen.body.data.status, seen.body.data.totalAmount, seen.body.data.chargesAmount]).toEqual([200, 'raised', 2980.31, 43.67]);
  });

  test('two managers record the decision at once: one wins, the other is told', async () => {
    const { pr } = await rejected();
    await send(pr.id);
    const both = await Promise.allSettled([decide(pr.id, 'replacement'), decide(pr.id, 'debit_note')]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const after = await get(pr.id);
    const lost = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason.message).toBe(`${pr.number} already has the supplier's decision (${after.decision?.replace('_', ' ')})`);
    expect((await owner.query(`select count(*)::int as n from debit_notes`)).rows[0].n).toBe(after.decision === 'debit_note' ? 1 : 0);
  });
});

describe('the PO\'s freight and charges on rejected goods, in the debit note (owner decision 2026-10-31)', () => {
  test('partial rejection: shown before the decision (the PO\'s charges on what is owed), then its own debit note line; the GST % from the setting', async () => {
    const { pr } = await rejected();
    // Before the decision the return page shows what the line would be: 43.67 of the PO's 500 (the setting's GST %)
    const page = await http().get(`/admin/purchase-returns/${pr.id}`).set(as('mohan'));
    expect(page.body.data.debitNoteCharges).toEqual({ amount: 43.67, gstPercent: 0, poCharges: 500, description: 'Freight and charges on rejected goods', editable: true, handling: { description: 'Unloading / handling on rejected goods', amount: 0 } });
    await send(pr.id);
    // The setting gives the line its GST % (the current app's debit_note_recovered_charges_gst_percent)
    await s.inT((ctx) => app.get(SettingsService).set(ctx, CHARGES_GST, 18, { companyId: s.t.companyId }));
    const d = await decide(pr.id, 'debit_note');
    const dn = await debitNote(d.debitNote?.id as string);
    // CGST + SGST: 6% each of 2622 and 9% each of 43.67, summed and rounded once (157.32 + 3.9303 = 161.25)
    expect(dn).toMatchObject({ taxableAmount: 2665.67, chargesAmount: 43.67, cgstAmount: 161.25, sgstAmount: 161.25, totalAmount: 2988.17 });
    expect(dn.lines[1]).toMatchObject({ kind: 'charges', itemName: CHARGES_LINE, returnLineId: null, poLineId: null, itemId: null, gstPercent: 18, taxableAmount: 43.67, cgstAmount: 3.93, sgstAmount: 3.93, amount: 51.53 });
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('full rejection: every line of the PO rejected and debited carries all of its charges, to the paisa', async () => {
    const { po } = await s.sentPo('local');
    const done = await receive(po.id, { lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, ([paper, ink]) => [
      { lineId: paper.id, rejected: 3000, reason: 'gsm_not_matching' }, { lineId: ink.id, rejected: 5, reason: 'wrong_shade' },
    ]);
    const pr = await get(done.purchaseReturnId as string);
    expect((await http().get(`/admin/purchase-returns/${pr.id}`).set(as('mohan'))).body.data.debitNoteCharges.amount).toBe(500);
    await send(pr.id);
    const d = await decide(pr.id, 'debit_note');
    const dn = await debitNote(d.debitNote?.id as string);
    // 26,220 + 3,800 of goods, the whole 500 of freight; GST on the goods only (12% and 18%, halves each)
    expect(dn).toMatchObject({ goodsAmount: 30020, chargesAmount: 500, taxableAmount: 30520, cgstAmount: 1915.2, sgstAmount: 1915.2, totalAmount: 34350.4 });
    expect(dn.lines.map((l) => [l.kind, l.quantity, l.taxableAmount])).toEqual([['goods', 3000, 26220], ['goods', 5, 3800], ['charges', 1, 500]]);
    expect(po.totalAmount).toBe(dn.totalAmount);
  });

  test('a PO without charges: no charges line, and nothing to leave out', async () => {
    const { po } = await s.sentPo('mumbai');
    const done = await receive(po.id, { lines: [{ poLineId: po.lines[0].id, quantity: 6 }] }, ([l]) => [{ lineId: l.id, accepted: 2500, rejected: 500, reason: 'wrong_shade' }]);
    const pr = await get(done.purchaseReturnId as string);
    expect((await http().get(`/admin/purchase-returns/${pr.id}`).set(as('mohan'))).body.data.debitNoteCharges).toMatchObject({ amount: 0, gstPercent: 0, poCharges: 0 });
    await send(pr.id);
    expect(await refusal(decide(pr.id, 'debit_note', { leaveOutCharges: true, leaveOutReason: 'nothing was charged' })))
      .toBe(`${po.number} has no freight, packing or other charges on these goods: there is nothing to leave out`);
    const d = await decide(pr.id, 'debit_note');
    const dn = await debitNote(d.debitNote?.id as string);
    // 500 sheets at 9 = 4500, IGST 12% (Maharashtra), goods only
    expect(dn).toMatchObject({ taxableAmount: 4500, goodsAmount: 4500, chargesAmount: 0, chargesLeftOut: null, igstAmount: 540, totalAmount: 5040 });
    expect(dn.lines.map((l) => l.kind)).toEqual(['goods']);
  });

  test('left out with a reason by whoever raises it: no charges line, the reason and the amount kept, in its change documents', async () => {
    const { pr } = await rejected();
    await send(pr.id);
    expect(await refusal(decide(pr.id, 'debit_note', { leaveOutCharges: true }))).toBe('Give the reason to leave the freight and charges out of the debit note (at least 5 characters)');
    expect(await refusal(decide(pr.id, 'debit_note', { leaveOutCharges: true, leaveOutReason: 'ok' }))).toBe('Give the reason to leave the freight and charges out of the debit note (at least 5 characters)');
    expect(await refusal(decide(pr.id, 'debit_note', { leaveOutReason: 'freight was free' }))).toBe('A reason to leave the freight and charges out is given only with leaveOutCharges: true');
    expect(await refusal(decide(pr.id, 'replacement', { promisedDate: inDays(5), leaveOutCharges: true, leaveOutReason: 'freight was free' })))
      .toBe(`Only a debit note carries the freight and charges: ${pr.number} raises none, so there is nothing to leave out`);
    // Over HTTP, by the manager who records the supplier's decision
    const res = await http().post(`/admin/purchase-returns/${pr.id}/decision`).set(as('mohan')).send({ decision: 'debit_note', leaveOutCharges: true, leaveOutReason: 'the supplier paid the freight both ways' });
    expect([res.status, res.body.data.purchaseReturn.status]).toEqual([201, 'debit_note_raised']);
    const dn = await debitNote(res.body.data.debitNote.id);
    expect(dn).toMatchObject({ taxableAmount: 2622, chargesAmount: 0, chargesLeftOut: { reason: 'the supplier paid the freight both ways', amount: 43.67 }, totalAmount: 2936.64 });
    expect(dn.lines.map((l) => l.kind)).toEqual(['goods']);
    const history = await s.inT((ctx) => app.get(AuditService).history(ctx, dn.id));
    expect(history.filter((h) => h.action === 'update').map((h) => [h.changes, h.reason])).toEqual([
      [[{ field: 'freight and charges on rejected goods', from: 43.67, to: 'left out' }], 'the supplier paid the freight both ways'],
    ]);
  });

  test('editable (owner decision 2026-10-31): another amount than the proposal with the reason, an "Unloading / handling on rejected goods" line; both at the setting\'s GST %, on the debit note and in its history', async () => {
    const { pr, po } = await rejected();
    await send(pr.id);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, CHARGES_GST, 18, { companyId: s.t.companyId }));
    // Differing from the 43.67 worked out from the PO needs the reason; amounts are 0 to 1,00,00,000
    expect(await refusal(decide(pr.id, 'debit_note', { chargesAmount: 60 }))).toBe(`"${CHARGES_LINE}" worked out from ${po.number} is 43.67: give the reason for 60.00 (chargesReason, at least 5 characters)`);
    expect(await refusal(decide(pr.id, 'debit_note', { chargesAmount: 60, chargesReason: 'too' }))).toBe(`"${CHARGES_LINE}" worked out from ${po.number} is 43.67: give the reason for 60.00 (chargesReason, at least 5 characters)`);
    expect(await refusal(decide(pr.id, 'debit_note', { chargesAmount: -1 }))).toBe(`"${CHARGES_LINE}" is an amount from 0 to 10000000`);
    expect(await refusal(decide(pr.id, 'debit_note', { handlingAmount: 'a lot' as never }))).toBe(`"${HANDLING_LINE}" is an amount from 0 to 10000000`);
    expect(await refusal(decide(pr.id, 'debit_note', { chargesAmount: 60, leaveOutCharges: true, leaveOutReason: 'freight was free' }))).toBe('Leave the freight and charges out (leaveOutCharges) or give their amount (chargesAmount), not both');
    expect(await refusal(decide(pr.id, 'debit_note', { recoveredCharges: { freight: 60 }, chargesAmount: 60 }))).toBe('Give the charges as chargesAmount / handlingAmount or as recoveredCharges, not both');
    expect(await refusal(decide(pr.id, 'replacement', { promisedDate: inDays(5), handlingAmount: 100 }))).toBe(`Only a debit note carries the freight and charges: ${pr.number} raises none`);

    // Over HTTP: 60 of freight (the return trip too) and 150 of unloading
    const res = await http().post(`/admin/purchase-returns/${pr.id}/decision`).set(as('mohan')).send({ decision: 'debit_note', chargesAmount: 60, chargesReason: 'we paid the return trip too', handlingAmount: 150 });
    expect([res.status, res.body.data.purchaseReturn.status]).toEqual([201, 'debit_note_raised']);
    const dn = await debitNote(res.body.data.debitNote.id);
    // 2622 of goods at 12% + 60 + 150 at 18%: CGST = SGST = 157.32 + 5.40 + 13.50 = 176.22
    expect(dn).toMatchObject({
      goodsAmount: 2622, chargesAmount: 210, taxableAmount: 2832, cgstAmount: 176.22, sgstAmount: 176.22, totalAmount: 3184.44, chargesLeftOut: null,
      charges: { proposed: 43.67, freight: 60, handling: 150, reason: 'we paid the return trip too' },
    });
    expect(dn.lines.map((l) => [l.kind, l.itemName, l.quantity, l.taxableAmount, l.gstPercent])).toEqual([
      ['goods', pr.lines[0].itemName, 300, 2622, 12], ['charges', CHARGES_LINE, 1, 60, 18], ['charges', HANDLING_LINE, 1, 150, 18],
    ]);
    const history = await s.inT((ctx) => app.get(AuditService).history(ctx, dn.id));
    expect(history.filter((h) => h.action === 'update').map((h) => [h.changes, h.reason])).toEqual([
      [[{ field: 'freight and charges on rejected goods', from: 43.67, to: 60 }], 'we paid the return trip too'],
      [[{ field: 'unloading / handling on rejected goods', from: null, to: 150 }], null],
    ]);
    // Charges are money only: the stock ledger is untouched by them
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('the current screens\' recoveredCharges { freight, unloading }; the proposal kept needs no reason; charged as 0 it is left out, with the reason', async () => {
    const a = await rejected();
    await send(a.pr.id);
    const same = await decide(a.pr.id, 'debit_note', { recoveredCharges: { freight: 43.67, unloading: 0 } });
    const kept = await debitNote(same.debitNote?.id as string);
    expect(kept).toMatchObject({ chargesAmount: 43.67, chargesLeftOut: null, charges: { proposed: 43.67, freight: 43.67, handling: 0, reason: null } });
    expect((await s.inT((ctx) => app.get(AuditService).history(ctx, kept.id))).filter((h) => h.action === 'update')).toEqual([]);

    const b = await rejected();
    await send(b.pr.id);
    expect(await refusal(decide(b.pr.id, 'debit_note', { chargesAmount: 0 }))).toBe(`"${CHARGES_LINE}" worked out from ${b.po.number} is 43.67: give the reason for 0.00 (chargesReason, at least 5 characters)`);
    const none = await decide(b.pr.id, 'debit_note', { chargesAmount: 0, chargesReason: 'we hired our own truck' });
    const out = await debitNote(none.debitNote?.id as string);
    expect(out).toMatchObject({ taxableAmount: 2622, chargesAmount: 0, chargesLeftOut: { reason: 'we hired our own truck', amount: 43.67 }, charges: { proposed: 43.67, freight: 0, handling: 0, reason: 'we hired our own truck' } });
    expect(out.lines.map((l) => l.kind)).toEqual(['goods']);
    expect((await s.inT((ctx) => app.get(AuditService).history(ctx, out.id))).filter((h) => h.action === 'update').map((h) => [h.changes, h.reason])).toEqual([
      [[{ field: 'freight and charges on rejected goods', from: 43.67, to: 'left out' }], 'we hired our own truck'],
    ]);
  });

  test('a PO without charges: an amount may still be charged, with the reason (0 proposed)', async () => {
    const { po } = await s.sentPo('mumbai');
    const done = await receive(po.id, { lines: [{ poLineId: po.lines[0].id, quantity: 6 }] }, ([l]) => [{ lineId: l.id, accepted: 2500, rejected: 500, reason: 'wrong_shade' }]);
    const pr = await get(done.purchaseReturnId as string);
    await send(pr.id);
    expect(await refusal(decide(pr.id, 'debit_note', { chargesAmount: 25 }))).toBe(`"${CHARGES_LINE}" worked out from ${po.number} is 0.00: give the reason for 25.00 (chargesReason, at least 5 characters)`);
    const d = await decide(pr.id, 'debit_note', { chargesAmount: 25, chargesReason: 'courier for the sample', handlingAmount: 40 });
    const dn = await debitNote(d.debitNote?.id as string);
    // 4500 at 12% IGST + 25 + 40 at 0% (the default setting)
    expect(dn).toMatchObject({ taxableAmount: 4565, goodsAmount: 4500, chargesAmount: 65, igstAmount: 540, totalAmount: 5105, charges: { proposed: 0, freight: 25, handling: 40, reason: 'courier for the sample' } });
  });
});
