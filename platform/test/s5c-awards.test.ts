/**
 * S5c, a quotation review's awards after Send for PO (the current app's open awards, the forward-back ladder): what a
 * deleted draft or a line taken off a draft leaves is sent for PO again; what a cancelled PO leaves is released, held
 * by the review (in RFQ for its MR) until the reviewer re-awards it to another quote or releases it back to the MR
 * (Release to new RFQ: the review pending again, the failed supplier never chosen again); a closed RFQ is cancelled
 * once its review lets go; an amendment of the cancelled PO takes its released quantity back.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId as L } from '../src/compat/compat-ids';
import { DirectPoService } from '../src/modules/inventory/direct-po.service';
import { MrService } from '../src/modules/inventory/mr.service';
import { PoService } from '../src/modules/inventory/po.service';
import { QuotationReviewService } from '../src/modules/inventory/quotation-review.service';
import { RfqService } from '../src/modules/inventory/rfq.service';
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
const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });

/** Both suppliers quote the paper (Gujarat Board House also the ink); the review gives both lines to `winner`, sent for PO */
const reviewedToPo = async (winner: 'local' | 'mumbai' = 'local', { mumbaiInk = false } = {}) => {
  const { mr, rfq } = await s.sentRfq();
  const [paper, ink] = rfq.lines;
  await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9.2, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
  await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9.5, gstPercent: 12 }, ...(mumbaiInk ? [{ rfqLineId: ink.id, rate: 820, gstPercent: 18 }] : [])] });
  const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
  const supplierId = winner === 'local' ? s.t.local : s.t.mumbai;
  for (const l of [paper, ink]) await s.inT(async (ctx) => reviews().award(ctx, await s.who('kavya'), review.id, l.id, [{ supplierId }]), 'kavya');
  const { poIds } = await s.inT(async (ctx) => reviews().sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
  return { mr, rfq, paper, ink, reviewId: review.id, poId: poIds[0] };
};
const figures = async (mrId: string) => (await s.inT((ctx) => app.get(MrService).figures(ctx, mrId))).map((f) => [f.figures.inRfq, f.figures.onOrder, f.figures.toRfq]);
const review = (id: string) => s.inT((ctx) => reviews().get(ctx, id));
const kavya = () => s.who('kavya');

describe('a draft PO deleted, or a line taken off it', () => {
  test('deleted: the selection is back (held for the MR); Send for PO again makes a new draft; Undo is allowed while no PO is left', async () => {
    const { mr, reviewId, poId, rfq } = await reviewedToPo();
    await s.inT((ctx) => pos().deleteDraft(ctx, poId), 'nita');
    expect(await figures(mr.id)).toEqual([[3000, 0, 0], [5, 0, 0]]);
    const back = await review(reviewId);
    expect(back.status).toBe('sent_for_po');
    expect(back.awards.map((a) => [a.open, a.released])).toEqual([[3000, false], [5, false]]);
    expect(reviews().actionsFor(back, await kavya()).actions).toMatchObject({ sendForPo: true, undoSelection: true, dropAward: false });
    // Undo the selection: the review is pending again, its RFQ back in review (its lines in RFQ again)
    for (const l of rfq.lines) await s.inT(async (ctx) => reviews().undo(ctx, await kavya(), reviewId, l.id), 'kavya');
    expect((await review(reviewId)).status).toBe('pending');
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('sent_for_review');
    expect(await figures(mr.id)).toEqual([[3000, 0, 0], [5, 0, 0]]);
  });

  test('deleted, then Send for PO again: one new draft for the same supplier; the review is sent for PO with nothing open', async () => {
    const { mr, reviewId, poId } = await reviewedToPo();
    await s.inT((ctx) => pos().deleteDraft(ctx, poId), 'nita');
    const again = await s.inT(async (ctx) => reviews().sendForPo(ctx, await kavya(), reviewId), 'kavya');
    expect(again.poIds).toHaveLength(1);
    expect(again.poIds[0]).not.toBe(poId);
    expect(again.review.awards.every((a) => a.open === 0 && a.poId === again.poIds[0])).toBe(true);
    expect(await figures(mr.id)).toEqual([[0, 3000, 0], [0, 5, 0]]);
    expect(await refusal(s.inT(async (ctx) => reviews().sendForPo(ctx, await kavya(), reviewId), 'kavya'))).toMatch(/is already on order \(sent for PO\)/);
  });

  test('a line taken off a draft: its award is open again and Send for PO makes a draft for it only', async () => {
    const { mr, reviewId, poId } = await reviewedToPo();
    const draft = await s.inT((ctx) => pos().get(ctx, poId));
    expect(await refusal(s.inT((ctx) => pos().update(ctx, poId, { removeLineIds: draft.lines.map((l) => l.id) }), 'nita'))).toMatch(/keeps one line at least/);
    const cut = await s.inT((ctx) => pos().update(ctx, poId, { removeLineIds: [draft.lines[1].id] }), 'nita');
    expect(cut.lines.map((l) => l.itemName)).toEqual([draft.lines[0].itemName]);
    expect(await figures(mr.id)).toEqual([[0, 3000, 0], [5, 0, 0]]);
    const { poIds } = await s.inT(async (ctx) => reviews().sendForPo(ctx, await kavya(), reviewId), 'kavya');
    const second = await s.inT((ctx) => pos().get(ctx, poIds[0]));
    expect(second.lines.map((l) => [l.itemName, l.quantityStock])).toEqual([[draft.lines[1].itemName, 5]]);
  });
});

describe('a PO from the review cancelled', () => {
  test('released: held for the MR; the fallback options; re-awarded to another supplier, sent for PO', async () => {
    const { mr, reviewId, poId, rfq } = await reviewedToPo('local', { mumbaiInk: true });
    await s.inT((ctx) => pos().update(ctx, poId, { modeOfTransport: 'road' }), 'nita');
    await s.inT(async (ctx) => pos().send(ctx, poId, 'manual', await s.who('nita')), 'nita');
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier could not deliver'), 'nita');
    // Nothing on order, still held by the review (as when it was selected)
    expect(await figures(mr.id)).toEqual([[3000, 0, 0], [5, 0, 0]]);
    const held = await review(reviewId);
    expect(held.awards.map((a) => [a.released, a.releasedFromPoId === poId])).toEqual([[true, true], [true, true]]);
    expect(reviews().actionsFor(held, await kavya()).actions).toMatchObject({ sendForPo: false, undoSelection: false, dropAward: true, reaward: true });
    expect(await refusal(s.inT(async (ctx) => reviews().sendForPo(ctx, await kavya(), reviewId), 'kavya'))).toMatch(/came from a cancelled purchase order/);
    expect(await refusal(s.inT(async (ctx) => reviews().undo(ctx, await kavya(), reviewId, rfq.lines[0].id), 'kavya'))).toMatch(/is sent for PO and a purchase order from it was cancelled: re-award its quantity to another supplier or release it/);
    // The closed RFQ can't be cancelled while its review holds it
    expect(await refusal(s.inT((ctx) => app.get(RfqService).cancel(ctx, rfq.id, 'not needed now'), 'nita'))).toMatch(/still has an open award on Quotation Review CS-/);
    const options = await s.inT(async (ctx) => reviews().fallbackOptions(ctx, await kavya(), reviewId, { purchaseOrderId: poId }), 'kavya');
    expect(options.open.map((o) => o.quantity)).toEqual([3000, 5]);
    expect(options.options.map((o) => [o.supplierName, o.complete, o.enough])).toEqual([['Shree Paper Mart', true, true]]);
    expect(options.options[0].total).toBe(Math.round((3000 * 9.5 + 5 * 820) * 100) / 100);
    // The failed supplier can't take it back; another can
    const localQuote = held.awards[0].quoteId;
    expect(await refusal(s.inT(async (ctx) => reviews().reaward(ctx, await kavya(), reviewId, { purchaseOrderId: poId, quoteId: localQuote, reason: 'try them again' }), 'kavya'))).toMatch(/Choose a different supplier/);
    const mumbaiQuote = options.options[0].quoteId;
    await s.inT(async (ctx) => reviews().reaward(ctx, await kavya(), reviewId, { purchaseOrderId: poId, quoteId: mumbaiQuote, reason: 'Mumbai can deliver' }), 'kavya');
    const moved = await review(reviewId);
    expect(moved.awards.map((a) => [a.supplierId === s.t.mumbai, a.open, a.released])).toEqual([[true, 3000, false], [true, 5, false]]);
    expect(await figures(mr.id)).toEqual([[3000, 0, 0], [5, 0, 0]]);
    const { poIds } = await s.inT(async (ctx) => reviews().sendForPo(ctx, await kavya(), reviewId), 'kavya');
    expect((await s.inT((ctx) => pos().get(ctx, poIds[0]))).supplierId).toBe(s.t.mumbai);
    expect(await figures(mr.id)).toEqual([[0, 3000, 0], [0, 5, 0]]);
  });

  test('released back to the MR (Release to new RFQ): the review is pending again, the failed supplier is never chosen again; the review cancelled, the closed RFQ is cancelled', async () => {
    const { mr, reviewId, poId, rfq, paper } = await reviewedToPo();
    await s.inT((ctx) => pos().update(ctx, poId, { modeOfTransport: 'road' }), 'nita');
    await s.inT(async (ctx) => pos().send(ctx, poId, 'manual', await s.who('nita')), 'nita');
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier could not deliver'), 'nita');
    expect(await refusal(s.inT(async (ctx) => reviews().dropAward(ctx, await kavya(), reviewId, { purchaseOrderId: poId, reason: 'x' }), 'kavya'))).toMatch(/at least 5 characters/);
    const released = await s.inT(async (ctx) => reviews().dropAward(ctx, await kavya(), reviewId, { purchaseOrderId: poId, reason: 'buy it from someone else' }), 'kavya');
    expect(released.status).toBe('pending');
    expect(released.awards).toEqual([]);
    expect(released.failedSuppliers.map((f) => f.supplierId)).toEqual([s.t.local]);
    // Back with the MR: to buy again
    expect(await figures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
    expect(await refusal(s.inT(async (ctx) => reviews().award(ctx, await kavya(), reviewId, paper.id, [{ supplierId: s.t.local }]), 'kavya'))).toMatch(/lost its award on RFQ-.+ when its purchase order PO-.+ was cancelled; it cannot be selected again/);
    // Another supplier chosen on the review: in RFQ again; or the review cancelled and the RFQ with it
    await s.inT(async (ctx) => reviews().award(ctx, await kavya(), reviewId, paper.id, [{ supplierId: s.t.mumbai }]), 'kavya');
    expect(await figures(mr.id)).toEqual([[3000, 0, 0], [0, 0, 5]]);
    await s.inT(async (ctx) => reviews().cancel(ctx, await kavya(), reviewId, 'job on hold, no review needed'), 'kavya');
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('closed');
    expect(await figures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
    await s.inT((ctx) => app.get(RfqService).cancel(ctx, rfq.id, 'job on hold, no quotes needed'), 'nita');
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('cancelled');
  });

  test('amended: the amendment takes the released quantity back (no room needed in the MR plan); once released, it is within the plan again', async () => {
    await owner.query(`update roles set permissions = permissions || '{purchaseOrder_create}' where name = 'nita role'`);
    const { mr, reviewId, poId } = await reviewedToPo();
    await s.inT((ctx) => pos().update(ctx, poId, { modeOfTransport: 'road' }), 'nita');
    await s.inT(async (ctx) => pos().send(ctx, poId, 'manual', await s.who('nita')), 'nita');
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier asked to re-issue'), 'nita');
    const amended = await s.inT(async (ctx) => app.get(DirectPoService).amend(ctx, await s.who('nita'), poId), 'nita');
    expect(amended.number).toMatch(/^PO-\d{4}-\d{4}-1$/);
    expect(await figures(mr.id)).toEqual([[0, 3000, 0], [0, 5, 0]]);
    expect((await review(reviewId)).awards.every((a) => a.open === 0 && a.poId === amended.id)).toBe(true);
  });

  test('over HTTP: fallback options, re-award and release take quotationReview_approve', async () => {
    const { reviewId, poId } = await reviewedToPo();
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier backed out'), 'nita');
    expect((await http().get(`/admin/quotation-reviews/${reviewId}/fallback-options?purchaseOrderId=${poId}`).set(as('kavya'))).body.data.open).toHaveLength(2);
    expect((await http().post(`/admin/quotation-reviews/${reviewId}/drop-award`).set(as('nita')).send({ purchaseOrderId: poId, reason: 'buy elsewhere' })).status).toBe(403);
    const res = await http().post(`/admin/quotation-reviews/${reviewId}/drop-award`).set(as('kavya')).send({ purchaseOrderId: poId, reason: 'buy elsewhere' });
    expect([res.status, res.body.data.status]).toEqual([201, 'pending']);
  });
});

describe('the current screens (compat): Quotation Review fallback, release and re-award; the RFQ Released', () => {
  const C = '/compat/admin/inventory';
  const get = (url: string, who = 'kavya') => http().get(`${C}${url}`).set(as(who));
  const post = (url: string, body: object, who = 'kavya') => http().post(`${C}${url}`).set(as(who)).send(body);

  test('a PO cancelled: the review offers the fallback; released, the review is pending again, the RFQ Released, the failed supplier withdrawn and refused', async () => {
    const { reviewId, poId, rfq } = await reviewedToPo('local', { mumbaiInk: true });
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier could not deliver'), 'nita');
    const cs = (await get(`/quotation-review/${L(reviewId)}`)).body.data;
    expect(cs.cs.status).toBe('sent_for_po');
    expect(cs.actions).toMatchObject({ dropAward: true, reaward: true, sendForPo: false });
    expect(cs.rfq.awards.map((a: { releasedFrom?: { poNumber: string }; purchaseOrder?: unknown }) => [!!a.releasedFrom, !!a.purchaseOrder])).toEqual([[true, false], [true, false]]);
    const options = (await get(`/quotation-review/${L(reviewId)}/fallback-options?purchaseOrderId=${L(poId)}`)).body.data;
    expect(options.open.map((o: { rfqItemIndex: number; quantity: number; unit: string }) => [o.rfqItemIndex, o.quantity, o.unit])).toEqual([[0, 3000, 'Sheets'], [1, 5, 'Kg']]);
    expect(options.options.map((o: { supplier: { supplierName: string }; complete: boolean }) => [o.supplier.supplierName, o.complete])).toEqual([['Shree Paper Mart', true]]);
    const dropped = await post(`/quotation-review/${L(reviewId)}/drop-award`, { purchaseOrderId: L(poId), reason: 'buy it from someone else' });
    expect([dropped.status, dropped.body.data.cs.status]).toEqual([200, 'pending_review']);
    const doc = (await get(`/rfq/${L(rfq.id)}`, 'nita')).body.data;
    expect(doc).toMatchObject({ rfqStatus: 'closed', awards: [], purchaseOrderGenerated: false });
    const failed = doc.suppliers.find((e: { supplierName: string }) => e.supplierName === 'Gujarat Board House');
    expect(failed.quoteId.awardWithdrawn).toMatchObject({ reason: expect.stringMatching(/^its purchase order (PO-|Draft PO).* was cancelled/) });
    const again = await post(`/quotation-review/${L(reviewId)}/select`, { quoteId: failed.quoteId._id, selectionReason: 'try again' });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/lost its award on RFQ-.+ when its purchase order .+ was cancelled; it cannot be selected again/);
    const activity = JSON.stringify((await get(`/activity/rfq/${L(rfq.id)}`, 'nita')).body.data);
    expect(activity).toContain('released an open award');
  });

  test('re-awarded on the review: selected again (Send for PO), the RFQ not Released', async () => {
    const { reviewId, poId, rfq } = await reviewedToPo('local', { mumbaiInk: true });
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier could not deliver'), 'nita');
    const options = (await get(`/quotation-review/${L(reviewId)}/fallback-options?purchaseOrderId=${L(poId)}`)).body.data;
    const moved = await post(`/quotation-review/${L(reviewId)}/reaward`, { purchaseOrderId: L(poId), quoteId: options.options[0].quoteId, reason: 'Mumbai can deliver' });
    expect([moved.status, moved.body.data.cs.status, moved.body.data.actions.sendForPo]).toEqual([200, 'selected', true]);
    expect((await get(`/rfq/${L(rfq.id)}`, 'nita')).body.data.rfqStatus).toBe('closed');
    const sent = await post(`/quotation-review/${L(reviewId)}/send-for-po`, {});
    expect(sent.status).toBe(200);
    expect((await get(`/rfq/${L(rfq.id)}`, 'nita')).body.data).toMatchObject({ rfqStatus: 'po_generated', purchaseOrderGenerated: true });
  });
});
