/**
 * Quote validity extension (owner decision 2026-10-31), on the database and over HTTP: the supplier asks on its quote
 * page (its link) for a new date with why, while the RFQ waits for quotes, after the deadline, or once it is closed (an
 * earlier quote bought from again); never in quotation review. The buyer is told (an email in the current app's words,
 * the purchase list, the inbox) and answers: accepted with a date (the one asked or another) or refused with the
 * reason; only an accepted request changes the quote's validity, in the quote's and the RFQ's change documents. The
 * buyers who record quotes (rfq_quote); the allowlist and the outbox apply to the email.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { SettingsService } from '../src/core/settings/settings.service';
import { day } from '../src/integration/mail/format';
import { BLOCKED_MESSAGE } from '../src/integration/mail/mail-guard';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { PoService } from '../src/modules/inventory/po.service';
import { QuotationReviewService } from '../src/modules/inventory/quotation-review.service';
import { RfqService } from '../src/modules/inventory/rfq.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const NITA = 'patelaryan2707+nita@gmail.com';
const BUYING = 'patelaryan2707+buying@gmail.com';
const BLOCKED = 'hetnpatel2004+buying@gmail.com';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;

const prepare = async (a: INestApplication, h: typeof http, alert: string) => {
  const setup = await buyingSetup(a, owner, h);
  await owner.query(`update users set email = $2 where id = $1`, [setup.t.users.nita.id, NITA]);
  await setup.inT((ctx) => a.get(SettingsService).set(ctx, 'mail.alert_emails', { purchase: [alert] }, { companyId: setup.t.companyId }));
  // A buyer who makes POs from earlier quotes (and nothing else)
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'pooja role', $2) returning id`, [setup.t.tenantId, ['purchaseOrder_create', 'purchaseOrder_read']])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'pooja', 'pooja', $2) returning id`, [setup.t.tenantId, await bcrypt.hash('pw', 4)])).rows;
  await setup.inT((ctx) => a.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: setup.t.ahd }));
  setup.t.users.pooja = { id, token: (await h().post('/admin/auth/login').send({ userName: 'pooja', password: 'pw' })).body.accessToken };
  return setup;
};

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', MAIL_TRANSPORT: 'memory' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await prepare(app, http, BUYING);
  mail.clear();
});

type Setup = typeof s;
const drain = (a = app) => a.get(EventDispatcher).drain();
const as = (name: string, setup: Setup = s) => ({ Authorization: `Bearer ${setup.t.users[name].token}` });
const tokenOf = (l: { linkPath: string }) => l.linkPath.split('/').at(-1) as string;
const linkOf = (links: { supplierId: string; linkPath: string }[], id: string) => tokenOf(links.find((l) => l.supplierId === id) as { linkPath: string });
const page = (token: string, h = http) => h().get(`/api/public/supplier-quote/acme/${token}`);
const ask = (token: string, body: Record<string, unknown>, h = http) => h().post(`/api/public/supplier-quote/acme/${token}/extension-request`).send(body);
const sendQuote = (token: string, validUntil: string, rfq: { lines: { id: string; askedQuantity: number }[] }) => http().post(`/api/public/supplier-quote/acme/${token}/quote`)
  .send({ validUntil, contactName: 'Ramesh', lines: rfq.lines.map((l, i) => (i === 0 ? { rfqLineId: l.id, quantity: l.askedQuantity, rate: 9, gstPercent: 12, deliveryDays: 5 } : { rfqLineId: l.id, available: false })) });
const rfqOf = (id: string, setup: Setup = s, a = app) => setup.inT((ctx) => a.get(RfqService).get(ctx, id));
const quoteOf = async (rfqId: string, supplierId: string) => (await rfqOf(rfqId)).quotes.find((q) => q.supplierId === supplierId && q.status === 'current') as { id: string; docId: string; number: string; validUntil: string };
const decide = (rfqId: string, requestId: string, what: 'accept' | 'refuse', body: Record<string, unknown> = {}, name = 'nita') => http().post(`/admin/rfqs/${rfqId}/extension-requests/${requestId}/${what}`).set(as(name)).send(body);
const history = async (docId: string) => (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'update' order by seq`, [docId])).rows;

describe('the supplier asks on its quote page', () => {
  test('a new date and why, for its quote (a year at most, after its validity); nothing changes until the buyer answers; one request at a time; the buyer told by email and in the inbox', async () => {
    const { rfq, links } = await s.sentRfq();
    const token = linkOf(links, s.t.mumbai);
    // No quote yet: nothing to extend
    expect((await page(token)).body.data).toMatchObject({ canRequestExtension: false, extension: null });
    expect((await ask(token, { validUntil: inDays(30), reason: 'Mill rates hold' })).body).toEqual({ status: false, message: 'There is no quotation to extend yet. Please submit your quotation first.' });
    expect((await sendQuote(token, inDays(20), rfq)).status).toBe(200);
    await drain();
    mail.clear();
    const quote = await quoteOf(rfq.id, s.t.mumbai);
    expect((await page(token)).body.data).toMatchObject({ canRequestExtension: true, extension: null });

    // Checked as the current app's "Extend validity"
    const refused = async (body: Record<string, unknown>) => { const r = await ask(token, body); return [r.status, r.body.message]; };
    expect(await refused({ validUntil: inDays(20), reason: 'Mill rates hold' })).toEqual([422, `The new date must be after the current validity (${inDays(20)}).`]);
    expect(await refused({ validUntil: inDays(-1), reason: 'Mill rates hold' })).toEqual([422, 'The new validity date must be today or later.']);
    expect(await refused({ validUntil: inDays(400), reason: 'Mill rates hold' })).toEqual([422, 'A quotation can be extended by at most one year.']);
    expect(await refused({ validUntil: '2026-02-30', reason: 'Mill rates hold' })).toEqual([422, 'Give the new validity date (like 2026-11-30)']);
    expect(await refused({ validUntil: inDays(45), reason: 'ok' })).toEqual([422, 'Please give a short reason (at least 5 characters)']);

    const asked = await ask(token, { validUntil: inDays(45), reason: 'The mill holds its price list till then', contactName: 'Ramesh Shah' });
    expect([asked.status, asked.body.message]).toEqual([200, 'Thank you: your request to extend the validity has been sent to the buyer']);
    expect(asked.body.data).toMatchObject({ canRequestExtension: false, extension: { status: 'pending', validUntil: inDays(20), requestedUntil: inDays(45), reason: 'The mill holds its price list till then', decidedUntil: null } });
    expect(await refused({ validUntil: inDays(50), reason: 'Even longer please' })).toEqual([409, `You have already asked to extend ${quote.number} to ${inDays(45)}: please wait for the buyer's answer`]);
    // The quote's validity is unchanged until the buyer accepts
    expect((await quoteOf(rfq.id, s.t.mumbai)).validUntil).toBe(inDays(20));
    // Its history: asked, with who and why
    expect(await history(quote.docId)).toEqual([{ changes: [{ field: 'validity extension asked', from: inDays(20), to: inDays(45) }], reason: 'Shree Paper Mart (Ramesh Shah): The mill holds its price list till then' }]);

    // The buyer who sent the RFQ and the purchase list are emailed (the current app's alert), its maker sees it in the inbox
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject]).sort()).toEqual([
      [BUYING, `Shree Paper Mart asked to extend the validity of its quotation for ${rfq.number}`], [NITA, `Shree Paper Mart asked to extend the validity of its quotation for ${rfq.number}`],
    ]);
    const m = mail.sent.find((x) => x.to === NITA) as (typeof mail.sent)[number];
    expect(m.text).toBe(`Shree Paper Mart asked to extend the validity of its quotation for ${rfq.number}.\nQuotation: ${quote.number}\nValid until: ${day(inDays(20))}\nNew date asked: ${day(inDays(45))}\nReason: The mill holds its price list till then\n\nAcme Cartons`);
    for (const piece of ['SUPPLIER RESPONSE', 'Validity extension requested', quote.number, 'accept the extension']) expect(m.html).toContain(piece);
    const inbox = (await http().get('/admin/notification').set(as('nita'))).body.data.data as { eventType: string; message: string; createdBy: string }[];
    expect(inbox.filter((n) => n.eventType === 'RFQ.extension_requested').map((n) => [n.eventType, n.message, n.createdBy])).toEqual([
      ['RFQ.extension_requested', `Shree Paper Mart asked to extend the validity of its quotation ${quote.number} for ${rfq.number} from ${inDays(20)} to ${inDays(45)}: "The mill holds its price list till then"`, 'Ramesh Shah (Shree Paper Mart)'],
    ]);
  });
});

describe('the buyer answers', () => {
  const asked = async () => {
    const sent = await s.sentRfq();
    const token = linkOf(sent.links, s.t.mumbai);
    await sendQuote(token, inDays(20), sent.rfq);
    await ask(token, { validUntil: inDays(45), reason: 'The mill holds its price list till then' });
    const rfq = (await http().get(`/admin/rfqs/${sent.rfq.id}`).set(as('nita'))).body.data;
    return { ...sent, token, rfq, request: rfq.extensionRequests[0] as { id: string; status: string } };
  };

  test('accepted with the date asked or another (rfq_quote): the quote is valid until then, in its and the RFQ\'s history; answered once', async () => {
    const { rfq, token, request } = await asked();
    const quote = await quoteOf(rfq.id, s.t.mumbai);
    expect(rfq.extensionRequests).toEqual([expect.objectContaining({
      quoteNumber: quote.number, supplierId: s.t.mumbai, supplierName: 'Shree Paper Mart', validUntil: inDays(20), requestedUntil: inDays(45), reason: 'The mill holds its price list till then', status: 'pending', decidedUntil: null,
    })]);
    // Not the store's, nor the reviewer's: the buyers who record quotes
    for (const name of ['ravi', 'kavya']) expect((await decide(rfq.id, request.id, 'accept', {}, name)).body.message).toBe('You do not have the right to do this (rfq_quote)');
    expect((await decide(rfq.id, request.id, 'accept', { validUntil: inDays(10) })).body.message).toBe(`The new date must be after the current validity (${inDays(20)}).`);
    // The buyer agrees to 40 days rather than the 45 asked
    const res = await decide(rfq.id, request.id, 'accept', { validUntil: inDays(40), note: 'confirmed with Ramesh by phone' });
    expect([res.status, res.body.message]).toEqual([201, 'Quote validity extended']);
    expect(res.body.data.extensionRequests[0]).toMatchObject({ status: 'accepted', decidedUntil: inDays(40), decisionNote: 'confirmed with Ramesh by phone', decidedBy: s.t.users.nita.id, decidedByName: 'nita' });
    expect(res.body.data.quotes.find((q: { id: string }) => q.id === quote.id).validUntil).toBe(inDays(40));
    const why = `Extended at Shree Paper Mart's request (The mill holds its price list till then); asked until ${inDays(45)}; confirmed with Ramesh by phone`;
    expect((await history(quote.docId)).at(-1)).toEqual({ changes: [{ field: 'validUntil', from: inDays(20), to: inDays(40) }], reason: why });
    expect((await history(rfq.id)).at(-1)).toEqual({ changes: [{ field: `validity of ${quote.number} (Shree Paper Mart)`, from: inDays(20), to: inDays(40) }], reason: why });
    // Answered once; the supplier sees the answer and may ask again
    expect((await decide(rfq.id, request.id, 'refuse', { reason: 'changed my mind' })).body.message).toBe(`The request to extend ${quote.number} was already accepted`);
    expect((await page(token)).body.data).toMatchObject({ canRequestExtension: true, extension: { status: 'accepted', requestedUntil: inDays(45), decidedUntil: inDays(40) }, quote: { validUntil: inDays(40) } });
    // The comparison the reviewer will see has the new validity
    expect((await http().get(`/admin/rfqs/${rfq.id}/comparison`).set(as('nita'))).body.data.suppliers[0].validUntil).toBe(inDays(40));
  });

  test('refused with the reason: the quote keeps its validity; never accepted while the RFQ is in quotation review (refused may be)', async () => {
    const { rfq, token, request, links } = await asked();
    const quote = await quoteOf(rfq.id, s.t.mumbai);
    expect((await decide(rfq.id, request.id, 'refuse', { reason: 'no' })).body.message).toBe('Give the reason for refusing the extension (at least 5 characters)');
    const res = await decide(rfq.id, request.id, 'refuse', { reason: 'we order this week anyway' });
    expect([res.status, res.body.message, res.body.data.extensionRequests[0].status, res.body.data.extensionRequests[0].decisionNote]).toEqual([201, 'Extension refused', 'refused', 'we order this week anyway']);
    expect((await quoteOf(rfq.id, s.t.mumbai)).validUntil).toBe(inDays(20));
    expect((await history(quote.docId)).at(-1)).toEqual({ changes: [{ field: 'validity extension', from: `asked until ${inDays(45)}`, to: 'refused' }], reason: 'we order this week anyway' });

    // Asked again, then the RFQ goes to quotation review: the page answers 404, the buyer can't accept until it comes back
    await ask(token, { validUntil: inDays(30), reason: 'A shorter extension then' });
    const again = (await http().get(`/admin/rfqs/${rfq.id}`).set(as('nita'))).body.data.extensionRequests.find((r: { status: string }) => r.status === 'pending');
    await s.inT(async (ctx) => app.get(QuotationReviewService).sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect((await page(token)).status).toBe(404);
    expect((await ask(token, { validUntil: inDays(31), reason: 'Another request now' })).status).toBe(404);
    const inReview = await decide(rfq.id, again.id, 'accept');
    expect([inReview.status, inReview.body.message]).toEqual([409, `${rfq.number} is in quotation review: its quotes stay as they were sent. Answer the request once the review sends it back`]);
    expect((await decide(rfq.id, again.id, 'refuse', { reason: 'in review already' })).status).toBe(201);
    expect(links).toHaveLength(2);
  });
});

describe('an earlier quote, once the RFQ is closed', () => {
  test('the supplier\'s link opens its page read-only to ask; accepted, the expired quote is offered again and a PO made from it', async () => {
    const { rfq, links } = await s.sentRfq();
    const token = linkOf(links, s.t.mumbai);
    await sendQuote(token, inDays(20), rfq);
    const reviews = app.get(QuotationReviewService);
    const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, rfq.lines[0].id, [{ supplierId: s.t.mumbai }]), 'kavya');
    const { poIds } = await s.inT(async (ctx) => reviews.sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
    // The PO cancelled; meanwhile the quote expired: not offered for buying again
    await s.inT((ctx) => app.get(PoService).cancel(ctx, poIds[0], 'supplier could not deliver'));
    // S5c: the review holds what the cancelled PO left until the reviewer releases it back to the MR
    await s.inT(async (ctx) => reviews.dropAward(ctx, await s.who('kavya'), review.id, { purchaseOrderId: poIds[0], reason: 'buy it again' }), 'kavya');
    await owner.query(`update quotes set valid_until = $1 where supplier_id = $2`, [inDays(-2), s.t.mumbai]);
    const mrLineId = rfq.lines[0].mrLineId;
    expect((await http().get(`/admin/rfqs/earlier-quotes/${mrLineId}`).set(as('pooja'))).body.data).toEqual([]);

    // Closed RFQ: the page opens read-only, only to ask for a longer validity
    const closed = (await page(token)).body.data;
    expect(closed).toMatchObject({ state: 'closed', stateMessage: 'This RFQ is closed. Thank you for your response.', canSubmit: false, canDecline: false, canRequestExtension: true, quote: { validUntil: inDays(-2) } });
    expect((await ask(token, { validUntil: inDays(15), reason: 'Same rates for two more weeks' })).body.data.extension).toMatchObject({ status: 'pending', requestedUntil: inDays(15) });
    const request = (await http().get(`/admin/rfqs/${rfq.id}`).set(as('nita'))).body.data.extensionRequests[0];
    expect((await decide(rfq.id, request.id, 'accept')).body.data.extensionRequests[0]).toMatchObject({ status: 'accepted', decidedUntil: inDays(15) });
    const offered = (await http().get(`/admin/rfqs/earlier-quotes/${mrLineId}`).set(as('pooja'))).body.data;
    expect(offered.map((o: Record<string, unknown>) => [o.supplierName, o.validUntil])).toEqual([['Shree Paper Mart', inDays(15)]]);
    const po = await http().post('/admin/purchase-orders/from-earlier-quote').set(as('pooja')).send({ mrLineId, quoteId: offered[0].quoteId });
    expect([po.status, po.body.data.sourceRef]).toEqual([201, offered[0].quoteNumber]);
    // A supplier with no quote on the closed RFQ: its link is done
    expect((await page(linkOf(links, s.t.local))).status).toBe(404);
  });
});

describe('on a test server (MAIL_ALLOWED_RECIPIENTS)', () => {
  let guarded: INestApplication;
  let guardedHttp: typeof http;
  beforeAll(async () => {
    ({ app: guarded, http: guardedHttp } = await startApp({ DEFAULT_TENANT_CODE: 'acme', MAIL_TRANSPORT: 'memory', MAIL_ALLOWED_RECIPIENTS: 'patelaryan2707@gmail.com' }));
    registerTestJob(guarded);
  });
  afterAll(async () => { await guarded.close(); });

  test('the buyer\'s email reaches only the allowed addresses; a blocked one is recorded as not sent, never tried again', async () => {
    const t = await prepare(guarded, guardedHttp, BLOCKED);
    const sent = guarded.get(MAIL_TRANSPORT) as InMemoryMailTransport;
    const { rfq, links } = await t.sentRfq();
    const token = linkOf(links, t.t.mumbai);
    await guardedHttp().post(`/api/public/supplier-quote/acme/${token}/quote`).send({ validUntil: inDays(20), lines: rfq.lines.map((l, i) => (i === 0 ? { rfqLineId: l.id, quantity: l.askedQuantity, rate: 9, gstPercent: 12, deliveryDays: 5 } : { rfqLineId: l.id, available: false })) });
    await drain(guarded);
    sent.clear();
    expect((await ask(token, { validUntil: inDays(45), reason: 'The mill holds its price list' }, guardedHttp)).status).toBe(200);
    await drain(guarded);
    expect(sent.sent.map((m) => m.to)).toEqual([NITA]);
    const rows = (await owner.query(`select recipient, status, last_error from outbound_messages where purpose = 'rfq_response_alert' and subject like '%extend%' order by recipient`)).rows;
    expect(rows).toEqual([{ recipient: BLOCKED, status: 'skipped', last_error: BLOCKED_MESSAGE }, { recipient: NITA, status: 'sent', last_error: null }]);
  });
});
