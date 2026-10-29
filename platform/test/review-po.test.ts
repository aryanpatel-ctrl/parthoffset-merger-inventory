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
import { DocumentService } from '../src/core/documents/documents.service';
import { MrService } from '../src/modules/inventory/mr.service';
import { PoService } from '../src/modules/inventory/po.service';
import { QuotationReviewService } from '../src/modules/inventory/quotation-review.service';
import { RfqService } from '../src/modules/inventory/rfq.service';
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
const toReview = async () => {
  const { mr, rfq } = await s.sentRfq();
  const [paper, ink] = rfq.lines;
  await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, quantity: 6, uom: 'Ream', rate: 4500, gstPercent: 12 }] });
  await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), freightCharges: 500, lines: [{ rfqLineId: paper.id, rate: 9.2, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
  const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
  return { mr, rfq, review, paper, ink };
};
const award = (reviewId: string, lineId: string, choices: { supplierId: string; quantity?: number }[], by = 'kavya') => s.inT(async (ctx) => reviews().award(ctx, await s.who(by), reviewId, lineId, choices), by);
const sendForPo = (reviewId: string, by = 'kavya') => s.inT(async (ctx) => reviews().sendForPo(ctx, await s.who(by), reviewId), by);
const mrFigures = async (mrId: string) => (await s.inT((ctx) => app.get(MrService).figures(ctx, mrId))).map((f) => [f.figures.inRfq, f.figures.onOrder, f.figures.toRfq]);

describe('quotation review', () => {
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
    // 2000 sheets by the Ream (as quoted): 4 Ream at 4500, IGST; terms from the RFQ, locked
    expect(shree).toMatchObject({ number: expect.stringMatching(/^PO-\d{4}-000\d$/), status: 'draft', source: 'rfq', paymentTerms: 'net_30', termsLocked: true, isInterState: true, taxableAmount: 18000, igstAmount: 2160, totalAmount: 20160 });
    expect(shree.lines.map((l) => [l.quantity, l.uom, l.quantityStock, l.rate, l.rateLocked])).toEqual([[4, 'Ream', 2000, 4500, true]]);
    // 1000 sheets at 9.20 + 5 kg ink at 800, CGST + SGST, the quote's freight
    expect(gujarat).toMatchObject({ isInterState: false, taxableAmount: 13200, cgstAmount: 912, sgstAmount: 912, freightCharges: 500, totalAmount: 15524 });
    expect(await mrFigures(mr.id)).toEqual([[0, 3000, 0], [0, 5, 0]]);
  });

  test('only a reviewer chooses; the one who sent it needs the _own right; send back reopens the RFQ for a revised quote and a new review', async () => {
    const { rfq, review, paper } = await toReview();
    const asBuyer = await http().post(`/admin/quotation-reviews/${review.id}/lines/${paper.id}/award`).set('Authorization', `Bearer ${s.t.users.nita.token}`).send({ choices: [{ supplierId: s.t.local }] });
    expect([asBuyer.status, asBuyer.body.message]).toEqual([403, 'You do not have the right to do this (quotationReview_approve)']);

    expect(await refusal(s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), review.id, '')))).toBe(`A reason is required to send back ${review.number}`);
    await s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), review.id, 'ask Shree to beat 9.00 a sheet'));
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).status).toBe('sent');
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, quantity: 6, uom: 'Ream', rate: 4400, gstPercent: 12 }] });
    const second = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect(second.number).toMatch(/^CS-\d{4}-0002$/);
    expect(second.comparison.lines[0].offers[0]).toMatchObject({ supplierName: 'Shree Paper Mart', taxablePerStockUnit: 8.8 });
    expect(await refusal(award(review.id, paper.id, [{ supplierId: s.t.local }]))).toBe(`${review.number} is sent back`);
  });

  test('a quote no longer valid stops the PO; nothing chosen stops it too', async () => {
    const { review, paper } = await toReview();
    expect(await refusal(sendForPo(review.id))).toBe(`Choose a supplier on ${review.number} first`);
    await award(review.id, paper.id, [{ supplierId: s.t.mumbai }]);
    await owner.query(`update quotes set valid_until = $1 where supplier_id = $2`, [inDays(-1), s.t.mumbai]);
    expect(await refusal(sendForPo(review.id))).toBe(`The quote of Shree Paper Mart was valid until ${inDays(-1)}: send it back to the buyer to have it extended`);
  });
});

describe('purchase orders', () => {
  const draftPo = async () => {
    const { mr, review, paper } = await toReview();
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

    expect(await refusal(send(poId))).toBe(`${po.number} needs a delivery date and a mode of transport before it is sent`);
    expect(await refusal(update(poId, { modeOfTransport: 'bullock cart' }))).toBe('Mode of transport is one of: road, rail, air, sea, courier, other');
    await update(poId, { deliveryDate: inDays(7), modeOfTransport: 'road' });
    const sent = await send(poId);
    expect(sent).toMatchObject({ status: 'sent', sentVia: 'manual', supplierSnapshot: { name: 'Shree Paper Mart', gstin: '27AAPFU0939F1ZV', city: 'Mumbai' }, companySnapshot: { legalName: 'Acme Cartons Pvt Ltd' } });
    // The supplier is renamed later: the sent PO still shows what it was sent with
    await s.inT((ctx) => app.get(SuppliersService).update(ctx, s.t.mumbai, { name: 'Shree Paper Mart LLP', city: 'Thane' }));
    expect((await s.inT((ctx) => pos().get(ctx, poId))).supplierSnapshot).toMatchObject({ name: 'Shree Paper Mart', city: 'Mumbai' });
    expect(await refusal(update(poId, { remarks: 'x' }))).toBe(`${po.number} is sent: only a draft PO is edited`);
  });

  test('hold and resume with a reason; cancel gives the need back to the MR', async () => {
    const { mr, poId } = await draftPo();
    await update(poId, { deliveryDate: inDays(7), modeOfTransport: 'road' });
    await send(poId);
    expect(await refusal(s.inT((ctx) => pos().hold(ctx, poId, '')))).toMatch(/^A reason is required to hold/);
    expect((await s.inT((ctx) => pos().hold(ctx, poId, 'client payment pending'))).status).toBe('on_hold');
    expect((await s.inT((ctx) => pos().resume(ctx, poId))).status).toBe('sent');
    await s.inT((ctx) => pos().cancel(ctx, poId, 'job dropped by the client'));
    expect(await mrFigures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
  });
});
