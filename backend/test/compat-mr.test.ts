/**
 * The compatibility layer's material requisitions and Inventory › Review (src/compat/inventory/mr), over HTTP under
 * /compat/admin: the current app's paths, bodies, answers, words and codes (main:backend/modules/inventory/controllers/
 * materialRequisition.controller.js) on the platform's MrService, lists and figures, as the journey specs
 * (frontend/e2e/journey/01-mr, 02-review, 00-happy-path) call and check them.
 */
import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { NO_PERMISSION } from '../src/compat/compat-http';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let session: { token: string; user: { id: string; name: string }; approver: { id: string; name: string; token: string }; org: { companyId: string; plantId: string; storeId: string } };
let tenantId: string;
let ravi: { id: string; token: string };
let suresh: { id: string; token: string };

const day = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const as = (token: string) => ({
  get: (path: string, query: Record<string, unknown> = {}) => http().get(`/compat/admin${path}`).query(query).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  delete: (path: string) => http().delete(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
});
const MR = '/inventory/material-requisition';
const other = (itemName: string, quantity: number, unit = 'Kg') => ({ itemType: 'other', itemName, quantity, unit });
/** The one MR a person still raises: extra material for a running job */
let runningJob: string;
const extraMr = (items: object[], extra: object = {}) => ({
  origin: 'job_card', jobCard: runningJob, mrType: 'supplementary', supplementaryReason: { category: 'wastage', text: 'spoiled in printing' }, requestingDepartment: 'production', requiredDate: day(10), items, ...extra,
});

/** A user of the test tenant with these platform rights, signed in */
const userWith = async (userName: string, name: string, rights: string[]) => {
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, `${name} role`, rights])).rows;
  const [u] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $3, 'x') returning id, token_version`, [tenantId, userName, name])).rows;
  await owner.query(`insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)`, [tenantId, u.id, roleId]);
  const s = await app.get(DbService).forTenant(tenantId, (tx) => app.get(AuthService).openSession(tx, tenantId, { id: u.id, tokenVersion: u.token_version }));
  return { id: u.id as string, token: s.accessToken };
};

/** Usable stock of an item of type other (made now when new), at the test store */
const seedStock = async (name: string, quantity: number, unit = 'Kg') => {
  const db = app.get(DbService);
  await db.inContext({ tenantId, userId: session.user.id }, async (ctx) => {
    const found = await ctx.tx.execute<{ id: string }>(sql`select id from items where name = ${name}`);
    const itemId = found.rows[0]?.id ?? (await app.get(ItemsService).create(ctx, { itemType: 'other', name, stockUom: unit })).id;
    await app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: session.org.storeId, quantity, rate: 100 }] });
  });
};

const testJob = async () => (await http().post('/__test/job-card').send({})).body as { id: string; number: string };
const L = (uuid: string) => uuid.replace(/-/g, '').slice(0, 24);

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  session = (await http().post('/__test/reset').send({})).body;
  tenantId = (await owner.query(`select id from tenants where code = 'test'`)).rows[0].id;
  await owner.query(`insert into departments (tenant_id, name) values ($1, 'Production')`, [tenantId]);
  ravi = await userWith('ravi', 'Ravi Requester', ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update']);
  suresh = await userWith('suresh', 'Suresh Supervisor', ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve']);  runningJob = L((await testJob()).id) as string;
});

describe('MR page (01-mr)', () => {
  test('create: 201, the current shape (24-hex ids, draft, advance purchase, the typed line), the department by name', async () => {
    // One MR page (owner 2026-11-11): an MR for stock is an MR as any; a Job Card's own MR is made by its Create MR button
    const prq = await as(ravi.token).post(MR, { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requiredDate: day(10), items: [other('Binding glue', 5)] });
    expect([prq.status, prq.body.data.requisitionNo]).toEqual([201, expect.stringMatching(/^MR-\d{4}-\d{4}$/)]);
    expect((await as(ravi.token).post(MR, { origin: 'job_card', jobCard: runningJob, requiredDate: day(10), items: [other('Binding glue', 5)] })).body.message).toBe("A Job Card's MR is made by its Create MR button on Job Card Scheduling");
    const res = await as(ravi.token).post(MR, extraMr([other('Binding glue', 10000000)]));
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Material requisition created successfully');
    const mr = res.body.data;
    expect(mr._id).toMatch(/^[0-9a-f]{24}$/);
    expect(mr).toMatchObject({ mrStatus: 'draft', origin: 'job_card', mrType: 'supplementary', isReorder: false, urgencyLevel: 'normal', supplementaryReason: { category: 'wastage', text: 'spoiled in printing' } });
    expect(mr.requisitionNo).toMatch(/^MR-/);
    expect(mr.department).toMatchObject({ name: 'Production' });
    // Owner 2026-11-21: a department only from its master; one it doesn't have is refused, never dropped in silence
    expect((await as(ravi.token).post(MR, extraMr([other('Binding glue', 1)], { requestingDepartment: 'pre-press' }))).body.message).toBe('Department pre-press is not in Master › Department: choose one from the list');
    expect(mr.requestedBy).toMatchObject({ _id: L(ravi.id), name: 'Ravi Requester' });
    expect(mr.items).toHaveLength(1);
    expect(mr.items[0]).toMatchObject({ itemType: 'other', itemName: 'Binding glue', quantity: 10000000, unit: 'Kg', review: {} });
    expect(mr.items[0]._id).toMatch(/^[0-9a-f]{24}$/);
    expect(JSON.stringify(mr)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    const got = await as(ravi.token).get(`${MR}/${mr._id}`);
    expect(got.status).toBe(200);
    expect(got.body.data.items[0]).toMatchObject({ itemName: 'Binding glue', quantity: 10000000, unit: 'Kg' });
  });

  test("quantity 0 and -5: 400 'Quantity must be a positive number', nothing saved", async () => {
    for (const quantity of [0, -5]) {
      const res = await as(ravi.token).post(MR, extraMr([other('Binding glue', quantity)]));
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Quantity must be a positive number');
    }
    // A 25-digit quantity and 31 February: refused (400), never a server error nor stored changed
    const huge = await as(ravi.token).post(MR, extraMr([other('Binding glue', 1e25)]));
    expect([huge.status, huge.body.message]).toEqual([400, 'Line 1: Quantity cannot be more than 1,00,00,000']);
    const feb = await as(ravi.token).post(MR, extraMr([other('Binding glue', 5)], { requiredDate: '2027-02-31' }));
    expect([feb.status, feb.body.message]).toEqual([400, 'Required date must be a real date (YYYY-MM-DD)']);
    expect((await as(ravi.token).get(MR, { limit: 200 })).body.data.data).toHaveLength(0);
  });

  test('a saved change is in the activity; a submitted MR is refused a change and a second submit, in the current words', async () => {
    const id = (await as(ravi.token).post(MR, extraMr([other('Edit glue', 6)]))).body.data._id;
    const saved = await as(ravi.token).put(`${MR}/${id}`, { remarks: 'Deliver to press 2' });
    expect(saved.status).toBe(200);
    expect(saved.body.data.remarks).toBe('Deliver to press 2');
    const activity = (await as(ravi.token).get(`/inventory/activity/mr/${id}`)).body.data;
    expect(activity.docType).toBe('mr');
    expect(activity.entries.find((e: { text: string }) => e.text === 'changed the value of Remarks')).toMatchObject({ actor: { name: 'Ravi Requester' }, change: { field: 'remarks', label: 'Remarks', to: 'Deliver to press 2' } });

    expect((await as(ravi.token).post(`${MR}/${id}/submit`)).status).toBe(200);
    expect((await as(ravi.token).get(`${MR}/${id}`)).body.data.mrStatus).toBe('pending_approval');
    const change = await as(ravi.token).put(`${MR}/${id}`, { remarks: 'sneaky change' });
    expect(change.status).toBe(400);
    expect(change.body.message).toMatch(/is waiting for review, so it cannot be changed\. To change it, the approver rejects it/);
    const again = await as(ravi.token).post(`${MR}/${id}/submit`);
    expect(again.status).toBe(400);
    expect(again.body.message).toBe("Cannot submit MR in 'pending_approval' status. Only draft or rejected MRs can be submitted.");
    const entries = (await as(ravi.token).get(`/inventory/activity/mr/${id}`)).body.data.entries;
    expect(entries.filter((e: { text: string }) => /submitted this for review/.test(e.text))).toHaveLength(1);
  });

  test('two submits at the same instant: 200 + 409 "was submitted in the meantime. Reload it."', async () => {
    const id = (await as(ravi.token).post(MR, extraMr([other('Race glue', 2)]))).body.data._id;
    const [a, b] = await Promise.all([as(ravi.token).post(`${MR}/${id}/submit`), as(ravi.token).post(`${MR}/${id}/submit`)]);
    const codes = [a.status, b.status].sort();
    expect(codes[0]).toBe(200);
    // The second one waits for the first's lock: refused as submitted in the meantime (or, read after it, as no longer a draft)
    expect([400, 409]).toContain(codes[1]);
    const late = [a, b].find((r) => r.status !== 200);
    expect(late?.body.message).toMatch(/was submitted in the meantime\. Reload it\.|Cannot submit MR in 'pending_approval' status/);
  });

  test('delete a draft from the list (?reason): kept with its deletion flag, cancelled "Deleted while a draft"; the screens see it no more (404, off every list)', async () => {
    const id = (await as(ravi.token).post(MR, extraMr([other('Delete glue', 3)]))).body.data._id;
    const draftView = JSON.stringify({ $and: [{ mrStatus: { $in: ['draft'] } }] });
    expect((await as(ravi.token).get(MR, { filter: draftView })).body.data.data.map((m: { _id: string }) => m._id)).toEqual([id]);
    const del = await as(ravi.token).delete(`${MR}/${id}?reason=Duplicate entry`);
    expect(del.status).toBe(200);
    expect(del.body.message).toBe('Material requisition deleted successfully');
    expect((await as(ravi.token).get(MR, { filter: draftView })).body.data.data).toHaveLength(0);
    const gone = await as(ravi.token).get(`${MR}/${id}`);
    expect([gone.status, gone.body.message]).toEqual([404, 'Material Requisition not found']);
    expect((await as(ravi.token).get(MR, { status: 'all' })).body.data.data.map((m: { _id: string }) => m._id)).not.toContain(id);
    // The record is kept: cancelled with the reason, flagged deleted, both in its change documents
    const [row] = (await owner.query(`select d.status, m.deleted_at from material_requisitions m join documents d on d.id = m.id where m.id::text like $1`, [`${id.slice(0, 8)}%`])).rows;
    expect(row.status).toBe('cancelled');
    expect(row.deleted_at).not.toBeNull();
    const changes = (await owner.query(`select action, reason from change_log where doc_id::text like $1 order by seq`, [`${id.slice(0, 8)}%`])).rows;
    expect(changes.slice(-2).map((c: { action: string; reason: string }) => [c.action, c.reason])).toEqual([['cancel', 'Deleted while a draft'], ['delete', 'Duplicate entry']]);
  });

  test('the requester who may approve cannot decide his own MR: 403 in the current words; a requester without the right: 403', async () => {
    const id = (await as(suresh.token).post(MR, extraMr([other('Own glue', 5)]))).body.data._id;
    await as(suresh.token).post(`${MR}/${id}/submit`);
    const mr = (await as(suresh.token).get(`${MR}/${id}`)).body.data;
    const lines = await as(suresh.token).post(`${MR}/${id}/review-lines`, { lines: [{ lineId: mr.items[0]._id, decision: 'approved' }] });
    expect(lines.status).toBe(403);
    expect(lines.body.message).toMatch(/^You requested MR-\S+: only a role with 'Approve own MR' may decide its items\. Ask another approver, or log in as one\.$/);
    const approve = await as(suresh.token).post(`${MR}/${id}/approve`, { comment: 'approving my own' });
    expect(approve.status).toBe(403);
    expect(approve.body.message).toMatch(/^You requested MR-\S+: only a role with 'Approve own MR' may approve it\. Ask another approver, or log in as one\.$/);
    const locks = (await as(suresh.token).get(`${MR}/${id}/decision-locks`)).body.data;
    expect(locks.selfLocked).toBe("You raised this MR: only a role with 'Approve own MR' may decide it");
    const noRight = await as(ravi.token).post(`${MR}/${id}/review-lines`, { lines: [{ lineId: mr.items[0]._id, decision: 'approved' }] });
    expect(noRight.status).toBe(403);
    expect(noRight.body.message).toBe(NO_PERMISSION);
    expect((await as(suresh.token).get(`${MR}/${id}`)).body.data.mrStatus).toBe('pending_approval');
  });

  test('a Sales Order MR is refused: its material is its Job Card\'s demand', async () => {
    const res = await as(ravi.token).post(MR, { origin: 'sales_order', requiredDate: day(5), items: [other('SO glue', 1)] });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("A Sales Order's material is its Job Card's demand: make the Job Card, and Material Planning buys what is short.");
  });
});

describe('Inventory › Review (02-review, 00-happy-path)', () => {
  const submittedJobMr = async (items: object[]) => {
    const job = await testJob();
    const made = await as(ravi.token).post(MR, { origin: 'job_card', jobCard: L(job.id), mrType: 'supplementary', supplementaryReason: { category: 'wastage', text: 'spoiled in printing' }, requestingDepartment: 'production', requiredDate: day(10), items });
    expect(made.status).toBe(201);
    const id = made.body.data._id;
    expect(made.body.data).toMatchObject({ origin: 'job_card', mrType: 'supplementary', jobCard: { _id: L(job.id), jobCardNo: { jobCardNo: job.number } } });
    await as(ravi.token).post(`${MR}/${id}/submit`);
    const mr = (await as(ravi.token).get(`${MR}/${id}`)).body.data;
    return { id, mr, lineOf: (n: string) => mr.items.find((l: { itemName: string }) => l.itemName === n)._id as string };
  };

  test('Move hold (owner 2026-11-17): the approver gives a later job\'s item the stock first, with a reason; the screens\' words when refused', async () => {
    await seedStock('Hold glue', 10);
    const approver = as(session.approver.token);
    const first = await submittedJobMr([other('Hold glue', 8)]);
    await approver.post(`${MR}/${first.id}/review-lines`, { reviewVersion: first.mr.reviewHistory.length, lines: [{ lineId: first.lineOf('Hold glue'), decision: 'approved' }] });
    const later = await submittedJobMr([other('Hold glue', 6)]);
    await approver.post(`${MR}/${later.id}/review-lines`, { reviewVersion: later.mr.reviewHistory.length, lines: [{ lineId: later.lineOf('Hold glue'), decision: 'approved' }] });
    expect((await as(ravi.token).post(`${MR}/${later.id}/move-hold`, { lineId: later.lineOf('Hold glue'), reason: 'press slot moved up' })).status).toBe(403);
    const short = await approver.post(`${MR}/${later.id}/move-hold`, { lineId: later.lineOf('Hold glue'), reason: 'up' });
    expect([short.status, short.body.message]).toEqual([400, 'Say why this line should get the stock first (at least 5 characters)']);
    const moved = await approver.post(`${MR}/${later.id}/move-hold`, { lineId: later.lineOf('Hold glue'), reason: 'press slot moved up' });
    expect([moved.status, moved.body.message]).toEqual([200, 'Hold moved: this item gets the stock first']);
    const held = await owner.query(`select m.id, l.held_since from mr_lines l join material_requisitions m on m.id = l.mr_id where m.id::text like any($1) order by l.held_since`, [[`${first.id.slice(0, 8)}%`, `${later.id.slice(0, 8)}%`]]);
    expect(held.rows.map((r: { id: string }) => r.id.slice(0, 8))).toEqual([later.id.slice(0, 8), first.id.slice(0, 8)]);
    const again = await approver.post(`${MR}/${later.id}/move-hold`, { lineId: later.lineOf('Hold glue'), reason: 'press slot moved up' });
    expect([again.status, again.body.message]).toEqual([400, expect.stringMatching(/is already first for Hold glue: no other line comes before it$/)]);
    // The hold history in each MR's activity (owner 2026-11-17), newest first: who, the words, the reason as the comment
    type Entry = { type: string; kind: string; actor: { name: string } | null; text: string; comment?: string };
    const holds = async (id: string) => ((await as(ravi.token).get(`/inventory/activity/mr/${id}`)).body.data.entries as Entry[]).filter((e) => e.type === 'hold')
      .map((e) => [e.kind, e.actor?.name, e.text, e.comment ?? null]);
    expect(await holds(later.id)).toEqual([
      ['major', session.approver.name, `moved this line ahead of ${first.mr.requisitionNo} for Hold glue: holds 6 Kg; 0 short`, 'press slot moved up'],
      ['major', session.approver.name, 'held 2 Kg of Hold glue; 4 short', null],
    ]);
    expect(await holds(first.id)).toEqual([
      ['major', session.approver.name, `moved ${later.mr.requisitionNo} ahead of this line: 4 Kg of Hold glue went to it; holds 4; 4 short`, 'press slot moved up'],
      ['major', session.approver.name, 'held 8 Kg of Hold glue; 0 short', null],
    ]);
    // Not a step of the review: the review page's version is unchanged by them
    expect((await as(ravi.token).get(`${MR}/${first.id}`)).body.data.reviewHistory.map((h: { action: string }) => h.action)).not.toContain('hold');
  });

  test('Stock Balance: an approved job MR holds a floor item from the floor first, then the store, shown in each inventory', async () => {
    await seedStock('Cyan tin', 200);
    const db = app.get(DbService);
    const floorId = await db.inContext({ tenantId, userId: session.user.id }, async (ctx) => {
      const [{ id }] = (await ctx.tx.execute<{ id: string }>(sql`select id from items where name = 'Cyan tin'`)).rows;
      await app.get(ItemsService).update(ctx, id, { stockSection: 'floor' });
      const floor = await app.get(OrgService).createStorageLocation(ctx, { plantId: session.org.plantId, code: 'FLOOR', name: 'Production Floor', kind: 'production' });
      await app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'transfer', itemId: id, storageLocationId: session.org.storeId, quantity: 5, toStorageLocationId: floor.id }] });
      return floor.id;
    });
    const { id, mr, lineOf } = await submittedJobMr([other('Cyan tin', 8)]);
    const approver = as(session.approver.token);
    expect((await approver.post(`${MR}/${id}/review-lines`, { comment: 'held', reviewVersion: mr.reviewHistory.length, lines: [{ lineId: lineOf('Cyan tin'), decision: 'approved' }] })).status).toBe(200);
    const admin = as(session.token);
    const row = async (section: string) => (await admin.get('/inventory/stock/items', { section, zero: 'hide' })).body.data.data.find((r: { itemName: string }) => r.itemName === 'Cyan tin');
    expect(await row('floor')).toMatchObject({ quantity: 5, reserved: 5, free: 0, itemTotal: 200, status: 'in_stock', stockSection: 'floor' });
    expect(await row('store')).toMatchObject({ quantity: 195, reserved: 3, free: 192, itemTotal: 200 });
    expect((await row('floor')).reservedFor).toEqual([expect.objectContaining({ requisitionNo: mr.requisitionNo, reserved: 5 })]);
    expect((await row('store')).reservedFor).toEqual([expect.objectContaining({ requisitionNo: mr.requisitionNo, reserved: 3 })]);
    // Each section's money; the whole item still adds up to them
    const summary = async (query: Record<string, unknown>) => (await admin.get('/inventory/stock/summary', query)).body.data;
    expect(await summary({ section: 'floor' })).toMatchObject({ totalItems: 1, totalValue: 500 });
    expect(await summary({ section: 'store' })).toMatchObject({ totalItems: 1, totalValue: 19500 });
    expect(await summary({})).toMatchObject({ totalItems: 1, totalValue: 20000 });
    // Asked for no section, the list is the whole item as before
    expect((await admin.get('/inventory/stock/items', { zero: 'hide' })).body.data.data.find((r: { itemName: string }) => r.itemName === 'Cyan tin')).toMatchObject({ quantity: 200, reserved: 8, free: 192 });
    expect((await admin.get('/inventory/stock/items', { section: 'shelf' })).status).toBe(400);

    // All of it back in the store: the floor shows the item only when empty rows are asked for, and says where it is
    await db.inContext({ tenantId, userId: session.user.id }, async (ctx) => {
      const [{ id: itemId }] = (await ctx.tx.execute<{ id: string }>(sql`select id from items where name = 'Cyan tin'`)).rows;
      await app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'transfer', itemId, storageLocationId: floorId, quantity: 5, toStorageLocationId: session.org.storeId }] });
    });
    expect(await row('floor')).toBeUndefined();
    const withEmpty = (await admin.get('/inventory/stock/items', { section: 'floor' })).body.data.data;
    expect(withEmpty.map((r: { itemName: string; status: string; quantity: number }) => [r.itemName, r.status, r.quantity])).toEqual([['Cyan tin', 'only_in_store', 0]]);
    expect(await row('store')).toMatchObject({ quantity: 200, reserved: 8, free: 192 });
  });

  test('per line: plan "now", approve / approve less / hold / reject, the figures at review, the plan after, the activity', async () => {
    await seedStock('Review glue', 30);
    const { id, mr, lineOf } = await submittedJobMr([other('Review glue', 100), other('Review tape', 50, 'Nos'), other('Review thread', 10), other('Review foil', 5)]);
    const approver = as(session.approver.token);
    const plan = (await approver.get(`${MR}/${id}/rfq-plan`)).body.data;
    expect(plan.items.map((p: { itemName: string; availableStock: number; toRfq: number }) => [p.itemName, p.availableStock, p.toRfq]))
      .toEqual([['Review glue', 30, 70], ['Review tape', 0, 50], ['Review thread', 0, 10], ['Review foil', 0, 5]]);
    expect(plan.summary).toMatchObject({ requisitionNo: mr.requisitionNo, isAdvancePurchase: false, hasJobCard: true, isApproved: false, itemsToSend: 0 });

    const res = await approver.post(`${MR}/${id}/review-lines`, {
      comment: 'decided', reviewVersion: mr.reviewHistory.length,
      lines: [
        { lineId: lineOf('Review glue'), decision: 'approved' },
        { lineId: lineOf('Review tape'), decision: 'approved', approvedQty: 30, reason: 'thirty covers this job' },
        { lineId: lineOf('Review thread'), decision: 'hold' },
        { lineId: lineOf('Review foil'), decision: 'rejected', reason: 'foil is not on this job card' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ outcome: 'approved', counts: { approved: 2, hold: 1, rejected: 1 } });
    expect(res.body.message).toMatch(/^Material requisition approved \(2 approved, 1 on hold, 1 rejected\)\./);

    const after = (await approver.get(`${MR}/${id}`)).body.data;
    const line = (n: string) => after.items.find((l: { itemName: string }) => l.itemName === n);
    expect(after.mrStatus).toBe('approved');
    expect(after.approvedAt).toBeTruthy();
    expect(after.approvedBy).toMatchObject({ name: session.approver.name });
    expect(line('Review glue').review).toMatchObject({ decision: 'approved' });
    expect(line('Review glue').review.approvedQty).toBeUndefined();
    expect(line('Review tape').review).toMatchObject({ decision: 'approved', approvedQty: 30, reason: 'thirty covers this job' });
    expect(line('Review thread').review).toMatchObject({ decision: 'hold' });
    expect(line('Review foil').review).toMatchObject({ decision: 'rejected', reason: 'foil is not on this job card', rejectionAccepted: false });
    expect(line('Review glue').stockAtReview).toMatchObject({ available: 30, toRfq: 70 });
    expect(line('Review glue').rfqSendPending).toBe(true);
    expect(after.rejectedOpen).toBe(1);
    const plan2 = (await approver.get(`${MR}/${id}/rfq-plan`)).body.data;
    expect(plan2.items.map((p: { itemName: string; toBuy: number }) => [p.itemName, p.toBuy])).toEqual([['Review glue', 70], ['Review tape', 30], ['Review thread', 0], ['Review foil', 0]]);
    expect(plan2.summary).toMatchObject({ isApproved: true, itemsToSend: 2 });
    const entries = (await approver.get(`/inventory/activity/mr/${id}`)).body.data.entries;
    expect(entries.find((e: { type: string }) => e.type === 'approved')).toMatchObject({ actor: { name: session.approver.name }, text: 'Approved', comment: expect.stringContaining('decided') });

    // A stale review page (the version it was loaded with): refused with who decided in the meantime
    const stale = await approver.post(`${MR}/${id}/review-lines`, { reviewVersion: mr.reviewHistory.length, lines: [{ lineId: lineOf('Review thread'), decision: 'approved' }] });
    expect(stale.status).toBe(400);
    expect(stale.body.message).toBe(`${mr.requisitionNo} was just approved by ${session.approver.name}. Reload it to see where it stands now, then decide again.`);

    // Send one line for RFQ; then the held thread released through Edit decisions
    const sent = await approver.post(`${MR}/${id}/send-for-rfq`, { lineIds: [lineOf('Review glue')] });
    expect(sent.status).toBe(200);
    expect(sent.body.message).toBe('Sent for RFQ: it is now waiting on the RFQ page.');
    const glue = sent.body.data.items.find((l: { itemName: string }) => l.itemName === 'Review glue');
    expect(glue.rfqSendPending).toBe(false);
    expect(glue.rfqSentAt).toBeTruthy();
    const locks = (await approver.get(`${MR}/${id}/decision-locks`)).body.data;
    expect(locks.open).toBe(true);
    expect(locks.lines.find((l: { lineId: string }) => l.lineId === lineOf('Review thread')).locked).toBe('');
    expect(locks.lines.find((l: { lineId: string }) => l.lineId === lineOf('Review glue')).locked).toBe('Sent for RFQ: Undo send first, or the buyer sends it back');
    const current = (await approver.get(`${MR}/${id}`)).body.data;
    const edit = await approver.put(`${MR}/${id}/review-lines/edit`, { reviewVersion: current.reviewHistory.length, lines: [{ lineId: lineOf('Review thread'), decision: 'approved' }] });
    expect(edit.status).toBe(200);
    expect(edit.body.message).toBe('1 decision changed.');
    const changeTaken = await approver.put(`${MR}/${id}/review-lines/edit`, { lines: [{ lineId: lineOf('Review tape'), decision: 'hold', reason: 'client payment pending' }] });
    // A decision taken is changed while nothing holds its line (not sent, in no RFQ / PO)
    expect([changeTaken.status, changeTaken.body.message]).toEqual([200, '1 decision changed.']);

    // The requester accepts the rejected foil
    const accepted = await as(ravi.token).post(`${MR}/${id}/rejected-lines`, { lines: [{ lineId: lineOf('Review foil'), action: 'accept' }] });
    expect(accepted.status).toBe(200);
    expect(accepted.body.message).toBe(`${mr.requisitionNo}: rejection accepted.`);
    expect(accepted.body.data.rejectedOpen).toBe(0);
    const resubmit = await as(ravi.token).post(`${MR}/${id}/rejected-lines`, { lines: [{ lineId: lineOf('Review foil'), action: 'resubmit', quantity: 2 }] });
    expect(resubmit.status).toBe(400);
  });

  test('stock covers the line: approved with nothing to buy; Send for RFQ refused (400, "Nothing")', async () => {
    await seedStock('Stocked glue', 80);
    const { id } = await submittedJobMr([other('Stocked glue', 50)]);
    const approver = as(session.approver.token);
    const res = await approver.post(`${MR}/${id}/approve`, { comment: 'approved for the run' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Material requisition approved. Stock is available: ready for Material Issue.');
    const mr = (await approver.get(`${MR}/${id}`)).body.data;
    expect(mr.items[0].stockAtReview).toMatchObject({ available: 80, toRfq: 0 });
    expect(mr.items[0].rfqSendPending).toBe(false);
    const send = await approver.post(`${MR}/${id}/send-for-rfq`);
    expect(send.status).toBe(400);
    expect(send.body.message).toMatch(/Nothing/);
  });

  test('approve, send for RFQ, reject: the whole-MR routes; lists, counts and the Review queue', async () => {
    const approver = as(session.approver.token);
    const a = (await as(ravi.token).post(MR, extraMr([other('Kept screen', 500, 'Nos')]))).body.data._id;
    const b = (await as(ravi.token).post(MR, extraMr([other('Cut socket', 200, 'Nos')]))).body.data._id;
    const c = (await as(ravi.token).post(MR, extraMr([other('Draft socket', 1, 'Nos')]))).body.data._id;
    for (const id of [a, b]) await as(ravi.token).post(`${MR}/${id}/submit`);
    expect((await as(session.approver.token).get(`${MR}/review-queue`, { reviewStatus: 'pending' })).body.data.data.map((m: { _id: string }) => m._id).sort()).toEqual([a, b].sort());
    expect((await approver.post(`${MR}/${a}/approve`, { comment: 'ok' })).body.message).toMatch(/^Material requisition approved\. 1 item\(s\) are short in stock/);
    const sent = await approver.post(`${MR}/${a}/send-for-rfq`);
    expect(sent.status).toBe(200);
    expect(sent.body.message).toMatch(/^MR-\S+ sent for RFQ: it is now waiting on the RFQ page\.$/);
    expect((await approver.post(`${MR}/${b}/reject`, {})).body.message).toBe('Rejection reason is required');
    const rejected = await approver.post(`${MR}/${b}/reject`, { reason: 'too many, ask 120' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data).toMatchObject({ mrStatus: 'rejected', rejectionReason: expect.stringContaining('too many, ask 120') });

    const stats = (await approver.get(`${MR}/stats`)).body.data;
    expect(stats).toMatchObject({ total: 3, draft: 1, approvedOpen: 1, rejected: 1, pendingApproval: 0, submitted: 0 });
    const reviewStats = (await approver.get(`${MR}/review-stats`)).body.data;
    expect(reviewStats).toMatchObject({ pending: 0, approved: 1, rejected: 1, total: 2 });
    const approvedView = JSON.stringify({ $and: [{ mrStatus: { $in: ['approved', 'partially_fulfilled'] }, rejectedOpen: { $in: [0, null] } }] });
    const list = (await approver.get(MR, { filter: approvedView, page: 1, limit: 10 })).body.data;
    expect(list.pagination).toMatchObject({ total: 1, page: 1 });
    expect(list.data[0]).toMatchObject({ _id: a, mrStatus: 'approved', rfqSummary: { count: 0, isOpen: true } });
    expect((await approver.get(`${MR}/approved`, { limit: 500 })).body.data.data.map((m: { _id: string }) => m._id)).toEqual([a]);
    expect((await approver.get(MR, { search: 'Draft socket' })).body.data.data.map((m: { _id: string }) => m._id)).toEqual([c]);
    const dropdown = (await approver.get(`${MR}/dropdown-for-po`)).body.data;
    expect(dropdown.map((m: { _id: string; itemsNeedingPO: number }) => [m._id, m.itemsNeedingPO])).toEqual([[a, 1]]);
    const conn = (await approver.get(`${MR}/${a}/connections`)).body.data;
    expect(conn.counts).toMatchObject({ rfq: 0, po: 0, jobCard: 1 });
  });

  test('S5c: a supplementary MR keeps its reason (wastage); a typed paper line keeps its quality, GSM and size in inches', async () => {
    const job = await testJob();
    const supp = await as(ravi.token).post(MR, {
      origin: 'job_card', jobCard: L(job.id), mrType: 'supplementary', supplementaryReason: { category: 'wastage', text: 'spoiled in printing' }, requestingDepartment: 'production', requiredDate: day(10), items: [other('Main glue', 1)],
    });
    expect(supp.status).toBe(201);
    expect(supp.body.data).toMatchObject({ mrType: 'supplementary', supplementaryReason: { category: 'wastage', text: 'spoiled in printing' }, purpose: { category: null } });
    const paper = await as(ravi.token).post(MR, extraMr([{ itemType: 'paper', itemName: 'Size Art Card', paperType: 'Art Card', gsm: 300, length: 36, width: 23, quantity: 100, unit: 'Sheets' }]));
    expect(paper.status).toBe(201);
    expect(paper.body.data.items[0]).toMatchObject({ itemType: 'paper', paperType: 'Art Card', gsm: 300, length: 36, width: 23 });
  });

  test('the routes the platform does not have answer 400 with what to do; a re-order / increase panel read stays harmless for others', async () => {
    const id = (await as(ravi.token).post(MR, extraMr([other('Panel glue', 1)]))).body.data._id;
    // Undo send / send back need the lines (and a reason): a draft has nothing sent
    expect((await as(session.token).post(`${MR}/${id}/undo-send`, { lineIds: [] })).body.message).toBe('MR-2026-0001 is not approved and open.'.replace('MR-2026-0001', (await as(ravi.token).get(`${MR}/${id}`)).body.data.requisitionNo));
    // Amend needs a cancelled MR, re-open a closed one: a draft is neither
    expect((await as(session.token).post(`${MR}/${id}/amend`)).body.message).toMatch(/only a cancelled MR is amended/);
    expect((await as(session.token).post(`${MR}/${id}/reopen`)).body.message).toMatch(/is not closed\./);
    for (const path of [] as string[]) {
      const res = await as(session.token).post(`${MR}/${id}/${path}`, { lineIds: [] });
      expect(res.status, path).toBe(400);
      expect(res.body.message, path).toMatch(/not on the platform yet/);
    }
    expect((await as(session.token).get(`${MR}/${id}/shortfall-sourcing`)).body.data).toEqual({ applies: false });
    const free = (await as(ravi.token).get(`${MR}/free-stock`, { itemType: 'other', itemName: 'Panel glue' })).body.data;
    expect(free).toMatchObject({ onHand: 0, reserved: 0, free: 0, reservedFor: [] });
    expect((await as(ravi.token).get(`${MR}/free-stock`, {})).status).toBe(400);
  });
});
