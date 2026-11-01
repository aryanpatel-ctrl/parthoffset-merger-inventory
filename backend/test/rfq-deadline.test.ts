/**
 * An RFQ's deadline changed or extended, and the RFQ reopened after the quotation review, with the in-memory
 * transports (nothing leaves the process): the suppliers still asked to quote (not withdrawn, not declined; one that
 * quoted may still revise, as the current app) are told with the current app's emails and their own live quote link
 * (never a new one): where each was reached (the approved rfq_deadline_changed on WhatsApp; the full RFQ email to one
 * its RFQ email never reached); nothing twice; a supplier added with a new deadline gets the RFQ itself and the others
 * the new deadline; on a test server only the allowed addresses get anything.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { BLOCKED_MESSAGE, mailboxOf } from '../src/integration/mail/mail-guard';
import { day } from '../src/integration/mail/format';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { InMemoryWhatsApp, WHATSAPP_TRANSPORT } from '../src/integration/whatsapp/whatsapp-transport';
import { linkExpiry } from '../src/modules/purchasing/domain/quote-rules';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { buyingSetup, gstin, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const BASE = 'https://erp.example.test';
const SHREE = 'patelaryan2707+shree@gmail.com';
const GBH = 'patelaryan2707+gbh@gmail.com';
const THIRD = 'patelaryan2707+third@gmail.com';
const FOURTH = 'patelaryan2707+fourth@gmail.com';
const NITA = 'hetnpatel2004+nita@gmail.com';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;
let wa: InMemoryWhatsApp;

type Setup = Awaited<ReturnType<typeof buyingSetup>>;
const prepare = async (a: INestApplication, h: typeof http, emails: { shree: string; gbh: string }) => {
  const setup = await buyingSetup(a, owner, h);
  await owner.query(`update suppliers set email = $2 where id = $1`, [setup.t.mumbai, emails.shree]);
  await owner.query(`update suppliers set contact_email = $2, whatsapp_number = '98250 12345' where id = $1`, [setup.t.local, emails.gbh]);
  await owner.query(`update users set email = $2 where id = $1`, [setup.t.users.nita.id, NITA]);
  return setup;
};

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: BASE, MAIL_TRANSPORT: 'memory', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'memory' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
  wa = app.get(WHATSAPP_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await prepare(app, http, { shree: SHREE, gbh: GBH });
  await s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, s.t.local, true));
  mail.clear();
  wa.clear();
});

const drain = (a = app) => a.get(EventDispatcher).drain();
const rfqs = (a = app) => a.get(RfqService);
const reviews = (a = app) => a.get(QuotationReviewService);
const as = (name: string, setup: Setup = s) => ({ Authorization: `Bearer ${setup.t.users[name].token}` });
const deadline = (rfqId: string, body: Record<string, unknown>, name = 'nita', h = http, setup: Setup = s) => h().patch(`/admin/rfqs/${rfqId}/deadline`).set(as(name, setup)).send(body);
const tokenOf = (linkPath: string) => linkPath.split('/').at(-1) as string;
const linkOf = (links: { supplierId: string; linkPath: string }[], id: string) => links.find((l) => l.supplierId === id)?.linkPath as string;
const page = (linkPath: string, h = http) => h().get(`/api/public/supplier-quote/acme/${tokenOf(linkPath)}`);
const log = async (purposes: string[]) => (await owner.query(`select channel, purpose, recipient, status, last_error from outbound_messages where purpose = any($1) order by recipient, channel, created_at`, [purposes])).rows;
const newSupplier = async (name: string, gst: string, email: string) => {
  const made = await s.inT((ctx) => app.get(SuppliersService).create(ctx, { name, gstin: gstin(gst), city: 'Surat', itemTypes: ['paper'] }));
  await owner.query(`update suppliers set email = $2 where id = $1`, [made.id, email]);
  return made;
};

/**
 * A sent RFQ with four suppliers, each in another state: Shree Paper Mart has not answered (email), Gujarat Board
 * House quoted on its link (email and WhatsApp), Late Comer Papers declined, Fourth Mill Papers was withdrawn
 */
const fourSuppliers = async () => {
  const { rfq, links: first } = await s.sentRfq();
  const third = await newSupplier('Late Comer Papers', '24AABCL1234C1Z', THIRD);
  const fourth = await newSupplier('Fourth Mill Papers', '24AABCF1234D1Z', FOURTH);
  const links = [...first];
  for (const x of [third, fourth]) links.push(...(await s.inT((ctx) => rfqs().addSupplier(ctx, rfq.id, x.id), 'nita')).links);
  await drain();
  const quoted = await http().post(`/api/public/supplier-quote/acme/${tokenOf(linkOf(links, s.t.local))}/quote`)
    .send({ validUntil: inDays(20), lines: rfq.lines.map((l) => ({ rfqLineId: l.id, quantity: l.askedQuantity, rate: 10, gstPercent: 12, deliveryDays: 5 })) });
  expect(quoted.status).toBe(200);
  expect((await http().post(`/api/public/supplier-quote/acme/${tokenOf(linkOf(links, third.id))}/decline`).send({ reason: 'No stock of this board' })).status).toBe(200);
  await s.inT((ctx) => rfqs().withdrawSupplier(ctx, rfq.id, fourth.id, 'Asked by mistake'), 'nita');
  await drain();
  mail.clear();
  wa.clear();
  return { rfq, links, third, fourth };
};

describe('the deadline changed or extended', () => {
  test('the suppliers still asked are told where each was reached, with their own live link and the reason; declined and withdrawn ones are not; nothing twice', async () => {
    const { rfq, links } = await fourSuppliers();
    // Checked first: the right, a real date, not in the past, not the same
    expect((await deadline(rfq.id, { quoteDeadline: inDays(9) }, 'sunil')).status).toBe(403);
    expect((await deadline(rfq.id, { quoteDeadline: '2026-02-30' })).body).toEqual({ status: false, message: 'Invalid deadline: give a date like 2026-11-30' });
    expect((await deadline(rfq.id, { quoteDeadline: inDays(-1) })).body).toEqual({ status: false, message: 'The new deadline must be in the future' });
    expect((await deadline(rfq.id, { quoteDeadline: rfq.quoteDeadline })).body).toEqual({ status: false, message: 'The new deadline is the same as the current one' });

    const res = await deadline(rfq.id, { quoteDeadline: inDays(9), reason: 'The mill is shut for Diwali' });
    expect([res.status, res.body.message, res.body.data.notified, res.body.data.previousDeadline, res.body.data.quoteDeadline]).toEqual([200, 'Deadline updated; 2 suppliers to be informed', ['Gujarat Board House', 'Shree Paper Mart'], inDays(5), inDays(9)]);
    expect(mail.sent).toEqual([]);
    await drain();
    expect(mail.sent.map((m) => m.to).sort()).toEqual([GBH, SHREE]);
    for (const [to, id] of [[SHREE, s.t.mumbai], [GBH, s.t.local]]) {
      const m = mail.to(to)[0];
      const url = `${BASE}${linkOf(links, id)}`;
      expect([m.subject, m.replyTo]).toEqual([`New deadline for ${rfq.number}: ${day(inDays(9))}`, NITA]);
      expect(m.text).toBe(`Dear ${id === s.t.mumbai ? 'Shree Paper Mart' : 'Gujarat Board House'},\n\nThe quotation deadline for ${rfq.number} is now ${day(inDays(9))}.\nNote: The mill is shut for Diwali\n\nQuotation page: ${url}\n\nRegards,\nnita\nAcme Cartons`);
      for (const piece of ['DEADLINE REVISED', 'PREVIOUS DEADLINE', day(inDays(5)), 'REASON FOR CHANGE', 'The mill is shut for Diwali', 'Any quotation you have already submitted remains valid, and you may still revise it.', url]) expect(m.html).toContain(piece);
    }
    // WhatsApp where the RFQ reached it there (the approved rfq_deadline_changed template, its link as the button)
    expect(wa.sent).toEqual([expect.objectContaining({ to: '919825012345', template: 'rfq_deadline_changed', bodyParams: ['Gujarat Board House', rfq.number, day(inDays(9)), 'The mill is shut for Diwali'], buttonParam: linkOf(links, s.t.local).split('/').slice(-2).join('/') })]);
    // The links in the first emails still work, until the new deadline plus the grace days
    expect((await page(linkOf(links, s.t.mumbai))).status).toBe(200);
    const until = linkExpiry(inDays(9), 30, 'Asia/Kolkata').getTime();
    expect((await owner.query(`select expires_at from rfq_supplier_links where rfq_id = $1 and revoked_at is null`, [rfq.id])).rows.map((r) => r.expires_at.getTime())).toEqual([until, until, until]);
    expect((await log(['rfq_deadline_changed'])).map((r) => [r.channel, r.recipient, r.status])).toEqual([['whatsapp', '919825012345', 'sent'], ['email', GBH, 'sent'], ['email', SHREE, 'sent']]);
    // Its change document, with the reason
    expect((await owner.query(`select changes, reason from change_log where doc_id = $1 and changes::text like '%quoteDeadline%'`, [rfq.id])).rows).toEqual([{ changes: [{ field: 'quoteDeadline', from: inDays(5), to: inDays(9) }], reason: 'The mill is shut for Diwali' }]);

    // Planned again (the event run once more): nothing is recorded or sent twice
    await owner.query(`update outbox_events set status = 'pending' where type in ('RFQ.deadline_changed', 'MESSAGE.deliver')`);
    await owner.query(`delete from event_handler_runs where handler in ('outbound.plan', 'outbound.deliver')`);
    await drain();
    expect([mail.sent.length, wa.sent.length]).toEqual([2, 1]);

    // Not telling anyone: only the deadline moves
    const quiet = await deadline(rfq.id, { quoteDeadline: inDays(10), notifySuppliers: false });
    expect([quiet.body.message, quiet.body.data.notified]).toEqual(['Deadline updated.', []]);
    await drain();
    expect([mail.sent.length, wa.sent.length]).toEqual([2, 1]);
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'RFQ.deadline_changed'`)).rows[0].n).toBe(1);

    // In quotation review: refused (the reviewer can send it back); a draft: moved, nobody to tell
    await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect((await deadline(rfq.id, { quoteDeadline: inDays(12) })).body).toEqual({ status: false, message: `${rfq.number} is in quotation review; the reviewer can send it back.` });
    const mr = await s.approvedMr();
    const draft = await s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: mr.lines[0].id }], suppliers: [s.t.mumbai], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    expect((await deadline(draft.id, { quoteDeadline: inDays(6) })).body.data).toMatchObject({ status: 'draft', quoteDeadline: inDays(6), notified: [] });
  });

  test('extended after it passed: a supplier its RFQ email never reached gets the full RFQ with the new deadline; a supplier added with a new deadline gets the RFQ itself, the others the new deadline', async () => {
    await s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, s.t.local, false));
    mail.failNext(1, { to: SHREE, temporary: false, message: '550 No such user' });
    const { rfq, links } = await s.sentRfq();
    await drain();
    mail.clear();
    await owner.query(`update rfqs set quote_deadline = $1 where id = $2`, [inDays(-1), rfq.id]);
    // A supplier added now needs a new deadline, not the passed one again
    const late = await newSupplier('Late Comer Papers', '24AABCL1234C1Z', THIRD);
    expect(await refusal(s.inT((ctx) => rfqs().addSupplier(ctx, rfq.id, late.id, inDays(-1)), 'nita'))).toBe(`The new deadline can't be in the past (${inDays(-1)})`);
    expect((await deadline(rfq.id, { quoteDeadline: inDays(4) })).status).toBe(200);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject]).sort()).toEqual([
      [GBH, `New deadline for ${rfq.number}: ${day(inDays(4))}`],
      [SHREE, `Request for Quotation ${rfq.number} from Acme Cartons`],
    ]);
    // The full RFQ with the new deadline and the same live link; no reason given: none shown
    expect(mail.to(SHREE)[0].text).toContain(`Please submit before ${day(inDays(4))}.`);
    expect(mail.to(SHREE)[0].text).toContain(`Submit your quotation: ${BASE}${linkOf(links, s.t.mumbai)}`);
    expect(mail.to(GBH)[0].html).not.toContain('REASON FOR CHANGE');
    expect(wa.sent).toEqual([]);

    // A supplier added with a new deadline (the deadline had not passed): the RFQ to it, the new deadline to the others
    mail.clear();
    const added = await http().post(`/admin/rfqs/${rfq.id}/suppliers`).set(as('nita')).send({ supplierId: late.id, newDeadline: inDays(7), deadlineReason: 'More time for the new supplier' });
    expect(added.body.data.deadline).toEqual({ previous: inDays(4), quoteDeadline: inDays(7), notified: ['Gujarat Board House', 'Shree Paper Mart'] });
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject]).sort()).toEqual([
      [GBH, `New deadline for ${rfq.number}: ${day(inDays(7))}`],
      [SHREE, `New deadline for ${rfq.number}: ${day(inDays(7))}`],
      [THIRD, `Request for Quotation ${rfq.number} from Acme Cartons`],
    ]);
    expect(mail.to(SHREE)[0].text).toContain('Note: More time for the new supplier');
    // Not telling the others, and a wrong date
    const fourth = await newSupplier('Fourth Mill Papers', '24AABCF1234D1Z', FOURTH);
    expect(await refusal(s.inT((ctx) => rfqs().addSupplier(ctx, rfq.id, fourth.id, '2026-13-01'), 'nita'))).toBe('Not a date for the new deadline: "2026-13-01" (like 2026-11-30)');
    mail.clear();
    await s.inT((ctx) => rfqs().addSupplier(ctx, rfq.id, fourth.id, inDays(8), { notifyExisting: false }), 'nita');
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([FOURTH]);
  });
});

describe('reopened after the quotation review', () => {
  test('sent back: the suppliers still asked are emailed with their live link, until the deadline, never the remark: "Quotation Reopened" to one that quoted, "open again" to one that never did; withdrawn and declined ones not; the answer says who', async () => {
    const { rfq, links } = await fourSuppliers();
    const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    const back = await http().post(`/admin/quotation-reviews/${review.id}/send-back`).set(as('kavya')).send({ remark: 'Ask Shree to beat 9.00 a sheet' });
    expect([back.status, back.body.message]).toEqual([201, 'Sent back to the buyer; 2 suppliers to be told it is open again']);
    // The answer says who is told, and in which words (notifySuppliers defaults to true)
    expect(back.body.data).toMatchObject({
      status: 'sent_back', notifySuppliers: true, notToldReason: null,
      suppliersTold: [{ supplierId: s.t.local, name: 'Gujarat Board House', quoted: true, wording: 'reopened' }, { supplierId: s.t.mumbai, name: 'Shree Paper Mart', quoted: false, wording: 'open_again' }],
    });
    await drain();
    expect(mail.sent.map((m) => m.to).sort()).toEqual([GBH, SHREE]);
    const until = day(rfq.quoteDeadline as string);
    // Gujarat Board House quoted: its quotation is reopened for revision (the current app's words)
    const gbh = mail.to(GBH)[0];
    expect([gbh.subject, gbh.replyTo]).toEqual([`${rfq.number}: your quotation is open for revision until ${until}`, NITA]);
    expect(gbh.text).toContain(`We have reopened your quotation for ${rfq.number}. You can submit a revised quotation (new rates or validity) until ${until}.`);
    expect(gbh.text).toContain(`Revise it here: ${BASE}${linkOf(links, s.t.local)}`);
    for (const piece of ['QUOTATION REOPENED', 'REVISE BY', 'Art Card - 300 GSM - ITC', 'Revise My Quotation']) expect(gbh.html).toContain(piece);
    // Shree Paper Mart never quoted: the RFQ is open again for its quotation (owner decision 2026-10-31)
    const shree = mail.to(SHREE)[0];
    expect([shree.subject, shree.replyTo]).toEqual([`${rfq.number}: the RFQ is open again for your quotation until ${until}`, NITA]);
    expect(shree.text).toContain(`The RFQ ${rfq.number} is open again for your quotation. You can submit your quotation until ${until}.`);
    expect(shree.text).toContain(`Quote here: ${BASE}${linkOf(links, s.t.mumbai)}`);
    expect(shree.text + shree.html).not.toContain('reopened your quotation');
    for (const piece of ['RFQ OPEN AGAIN', 'QUOTE BY', 'Art Card - 300 GSM - ITC', 'Submit My Quotation']) expect(shree.html).toContain(piece);
    for (const m of [gbh, shree]) {
      expect(m.html + m.text).not.toContain('beat 9.00');
      // Signed by the buyer who sent the RFQ, not the reviewer
      expect(m.html).toContain('nita');
      expect(m.html + m.text).not.toContain('kavya');
    }
    // No WhatsApp template for it (as the current app: email only); the link works again
    expect(wa.sent).toEqual([]);
    expect((await page(linkOf(links, s.t.local))).status).toBe(200);
    expect(JSON.stringify((await owner.query(`select payload from outbox_events where type = 'RFQ.reopened'`)).rows)).not.toContain('beat 9.00');
    await drain();
    expect(mail.sent).toHaveLength(2);
  });

  test('sent back after the deadline passed: not sent (recorded why) until the buyer extends the deadline, which tells them; told nobody when asked so', async () => {
    const { rfq, links } = await s.sentRfq();
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 9, gstPercent: 12 }] });
    await drain();
    mail.clear();
    wa.clear();
    const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    await owner.query(`update rfqs set quote_deadline = $1 where id = $2`, [inDays(-2), rfq.id]);
    const backLate = await s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), review.id, 'Get the board quoted again'), 'kavya');
    // Nobody is told, and the answer says why
    expect(backLate).toMatchObject({ notifySuppliers: true, suppliersTold: [], notToldReason: `Not told: the quote deadline ${inDays(-2)} has passed. Change the deadline to let the suppliers quote (they are told of it then)` });
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await log(['rfq_reopened'])).map((r) => [r.recipient, r.status, r.last_error])).toEqual([
      [GBH, 'skipped', `The quote deadline ${inDays(-2)} has passed: change the deadline to let the suppliers revise (they are told of it then)`],
      [SHREE, 'skipped', `The quote deadline ${inDays(-2)} has passed: change the deadline to let the suppliers revise (they are told of it then)`],
    ]);
    expect((await deadline(rfq.id, { quoteDeadline: inDays(3), reason: 'Revised quotes please' })).body.data.notified).toEqual(['Gujarat Board House', 'Shree Paper Mart']);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject]).sort()).toEqual([[GBH, `New deadline for ${rfq.number}: ${day(inDays(3))}`], [SHREE, `New deadline for ${rfq.number}: ${day(inDays(3))}`]]);
    expect(wa.sent.map((m) => m.template)).toEqual(['rfq_deadline_changed']);
    expect((await page(linkOf(links, s.t.mumbai))).status).toBe(200);

    // Sent back once more, telling nobody
    mail.clear();
    const again = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    expect(await refusal(s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), again.id, 'Not yet', { notifySuppliers: 'no' }), 'kavya'))).toBe('notifySuppliers is true or false');
    const quiet = await s.inT(async (ctx) => reviews().sendBack(ctx, await s.who('kavya'), again.id, 'Not yet', { notifySuppliers: false }), 'kavya');
    expect(quiet).toMatchObject({ notifySuppliers: false, suppliersTold: [], notToldReason: 'Not told: notifySuppliers was false' });
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'RFQ.reopened'`)).rows[0].n).toBe(1);
  });
});

describe('on a test server (MAIL_ALLOWED_RECIPIENTS)', () => {
  let guarded: INestApplication;
  let guardedHttp: typeof http;
  beforeAll(async () => {
    ({ app: guarded, http: guardedHttp } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: BASE, MAIL_TRANSPORT: 'memory', MAIL_ALLOWED_RECIPIENTS: 'patelaryan2707@gmail.com', WHATSAPP_TRANSPORT: 'memory' }));
    registerTestJob(guarded);
  });
  afterAll(async () => { await guarded.close(); });

  test('the new deadline and the reopening reach only the allowed addresses; a blocked supplier is recorded as not sent, never tried again', async () => {
    const BLOCKED = 'hetnpatel2004+shree@gmail.com';
    const t = await prepare(guarded, guardedHttp, { shree: BLOCKED, gbh: GBH });
    const sent = guarded.get(MAIL_TRANSPORT) as InMemoryMailTransport;
    const { rfq } = await t.sentRfq();
    await t.quote(rfq.id, { supplierId: t.t.local, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 9, gstPercent: 12 }] });
    await drain(guarded);
    sent.clear();
    expect((await deadline(rfq.id, { quoteDeadline: inDays(8) }, 'nita', guardedHttp, t)).status).toBe(200);
    await drain(guarded);
    await owner.query(`update outbox_events set run_after = now() where status = 'pending'`);
    await drain(guarded);
    expect(sent.sent.map((m) => [m.to, m.subject])).toEqual([[GBH, `New deadline for ${rfq.number}: ${day(inDays(8))}`]]);
    // Shree's RFQ email never went (blocked): it would get the full RFQ, which is blocked too
    expect((await log(['rfq_deadline_changed', 'rfq_invitation'])).filter((r) => r.recipient === BLOCKED).map((r) => [r.purpose, r.status, r.last_error])).toEqual([
      ['rfq_invitation', 'skipped', BLOCKED_MESSAGE], ['rfq_invitation', 'skipped', BLOCKED_MESSAGE],
    ]);

    const review = await t.inT(async (ctx) => reviews(guarded).sendRfqForReview(ctx, rfq.id, await t.who('nita')), 'nita');
    await owner.query(`update rfqs set quote_deadline = $1 where id = $2`, [inDays(8), rfq.id]);
    await t.inT(async (ctx) => reviews(guarded).sendBack(ctx, await t.who('kavya'), review.id, 'Ask again'), 'kavya');
    await drain(guarded);
    expect(sent.sent.map((m) => [m.to, m.subject])).toEqual([[GBH, `New deadline for ${rfq.number}: ${day(inDays(8))}`], [GBH, `${rfq.number}: your quotation is open for revision until ${day(inDays(8))}`]]);
    expect((await log(['rfq_reopened'])).map((r) => [r.recipient, r.status, r.last_error])).toEqual([[BLOCKED, 'skipped', BLOCKED_MESSAGE], [GBH, 'sent', null]]);
    for (const m of sent.sent) for (const a of [m.to, ...m.cc]) expect(mailboxOf(a)).toBe('patelaryan2707@gmail.com');
  });
});
