import { GST_RATES } from '../src/core/tax/gst-rates';
/**
 * Supplier quote links and quote numbers on the database and over HTTP: one hashed link per invited supplier when the
 * RFQ is sent (in the answer and the mailer's event only), one for a supplier added later, a withdrawn supplier's link
 * stopped, a link sent again (the earlier one stopped), every link stopped while the RFQ is in review and for good
 * when it is cancelled or closed; the supplier's page shows our company, the RFQ, our terms locked and only its own
 * quote; quotes through the link by the RFQ's rules (source supplier_link), a second one its revision, declines;
 * read-only after the deadline; wrong, expired, withdrawn and replaced links the same 404; quote numbers
 * QT-{YYYY}-{####} kept by revisions; landed values, the comparison on landed cost with complete / lowest; events; rights.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../src/core/documents/documents.service';
import { hashOf, newSecret } from '../src/core/links/secrets';
import { SettingsService } from '../src/core/settings/settings.service';
import { linkExpiry } from '../src/modules/purchasing/domain/quote-rules';
import { GST_INPUT_CREDIT } from '../src/modules/purchasing/po.service';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { SentQuoteLink } from '../src/modules/purchasing/quote-link.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { buyingSetup, gstin, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

const PAPER = 'Art Card - 300 GSM - ITC';
const NOT_VALID = { status: false, message: 'This quotation link is not valid: it may have been replaced by a newer one. Please contact the buyer.' };
const DEADLINE_PASSED = 'The deadline for this RFQ has passed: your quote can no longer be sent or changed. Please contact the buyer if you still want to quote.';

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  // Shree Paper Mart has a company email; Gujarat Board House only its contact person's
  await owner.query(`update suppliers set email = 'patelaryan2707+sales-shree-example@gmail.com' where id = $1`, [s.t.mumbai]);
  await owner.query(`update suppliers set contact_email = 'hetnpatel2004+desk-gbh-example@gmail.com' where id = $1`, [s.t.local]);
});

const rfqs = () => app.get(RfqService);
const reviews = () => app.get(QuotationReviewService);
const tokenOf = (l: SentQuoteLink) => l.linkPath.split('/').at(-1) as string;
const linkOf = (links: SentQuoteLink[], supplierId: string) => tokenOf(links.find((l) => l.supplierId === supplierId) as SentQuoteLink);
const page = (token: string, company = 'acme') => http().get(`/api/public/supplier-quote/${company}/${token}`);
const sendQuote = (token: string, body: Record<string, unknown>) => http().post(`/api/public/supplier-quote/acme/${token}/quote`).send(body);
const decline = (token: string, body: Record<string, unknown>) => http().post(`/api/public/supplier-quote/acme/${token}/decline`).send(body);
const get = (id: string) => s.inT((ctx) => rfqs().get(ctx, id));
const events = async (type: string) => (await owner.query(`select payload from outbox_events where type = $1 order by seq`, [type])).rows.map((r) => r.payload);
const linkRow = async (token: string) => (await owner.query(`select id, revoked_reason, replaced_by_id, opened_at, expires_at from rfq_supplier_links where token_hash = $1`, [hashOf(token)])).rows[0];
const newSupplier = (name: string, gst: string) => s.inT((ctx) => app.get(SuppliersService).create(ctx, { name, gstin: gstin(gst), city: 'Surat', itemTypes: ['paper'] }));

describe('quote links', () => {
  test('sent: one link per invited supplier, kept only as a hash, in the answer and the mailer\'s event; the buyer sees each link', async () => {
    const { rfq, links } = await s.sentRfq();
    const until = linkExpiry(inDays(5), 30, 'Asia/Kolkata').toISOString();
    expect(links.map((l) => [l.supplierName, l.email, l.expiresAt])).toEqual([['Gujarat Board House', 'hetnpatel2004+desk-gbh-example@gmail.com', until], ['Shree Paper Mart', 'patelaryan2707+sales-shree-example@gmail.com', until]]);
    for (const l of links) expect(l.linkPath).toMatch(/^\/public\/supplier-quote\/acme\/[0-9a-f]{64}$/);
    const rows = (await owner.query('select * from rfq_supplier_links')).rows;
    expect(rows.map((r) => r.token_hash).sort()).toEqual(links.map((l) => hashOf(tokenOf(l))).sort());
    // The token itself is in no table but the outbox (the mailer's message)
    const kept = JSON.stringify(rows) + JSON.stringify((await owner.query('select * from change_log')).rows) + JSON.stringify((await owner.query('select * from documents')).rows);
    for (const l of links) expect(kept).not.toContain(tokenOf(l));
    const sent = await events('RFQ.quote_link');
    expect(sent.map((e) => [e.supplierName, e.email, e.linkPath, e.why])).toEqual(links.map((l) => [l.supplierName, l.email, l.linkPath, 'sent']));
    expect(sent[0]).toMatchObject({
      number: rfq.number, quoteDeadline: inDays(5), paymentTerms: 'net_30', paymentTermsLabel: 'Net 30 days (100% 30 days after invoice date)', byUserId: s.t.users.nita.id,
      lines: [{ lineNo: 1, itemName: PAPER, specification: '', quantity: 3000, uom: 'Sheets' }, { lineNo: 2, itemName: 'Process Cyan', quantity: 5, uom: 'Kg' }],
    });
    expect(rfq.suppliers.map((x) => [x.name, x.link?.status, x.link?.sentTimes, x.link?.email, x.link?.openedAt])).toEqual([
      ['Gujarat Board House', 'active', 1, 'hetnpatel2004+desk-gbh-example@gmail.com', null], ['Shree Paper Mart', 'active', 1, 'patelaryan2707+sales-shree-example@gmail.com', null],
    ]);
  });

  test('a supplier added later gets its link; one withdrawn loses it (told without the reason) and added back gets a new one; a passed deadline moved moves every link', async () => {
    const { rfq, links } = await s.sentRfq();
    const third = await newSupplier('Late Comer Papers', '24AABCL1234C1Z');
    const added = await s.inT((ctx) => rfqs().addSupplier(ctx, rfq.id, third.id), 'nita');
    expect(added.links.map((l) => [l.supplierName, l.email])).toEqual([['Late Comer Papers', null]]);
    expect((await page(tokenOf(added.links[0]))).status).toBe(200);

    await s.inT((ctx) => rfqs().withdrawSupplier(ctx, rfq.id, s.t.mumbai, 'found a cheaper mill nearby'), 'nita');
    expect((await page(linkOf(links, s.t.mumbai))).body).toEqual(NOT_VALID);
    expect(await linkRow(linkOf(links, s.t.mumbai))).toMatchObject({ revoked_reason: 'withdrawn' });
    const [told] = await events('RFQ.supplier_withdrawn');
    expect(told).toMatchObject({ number: rfq.number, supplierName: 'Shree Paper Mart', email: 'patelaryan2707+sales-shree-example@gmail.com', notifySupplier: true });
    expect(JSON.stringify(told)).not.toContain('cheaper');

    // Added back after the deadline passed: a new deadline, every live link follows it
    await owner.query('update rfqs set quote_deadline = $1 where id = $2', [inDays(-1), rfq.id]);
    const back = await s.inT((ctx) => rfqs().addSupplier(ctx, rfq.id, s.t.mumbai, inDays(8)), 'nita');
    expect((await page(tokenOf(back.links[0]))).status).toBe(200);
    expect((await page(linkOf(links, s.t.mumbai))).body).toEqual(NOT_VALID);
    const until = linkExpiry(inDays(8), 30, 'Asia/Kolkata').getTime();
    expect((await owner.query('select expires_at from rfq_supplier_links where revoked_at is null')).rows.map((r) => r.expires_at.getTime())).toEqual([until, until, until]);
    expect((await events('RFQ.quote_link')).map((e) => [e.supplierName, e.why])).toEqual([
      ['Gujarat Board House', 'sent'], ['Shree Paper Mart', 'sent'], ['Late Comer Papers', 'supplier_added'], ['Shree Paper Mart', 'supplier_added'],
    ]);
  });

  test('sent again by the buyer (rfq_send): a new link, the earlier one stopped and pointing at it; only to a supplier still asked', async () => {
    const { rfq, links } = await s.sentRfq();
    const old = linkOf(links, s.t.local);
    const resend = (by: string) => http().post(`/admin/rfqs/${rfq.id}/suppliers/${s.t.local}/resend-link`).set('Authorization', `Bearer ${s.t.users[by].token}`);
    const asStore = await resend('ravi');
    expect([asStore.status, asStore.body.message]).toEqual([403, 'You do not have the right to do this (rfq_send)']);
    const res = await resend('nita');
    expect([res.status, res.body.message]).toEqual([201, 'Quote link sent again']);
    const fresh = tokenOf(res.body.data.links[0]);
    expect(fresh).not.toBe(old);
    expect((await page(old)).body).toEqual(NOT_VALID);
    expect((await page(fresh)).status).toBe(200);
    expect(await linkRow(old)).toMatchObject({ revoked_reason: 'replaced', replaced_by_id: (await linkRow(fresh)).id });
    expect((await events('RFQ.quote_link')).at(-1)).toMatchObject({ why: 'resent', supplierName: 'Gujarat Board House', linkPath: res.body.data.links[0].linkPath });
    expect(res.body.data.suppliers.find((x: { supplierId: string }) => x.supplierId === s.t.local).link).toMatchObject({ status: 'active', sentTimes: 2 });
    // Not a link that would no longer work (the deadline passed longer ago than the grace days)
    await owner.query('update rfqs set quote_deadline = $1 where id = $2', [inDays(-31), rfq.id]);
    expect(await refusal(s.inT((ctx) => rfqs().resendLink(ctx, rfq.id, s.t.mumbai), 'nita'))).toBe(`The quote deadline ${inDays(-31)} passed more than 30 days ago: a new quote link would not work`);
    await s.inT((ctx) => rfqs().withdrawSupplier(ctx, rfq.id, s.t.local, 'no longer needed here'), 'nita');
    expect(await refusal(s.inT(async (ctx) => rfqs().resendLink(ctx, rfq.id, s.t.local, await s.who('nita')), 'nita'))).toBe('That supplier is not asked on this RFQ');
  });

  test('links stop while the RFQ is in quotation review (and work again when it is sent back), and for good when it is cancelled; closed, only a supplier with a quote there still opens its page, read-only', async () => {
    const { rfq, links } = await s.sentRfq();
    const [paper] = rfq.lines;
    const local = linkOf(links, s.t.local);
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9, gstPercent: 12 }] });
    const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect((await page(local)).body).toEqual(NOT_VALID);
    await s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), review.id, 'ask Gujarat for a quote too'), 'kavya');
    expect((await page(local)).status).toBe(200);
    await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    await s.inT(async (ctx) => reviews().award(ctx, await s.who('kavya'), review.id, paper.id, [{ supplierId: s.t.mumbai }]), 'kavya');
    await s.inT(async (ctx) => reviews().sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
    expect((await get(rfq.id)).status).toBe('closed');
    expect((await owner.query('select revoked_reason from rfq_supplier_links where rfq_id = $1', [rfq.id])).rows.map((r) => r.revoked_reason)).toEqual(['closed', 'closed']);
    // Closed (owner decision 2026-10-31): Gujarat never quoted, so its link is done; Shree's opens its page read-only,
    // to ask for its quote to stay valid longer, and takes no quote or decline
    expect((await page(local)).body).toEqual(NOT_VALID);
    const shree = linkOf(links, s.t.mumbai);
    expect((await page(shree)).body.data).toMatchObject({ state: 'closed', stateMessage: 'This RFQ is closed. Thank you for your response.', canSubmit: false, canDecline: false, canRequestExtension: true });
    expect((await sendQuote(shree, { validUntil: inDays(20), lines: [{ rfqLineId: paper.id, quantity: 3000, rate: 8, gstPercent: 12, deliveryDays: 7 }, { rfqLineId: rfq.lines[1].id, available: false }] })).body).toEqual(NOT_VALID);
    expect((await decline(shree, { reason: 'no longer interested' })).body).toEqual(NOT_VALID);

    const other = await s.sentRfq();
    await s.inT((ctx) => rfqs().cancel(ctx, other.rfq.id, 'client postponed the job'), 'nita');
    for (const l of other.links) expect((await page(tokenOf(l))).body).toEqual(NOT_VALID);
    expect((await owner.query('select revoked_reason from rfq_supplier_links where rfq_id = $1', [other.rfq.id])).rows.map((r) => r.revoked_reason)).toEqual(['cancelled', 'cancelled']);
  });

  test('a wrong, malformed, other company\'s, expired, withdrawn or replaced link: the same 404', async () => {
    const { rfq, links } = await s.sentRfq();
    await owner.query(`insert into tenants (code, name) values ('other', 'Other')`);
    const mumbai = linkOf(links, s.t.mumbai);
    const local = linkOf(links, s.t.local);
    const third = await newSupplier('Late Comer Papers', '24AABCL1234C1Z');
    const replaced = tokenOf((await s.inT((ctx) => rfqs().addSupplier(ctx, rfq.id, third.id), 'nita')).links[0]);
    await s.inT((ctx) => rfqs().resendLink(ctx, rfq.id, third.id), 'nita');
    await s.inT((ctx) => rfqs().withdrawSupplier(ctx, rfq.id, s.t.mumbai, 'blacklisted for late deliveries'), 'nita');
    await owner.query(`update rfq_supplier_links set expires_at = now() - interval '1 minute' where token_hash = $1`, [hashOf(local)]);
    const answers = [
      await page(newSecret().raw), await page('not-a-token'), await page(local.toUpperCase()), await page(mumbai, 'other'), await page(mumbai, 'nobody'),
      await page(local), await page(mumbai), await page(replaced),
      await sendQuote(local, { validUntil: inDays(10), lines: [] }), await decline(mumbai, { reason: 'no stock of this quality' }),
    ];
    for (const a of answers) expect([a.status, a.body]).toEqual([404, NOT_VALID]);
  });
});

describe('the supplier\'s page', () => {
  test('our company, the RFQ\'s lines in the unit asked, our terms locked; only its own quote, nothing of another supplier or internal; the first visit recorded', async () => {
    const { mr, rfq, links } = await s.sentRfq({ paperIn: 'Ream' });
    const [paper, ink] = rfq.lines;
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), freightCharges: 500, lines: [{ rfqLineId: paper.id, rate: 4600, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
    const token = linkOf(links, s.t.mumbai);
    const writes = async () => [(await owner.query('select count(*)::int as n from change_log')).rows[0].n, (await owner.query('select count(*)::int as n from outbox_events')).rows[0].n];
    const before = await writes();
    const res = await page(token);
    expect([res.status, res.body.message]).toEqual([200, 'Request for quotation']);
    expect(res.body.data).toEqual({
      state: 'open', stateMessage: null, canSubmit: true, canDecline: true, canRequestExtension: false, extension: null,
      company: { name: 'Acme Cartons', legalName: 'Acme Cartons Pvt Ltd', gstin: gstin('24AAACA1234A1Z') },
      supplier: { name: 'Shree Paper Mart' },
      rfq: {
        number: rfq.number, quoteDeadline: inDays(5), deliveryTerms: null, validityDays: null, paymentTerms: 'net_30', paymentTermsLabel: 'Net 30 days (100% 30 days after invoice date)', paymentTermsLocked: true,
        lines: [{ rfqLineId: paper.id, lineNo: 1, itemName: PAPER, specification: 'Art Card, 300 GSM, 23 × 36 in', quantity: 6, uom: 'Ream', gstPercent: 12, inStock: { quantity: 3000, uom: 'Sheets' } }, { rfqLineId: ink.id, lineNo: 2, itemName: 'Process Cyan', specification: null, quantity: 5, uom: 'Kg', gstPercent: 18 }],
      },
      // A fresh quote's starting days (stock.default_lead_days, purchasing.quote_validity_days) and the GST rates offered
      defaults: { deliveryDays: 7, validityDays: 30 },
      gst: { rates: GST_RATES, chargesGst: true, isInterState: true },
      response: { status: 'pending', declineReason: null },
      quote: null,
      link: { expiresAt: linkExpiry(inDays(5), 30, 'Asia/Kolkata').toISOString() },
    });
    const text = JSON.stringify(res.body);
    for (const hidden of ['Gujarat Board House', s.t.local, '4600', mr.number, 'landed', 'gstCreditable', 'removedReason']) expect(text).not.toContain(hidden);
    // Reading writes only the first visit, once
    const opened = (await linkRow(token)).opened_at;
    expect(opened).toBeInstanceOf(Date);
    await page(token);
    expect([(await linkRow(token)).opened_at, await writes()]).toEqual([opened, before]);
    expect((await get(rfq.id)).suppliers.find((x) => x.supplierId === s.t.mumbai)?.link?.openedAt).toEqual(opened);

    // Gujarat's page shows Gujarat's own quote (recorded by the buyer), never Shree's
    await sendQuote(token, { validUntil: inDays(20), lines: [{ rfqLineId: paper.id, quantity: 6, rate: 4500, gstPercent: 12, deliveryDays: 7 }, { rfqLineId: ink.id, available: false }] });
    const theirs = (await page(linkOf(links, s.t.local))).body.data;
    expect(theirs.quote).toMatchObject({ number: expect.stringMatching(/^QT-\d{4}-0001$/), source: 'buyer', freightCharges: 500, taxableAmount: 31600, lines: [{ rate: 4600 }, { rate: 800 }] });
    expect(JSON.stringify(theirs)).not.toContain('Shree');
  });

  test('a quote through the link by the RFQ\'s rules, recorded as from the link; a second one is its revision (same number), as is the buyer\'s; no decline once quoted', async () => {
    const { rfq, links } = await s.sentRfq({ paperIn: 'Ream' });
    const [paper, ink] = rfq.lines;
    const token = linkOf(links, s.t.mumbai);
    const paperLine = { rfqLineId: paper.id, quantity: 6, rate: 4500, gstPercent: 12, deliveryDays: 7 };
    const noInk = { rfqLineId: ink.id, available: false };
    const answer = (lines: unknown[], extra: Record<string, unknown> = {}) => ({ validUntil: inDays(20), contactName: 'Sales desk', lines, paymentTerms: 'advance', ...extra });
    const refused = async (body: Record<string, unknown>) => { const r = await sendQuote(token, body); return [r.status, r.body.message]; };
    // The page's own checks, then the RFQ's (never more than asked)
    expect(await refused(answer([paperLine]))).toEqual([422, 'Answer every line: quote it, or mark it not available']);
    expect(await refused(answer([paperLine, noInk], { validUntil: inDays(-1) }))).toEqual([422, 'Your quote must be valid from today up to one year ahead']);
    expect(await refused(answer([{ ...paperLine, rate: 0 }, noInk]))).toEqual([422, 'Line 1: give your rate (more than 0)']);
    expect(await refused(answer([{ ...paperLine, deliveryDays: undefined }, noInk]))).toEqual([422, 'Line 1: give the delivery days (0 to 365)']);
    expect(await refused(answer([{ ...paperLine, available: false }, noInk]))).toEqual([422, 'Every line is marked not available: decline the RFQ instead']);
    expect(await refused(answer([{ ...paperLine, quantity: 7 }, noInk]))).toEqual([422, 'Quote line 1: 7 Ream is more than the 3000 Sheets asked']);
    expect((await get(rfq.id)).quotes).toEqual([]);

    // A unit sent is not taken: the RFQ's unit; our payment terms, not the supplier's
    const sent = await sendQuote(token, answer([{ ...paperLine, uom: 'Sheets' }, noInk]));
    expect([sent.status, sent.body.message]).toEqual([200, 'Thank you: your quote has been sent']);
    const number = sent.body.data.quote.number;
    expect(number).toMatch(/^QT-\d{4}-0001$/);
    expect(sent.body.data).toMatchObject({
      response: { status: 'quoted' }, canDecline: false,
      quote: { revision: 1, source: 'supplier_link', contactName: 'Sales desk', paymentTerms: 'net_30', validUntil: inDays(20), taxableAmount: 27000, igstAmount: 3240, totalAmount: 30240, lines: [{ rfqLineId: paper.id, quantity: 6, uom: 'Ream', rate: 4500, deliveryDays: 7 }] },
    });
    const q = (await get(rfq.id)).quotes[0];
    expect(q).toMatchObject({ number, source: 'supplier_link', contactName: 'Sales desk', landedAmount: 27000, gstCreditable: true });
    expect((await owner.query('select link_id, created_by from quotes where id = $1', [q.id])).rows[0]).toEqual({ link_id: (await linkRow(token)).id, created_by: null });
    expect(await events('RFQ.supplier_quoted')).toEqual([expect.objectContaining({
      number: rfq.number, supplierName: 'Shree Paper Mart', quoteNumber: number, revision: 1, totalAmount: 30240, contactName: 'Sales desk', notifyInternal: true, confirmTo: 'patelaryan2707+sales-shree-example@gmail.com',
    })]);

    // Its next quote is the revision of the same quote; the buyer's too
    const again = await sendQuote(token, answer([{ ...paperLine, rate: 4400 }, noInk], { contactName: 'Ramesh' }));
    expect(again.body.data.quote).toMatchObject({ number, revision: 2, contactName: 'Ramesh', taxableAmount: 26400 });
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, quantity: 6, rate: 4350, gstPercent: 12 }] });
    expect((await get(rfq.id)).quotes.map((x) => [x.number, x.revision, x.status, x.source])).toEqual([
      [number, 1, 'superseded', 'supplier_link'], [number, 2, 'superseded', 'supplier_link'], [number, 3, 'current', 'buyer'],
    ]);
    const d = await decline(token, { reason: 'cannot supply now' });
    expect([d.status, d.body.message]).toEqual([409, 'You have already sent a quote: you can revise it, or ask the buyer to remove it']);
  });

  test('a supplier that may not charge GST quotes at 0% (the page says so); a decline with its reason, and a quote after it', async () => {
    const { rfq, links } = await s.sentRfq();
    const [paper, ink] = rfq.lines;
    await owner.query(`update suppliers set gst_registration_type = 'unregistered', gstin = null where id = $1`, [s.t.local]);
    const token = linkOf(links, s.t.local);
    expect((await page(token)).body.data.gst).toEqual({ rates: GST_RATES, chargesGst: false, isInterState: false });

    expect((await decline(token, { reason: 'no' })).body.message).toBe('Please give a short reason (at least 5 characters)');
    const d = await decline(token, { reason: 'no stock of 300 GSM this month', contactName: 'Ramesh' });
    expect([d.status, d.body.message, d.body.data.response]).toEqual([200, 'Thank you for letting us know', { status: 'declined', declineReason: 'no stock of 300 GSM this month' }]);
    expect((await get(rfq.id)).suppliers.find((x) => x.supplierId === s.t.local)).toMatchObject({ response: 'declined', declineReason: 'no stock of 300 GSM this month' });
    expect(await events('RFQ.supplier_declined')).toEqual([expect.objectContaining({ number: rfq.number, supplierName: 'Gujarat Board House', reason: 'no stock of 300 GSM this month', contactName: 'Ramesh', notifyInternal: true })]);

    // Stock found after all: it quotes, at 0% GST whatever it types
    const q = await sendQuote(token, { validUntil: inDays(15), lines: [{ rfqLineId: paper.id, quantity: 3000, rate: 9.1, gstPercent: 12, deliveryDays: 4 }, { rfqLineId: ink.id, quantity: 5, rate: 780, gstPercent: 18, deliveryDays: 2 }] });
    expect(q.body.data).toMatchObject({ response: { status: 'quoted', declineReason: null }, quote: { taxableAmount: 31200, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, totalAmount: 31200, lines: [{ gstPercent: 0 }, { gstPercent: 0 }] } });
  });

  test('after the quote deadline the page is read-only', async () => {
    const { rfq, links } = await s.sentRfq();
    const token = linkOf(links, s.t.mumbai);
    await owner.query('update rfqs set quote_deadline = $1 where id = $2', [inDays(-1), rfq.id]);
    const res = await page(token);
    expect([res.status, res.body.data.state, res.body.data.stateMessage, res.body.data.canSubmit, res.body.data.canDecline]).toEqual([200, 'deadline_passed', DEADLINE_PASSED, false, false]);
    const q = await sendQuote(token, { validUntil: inDays(10), lines: rfq.lines.map((l) => ({ rfqLineId: l.id, quantity: l.askedQuantity, rate: 9, gstPercent: 12, deliveryDays: 3 })) });
    expect([q.status, q.body.message]).toEqual([409, DEADLINE_PASSED]);
    const d = await decline(token, { reason: 'too late for us' });
    expect([d.status, d.body.message]).toEqual([409, DEADLINE_PASSED]);
    expect((await get(rfq.id)).quotes).toEqual([]);
  });
});

describe('quote numbers', () => {
  test('every quote is a QT-{YYYY}-{####} document made from the RFQ; revisions keep the number; a removed quote is done and the next one is a new number; quotes never hold up the RFQ', async () => {
    const { rfq } = await s.sentRfq();
    const [paper] = rfq.lines;
    const quote = (supplierId: string, rate: number) => s.quote(rfq.id, { supplierId, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate, gstPercent: 12 }] });
    await quote(s.t.mumbai, 9);
    await quote(s.t.local, 9.2);
    await quote(s.t.mumbai, 8.9);
    const qs = (await get(rfq.id)).quotes;
    const [shree, gujarat] = [qs[0].number as string, qs[1].number as string];
    expect([shree, gujarat]).toEqual([expect.stringMatching(/^QT-\d{4}-0001$/), expect.stringMatching(/^QT-\d{4}-0002$/)]);
    expect(qs.map((q) => [q.supplierName, q.number, q.revision, q.status])).toEqual([['Shree Paper Mart', shree, 1, 'superseded'], ['Gujarat Board House', gujarat, 1, 'current'], ['Shree Paper Mart', shree, 2, 'current']]);
    const docs = app.get(DocumentService);
    expect(await s.inT((ctx) => docs.get(ctx, qs[0].docId))).toMatchObject({ docType: 'QT', status: 'current', number: shree });

    await s.inT((ctx) => rfqs().removeQuote(ctx, rfq.id, s.t.mumbai, 'entered against the wrong RFQ'), 'nita');
    expect((await s.inT((ctx) => docs.get(ctx, qs[0].docId))).status).toBe('removed');
    await quote(s.t.mumbai, 8.8);
    const latest = (await get(rfq.id)).quotes.at(-1);
    expect([latest?.number, latest?.revision, latest?.status]).toEqual([expect.stringMatching(/^QT-\d{4}-0003$/), 1, 'current']);
    const flow = await s.inT((ctx) => docs.flow(ctx, rfq.id));
    expect(flow.filter((f) => f.docType === 'QT').map((f) => [f.number, f.status, f.relation])).toEqual([[shree, 'removed', 'quoted_as'], [gujarat, 'current', 'quoted_as'], [latest?.number, 'current', 'quoted_as']]);
    // A quote is never an open successor: the RFQ is cancelled with its quotes in
    expect((await s.inT((ctx) => rfqs().cancel(ctx, rfq.id, 'client postponed the job'), 'nita')).status).toBe('cancelled');
  });
});

describe('landed cost', () => {
  test('the comparison on landed cost per stock unit (freight in; GST in when it can\'t be claimed back, as of each quote); per supplier complete and lowest; frozen in the review', async () => {
    const { rfq } = await s.sentRfq();
    const [paper, ink] = rfq.lines;
    // Shree: the paper only at 9.00 a sheet (IGST, claimed back). Gujarat: the paper at 8.95 and the ink, with 1000 freight
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9, gstPercent: 12 }] });
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), freightCharges: 1000, lines: [{ rfqLineId: paper.id, rate: 8.95, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
    const gujarat = (await get(rfq.id)).quotes.find((q) => q.supplierId === s.t.local);
    // 26,850 + 870.34 of the freight (by taxable value) = 27,720.34; ink 4,000 + 129.66
    expect([gujarat?.landedAmount, gujarat?.lines.map((l) => l.landedAmount)]).toEqual([31850, [27720.34, 4129.66]]);
    const offers = (c: Awaited<ReturnType<RfqService['comparison']>>, i: number) => c.lines[i].offers.map((o) => [o.supplierName, o.taxablePerStockUnit, o.landedPerStockUnit, o.lowest]);
    const sides = (c: Awaited<ReturnType<RfqService['comparison']>>) => c.suppliers.map((x) => [x.supplierName, x.landedAmount, x.complete, x.lowest]);
    const cmp = await s.inT((ctx) => rfqs().comparison(ctx, rfq.id));
    // Gujarat is cheaper on taxable (8.95) but dearer delivered (9.24 with its freight): Shree first, the lowest
    expect(offers(cmp, 0)).toEqual([['Shree Paper Mart', 9, 9, true], ['Gujarat Board House', 8.95, 9.240113, false]]);
    expect(offers(cmp, 1)).toEqual([['Gujarat Board House', 800, 825.932, true]]);
    // Shree quoted only the paper: not complete, so Gujarat (complete) is the lowest
    expect(sides(cmp)).toEqual([['Shree Paper Mart', 27000, false, false], ['Gujarat Board House', 31850, true, true]]);
    expect(cmp.suppliers[0]).toMatchObject({ quoteNumber: expect.stringMatching(/^QT-/), revision: 1, source: 'buyer', taxableAmount: 27000, gstAmount: 3240, charges: 0, totalAmount: 30240, gstCreditable: true });

    // No input tax credit from now: Shree's revision carries its IGST in its landed value; Gujarat's quote keeps its own
    await s.inT((ctx) => app.get(SettingsService).set(ctx, GST_INPUT_CREDIT, false, { companyId: s.t.companyId }), 'nita');
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9, gstPercent: 12 }] });
    const now = await s.inT((ctx) => rfqs().comparison(ctx, rfq.id));
    expect(offers(now, 0)).toEqual([['Gujarat Board House', 8.95, 9.240113, true], ['Shree Paper Mart', 9, 10.08, false]]);
    expect(sides(now)).toEqual([['Shree Paper Mart', 30240, false, false], ['Gujarat Board House', 31850, true, true]]);
    const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect(review.comparison.suppliers).toEqual(now.suppliers);
    expect(review.comparison.lines[0].offers.map((o) => [o.supplierName, o.landedPerStockUnit, o.lowest])).toEqual([['Gujarat Board House', 9.240113, true], ['Shree Paper Mart', 10.08, false]]);
  });
});

describe('an RFQ of several MRs (owner 2026-11-26: the supplier saw the same item twice)', () => {
  test('the supplier sees each item once, its quantity the MRs\' sum; its answer goes to each MR\'s line in proportion; its quote is shown as it was asked', async () => {
    const first = await s.approvedMr();
    const second = await s.approvedMr();
    const lines = [...first.lines, ...second.lines].map((l) => ({ mrLineId: l.id }));
    const made = await s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines, suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    const { links } = await s.inT(async (ctx) => rfqs().send(ctx, made.id, await s.who('nita')), 'nita');
    const rfq = await get(made.id);
    expect(rfq.lines).toHaveLength(4);
    // Its link's message and the page: two lines
    expect((await events('RFQ.quote_link')).at(-1).lines).toEqual([
      { lineNo: 1, itemName: PAPER, specification: '', quantity: 6000, uom: 'Sheets' }, { lineNo: 2, itemName: 'Process Cyan', specification: '', quantity: 10, uom: 'Kg' },
    ]);
    const token = linkOf(links, s.t.local);
    const shown = (await page(token)).body.data.rfq.lines;
    expect(shown.map((l: { lineNo: number; itemName: string; quantity: number; rfqLineId: string }) => [l.lineNo, l.itemName, l.quantity])).toEqual([[1, PAPER, 6000], [2, 'Process Cyan', 10]]);

    // Less paper offered than asked: shared in proportion; the ink as asked
    const [paper, ink] = shown;
    const sent = await sendQuote(token, { validUntil: inDays(20), lines: [{ rfqLineId: paper.rfqLineId, quantity: 4500, rate: 8, gstPercent: 12, deliveryDays: 7 }, { rfqLineId: ink.rfqLineId, quantity: 10, rate: 800, gstPercent: 18, deliveryDays: 5 }] });
    expect([sent.status, sent.body.status]).toEqual([200, true]);
    const q = (await get(made.id)).quotes.find((x) => x.status === 'current');
    const byLine = new Map(rfq.lines.map((l) => [l.id, l.mrLineId]));
    expect(q?.lines.map((l) => [byLine.get(l.rfqLineId), l.quantity, l.rate])).toEqual(expect.arrayContaining([
      [first.lines[0].id, 2250, 8], [second.lines[0].id, 2250, 8], [first.lines[1].id, 5, 800], [second.lines[1].id, 5, 800],
    ]));
    // Its page shows its quote as asked: one line per item, summed
    expect(sent.body.data.quote.lines.map((l: { rfqLineId: string; quantity: number; rate: number }) => [l.rfqLineId, l.quantity, l.rate])).toEqual([[paper.rfqLineId, 4500, 8], [ink.rfqLineId, 10, 800]]);
  });
});
