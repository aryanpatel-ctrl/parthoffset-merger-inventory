/**
 * A ready buying setup for tests: one company in Gujarat with plants Ahmedabad (store, quarantine) and Vapi; paper
 * and ink items; suppliers in Maharashtra (IGST) and Gujarat (CGST + SGST); users with each buying and receiving role
 * at Ahmedabad; and helpers that walk an MR to a sent RFQ with quotes, or on to a sent PO.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import type supertest from 'supertest';
import { AccessService } from '../../src/core/authz/access.service';
import { DocumentTypeRegistry } from '../../src/core/documents/document-types';
import { DocumentService } from '../../src/core/documents/documents.service';
import { defineLifecycle } from '../../src/core/documents/lifecycle';
import { DomainError } from '../../src/core/domain-error';
import { OrgService } from '../../src/core/org/org.service';
import { SettingsService } from '../../src/core/settings/settings.service';
import { gstinCheckChar } from '../../src/core/tax/gstin';
import { Ctx, DbService } from '../../src/db/db.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { PoService } from '../../src/modules/purchasing/po.service';
import { QuotationReviewService } from '../../src/modules/purchasing/quotation-review.service';
import { QuoteInput, RFQ_BY_ITEM_TYPE, RfqService } from '../../src/modules/purchasing/rfq.service';
import { ItemsService } from '../../src/modules/masters/items.service';
import { SuppliersService } from '../../src/modules/masters/suppliers.service';
import { BACKDATE_WITH } from '../../src/data-move/rights';

export const gstin = (first14: string) => first14 + gstinCheckChar(first14);
export const inDays = (d: number) => new Date(Date.now() + d * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));

const ROLES: Record<string, string[]> = {
  ravi: ['materialRequisition_create', 'materialRequisition_update', 'materialRequisition_read', 'stock_post', 'stock_read'],
  meena: ['materialRequisition_approve', 'materialRequisition_read'],
  nita: ['rfq_create', 'rfq_send', 'rfq_quote', 'rfq_read', 'purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send', 'quotationReview_read'],
  kavya: ['quotationReview_approve', 'quotationReview_read', 'purchaseOrder_read'],
  // Receiving: the store keeper (who also holds the QC right, but not for his own receipts), the QC inspector, the
  // purchase manager who reviews rejected goods and records the supplier's decision
  sunil: ['grn_create', 'grn_read', 'grn_qc', 'grn_post', 'purchaseOrder_read', 'stock_read', 'purchaseReturn_read'],
  qadir: ['grn_qc', 'grn_post', 'grn_read', 'purchaseReturn_read', 'stock_read'],
  // S5b: an inspector who may not post to stock (the QC waits as QC passed / failed), and the store manager who posts
  isha: ['grn_qc', 'grn_read', 'purchaseReturn_read', 'stock_read'],
  pawan: ['grn_post', 'grn_read', 'stock_read', 'purchaseReturn_read', 'purchaseOrder_read'],
  // …and decides a lot on Quality Hold (release / reject)
  mohan: ['qualityHold_decide', 'purchaseReturn_resolve', 'purchaseReturn_update', 'purchaseReturn_read', 'debitNote_settle', 'debitNote_read', 'debitNote_update', 'grn_read', 'purchaseOrder_update', 'purchaseOrder_read'],
};

export const registerTestJob = (app: INestApplication) => {
  const types = app.get(DocumentTypeRegistry);
  if (!types.has('TJOB')) types.register({ type: 'TJOB', label: 'Job', numberPattern: 'JC-{#}', readRights: ['jobcardgenerate_read'], lifecycle: defineLifecycle({
    initial: 'open', closed: ['done', 'completed', 'cancelled'],
    // A job no longer running as a Job Card's are (completed: it keeps only its own goods; cancelled: its buying is named on the PO)
    actions: { finish: { from: ['open'], to: 'done' }, complete: { from: ['open'], to: 'completed' }, cancel: { from: ['open'], to: 'cancelled' } },
  }) });
};

export const buyingSetup = async (app: INestApplication, owner: Pool, http: () => supertest.Agent) => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const db = app.get(DbService);
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'ACME', name: 'Acme Cartons', legalName: 'Acme Cartons Pvt Ltd', gstin: gstin('24AAACA1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const store = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'STORE', name: 'Main store' });
    const qc = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'QC', name: 'QC area', kind: 'quarantine' });
    const items = app.get(ItemsService);
    const sup = app.get(SuppliersService);
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, store: store.id, qc: qc.id,
      paper: (await items.create(ctx, { itemType: 'paper', hsnCode: '4810', gstRate: 12, attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } })).id,
      // Store Inventory here: these tests buy it from its job's MR, as paper. A floor item goes through the Buying List
      ink: (await items.create(ctx, { itemType: 'ink', name: 'Process Cyan', hsnCode: '3215', gstRate: 18, stockSection: 'store' })).id,
      mumbai: (await sup.create(ctx, { name: 'Shree Paper Mart', gstin: '27AAPFU0939F1ZV', city: 'Mumbai', itemTypes: ['paper'] })).id,
      local: (await sup.create(ctx, { name: 'Gujarat Board House', gstin: gstin('24AABCG1234B1Z'), city: 'Ahmedabad', itemTypes: ['paper', 'ink'] })).id,
    };
  });
  // Acme's RFQs may mix item types (the setting's other value; Parth Offset's go by item type, owner 2026-10-20): the
  // buying tests ask paper and ink on one RFQ
  await db.inContext({ tenantId }, (ctx) => app.get(SettingsService).set(ctx, RFQ_BY_ITEM_TYPE, false));
  const hash = await bcrypt.hash('pw', 4);
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, perms] of Object.entries(ROLES)) {
    // Whoever posts stock on a date it is given may back-date it (migration 0229's grant: stock_backdate, BACKDATE_WITH)
    const withBackdate = perms.some((p) => BACKDATE_WITH.includes(p)) ? [...perms, 'stock_backdate'] : perms;
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, `${name} role`, withBackdate])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: made.ahd }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  const t = { tenantId, ...made, users };

  const inT = <T>(work: (ctx: Ctx) => Promise<T>, name: string | null = null) => db.inContext({ tenantId, userId: name ? users[name].id : null }, work);
  const who = (name: string) => app.get(AuthService).principal(users[name].token);
  const mrs = app.get(MrService);
  const rfqs = app.get(RfqService);

  /** An approved MR sent for RFQ: 3000 sheets of paper + 5 kg of ink, nothing in stock */
  const approvedMr = async () => {
    const jobId = await inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: made.companyId, plantId: made.ahd }); return id; });
    const mr = await inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: made.ahd, jobDocId: jobId, lines: [{ itemId: made.paper, quantity: 3000 }, { itemId: made.ink, quantity: 5 }] }), 'ravi');
    await inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
    await inT(async (ctx) => mrs.review(ctx, await who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
    await inT(async (ctx) => mrs.sendForRfq(ctx, await who('meena'), mr.id), 'meena');
    return mr;
  };
  /**
   * That MR's two lines on an RFQ sent to both suppliers (net 30, deadline in 5 days); paper asked in Sheets, or
   * `paperIn`; with the quote links sent (one per supplier)
   */
  const sentRfq = async ({ paperIn }: { paperIn?: string } = {}) => {
    const mr = await approvedMr();
    const lines = mr.lines.map((l, i) => ({ mrLineId: l.id, ...(i === 0 && paperIn ? { uom: paperIn } : {}) }));
    const made2 = await inT(async (ctx) => rfqs.create(ctx, { plantId: made.ahd, lines, suppliers: [made.mumbai, made.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await who('nita')), 'nita');
    const { links } = await inT(async (ctx) => rfqs.send(ctx, made2.id, await who('nita')), 'nita');
    return { mr, rfq: await inT((ctx) => rfqs.get(ctx, made2.id)), links };
  };
  const quote = (rfqId: string, input: QuoteInput) => inT(async (ctx) => rfqs.recordQuote(ctx, rfqId, input, await who('nita')), 'nita');

  /**
   * That MR bought on one sent PO (delivery in 7 days, by road). 'local' (default): Gujarat Board House, paper 3000
   * Sheets at 9.20 and ink 5 Kg at 800, 5% discount, freight 500, CGST + SGST. 'mumbai': Shree Paper Mart, the
   * paper only, 6 Ream at 4500, IGST (the ink stays with the MR). send: false leaves it a complete draft
   */
  const sentPo = async (supplier: 'local' | 'mumbai' = 'local', { send = true } = {}) => {
    // Each supplier quotes in the unit the RFQ asks in: Shree Paper Mart sells by the Ream
    const { mr, rfq } = await sentRfq({ paperIn: supplier === 'mumbai' ? 'Ream' : undefined });
    const [paper, ink] = rfq.lines;
    if (supplier === 'local') await quote(rfq.id, { supplierId: made.local, validUntil: inDays(10), discountPercent: 5, freightCharges: 500, lines: [{ rfqLineId: paper.id, rate: 9.2, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
    else await quote(rfq.id, { supplierId: made.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, quantity: 6, uom: 'Ream', rate: 4500, gstPercent: 12 }] });
    const reviews = app.get(QuotationReviewService);
    const review = await inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await who('nita')), 'nita');
    const supplierId = supplier === 'local' ? made.local : made.mumbai;
    await inT(async (ctx) => reviews.award(ctx, await who('kavya'), review.id, paper.id, [{ supplierId }]), 'kavya');
    if (supplier === 'local') await inT(async (ctx) => reviews.award(ctx, await who('kavya'), review.id, ink.id, [{ supplierId }]), 'kavya');
    const { poIds } = await inT(async (ctx) => reviews.sendForPo(ctx, await who('kavya'), review.id), 'kavya');
    const pos = app.get(PoService);
    const draft = await inT((ctx) => pos.update(ctx, poIds[0], { deliveryDate: inDays(7), modeOfTransport: 'road' }), 'nita');
    const po = send ? await inT(async (ctx) => pos.send(ctx, poIds[0], 'manual', await who('nita')), 'nita') : draft;
    return { mr, po };
  };
  return { t, inT, who, approvedMr, sentRfq, quote, sentPo };
};
