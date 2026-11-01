/**
 * S5a, RFQ and quotation review: a quote already past its validity is recorded for the record (the current app: with
 * a warning) but never chosen on the review until the supplier extends it.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { QuoteExtensionService } from '../src/modules/purchasing/quote-extension.service';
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

describe('an expired quotation', () => {
  test('recorded, never chosen until extended', async () => {
    const { rfq } = await s.sentRfq();
    const [paper, ink] = rfq.lines;
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(-2), lines: [{ rfqLineId: paper.id, rate: 9, gstPercent: 12 }, { rfqLineId: ink.id, rate: 400, gstPercent: 18 }] });
    const reviews = app.get(QuotationReviewService);
    const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect(await refusal(s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, paper.id, [{ supplierId: s.t.local }]), 'kavya')))
      .toBe(`The quote of ${review.comparison.lines[0].offers[0].supplierName} expired on ${inDays(-2)}: ask the supplier to extend it first`);
  });

  test('the buyer records an extension the supplier gave (a note required); the quote is then chosen', async () => {
    const { rfq } = await s.sentRfq();
    const [paper, ink] = rfq.lines;
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(-1), lines: [{ rfqLineId: paper.id, rate: 9, gstPercent: 12 }, { rfqLineId: ink.id, rate: 400, gstPercent: 18 }] });
    const ext = app.get(QuoteExtensionService);
    const [{ doc_id: quoteDocId }] = (await owner.query(`select doc_id from quotes where rfq_id = $1 and status = 'current'`, [rfq.id])).rows;
    expect(await refusal(s.inT(async (ctx) => ext.extendByBuyer(ctx, await s.who('nita'), rfq.id, quoteDocId, { validUntil: inDays(10), note: 'ok' }), 'nita'))).toMatch(/Say how the supplier extended it/);
    const after = await s.inT(async (ctx) => ext.extendByBuyer(ctx, await s.who('nita'), rfq.id, quoteDocId, { validUntil: inDays(10), note: 'mill confirmed on phone' }), 'nita');
    expect(after.quotes[0].validUntil).toBe(inDays(10));
    const reviews = app.get(QuotationReviewService);
    const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, paper.id, [{ supplierId: s.t.local }]), 'kavya');
  });
});
