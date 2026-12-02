/**
 * RFQs on the database: made from MR lines sent for RFQ (never more than still needed, counted back on the MR),
 * edited as a draft, sent with terms and a deadline, suppliers added / withdrawn / added back, quotes by the Ream and
 * by the Sheet compared per sheet, IGST for another state and CGST + SGST for ours, revisions kept, quotes removed with
 * a reason, sent for quotation review, cancelled (the MR's need comes back).
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { MrService } from '../src/modules/stock/mr.service';
import { QuoteInput, RFQ_BY_ITEM_TYPE, RfqInput, RfqService } from '../src/modules/purchasing/rfq.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let mrs: MrService;
let rfqs: RfqService;
let t: { tenantId: string; companyId: string; ahd: string; vapi: string; paper: string; ink: string; mumbai: string; local: string; third: string; users: Record<string, { id: string; token: string }> };

const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name: string | null = null) => db.inContext({ tenantId: t.tenantId, userId: name ? t.users[name].id : null }, work);
const who = (name: string) => app.get(AuthService).principal(t.users[name].token);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inDays = (d: number) => new Date(Date.now() + d * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  mrs = app.get(MrService);
  rfqs = app.get(RfqService);
  app.get(DocumentTypeRegistry).register({ type: 'TJOB', label: 'Job', numberPattern: 'JC-{#}', readRights: ['jobcardgenerate_read'], lifecycle: defineLifecycle({ initial: 'open', closed: ['done'], actions: { finish: { from: ['open'], to: 'done' } } }) });
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'ACME', name: 'Acme', gstin: gstin('24AAACA1234A1Z') }); // Gujarat
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'STORE', name: 'Main store' });
    const items = app.get(ItemsService);
    const sup = app.get(SuppliersService);
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id,
      paper: (await items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } })).id,
      ink: (await items.create(ctx, { itemType: 'ink', name: 'Process Cyan', stockSection: 'store' })).id,
      mumbai: (await sup.create(ctx, { name: 'Shree Paper Mart', gstin: '27AAPFU0939F1ZV', itemTypes: ['paper'] })).id, // Maharashtra
      local: (await sup.create(ctx, { name: 'Gujarat Board House', gstin: gstin('24AABCG1234B1Z'), itemTypes: ['paper'] })).id,
      third: (await sup.create(ctx, { name: 'Late Comer Papers', gstin: gstin('24AABCL1234C1Z') })).id,
    };
  });
  // Acme's RFQs may mix item types (the setting's other value; buying-in-kg.test.ts has Parth Offset's rule)
  await db.inContext({ tenantId }, (ctx) => app.get(SettingsService).set(ctx, RFQ_BY_ITEM_TYPE, false));
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const roles = {
    store: await role('Store', ['materialRequisition_create', 'materialRequisition_update', 'materialRequisition_read']),
    approver: await role('MR approver', ['materialRequisition_approve', 'materialRequisition_read']),
    buyer: await role('Buyer', ['rfq_create', 'rfq_send', 'rfq_quote', 'rfq_read']),
  };
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId] of [['ravi', roles.store], ['meena', roles.approver], ['nita', roles.buyer]] as const) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: made.ahd }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

/** An approved MR sent for RFQ: 3000 sheets of paper + 5 kg of ink, nothing in stock */
const approvedMr = async (plantId = t.ahd, send = true) => {
  const jobId = await inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: t.companyId, plantId }); return id; });
  const mr = await inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId, jobDocId: jobId, lines: [{ itemId: t.paper, quantity: 3000 }, { itemId: t.ink, quantity: 5 }] }), 'ravi');
  await inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
  await inT(async (ctx) => mrs.review(ctx, await who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
  if (send) await inT(async (ctx) => mrs.sendForRfq(ctx, await who('meena'), mr.id), 'meena');
  return mr;
};
const makeRfq = (input: Partial<RfqInput>) => inT(async (ctx) => rfqs.create(ctx, { plantId: t.ahd, ...input }, await who('nita')), 'nita');
const sentRfq = async (uom?: string) => {
  const mr = await approvedMr();
  const rfq = await makeRfq({ lines: [{ mrLineId: mr.lines[0].id, uom }], suppliers: [t.mumbai, t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) });
  await inT(async (ctx) => rfqs.send(ctx, rfq.id, await who('nita')), 'nita');
  return { mr, rfq: await inT((ctx) => rfqs.get(ctx, rfq.id)) };
};
const quote = (rfqId: string, input: QuoteInput) => inT(async (ctx) => rfqs.recordQuote(ctx, rfqId, input, await who('nita')), 'nita');
const toRfqOf = async (mrId: string) => (await inT((ctx) => mrs.figures(ctx, mrId))).map((f) => [f.figures.inRfq, f.figures.toRfq]);

describe('making an RFQ', () => {
  test('from MR lines sent for RFQ, the need still open by default; counted back on the MR; never asked twice', async () => {
    const mr = await approvedMr();
    const rfq = await makeRfq({ lines: [{ mrLineId: mr.lines[0].id }, { mrLineId: mr.lines[1].id, quantity: 2 }] });
    expect(rfq).toMatchObject({ number: expect.stringMatching(/^RFQ-\d{4}-0001$/), status: 'draft' });
    expect(rfq.lines.map((l) => [l.itemName, l.quantity])).toEqual([['Art Card - 300 GSM - ITC', 3000], ['Process Cyan', 2]]);
    expect(await toRfqOf(mr.id)).toEqual([[3000, 0], [2, 3]]);
    expect(await refusal(makeRfq({ lines: [{ mrLineId: mr.lines[0].id }] }))).toBe(`Line 1: nothing left to ask for ${mr.number} line 1`);
    expect(await refusal(makeRfq({ lines: [{ mrLineId: mr.lines[1].id, quantity: 4 }] }))).toBe(`Line 1: ${mr.number} line 2 still needs only 3 (asked 4)`);
    // The MR's flow shows the RFQ
    const flow = await inT((ctx) => app.get(DocumentService).flow(ctx, mr.id));
    expect(flow.filter((f) => f.docType === 'RFQ').map((f) => [f.number, f.relation])).toEqual([[rfq.number, 'quoted_in']]);
  });

  test('only lines the approver sent; only this plant\'s; the draft edited within the need (its own lines don\'t count against it)', async () => {
    const notSent = await approvedMr(t.ahd, false);
    expect(await refusal(makeRfq({ lines: [{ mrLineId: notSent.lines[0].id }] }))).toBe(`Line 1: ${notSent.number} line 1 has not been sent for RFQ by the approver`);
    const mr = await approvedMr();
    expect(await refusal(inT(async (ctx) => rfqs.create(ctx, { plantId: t.vapi, lines: [{ mrLineId: mr.lines[0].id }] }), null))).toBe(`Line 1: ${mr.number} line 1 is for another plant`);
    const rfq = await makeRfq({ lines: [{ mrLineId: mr.lines[0].id }] });
    await inT((ctx) => rfqs.update(ctx, rfq.id, { lines: [{ mrLineId: mr.lines[0].id, quantity: 2000 }], suppliers: [t.mumbai] }), 'nita');
    expect(await toRfqOf(mr.id)).toEqual([[2000, 1000], [0, 5]]);
    expect(await refusal(inT((ctx) => rfqs.update(ctx, rfq.id, { lines: [{ mrLineId: mr.lines[0].id, quantity: 3001 }] })))).toBe(`Line 1: ${mr.number} line 1 still needs only 3000 (asked 3001)`);
  });

  test('sending needs a supplier, terms from the list and a deadline that has not passed', async () => {
    const mr = await approvedMr();
    const rfq = await makeRfq({ lines: [{ mrLineId: mr.lines[0].id }] });
    const send = async () => inT(async (ctx) => rfqs.send(ctx, rfq.id, await who('nita')), 'nita');
    expect(await refusal(send())).toBe(`${rfq.number} needs a supplier, payment terms, a quote deadline before it is sent`);
    expect(await refusal(inT((ctx) => rfqs.update(ctx, rfq.id, { paymentTerms: 'net_33' })))).toMatch(/^Choose a Payment Terms Template from the list/);
    expect(await refusal(inT((ctx) => rfqs.update(ctx, rfq.id, { quoteDeadline: '2020-01-01' })))).toBe("The quote deadline can't be in the past (2020-01-01)");
    await inT((ctx) => rfqs.update(ctx, rfq.id, { suppliers: [t.mumbai], paymentTerms: 'net_30', quoteDeadline: inDays(3) }));
    expect((await send()).status).toBe('sent');
  });
});

describe('quotes', () => {
  test('asked by the Ream: every supplier quotes by the Ream (IGST from another state, CGST + SGST from ours); terms are ours; compared per sheet', async () => {
    expect(await refusal(sentRfq('Box'))).toMatch(/^Line 1: .*Box/);
    const { rfq } = await sentRfq('Ream');
    expect(rfq.lines[0]).toMatchObject({ quantity: 3000, uom: 'Sheets', askedQuantity: 6, askedUom: 'Ream' });
    const line = rfq.lines[0].id;
    expect(await refusal(quote(rfq.id, { supplierId: t.local, validUntil: inDays(10), lines: [{ rfqLineId: line, quantity: 3000, uom: 'Sheets', rate: 9.2, gstPercent: 12 }] })))
      .toBe(`Quote line 1: ${rfq.number} asks in Ream: quote in Ream too (given Sheets)`);
    const a = await quote(rfq.id, { supplierId: t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: line, rate: 4500, gstPercent: 12, deliveryDays: 7 }] });
    const shree = a.quotes.find((q) => q.supplierId === t.mumbai);
    expect(shree).toMatchObject({ revision: 1, status: 'current', paymentTerms: 'net_30', isInterState: true, taxableAmount: 27000, igstAmount: 3240, cgstAmount: 0, totalAmount: 30240, lines: [{ quantity: 6, uom: 'Ream' }] });
    const b = await quote(rfq.id, { supplierId: t.local, validUntil: inDays(10), lines: [{ rfqLineId: line, quantity: 6, rate: 4600, gstPercent: 12 }], freightCharges: 500 });
    expect(b.quotes.find((q) => q.supplierId === t.local)).toMatchObject({ isInterState: false, taxableAmount: 27600, cgstAmount: 1656, sgstAmount: 1656, igstAmount: 0, totalAmount: 31412 });
    // Per sheet: 4500 a Ream = 9.00 against 9.20
    const cmp = await inT((ctx) => rfqs.comparison(ctx, rfq.id));
    expect(cmp.lines[0].offers.map((o) => [o.supplierName, o.taxablePerStockUnit, o.lowest])).toEqual([['Shree Paper Mart', 9, true], ['Gujarat Board House', 9.2, false]]);
  });

  test('a supplier that may not charge GST (unregistered, composition, overseas) quotes at 0% on every line, whatever is typed', async () => {
    const { rfq } = await sentRfq();
    await owner.query(`update suppliers set gst_registration_type = 'unregistered', gstin = null where id = $1`, [t.local]);
    const q = (await quote(rfq.id, { supplierId: t.local, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 9.2, gstPercent: 12 }] })).quotes.find((x) => x.supplierId === t.local);
    expect(q).toMatchObject({ taxableAmount: 27600, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, totalAmount: 27600, lines: [{ gstPercent: 0 }] });
  });

  test('checks: never more than the line asks, GST % required, only asked suppliers; a revision supersedes and keeps the earlier one', async () => {
    const { rfq } = await sentRfq();
    const line = rfq.lines[0].id;
    expect(await refusal(quote(rfq.id, { supplierId: t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: line, quantity: 3500, rate: 9, gstPercent: 12 }] })))
      .toBe('Quote line 1: 3500 Sheets is more than the 3000 Sheets asked');
    expect(await refusal(quote(rfq.id, { supplierId: t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: line, rate: 9, gstPercent: undefined as unknown as number }] })))
      .toBe('Quote line 1: the GST % is required (0 to 100)');
    expect(await refusal(quote(rfq.id, { supplierId: t.third, validUntil: inDays(10), lines: [{ rfqLineId: line, rate: 9, gstPercent: 12 }] }))).toBe('That supplier is not asked on this RFQ');
    // Less than asked is fine
    await quote(rfq.id, { supplierId: t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: line, quantity: 2500, rate: 9.5, gstPercent: 12 }] });
    const revised = await quote(rfq.id, { supplierId: t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: line, quantity: 3000, rate: 9.1, gstPercent: 12 }] });
    expect(revised.quotes.filter((q) => q.supplierId === t.mumbai).map((q) => [q.revision, q.status, q.taxableAmount])).toEqual([[1, 'superseded', 23750], [2, 'current', 27300]]);
  });

  test('a quote removed with a reason (the supplier waits again); a decline only without a quote; withdrawn suppliers leave the comparison', async () => {
    const { rfq } = await sentRfq();
    const line = rfq.lines[0].id;
    await quote(rfq.id, { supplierId: t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: line, rate: 9, gstPercent: 12 }] });
    expect(await refusal(inT((ctx) => rfqs.declineQuote(ctx, rfq.id, t.mumbai, 'busy')))).toBe('Shree Paper Mart has a quote: remove it first (with the reason)');
    expect(await refusal(inT((ctx) => rfqs.removeQuote(ctx, rfq.id, t.mumbai, '')))).toBe('A reason is required to remove a quote');
    const removed = await inT((ctx) => rfqs.removeQuote(ctx, rfq.id, t.mumbai, 'wrong GSM quoted'));
    expect(removed.suppliers.find((s) => s.supplierId === t.mumbai)?.response).toBe('pending');
    expect(removed.quotes.find((q) => q.supplierId === t.mumbai)).toMatchObject({ status: 'removed', removedReason: 'wrong GSM quoted' });
    await inT((ctx) => rfqs.declineQuote(ctx, rfq.id, t.mumbai, 'no stock of this quality'));

    await quote(rfq.id, { supplierId: t.local, validUntil: inDays(10), lines: [{ rfqLineId: line, rate: 9.2, gstPercent: 12 }] });
    await inT((ctx) => rfqs.withdrawSupplier(ctx, rfq.id, t.local, 'blacklisted for late deliveries'));
    expect((await inT((ctx) => rfqs.comparison(ctx, rfq.id))).lines[0].offers).toEqual([]);
    await inT((ctx) => rfqs.addSupplier(ctx, rfq.id, t.local));
    expect((await inT((ctx) => rfqs.comparison(ctx, rfq.id))).lines[0].offers.map((o) => o.supplierName)).toEqual(['Gujarat Board House']);
  });

  test('a vendor only of plates, dies and blocks (role tooling alone) is not asked on an RFQ', async () => {
    const { rfq } = await sentRfq();
    await owner.query(`update suppliers set roles = '{tooling}' where id = $1`, [t.third]);
    expect(await refusal(inT((ctx) => rfqs.addSupplier(ctx, rfq.id, t.third)))).toBe('Late Comer Papers is a vendor of plates, dies and blocks only (no material role): not asked on an RFQ');
    await owner.query(`update suppliers set roles = '{material,tooling}' where id = $1`, [t.third]);
    expect((await inT((ctx) => rfqs.addSupplier(ctx, rfq.id, t.third))).suppliers.map((x) => x.name)).toContain('Late Comer Papers');
  });

  test('a supplier added after the deadline passed needs a new deadline', async () => {
    const { rfq } = await sentRfq();
    await owner.query('update rfqs set quote_deadline = $1 where id = $2', [inDays(-1), rfq.id]);
    expect(await refusal(inT((ctx) => rfqs.addSupplier(ctx, rfq.id, t.third)))).toBe(`The quote deadline ${inDays(-1)} has passed: give the new supplier a new deadline`);
    const added = await inT((ctx) => rfqs.addSupplier(ctx, rfq.id, t.third, inDays(4)));
    expect([added.quoteDeadline, added.suppliers.map((s) => s.name)]).toEqual([inDays(4), ['Gujarat Board House', 'Late Comer Papers', 'Shree Paper Mart']]);
  });
});

describe('review and cancel', () => {
  test('sent for quotation review only with a quote; it then takes no more quotes; a cancelled RFQ gives the need back to the MR', async () => {
    const { mr, rfq } = await sentRfq();
    const toReview = async () => inT(async (ctx) => rfqs.sendForReview(ctx, rfq.id, await who('nita')), 'nita');
    expect(await refusal(toReview())).toBe(`${rfq.number} has no quote to review yet`);
    await quote(rfq.id, { supplierId: t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 9, gstPercent: 12 }] });
    expect((await toReview()).status).toBe('sent_for_review');
    expect(await refusal(quote(rfq.id, { supplierId: t.local, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 8, gstPercent: 12 }] })))
      .toBe(`${rfq.number} is sent for review: quotes are recorded only while it waits for quotes`);

    const other = await sentRfq();
    expect(await toRfqOf(other.mr.id)).toEqual([[3000, 0], [0, 5]]);
    // Its MR can't be cancelled while the RFQ is open
    expect(await refusal(inT((ctx) => mrs.cancel(ctx, other.mr.id, 'client postponed the job')))).toBe(`Can't cancel ${other.mr.number}: ${other.rfq.number} (sent) is still open. Deal with it first.`);
    await inT((ctx) => rfqs.cancel(ctx, other.rfq.id, 'client postponed the job'));
    expect(await toRfqOf(other.mr.id)).toEqual([[0, 3000], [0, 5]]);
    expect(await toRfqOf(mr.id)).toEqual([[3000, 0], [0, 5]]);
  });

  test('API and rights by plant: the buyer works on Ahmedabad RFQs', async () => {
    const { rfq } = await sentRfq();
    const res = await http().post(`/admin/rfqs/${rfq.id}/quotes`).set('Authorization', `Bearer ${t.users.nita.token}`)
      .send({ supplierId: t.local, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 9.2, gstPercent: 12 }] });
    expect(res.body).toMatchObject({ status: true, message: 'Quote recorded' });
    const store = await http().get(`/admin/rfqs/${rfq.id}`).set('Authorization', `Bearer ${t.users.ravi.token}`);
    expect([store.status, store.body.message]).toEqual([403, 'You do not have the right to do this (rfq_read)']);
  });
});
