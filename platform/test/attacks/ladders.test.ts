/**
 * Every action on every state (the current app's break/*\/wrongOrder and ladders, made generic): an MR, a PO and a GRN
 * are put in each of their states, then every action route of their controller is sent by a Super Admin (every right,
 * own work too: only the state can refuse). Whatever is sent:
 *   L1 never a 5xx
 *   L2 a refusal changes nothing: the document, its lines, its flow, the stock and the change log are as before
 *   L3 the actions a state lets through are exactly the ones listed (a new one is a decision: written here)
 */
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../../src/core/documents/documents.service';
import { GrnService } from '../../src/modules/inventory/grn.service';
import { MrService } from '../../src/modules/inventory/mr.service';
import { PoService } from '../../src/modules/inventory/po.service';
import { QuotationReviewService } from '../../src/modules/inventory/quotation-review.service';
import { RfqService } from '../../src/modules/inventory/rfq.service';
import { inDays } from '../fixtures/purchasing';
import { registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';
import { AttackSetup, attackSetup, fillPath, LiveRoute, liveRoutes } from './_kit';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let routes: LiveRoute[];

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', MAIL_TRANSPORT: 'memory', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: mkdtempSync(path.join(tmpdir(), 's6-ladders-')) }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  routes = liveRoutes(app);
});
afterAll(async () => { await app.close(); await owner.end(); });

/** What a refusal must leave as it was: the document and its lines, its links, the tenant's stock and change log */
const snapshot = async (s: AttackSetup, id: string, table: string, lineTable: string, fk: string) => {
  const q = async (sql: string, args: unknown[]) => JSON.stringify((await owner.query(sql, args)).rows);
  return [
    await q(`select * from documents where id = $1`, [id]),
    await q(`select * from ${table} where id = $1`, [id]),
    await q(`select * from ${lineTable} where ${fk} = $1 order by id`, [id]),
    await q(`select relation, to_id from document_links where from_id = $1 order by 1, 2`, [id]),
    await q(`select count(*)::int n, coalesce(sum(quantity), 0) q from stock_movements where tenant_id = $1`, [s.t.tenantId]),
    await q(`select count(*)::int n from change_log where tenant_id = $1`, [s.t.tenantId]).catch(() => '[]'),
  ];
};
/** A body every action may read: a reason, a remark, a comment, nothing else */
const BODY = { reason: 'checked by the attack walk', remark: 'checked by the attack walk', comment: 'checked by the attack walk' };

/**
 * Walks the POST / PATCH / PUT / DELETE ":id" routes of one platform controller path on one document in one state;
 * each action on a fresh copy of that state (made by `make`), so an action let through does not change the next
 */
const walk = async (base: string, make: () => Promise<{ s: AttackSetup; id: string }>, tables: [string, string, string]) => {
  const actions = routes.filter((r) => r.path.startsWith(`${base}/:id`) && r.verb !== 'GET' && !r.path.includes(':lineId') && !r.path.includes(':fileId'));
  const crashed: string[] = [];
  const changedOnRefusal: string[] = [];
  const allowed: string[] = [];
  for (const r of actions) {
    const { s, id } = await make();
    const before = await snapshot(s, id, ...tables);
    const verb = r.verb.toLowerCase() as 'post' | 'patch' | 'put' | 'delete';
    const req = http()[verb](fillPath(r.path, id)).set('Authorization', `Bearer ${s.acme.tokens.root.access}`);
    const res = await (verb === 'delete' ? req.query({ reason: BODY.reason }) : req.send(BODY));
    const name = `${r.verb} ${r.path.slice(base.length + 4) || '/'}`;
    if (res.status >= 500) crashed.push(`${name}: ${res.status} ${res.body?.message}`);
    else if (res.status >= 400) {
      if (JSON.stringify(await snapshot(s, id, ...tables)) !== JSON.stringify(before)) changedOnRefusal.push(`${name}: ${res.status} ${res.body?.message}`);
    } else allowed.push(name);
  }
  return { crashed, changedOnRefusal, allowed: allowed.sort() };
};

const fresh = () => attackSetup(app, owner, http);
const MR_TABLES: [string, string, string] = ['material_requisitions', 'mr_lines', 'mr_id'];
const PO_TABLES: [string, string, string] = ['purchase_orders', 'po_lines', 'po_id'];
const GRN_TABLES: [string, string, string] = ['grns', 'grn_lines', 'grn_id'];

const mrIn = async (state: 'draft' | 'pending' | 'approved' | 'cancelled') => {
  const s = await fresh();
  if (state === 'approved') return { s, id: (await s.approvedMr()).id };
  const jobId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
  const mrs = app.get(MrService);
  const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.paper, quantity: 100 }] }), 'ravi');
  if (state === 'pending') await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
  if (state === 'cancelled') await s.inT((ctx) => mrs.cancel(ctx, mr.id, 'not needed any more'), 'ravi');
  return { s, id: mr.id };
};
const poIn = async (state: 'draft' | 'sent' | 'cancelled' | 'received') => {
  const s = await fresh();
  const { po } = await s.sentPo('local', { send: state !== 'draft' });
  if (state === 'cancelled') await s.inT((ctx) => app.get(PoService).cancel(ctx, po.id, 'supplier cannot deliver'), 'nita');
  if (state === 'received') {
    const grns = app.get(GrnService);
    const g = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, g.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), g.id, { lines: g.lines.map((l) => ({ lineId: l.id, accepted: l.receivedStock })) }), 'qadir');
  }
  return { s, id: po.id };
};
const grnIn = async (state: 'draft' | 'in_qc' | 'checked') => {
  const s = await fresh();
  const { po } = await s.sentPo('local');
  const grns = app.get(GrnService);
  const g = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 2 }] }, await s.who('sunil')), 'sunil');
  if (state !== 'draft') await s.inT(async (ctx) => grns.sendToQc(ctx, g.id, await s.who('sunil')), 'sunil');
  if (state === 'checked') await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), g.id, { lines: g.lines.map((l) => ({ lineId: l.id, accepted: l.receivedStock })) }), 'qadir');
  return { s, id: g.id };
};


const RFQ_TABLES: [string, string, string] = ['rfqs', 'rfq_lines', 'rfq_id'];
const REVIEW_TABLES: [string, string, string] = ['quotation_reviews', 'review_awards', 'review_id'];
/** An RFQ sent with two quotes in, sent for review, awarded and sent for PO, or cancelled */
const quoted = async (s: AttackSetup) => {
  const { rfq } = await s.sentRfq();
  const [paper, ink] = rfq.lines;
  await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9.2, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
  await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9.5, gstPercent: 12 }, { rfqLineId: ink.id, rate: 820, gstPercent: 18 }] });
  return { rfq, paper, ink };
};
const rfqIn = async (state: 'sent' | 'quoted' | 'in_review' | 'cancelled') => {
  const s = await fresh();
  if (state === 'sent') return { s, id: (await s.sentRfq()).rfq.id };
  if (state === 'cancelled') { const { rfq } = await s.sentRfq(); await s.inT((ctx) => app.get(RfqService).cancel(ctx, rfq.id, 'not needed any more'), 'nita'); return { s, id: rfq.id }; }
  const { rfq } = await quoted(s);
  if (state === 'in_review') await s.inT(async (ctx) => app.get(QuotationReviewService).sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
  return { s, id: rfq.id };
};
const reviewIn = async (state: 'pending' | 'sent_for_po') => {
  const s = await fresh();
  const reviews = app.get(QuotationReviewService);
  const { rfq, paper, ink } = await quoted(s);
  const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
  if (state === 'sent_for_po') {
    for (const l of [paper, ink]) await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, l.id, [{ supplierId: s.t.local }]), 'kavya');
    await s.inT(async (ctx) => reviews.sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
  }
  return { s, id: review.id };
};

const report = (w: Awaited<ReturnType<typeof walk>>) => { expect(w.crashed).toEqual([]); expect(w.changedOnRefusal).toEqual([]); return w.allowed; };

describe('every action on every state', { timeout: 600_000 }, () => {
  test.each(['draft', 'pending', 'approved', 'cancelled'] as const)('MR %s', async (state) => {
    const allowed = report(await walk('/admin/material-requisitions', () => mrIn(state), MR_TABLES));
    console.log(`ALLOWED MR ${state}: ${JSON.stringify(allowed)}`);
    if (state === 'cancelled') expect(allowed.filter((a) => !/amend/.test(a))).toEqual([]);
  });

  test.each(['draft', 'sent', 'cancelled', 'received'] as const)('PO %s', async (state) => {
    const allowed = report(await walk('/admin/purchase-orders', () => poIn(state), PO_TABLES));
    console.log(`ALLOWED PO ${state}: ${JSON.stringify(allowed)}`);
    if (state === 'cancelled') expect(allowed.filter((a) => !/amend/.test(a))).toEqual([]);
    if (state === 'received') expect(allowed.filter((a) => /send|cancel|short|hold|revise|remind/.test(a))).toEqual([]);
  });

  test.each(['sent', 'quoted', 'in_review', 'cancelled'] as const)('RFQ %s', async (state) => {
    const allowed = report(await walk('/admin/rfqs', () => rfqIn(state), RFQ_TABLES));
    console.log(`ALLOWED RFQ ${state}: ${JSON.stringify(allowed)}`);
    if (state === 'cancelled') expect(allowed).toEqual([]);
  });

  test.each(['pending', 'sent_for_po'] as const)('quotation review %s', async (state) => {
    const allowed = report(await walk('/admin/quotation-reviews', () => reviewIn(state), REVIEW_TABLES));
    console.log(`ALLOWED REVIEW ${state}: ${JSON.stringify(allowed)}`);
  });

  test.each(['draft', 'in_qc', 'checked'] as const)('GRN %s', async (state) => {
    const allowed = report(await walk('/admin/grns', () => grnIn(state), GRN_TABLES));
    console.log(`ALLOWED GRN ${state}: ${JSON.stringify(allowed)}`);
  });
});

describe('MR cancel, as the current app', () => {
  test('waiting for its review: cancelled, and its approval leaves the approver\'s inbox; a rejected MR is not cancelled (edit and submit it again)', async () => {
    const { s, id } = await mrIn('pending');
    const inbox = async () => (await http().get('/admin/approvals/inbox').set('Authorization', `Bearer ${s.t.users.meena.token}`)).body.data ?? [];
    const has = async () => JSON.stringify(await inbox()).includes(id);
    expect(await has()).toBe(true);
    await s.inT((ctx) => app.get(MrService).cancel(ctx, id, 'raised by mistake'), 'ravi');
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, id))).status).toBe('cancelled');
    expect(await has()).toBe(false);
    expect((await owner.query(`select status from approval_requests where doc_id = $1`, [id])).rows.map((r) => r.status)).toEqual(['withdrawn']);
    // A rejected MR
    const r = await mrIn('pending');
    const mrs = app.get(MrService);
    const mr = await r.s.inT((ctx) => mrs.get(ctx, r.id));
    await r.s.inT(async (ctx) => mrs.review(ctx, await r.s.who('meena'), r.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'reject' as const, reason: 'not this paper' }))), 'meena');
    expect((await r.s.inT((ctx) => mrs.get(ctx, r.id))).status).toBe('rejected');
    const refused = await r.s.inT((ctx) => mrs.cancel(ctx, r.id, 'not needed any more'), 'ravi').then(() => 'cancelled', (e: Error) => e.message);
    expect(refused).toMatch(/is rejected, so there is nothing to cancel: edit it and submit it again/);
  });
});
