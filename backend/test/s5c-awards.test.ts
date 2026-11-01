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
import { DirectPoService } from '../src/modules/purchasing/direct-po.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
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

describe('a PO from the review cancelled (owner decision 2026-10-30, kept: "cancelled PO need back to MR")', () => {
  test('its need is back on the MR at once: nothing held by the review, nothing to re-award or release; the supplier is marked failed', async () => {
    const { mr, reviewId, poId } = await reviewedToPo('local', { mumbaiInk: true });
    await s.inT((ctx) => pos().update(ctx, poId, { modeOfTransport: 'road' }), 'nita');
    await s.inT(async (ctx) => pos().send(ctx, poId, 'manual', await s.who('nita')), 'nita');
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier could not deliver'), 'nita');
    // Back with the MR: nothing in RFQ, nothing on order, all to buy again
    expect(await figures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
    const after = await review(reviewId);
    expect(after.status).toBe('sent_for_po');
    expect(after.awards.map((a) => [a.open, a.released])).toEqual([[0, false], [0, false]]);
    expect(after.failedSuppliers.map((f) => f.supplierId)).toEqual([s.t.local]);
    expect(reviews().actionsFor(after, await kavya()).actions).toMatchObject({ dropAward: false, reaward: false });
    const options = await s.inT(async (ctx) => reviews().fallbackOptions(ctx, await kavya(), reviewId, { purchaseOrderId: poId }), 'kavya');
    expect(options).toEqual({ open: [], options: [] });
    const back = /A cancelled purchase order leaves nothing on the review: its quantity is back on its MR/;
    expect(await refusal(s.inT(async (ctx) => reviews().reaward(ctx, await kavya(), reviewId, { purchaseOrderId: poId, quoteId: after.awards[0].quoteId, reason: 'Mumbai can deliver' }), 'kavya'))).toMatch(back);
    expect(await refusal(s.inT(async (ctx) => reviews().dropAward(ctx, await kavya(), reviewId, { purchaseOrderId: poId, reason: 'buy it from someone else' }), 'kavya'))).toMatch(back);
  });

  test('amended: the amendment orders from the MR\'s plan again (its need went back there), numbered <number>-1', async () => {
    await owner.query(`update roles set permissions = permissions || '{purchaseOrder_create}' where name = 'nita role'`);
    const { mr, poId } = await reviewedToPo();
    await s.inT((ctx) => pos().update(ctx, poId, { modeOfTransport: 'road' }), 'nita');
    await s.inT(async (ctx) => pos().send(ctx, poId, 'manual', await s.who('nita')), 'nita');
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier asked to re-issue'), 'nita');
    expect(await figures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
    const amended = await s.inT(async (ctx) => app.get(DirectPoService).amend(ctx, await s.who('nita'), poId), 'nita');
    expect(amended.number).toMatch(/^PO-\d{4}-\d{4}-1$/);
    expect(await figures(mr.id)).toEqual([[0, 3000, 0], [0, 5, 0]]);
  });

  test('over HTTP: release and re-award of a cancelled PO answer why (409); they take quotationReview_approve', async () => {
    const { reviewId, poId } = await reviewedToPo();
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier backed out'), 'nita');
    expect((await http().get(`/admin/quotation-reviews/${reviewId}/fallback-options?purchaseOrderId=${poId}`).set(as('kavya'))).body.data.open).toEqual([]);
    expect((await http().post(`/admin/quotation-reviews/${reviewId}/drop-award`).set(as('nita')).send({ purchaseOrderId: poId, reason: 'buy elsewhere' })).status).toBe(403);
    const res = await http().post(`/admin/quotation-reviews/${reviewId}/drop-award`).set(as('kavya')).send({ purchaseOrderId: poId, reason: 'buy elsewhere' });
    expect([res.status, res.body.message]).toEqual([409, expect.stringMatching(/its quantity is back on its MR/)]);
  });
});

describe('the current screens (compat): Quotation Review after a cancelled PO', () => {
  const C = '/compat/admin/inventory';
  const get = (url: string, who = 'kavya') => http().get(`${C}${url}`).set(as(who));
  const post = (url: string, body: object, who = 'kavya') => http().post(`${C}${url}`).set(as(who)).send(body);

  test('a PO cancelled: the review offers no fallback, release or re-award (its need is back on the MR), and says so when asked', async () => {
    const { reviewId, poId } = await reviewedToPo('local', { mumbaiInk: true });
    await s.inT((ctx) => pos().cancel(ctx, poId, 'supplier could not deliver'), 'nita');
    const cs = (await get(`/quotation-review/${L(reviewId)}`)).body.data;
    expect(cs.cs.status).toBe('sent_for_po');
    expect(cs.actions).toMatchObject({ dropAward: false, reaward: false });
    const options = (await get(`/quotation-review/${L(reviewId)}/fallback-options?purchaseOrderId=${L(poId)}`)).body.data;
    expect(options.open).toEqual([]);
    for (const path of ['drop-award', 'reaward']) {
      const res = await post(`/quotation-review/${L(reviewId)}/${path}`, { purchaseOrderId: L(poId), quoteId: 'x', reason: 'buy it from someone else' });
      expect(res.status, path).toBeGreaterThanOrEqual(400);
      expect(res.status, path).toBeLessThan(500);
    }
  });
});
