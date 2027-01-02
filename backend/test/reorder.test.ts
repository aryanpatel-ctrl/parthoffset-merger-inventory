/**
 * Reorder levels and low stock on the database (owner decisions of 2026-10-26): one level per item for the whole
 * company, set with the company's stock update right and seen by its stock readers; projected stock from usable stock
 * of every plant, POs (drafts too), RFQs, what MRs will still buy and what approved job MR lines need (job MRs waiting
 * shown, not subtracted); the low-stock list and its badge count; ONE draft advance-purchase MR made from the items
 * ticked, reviewed like any MR (its projected stock frozen with the decision), never two for the same need.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { ItemProjection, ProjectedStockService } from '../src/modules/stock/projected-stock.service';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { ReorderService } from '../src/modules/stock/reorder.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let more: { vapiStore: string; carton: string; tape: string; users: Record<string, { id: string; token: string }> };

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const made = await s.inT(async (ctx) => ({
    vapiStore: (await app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.vapi, code: 'STORE', name: 'Vapi store' })).id,
    carton: (await app.get(ItemsService).create(ctx, { itemType: 'packing', name: 'Carton 5 ply' })).id,
    tape: (await app.get(ItemsService).create(ctx, { itemType: 'other', name: 'BOPP tape' })).id,
  }));
  // Asha keeps the reorder levels for the whole company; Vikram only for Ahmedabad; Lata reads MRs, not stock
  const hash = await bcrypt.hash('pw', 4);
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, perms, scope] of [
    ['asha', ['stock_update', 'stock_read'], { companyId: s.t.companyId }],
    ['vikram', ['stock_update', 'stock_read'], { plantId: s.t.ahd }],
    ['lata', ['materialRequisition_read'], { plantId: s.t.ahd }],
  ] as const) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, hash])).rows;
    await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, ...scope }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  more = { ...made, users };
});

const reorder = () => app.get(ReorderService);
const mrs = () => app.get(MrService);
const api = (method: 'get' | 'post' | 'patch' | 'delete', path: string, as: string, body?: object) => {
  const token = (more.users[as] ?? s.t.users[as]).token;
  const req = http()[method](`/admin/stock/reorder${path}`).set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req;
};
const setRule = (itemId: string, reorderLevel: number, reorderQty: number, leadTimeDays?: number) => app.get(DbService).inContext({ tenantId: s.t.tenantId, userId: more.users.asha.id },
  (ctx) => reorder().createRule(ctx, undefined, { companyId: s.t.companyId, itemId, reorderLevel, reorderQty, leadTimeDays }));
const stock = (itemId: string, quantity: number, storageLocationId = s.t.store, extra = {}) =>
  s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId, quantity, rate: 10, ...extra }] }));
const projected = async (itemId: string, excludeMrId?: string) => {
  const p = (await s.inT((ctx) => app.get(ProjectedStockService).projectedFor(ctx, s.t.companyId, [itemId], { excludeMrId }))).get(itemId) as ItemProjection;
  const { docs: _docs, openReorderMrs: _made, ...figures } = p;
  return figures;
};
const docs = async (itemId: string) => ((await s.inT((ctx) => app.get(ProjectedStockService).projectedFor(ctx, s.t.companyId, [itemId]))).get(itemId) as ItemProjection).docs;
const newJob = () => s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
const raise = (input: Parameters<MrService['create']>[1], by = 'ravi') => s.inT((ctx) => mrs().create(ctx, { plantId: s.t.ahd, ...input }), by);
const submitAndApprove = async (mrId: string, decisions?: Parameters<MrService['review']>[3]) => {
  const mr = await s.inT((ctx) => mrs().submit(ctx, mrId), 'ravi');
  return s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mrId, decisions ?? mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
};

describe('reorder levels', () => {
  test('one per item for the whole company, set with the company\'s stock update right; figures checked; edited and removed with their history; a plant\'s stock reader sees it', async () => {
    const made = await api('post', '/rules', 'asha', { companyId: s.t.companyId, itemId: s.t.paper, reorderLevel: 1000, reorderQty: 3000 });
    expect(made.body).toMatchObject({ status: true, message: 'Reorder level set for Art Card - 300 GSM - ITC', data: { itemId: s.t.paper, uom: 'Sheets', reorderLevel: 1000, reorderQty: 3000, leadTimeDays: 7, isLow: true, severity: 'critical' } });
    const id = made.body.data.id;
    const second = await api('post', '/rules', 'asha', { companyId: s.t.companyId, itemId: s.t.paper, reorderLevel: 10, reorderQty: 10 });
    expect([second.status, second.body.message]).toEqual([409, 'Art Card - 300 GSM - ITC already has a reorder level (1,000 Sheets, reorder 3,000 Sheets): edit that one instead']);
    expect((await api('post', '/rules', 'asha', { companyId: s.t.companyId, itemId: s.t.ink, reorderLevel: 0, reorderQty: 5 })).body.message).toBe('The reorder level must be more than 0 Kg');
    expect((await api('post', '/rules', 'asha', { companyId: s.t.companyId, itemId: s.t.ink, reorderLevel: 5, reorderQty: 5, leadTimeDays: 400 })).body.message).toBe('Lead time is a whole number of days from 0 to 365');
    // A level is the whole company's: a right for one plant does not set it; nor does a store keeper without the right
    const vikram = await api('post', '/rules', 'vikram', { companyId: s.t.companyId, itemId: s.t.ink, reorderLevel: 5, reorderQty: 5 });
    expect([vikram.status, vikram.body.message]).toEqual([403, 'You do not have the right to set reorder levels for this company / plant (stock_update)']);
    expect((await api('post', '/rules', 'ravi', { companyId: s.t.companyId, itemId: s.t.ink, reorderLevel: 5, reorderQty: 5 })).status).toBe(403);

    const edited = await api('patch', `/rules/${id}`, 'asha', { reorderQty: 2500, leadTimeDays: 10 });
    expect(edited.body.data).toMatchObject({ reorderLevel: 1000, reorderQty: 2500, leadTimeDays: 10 });
    expect((await api('patch', `/rules/${id}`, 'asha', { itemId: s.t.ink })).body.message).toBe('A reorder level stays with its item and company: remove it and set one for the other item');
    // Ravi reads stock at Ahmedabad: he sees the company's levels, Lata (MRs only) does not
    const seen = await api('get', '/rules', 'ravi');
    expect(seen.body.data).toMatchObject({ counts: { below: 1, all: 1 }, rows: [{ id, reorderQty: 2500 }] });
    expect((await api('get', '/rules', 'lata')).status).toBe(403);

    expect((await api('delete', `/rules/${id}`, 'asha')).body).toMatchObject({ status: true, message: 'Reorder level of Art Card - 300 GSM - ITC removed' });
    expect((await api('get', '/rules', 'ravi')).body.data.rows).toEqual([]);
    // Set again after the removal; the removed one keeps its row and its history
    expect((await api('post', '/rules', 'asha', { companyId: s.t.companyId, itemId: s.t.paper, reorderLevel: 800, reorderQty: 2000 })).status).toBe(201);
    expect((await owner.query(`select status from material_planning_policies order by created_at`)).rows.map((r) => r.status)).toEqual(['deleted', 'active']);
    const history = (await owner.query(`select action, changes from change_log where doc_type = 'ITEM_REORDER' and doc_id = $1 order by seq`, [id])).rows;
    expect(history.map((h) => [h.action, h.changes.map((c: { field: string }) => c.field)])).toEqual([
      ['create', ['item', 'reorderLevel', 'reorderQty', 'leadTimeDays']], ['update', ['reorderQty', 'leadTimeDays']], ['delete', ['status']],
    ]);
  });
});

describe('projected stock', () => {
  test('usable stock of every plant + POs (drafts too) + RFQs + what MRs will still buy − what approved job MR lines need; job MRs waiting shown, not subtracted', async () => {
    await stock(s.t.paper, 2000);
    await stock(s.t.paper, 500, more.vapiStore);
    // Quarantine stock is not usable
    await stock(s.t.paper, 300, s.t.qc, { stockType: 'quality' });
    expect(await projected(s.t.paper)).toEqual({ onHand: 2500, heldForMrs: 0, freeNow: 2500, onOrder: 0, late: 0, inRfq: 0, requested: 0, wanted: 0, waiting: 0, projected: 2500 });

    // A job MR of 3000 approved: it holds Ahmedabad's 2000, the 1000 short bought on a draft PO; Vapi's 500 stay free
    const { mr: bought } = await s.sentPo('local', { send: false });
    expect(await projected(s.t.paper)).toMatchObject({ onHand: 2500, heldForMrs: 2000, freeNow: 500, onOrder: 1000, requested: 0, wanted: 3000, projected: 500 });
    // Another one of 3000, nothing left for it: all of it in an RFQ
    const { mr: asked, rfq } = await s.sentRfq();
    expect(await projected(s.t.paper)).toMatchObject({ onOrder: 1000, inRfq: 3000, requested: 0, wanted: 6000, projected: 500 });
    // A job MR waiting for approval: shown, not subtracted
    const pending = await raise({ mrType: 'job', jobDocId: await newJob(), lines: [{ itemId: s.t.paper, quantity: 400 }] });
    await s.inT((ctx) => mrs().submit(ctx, pending.id), 'ravi');
    expect(await projected(s.t.paper)).toMatchObject({ waiting: 400, projected: 500 });
    // An approved job MR short of stock, in no RFQ yet, buys its own 1000: requested and wanted alike
    const short = await raise({ mrType: 'job', jobDocId: await newJob(), lines: [{ itemId: s.t.paper, quantity: 1000 }] });
    await submitAndApprove(short.id);
    expect(await projected(s.t.paper)).toMatchObject({ requested: 1000, wanted: 7000, projected: 500 });
    // An advance purchase (a draft too) will still buy what it asks
    const advance = await raise({ mrType: 'advance', purposeCategory: 'bulk_discount', lines: [{ itemId: s.t.paper, quantity: 700 }] });
    expect(await projected(s.t.paper)).toMatchObject({ requested: 1700, projected: 1200 });
    // A held line of an approved job MR needs its quantity but buys nothing until it is decided
    const held = await raise({ mrType: 'job', jobDocId: await newJob(), lines: [{ itemId: s.t.paper, quantity: 250 }, { itemId: s.t.ink, quantity: 1 }] });
    await submitAndApprove(held.id, [{ lineId: held.lines[0].id, decision: 'hold' }, { lineId: held.lines[1].id, decision: 'approve' }]);
    expect(await projected(s.t.paper)).toEqual({ onHand: 2500, heldForMrs: 2000, freeNow: 500, onOrder: 1000, late: 0, inRfq: 3000, requested: 1700, wanted: 7250, waiting: 400, projected: 950 });
    // Leaving an MR out (the review's view: what the rest of the company leaves)
    expect((await projected(s.t.paper, held.id)).projected).toBe(1200);
    const d = await docs(s.t.paper);
    expect(d.onOrder).toEqual([{ docId: expect.any(String), number: 'Draft PO', qty: 1000 }]);
    expect(d.inRfq).toEqual([{ docId: rfq.id, number: rfq.number, qty: 3000 }]);
    expect(d.held).toEqual([{ docId: bought.id, number: bought.number, qty: 2000 }]);
    expect(d.waiting).toEqual([{ docId: pending.id, number: pending.number, qty: 400 }]);
    expect(d.requested.map((x) => [x.number, x.qty])).toEqual([[short.number, 1000], [advance.number, 700]]);
    expect(d.wanted.map((x) => [x.number, x.qty])).toEqual([[bought.number, 3000], [asked.number, 3000], [short.number, 1000], [held.number, 250]]);

    // A cancelled MR asks nothing more
    await s.inT((ctx) => mrs().cancel(ctx, advance.id, 'price came down'));
    expect(await projected(s.t.paper)).toMatchObject({ requested: 1000, projected: 250 });
  });

  test('an advance purchase in an RFQ, then on a PO, then received: counted once at every step, never bought again', async () => {
    const adv = await raise({ mrType: 'advance', purposeCategory: 'safety_stock', lines: [{ itemId: s.t.ink, quantity: 20 }] });
    await submitAndApprove(adv.id);
    expect(await projected(s.t.ink)).toMatchObject({ onHand: 0, requested: 20, projected: 20 });
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), adv.id), 'meena');
    const rfqs = app.get(RfqService);
    const rfq = await s.inT(async (ctx) => rfqs.create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: adv.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    await s.inT(async (ctx) => rfqs.send(ctx, rfq.id, await s.who('nita')), 'nita');
    expect(await projected(s.t.ink)).toMatchObject({ inRfq: 20, requested: 0, projected: 20 });
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 800, gstPercent: 18 }] });
    const reviews = app.get(QuotationReviewService);
    const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, rfq.lines[0].id, [{ supplierId: s.t.local }]), 'kavya');
    const { poIds } = await s.inT(async (ctx) => reviews.sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
    expect(await projected(s.t.ink)).toMatchObject({ onOrder: 20, inRfq: 0, requested: 0, projected: 20 });
    const pos = app.get(PoService);
    await s.inT((ctx) => pos.update(ctx, poIds[0], { deliveryDate: inDays(7), modeOfTransport: 'road' }), 'nita');
    const po = await s.inT(async (ctx) => pos.send(ctx, poIds[0], 'manual', await s.who('nita')), 'nita');
    // Past its delivery date: late, not coming, and it covers no job; a new date from the supplier and it counts again
    const due = (day: string) => owner.query(`update po_lines set delivery_date = $1 where po_id = $2`, [day, po.id]);
    const need = await raise({ mrType: 'job', jobDocId: await newJob(), lines: [{ itemId: s.t.ink, quantity: 5 }] });
    await submitAndApprove(need.id);
    const toRfq = async () => (await s.inT((ctx) => mrs().figures(ctx, need.id)))[0].figures.toRfq;
    expect([await toRfq(), (await projected(s.t.ink)).projected]).toEqual([0, 15]);
    await due(inDays(-1));
    expect([await toRfq(), await projected(s.t.ink)]).toEqual([5, expect.objectContaining({ onOrder: 0, late: 20, requested: 5, wanted: 5, projected: 0 })]);
    expect((await docs(s.t.ink)).late).toEqual([{ docId: po.id, number: po.number, qty: 20 }]);
    // Its own MR line is not bought a second time
    expect((await s.inT((ctx) => mrs().figures(ctx, adv.id)))[0].figures.toRfq).toBe(0);
    await due(inDays(4));
    expect([await toRfq(), await projected(s.t.ink)]).toEqual([0, expect.objectContaining({ onOrder: 20, late: 0, projected: 15 })]);
    await s.inT((ctx) => mrs().cancel(ctx, need.id, 'job went away'));
    // Late again, but it came: at the store it is material
    await due(inDays(-1));
    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, challanNo: 'DC-12', lines: [{ poLineId: po.lines[0].id, quantity: 20 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    // In quality inspection: not usable yet, still on order
    expect(await projected(s.t.ink)).toMatchObject({ onHand: 0, onOrder: 20, projected: 20 });
    const inQc = await s.inT((ctx) => grns.get(ctx, grn.id));
    await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: inQc.lines[0].id, accepted: 20 }] }), 'qadir');
    expect(await projected(s.t.ink)).toEqual({ onHand: 20, heldForMrs: 0, freeNow: 20, onOrder: 0, late: 0, inRfq: 0, requested: 0, wanted: 0, waiting: 0, projected: 20 });
    // The MR line itself: what was received for it is not bought again (its goods are free stock, its PO is closed)
    expect((await s.inT((ctx) => mrs().figures(ctx, adv.id)))[0].figures).toMatchObject({ stillToIssue: 20, free: 20, short: 20, inRfq: 0, onOrder: 0, received: 20, toRfq: 0 });
    expect(await refusal(s.inT(async (ctx) => rfqs.create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: adv.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita')))
      .toBe(`Line 1: nothing left to ask for ${adv.number} line 1`);
  });
});

describe('low stock', () => {
  test('the items at or below their level with every figure, furthest below first, and what to buy; the badge count by how badly', async () => {
    await setRule(s.t.paper, 1000, 3000, 10);
    await setRule(s.t.ink, 10, 20, 3);
    await setRule(more.carton, 50, 10);
    await setRule(more.tape, 5, 5);
    await stock(s.t.paper, 600);
    await stock(more.carton, 20);
    await stock(more.tape, 40);
    const low = await api('get', '/low', 'ravi');
    expect(low.body.message).toBe('Items at or below their reorder level');
    expect(low.body.data.counts).toEqual({ below: 3, all: 4 });
    expect(low.body.data.rows.map((r: { itemName: string; severity: string; suggestedQty: number; projected: { projected: number } }) => [r.itemName, r.severity, r.projected.projected, r.suggestedQty])).toEqual([
      // 0 of 10: critical, the reorder quantity; 20 of 50: high, 10 leaves it below the level so the 30 missing are added
      ['Process Cyan', 'critical', 0, 20], ['Carton 5 ply', 'high', 20, 40], ['Art Card - 300 GSM - ITC', 'medium', 600, 3000],
    ]);
    expect(low.body.data.rows[2].projected).toMatchObject({ onHand: 600, freeNow: 600, onOrder: 0, late: 0, inRfq: 0, requested: 0, wanted: 0, waiting: 0 });
    expect((await api('get', '/low/count', 'ravi')).body).toEqual({ status: true, message: 'Low stock count', data: { total: 3, critical: 1, high: 1, medium: 1 } });
    expect((await api('get', '/low?search=cart', 'ravi')).body.data.rows.map((r: { itemName: string }) => r.itemName)).toEqual(['Carton 5 ply']);
    expect((await api('get', '/low/count', 'lata')).status).toBe(403);
    // One item's projected stock with its rule: the MR form's hint (Lata reads MRs)
    const one = await api('get', `/projected?itemId=${s.t.paper}&companyId=${s.t.companyId}`, 'lata');
    expect(one.body.data).toMatchObject({ uom: 'Sheets', projected: 600, rule: { reorderLevel: 1000, isLow: true, suggestedQty: 3000 } });
    expect((await api('get', `/projected?itemId=${s.t.paper}&companyId=${s.t.companyId}&excludeMrId=x`, 'lata')).body.message).toBe('The MR is not a valid id');
    expect((await api('get', `/projected?itemId=${s.t.paper}`, 'lata')).status).toBe(403);
  });

  test('the Buying List\'s Create MR is gone: the route is not there', async () => {
    const paper = await setRule(s.t.paper, 1000, 3000, 10);
    await stock(s.t.paper, 600);
    expect((await api('post', '/create-mr', 'ravi', { plantId: s.t.ahd, lines: [{ ruleId: paper.id }] })).status).toBe(404);
  });

  test('a reorder level of another company counts that company\'s stock only', async () => {
    const other = await s.inT(async (ctx) => {
      const org = app.get(OrgService);
      const c = await org.createCompany(ctx, { code: 'BETA', name: 'Beta Labels' });
      await org.createPlant(ctx, { companyId: c.id, code: 'SRT', name: 'Surat' });
      return { companyId: c.id, rule: await reorder().createRule(ctx, undefined, { companyId: c.id, itemId: s.t.ink, reorderLevel: 10, reorderQty: 20 }) };
    });
    // Its own company's figures: nothing of Acme's counts for Beta
    expect(other.rule).toMatchObject({ isLow: true, projected: { onHand: 0, projected: 0 } });
  });
});
