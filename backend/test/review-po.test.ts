/**
 * Quotation review and POs on the database: the review opened with the RFQ's last step and its comparison frozen;
 * the reviewer (not the buyer) chooses per line, one supplier or split, never beyond what was quoted or asked; Send for
 * PO makes one draft PO per supplier at the quoted rates, units and terms (locked); a lowered PO line gives the rest
 * back to the MR; sent POs keep the supplier's details as they were; send back reopens the RFQ; expired quotes stop
 * the PO; hold / resume; cancel gives the need back.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AuditService } from '../src/core/audit/audit.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { QuotationReviewService, selectedAll } from '../src/modules/purchasing/quotation-review.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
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

const reviews = () => app.get(QuotationReviewService);
const pos = () => app.get(PoService);
/** Both suppliers quote the paper in the unit the RFQ asks in: by the Sheet (9.00 and 9.20), or by the Ream (4500 and 4600) */
const toReview = async (paperIn: 'Sheets' | 'Ream' = 'Sheets', remark?: string) => {
  const { mr, rfq } = await s.sentRfq({ paperIn });
  const [paper, ink] = rfq.lines;
  const [mumbaiRate, localRate] = paperIn === 'Ream' ? [4500, 4600] : [9, 9.2];
  await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: mumbaiRate, gstPercent: 12 }] });
  await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), freightCharges: 500, lines: [{ rfqLineId: paper.id, rate: localRate, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
  const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita'), remark), 'nita');
  return { mr, rfq, review, paper, ink };
};
const award = (reviewId: string, lineId: string, choices: { supplierId: string; quantity?: number }[], by = 'kavya') => s.inT(async (ctx) => reviews().award(ctx, await s.who(by), reviewId, lineId, choices), by);
const sendForPo = (reviewId: string, by = 'kavya') => s.inT(async (ctx) => reviews().sendForPo(ctx, await s.who(by), reviewId), by);
const mrFigures = async (mrId: string) => (await s.inT((ctx) => app.get(MrService).figures(ctx, mrId))).map((f) => [f.figures.inRfq, f.figures.onOrder, f.figures.toRfq]);

describe('quotation review', () => {
  test('Send for PO pressed twice at the same moment (two reviewers, or a double click): one draft PO per supplier, the other is told (moved from the browser suite, 2026-12-22)', async () => {
    const { review, paper, ink } = await toReview();
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai }]);
    await award(review.id, ink.id, [{ supplierId: s.t.local }]);
    const both = await Promise.allSettled([sendForPo(review.id), sendForPo(review.id, 'kavya')]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(String((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason?.message)).toMatch(/changed in the meantime|sent for PO|already on order/i);
    // Made once: one draft PO for each supplier chosen, not two
    const made = (await s.inT((ctx) => app.get(DocumentService).flow(ctx, review.id))).filter((f) => f.docType === 'PO' && f.depth === 1);
    expect(made).toHaveLength(2);
  });

  test('opened with the RFQ\'s last step, the comparison frozen; the reviewer splits paper and gives ink to one supplier; one draft PO each', async () => {
    const { mr, rfq, review, paper, ink } = await toReview();
    expect(review).toMatchObject({ number: expect.stringMatching(/^CS-\d{4}-0001$/), status: 'pending', rfqId: rfq.id });
    expect(review.comparison.lines[0].offers.map((o) => [o.supplierName, o.taxablePerStockUnit])).toEqual([['Shree Paper Mart', 9], ['Gujarat Board House', 9.2]]);
    const rfqFlow = await s.inT((ctx) => app.get(DocumentService).flow(ctx, rfq.id));
    expect(rfqFlow.filter((f) => f.docType === 'QR').map((f) => f.number)).toEqual([review.number]);

    expect(await refusal(award(review.id, paper.id, [{ supplierId: s.t.mumbai, quantity: 3500 }]))).toBe('Line 1: Shree Paper Mart quoted only 3000 Sheets');
    expect(await refusal(award(review.id, paper.id, [{ supplierId: s.t.mumbai, quantity: 2500 }, { supplierId: s.t.local, quantity: 1000 }]))).toBe('Line 1: 3500 Sheets chosen, more than the 3000 asked');
    expect(await refusal(award(review.id, ink.id, [{ supplierId: s.t.mumbai }]))).toBe('Line 2: that supplier has no quote for it');
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai, quantity: 2000 }, { supplierId: s.t.local, quantity: 1000 }]);
    await award(review.id, ink.id, [{ supplierId: s.t.local }]);

    const { review: done, poIds } = await sendForPo(review.id);
    expect(done.status).toBe('sent_for_po');
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('closed');
    const made = await Promise.all(poIds.map((id) => s.inT((ctx) => pos().get(ctx, id))));
    const shree = made.find((p) => p.supplierId === s.t.mumbai) as (typeof made)[number];
    const gujarat = made.find((p) => p.supplierId === s.t.local) as (typeof made)[number];
    // 2000 sheets at 9.00 (as quoted, by the Sheet), IGST; terms from the RFQ, locked
    // A draft has no number yet: "Draft PO" until it is sent (a dropped draft never uses one)
    expect(shree).toMatchObject({ number: null, label: 'Draft PO', status: 'draft', source: 'rfq', paymentTerms: 'net_30', termsLocked: true, isInterState: true, taxableAmount: 18000, igstAmount: 2160, totalAmount: 20160 });
    expect(shree.lines.map((l) => [l.quantity, l.uom, l.quantityStock, l.rate, l.rateLocked])).toEqual([[2000, 'Sheets', 2000, 9, true]]);
    // 1000 sheets at 9.20 + 5 kg ink at 800, CGST + SGST; of the quote's 500 freight its share of the quoted value
    // (13,200 of 31,600 = 208.86), as the current app
    expect(gujarat).toMatchObject({ isInterState: false, taxableAmount: 13200, cgstAmount: 912, sgstAmount: 912, freightCharges: 208.86, totalAmount: 15232.86 });
    expect(await mrFigures(mr.id)).toEqual([[0, 3000, 0], [0, 5, 0]]);
  });

  test('only a reviewer chooses; the one who sent it needs the _own right; sent back, the RFQ takes a revised quote and the same review comes back as its version 2', async () => {
    const { rfq, review, paper } = await toReview();
    const asBuyer = await http().post(`/admin/quotation-reviews/${review.id}/lines/${paper.id}/award`).set('Authorization', `Bearer ${s.t.users.nita.token}`).send({ choices: [{ supplierId: s.t.local }] });
    expect([asBuyer.status, asBuyer.body.message]).toEqual([403, 'You do not have the right to do this (quotationReview_approve)']);

    expect(await refusal(s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), review.id, '')))).toBe(`A reason is required to send back ${review.number}`);
    await award(review.id, paper.id, [{ supplierId: s.t.local }]);
    await s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), review.id, 'ask Shree to beat 9.00 a sheet'));
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('sent');
    expect(await refusal(award(review.id, paper.id, [{ supplierId: s.t.local }]))).toBe(`${review.number} is sent back`);
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 8.8, gstPercent: 12 }] });
    // The same review (its number kept, as the current app), its version 2 on the revised quotes; version 1 kept as
    // it was sent back, with what had been chosen and the remark; the choices start again
    const second = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect([second.id, second.number, second.version, second.status, second.awards]).toEqual([review.id, review.number, 2, 'pending', []]);
    expect(second.comparison.lines[0].offers[0]).toMatchObject({ supplierName: 'Shree Paper Mart', taxablePerStockUnit: 8.8 });
    expect(second.earlierVersions.map((v) => [v.version, v.remark, v.awards.map((a) => a.supplierId), v.comparison.lines[0].offers[0].taxablePerStockUnit]))
      .toEqual([[1, 'ask Shree to beat 9.00 a sheet', [s.t.local], 9]]);
    expect((await s.inT((ctx) => app.get(DocumentService).flow(ctx, rfq.id))).filter((f) => f.docType === 'QR').map((f) => f.label)).toEqual([review.number]);
  });

  test('a quote no longer valid stops the PO; nothing chosen stops it too', async () => {
    const { review, paper } = await toReview();
    expect(await refusal(sendForPo(review.id))).toBe(`Choose a supplier on ${review.number} first`);
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai }]);
    await owner.query(`update quotes set valid_until = $1 where supplier_id = $2`, [inDays(-1), s.t.mumbai]);
    expect(await refusal(sendForPo(review.id))).toBe(`The quote of Shree Paper Mart was valid until ${inDays(-1)}: send it back to the buyer to have it extended`);
  });
});

describe('the review\'s remarks, actions and cancel', () => {
  const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
  const none = { select: false, undoSelection: false, sendForPo: false, sendBack: false, cancel: false, dropAward: false, reaward: false };

  test('each step\'s remark is kept with its change document (sent for review, chosen, sent back, sent again), the RFQ\'s too; the current screens\' names taken', async () => {
    const { rfq, review, paper } = await toReview('Sheets', 'Shree is cheapest, Gujarat faster');
    await s.inT(async (ctx) => reviews().award(ctx, await s.who('kavya'), review.id, paper.id, [{ supplierId: s.t.local }], 'faster delivery'), 'kavya');
    await s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), review.id, 'ask Shree to beat 9.00 a sheet'), 'kavya');
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 8.8, gstPercent: 12 }] });
    const tooLong = await http().post(`/admin/rfqs/${rfq.id}/send-for-review`).set(as('nita')).send({ remark: 'x'.repeat(1001) });
    expect([tooLong.status, tooLong.body.message]).toEqual([422, 'The remark is at most 1000 characters']);
    expect((await http().post(`/admin/rfqs/${rfq.id}/send-for-review`).set(as('nita')).send({ remarks: 'Shree revised its rate' })).status).toBe(201);
    const chose = await http().post(`/admin/quotation-reviews/${review.id}/lines/${paper.id}/award`).set(as('kavya')).send({ choices: [{ supplierId: s.t.mumbai }], selectionReason: 'lowest after revision' });
    expect(chose.status).toBe(201);
    const log = (await owner.query(`select action, reason from change_log where doc_id = $1 order by seq`, [review.id])).rows.map((r) => [r.action, r.reason]);
    expect(log).toEqual([
      ['create', 'Shree is cheapest, Gujarat faster'], ['update', 'faster delivery'], ['transition', 'ask Shree to beat 9.00 a sheet'],
      ['transition', 'Shree revised its rate'], ['update', null], ['update', 'lowest after revision'],
    ]);
    // The document's history (its readers' GET /admin/documents/:id/changes) gives them back
    const changes = (await http().get(`/admin/documents/${review.id}/changes`).set(as('kavya'))).body.data as { reason: string | null }[];
    expect(changes.map((c) => c.reason)).toEqual(log.map(([, reason]) => reason));
    const rfqLog = (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'transition' order by seq`, [rfq.id])).rows
      .filter((r) => r.changes.some((c: { to: string }) => c.to === 'sent_for_review')).map((r) => r.reason);
    expect(rfqLog).toEqual(['Shree is cheapest, Gujarat faster', 'Shree revised its rate']);
  });

  test('the review answers what the caller may do on it (the current app\'s actions and canSelect); its sender without the _own right nothing', async () => {
    const { review, paper } = await toReview();
    const page = async (name: string) => (await http().get(`/admin/quotation-reviews/${review.id}`).set(as(name))).body.data;
    expect(await page('kavya')).toMatchObject({ canSelect: true, actions: { ...none, select: true, sendBack: true, cancel: true } });
    // The buyer reads it and may do nothing on it
    expect(await page('nita')).toMatchObject({ canSelect: false, actions: none });
    // A reviewer who sent it, without quotationReview_approve_own
    expect(reviews().actionsFor({ ...review, sentBy: s.t.users.kavya.id }, await s.who('kavya'))).toEqual({ canSelect: false, actions: none });
    const chosen = await http().post(`/admin/quotation-reviews/${review.id}/lines/${paper.id}/award`).set(as('kavya')).send({ choices: [{ supplierId: s.t.mumbai }] });
    expect(chosen.body.data).toMatchObject({ canSelect: true, actions: { ...none, select: true, undoSelection: true, sendForPo: true, sendBack: true, cancel: true } });
    const undone = await http().post(`/admin/quotation-reviews/${review.id}/lines/${paper.id}/undo`).set(as('kavya'));
    expect(undone.body.data.actions).toEqual({ ...none, select: true, sendBack: true, cancel: true });
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai }]);
    const sent = await http().post(`/admin/quotation-reviews/${review.id}/send-for-po`).set(as('kavya'));
    expect(sent.body.data.review).toMatchObject({ status: 'sent_for_po', canSelect: false, actions: none });
  });

  test('selected: true once every line has its choice (owner decision 2026-10-31); the review stays pending until Send for PO, which closes the RFQ; the list says it too', async () => {
    const { rfq, review, paper, ink } = await toReview();
    const page = async () => (await http().get(`/admin/quotation-reviews/${review.id}`).set(as('kavya'))).body.data;
    const listed = async () => ((await http().get(`/admin/quotation-reviews?rfqId=${rfq.id}`).set(as('kavya'))).body.data.data as { selected: boolean; status: string }[])[0];
    expect(await page()).toMatchObject({ status: 'pending', selected: false });
    // One of the two lines chosen: not yet
    const one = await http().post(`/admin/quotation-reviews/${review.id}/lines/${paper.id}/award`).set(as('kavya')).send({ choices: [{ supplierId: s.t.mumbai }] });
    expect(one.body.data).toMatchObject({ status: 'pending', selected: false });
    expect(await listed()).toMatchObject({ status: 'pending', selected: false });
    // Both: selected, still pending (the RFQ in review)
    const both = await http().post(`/admin/quotation-reviews/${review.id}/lines/${ink.id}/award`).set(as('kavya')).send({ choices: [{ supplierId: s.t.local }] });
    expect(both.body.data).toMatchObject({ status: 'pending', selected: true });
    expect(await listed()).toMatchObject({ status: 'pending', selected: true });
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('sent_for_review');
    // Undone on a line: no longer
    expect((await http().post(`/admin/quotation-reviews/${review.id}/lines/${ink.id}/undo`).set(as('kavya'))).body.data.selected).toBe(false);
    await award(review.id, ink.id, [{ supplierId: s.t.local }]);
    const sent = await http().post(`/admin/quotation-reviews/${review.id}/send-for-po`).set(as('kavya'));
    expect(sent.body.data.review).toMatchObject({ status: 'sent_for_po', selected: true });
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('closed');
    // A line nobody quoted has no choice to make: the rule (selectedAll)
    expect(selectedAll([{ rfqLineId: 'a', offers: [{}] }, { rfqLineId: 'b', offers: [] }], ['a'])).toBe(true);
    expect(selectedAll([{ rfqLineId: 'a', offers: [{}] }], [])).toBe(false);
  });

  test('cancelled by a reviewer with a reason while pending: the choices dropped, the RFQ the buyer\'s again (no supplier told), sent for review again as a new review', async () => {
    const { rfq, review, paper } = await toReview();
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai }]);
    const byBuyer = await http().post(`/admin/quotation-reviews/${review.id}/cancel`).set(as('nita')).send({ reason: 'wrong suppliers asked' });
    expect([byBuyer.status, byBuyer.body.message]).toEqual([403, 'You do not have the right to do this (quotationReview_approve)']);
    expect(await refusal(s.inT(async (ctx) => reviews().cancel(ctx, await s.who('kavya'), review.id, 'no'), 'kavya'))).toBe(`The reason to cancel ${review.number} needs at least 5 characters`);
    const res = await http().post(`/admin/quotation-reviews/${review.id}/cancel`).set(as('kavya')).send({ reason: 'wrong suppliers asked' });
    expect(res.body).toMatchObject({ status: true, message: 'Quotation review cancelled', data: { status: 'cancelled', awards: [], canSelect: false, actions: none } });
    const back = await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id));
    expect(back.status).toBe('sent');
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'RFQ.reopened'`)).rows[0].n).toBe(0);
    const reopened = (await owner.query(`select reason from change_log where doc_id = $1 and action = 'transition' order by seq desc limit 1`, [rfq.id])).rows[0].reason;
    expect(reopened).toBe(`${review.number} cancelled: wrong suppliers asked`);
    expect(await refusal(s.inT(async (ctx) => reviews().cancel(ctx, await s.who('kavya'), review.id, 'again please'), 'kavya'))).toBe(`${review.number} is cancelled`);
    const next = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect([next.id === review.id, next.status, next.version, next.awards]).toEqual([false, 'pending', 1, []]);
    expect((await s.inT((ctx) => app.get(DocumentService).flow(ctx, rfq.id))).filter((f) => f.docType === 'QR').map((f) => [f.label, f.status]).sort())
      .toEqual([[review.number, 'cancelled'], [next.number, 'pending']].sort());
  });
});

describe('purchase orders', () => {
  // Shree Paper Mart's paper by the Ream: 6 Ream at 4500
  const draftPo = async () => {
    const { mr, review, paper } = await toReview('Ream');
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai }]);
    const { poIds } = await sendForPo(review.id);
    return { mr, poId: poIds[0] };
  };
  const update = (poId: string, input: Parameters<PoService['update']>[2]) => s.inT((ctx) => pos().update(ctx, poId, input), 'nita');
  const send = (poId: string) => s.inT(async (ctx) => pos().send(ctx, poId, 'manual', await s.who('nita')), 'nita');

  test('lowered, never raised above its award (the rest goes back to the MR); sent only complete; the supplier\'s details frozen at send', async () => {
    const { mr, poId } = await draftPo();
    const po = await s.inT((ctx) => pos().get(ctx, poId));
    expect(po.lines[0]).toMatchObject({ quantity: 6, uom: 'Ream', quantityStock: 3000 });
    expect(await refusal(update(poId, { lines: [{ lineId: po.lines[0].id, quantity: 7 }] }))).toBe("Line 1: can't order more than 6 Ream (what it was made with)");
    const lowered = await update(poId, { lines: [{ lineId: po.lines[0].id, quantity: 5 }], freightCharges: 750 });
    expect(lowered).toMatchObject({ taxableAmount: 22500, freightCharges: 750, totalAmount: 25950 });
    expect(await mrFigures(mr.id)).toEqual([[0, 2500, 500], [0, 0, 5]]);

    // The expected delivery comes with it: today plus the longest delivery days of its quote lines, 7 when none (the
    // current app's deliveryDateFromLeadTimes, lead decision 2026-10-31); the mode of transport the plant's default
    // (road: the supplier has no earlier PO), and without one it is not sent
    expect([po.deliveryDate, po.modeOfTransport]).toEqual([inDays(7), 'road']);
    await update(poId, { modeOfTransport: null });
    expect(await refusal(send(poId))).toBe('Draft PO needs a mode of transport before it is sent');
    expect(await refusal(update(poId, { modeOfTransport: 'bullock cart' }))).toBe('Mode of transport is one of: road, rail, air, sea, courier, other');
    // What the quote fixed is refused, not quietly ignored (the current app)
    expect(await refusal(update(poId, { paymentTerms: 'net_60' } as never))).toBe('The payment terms of Draft PO come from its RFQ (locked): they can\'t be changed on the PO');
    expect(await refusal(update(poId, { lines: [{ lineId: po.lines[0].id, quantity: 5, rate: 4000 }] } as never))).toBe('Line 1: the rate comes from the quote (locked): it can\'t be changed on the PO');
    await update(poId, { deliveryDate: inDays(7), modeOfTransport: 'road' });
    const sent = await send(poId);
    // Numbered when sent: the first PO number of the year (no draft used one)
    expect(sent).toMatchObject({ number: expect.stringMatching(/^PO-\d{4}-0001$/), label: sent.number, status: 'sent', sentVia: 'manual', supplierSnapshot: { name: 'Shree Paper Mart', gstin: '27AAPFU0939F1ZV', city: 'Mumbai' }, companySnapshot: { legalName: 'Acme Cartons Pvt Ltd' } });
    // The supplier is renamed later: the sent PO still shows what it was sent with
    await s.inT((ctx) => app.get(SuppliersService).update(ctx, s.t.mumbai, { name: 'Shree Paper Mart LLP', city: 'Thane' }));
    expect((await s.inT((ctx) => pos().get(ctx, poId))).supplierSnapshot).toMatchObject({ name: 'Shree Paper Mart', city: 'Mumbai' });
    expect(await refusal(update(poId, { remarks: 'x' }))).toBe(`${sent.number} is sent: only a draft PO is edited`);
    const history = await s.inT((ctx) => app.get(AuditService).history(ctx, poId));
    expect(history.find((h) => h.action === 'transition')?.changes).toEqual([{ field: 'status', from: 'draft', to: 'sent' }, { field: 'number', from: null, to: sent.number }]);
  });

  const hold = (poId: string, reason: string) => s.inT((ctx) => pos().hold(ctx, poId, reason), 'nita');
  const resume = (poId: string, note?: string) => s.inT((ctx) => pos().resume(ctx, poId, note), 'nita');
  const events = async (poId: string) => (await owner.query(`select type, payload from outbox_events where doc_id = $1 and type in ('PO.hold', 'PO.resume') order by seq`, [poId])).rows;

  test('held at any open step, a draft too, as a flag: it keeps its step, is not sent while held; the supplier is told only once it has the order', async () => {
    const { mr, poId } = await draftPo();
    await update(poId, { deliveryDate: inDays(7), modeOfTransport: 'road' });
    expect(await refusal(hold(poId, 'no'))).toBe('Give the reason for the hold (at least 5 characters)');
    const heldDraft = await hold(poId, 'client payment pending');
    expect(heldDraft).toMatchObject({ status: 'draft', onHold: true, holdReason: 'client payment pending', heldBy: s.t.users.nita.id });
    expect(await refusal(hold(poId, 'client payment pending'))).toBe('Draft PO is already on hold');
    expect(await refusal(send(poId))).toBe('Draft PO is on hold: resume it first');
    // Still on order on the MR while held
    expect(await mrFigures(mr.id)).toEqual([[0, 3000, 0], [0, 0, 5]]);
    expect(await resume(poId, 'payment received')).toMatchObject({ status: 'draft', onHold: false, holdReason: null });
    expect(await refusal(resume(poId))).toBe('Draft PO is not on hold');

    const sent = await send(poId);
    await hold(poId, 'client payment pending');
    expect(await s.inT((ctx) => pos().get(ctx, poId))).toMatchObject({ status: 'sent', onHold: true });
    await resume(poId);
    expect((await events(poId)).map((e) => [e.type, e.payload.number, e.payload.notifySupplier])).toEqual([
      ['PO.hold', null, false], ['PO.resume', null, false], ['PO.hold', sent.number, true], ['PO.resume', sent.number, true],
    ]);
    // Each hold and resume in the change log, with its reason / note
    const changes = (h: { changes: unknown }) => h.changes as { field: string; to: unknown }[];
    const history = (await s.inT((ctx) => app.get(AuditService).history(ctx, poId))).filter((h) => changes(h).some((c) => c.field === 'on hold'));
    expect(history.map((h) => [changes(h)[0].to, h.reason])).toEqual([[true, 'client payment pending'], [false, 'payment received'], [true, 'client payment pending'], [false, null]]);
  });

  test('a PO cancelled: the need goes back to the MR, and the line\'s earlier quotes that still hold are offered for buying again', async () => {
    const { mr, review, paper } = await toReview();
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai }]);
    const { poIds } = await sendForPo(review.id);
    await s.inT((ctx) => pos().cancel(ctx, poIds[0], 'supplier cannot deliver in time'));
    expect((await mrFigures(mr.id))[0]).toEqual([0, 0, 3000]);
    const earlier = async (by = 'nita') => http().get(`/admin/rfqs/earlier-quotes/${mr.lines[0].id}`).set('Authorization', `Bearer ${s.t.users[by].token}`);
    const offered = (await earlier()).body.data;
    // Both still offered; the supplier whose PO was cancelled is marked with it
    expect(offered.map((o: { supplierName: string; rate: number; uom: string; taxablePerStockUnit: number; cancelledPo: string | null }) => [o.supplierName, o.rate, o.uom, o.taxablePerStockUnit, o.cancelledPo]))
      .toEqual([['Shree Paper Mart', 9, 'Sheets', 9, 'Draft PO'], ['Gujarat Board House', 9.2, 'Sheets', 9.2, null]]);
    expect(offered[0]).toMatchObject({ rfqNumber: expect.stringMatching(/^RFQ-/), validUntil: inDays(10), quantity: 3000, gstPercent: 12 });
    // A quote no longer valid is not offered
    await owner.query(`update quotes set valid_until = $1 where supplier_id = $2`, [inDays(-1), s.t.mumbai]);
    expect((await earlier()).body.data.map((o: { supplierName: string }) => o.supplierName)).toEqual(['Gujarat Board House']);
    expect((await earlier('ravi')).status).toBe(403);
  });

  test('cancelled while held: the hold ends with it and the need goes back to the MR; nothing is left to hold or resume', async () => {
    const { mr, poId } = await draftPo();
    await hold(poId, 'client payment pending');
    const cancelled = await s.inT((ctx) => pos().cancel(ctx, poId, 'job dropped by the client'));
    expect(cancelled).toMatchObject({ status: 'cancelled', onHold: false, number: null });
    expect(await mrFigures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
    expect(await refusal(hold(poId, 'client payment pending'))).toBe('Draft PO is cancelled: there is nothing left to hold');
    expect(await refusal(resume(poId))).toBe('Draft PO is not on hold');
  });
});
