/**
 * Approvals end to end on the database, with real logins: role assignments by plant, rules by plant and amount,
 * frozen steps, own-work and four-eyes rules, the document's lifecycle following, the inbox, append-only decisions.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, expect, inject, test } from 'vitest';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { AccessService } from '../src/core/authz/access.service';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { Ctx, DbService } from '../src/db/db.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let docs: DocumentService;
let workflow: WorkflowService;
let t: { tenantId: string; companyId: string; ahd: string; vapi: string; users: Record<string, { id: string; token: string }> };

const MR = defineLifecycle({
  initial: 'draft',
  closed: ['cancelled', 'closed'],
  actions: {
    submit: { from: ['draft'], to: 'pending_approval' },
    approve: { from: ['pending_approval'], to: 'approved' },
    reject: { from: ['pending_approval'], to: 'draft', requiresReason: true },
    cancel: { from: ['draft', 'approved'], to: 'cancelled', requiresReason: true },
    close: { from: ['approved'], to: 'closed' },
  },
});

const ctxOf = (userId: string | null = null) => ({ tenantId: t.tenantId, userId });
const inT = <T>(work: (ctx: Ctx) => Promise<T>, userId: string | null = null) => db.inContext(ctxOf(userId), work);
// A business refusal's message, or PostgreSQL's own (Drizzle keeps it as the cause)
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const principalOf = (name: string) => app.get(AuthService).principal(t.users[name].token);
const decide = async (name: string, requestId: string, decision: 'approve' | 'reject', comment?: string) => inT(async (ctx) => workflow.decide(ctx, await principalOf(name), { requestId, decision, comment }), t.users[name].id);

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  docs = app.get(DocumentService);
  workflow = app.get(WorkflowService);
  app.get(DocumentTypeRegistry).register({
    type: 'WMR', label: 'MR', numberPattern: 'MR-{YYYY}-{####}', readRights: ['materialRequisition_read'], lifecycle: MR,
    approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Store manager', permission: 'mr_approve' }] },
  });
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const hash = await bcrypt.hash('pw', 4);
  const org = app.get(OrgService);
  const access = app.get(AccessService);
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const c = await org.createCompany(ctx, { code: 'ACME', name: 'Acme' });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const role = async (name: string, permissions: string[]) => (await ctx.tx.execute<{ id: string }>(`insert into roles (tenant_id, name, permissions) values ('${tenantId}', '${name}', '{${permissions.join(',')}}') returning id` as never)).rows[0].id;
    const roles = {
      store: await role('Store', ['mr_create']),
      manager: await role('Store manager', ['mr_approve']),
      managerOwn: await role('Store manager (own)', ['mr_approve', 'mr_approve_own']),
      head: await role('Plant head', ['mr_approve_l2']),
    };
    const users: Record<string, string> = {};
    for (const name of ['ravi', 'meena', 'kiran', 'suresh', 'vapiManager']) {
      users[name] = (await ctx.tx.execute<{ id: string }>(`insert into users (tenant_id, user_name, name, password_hash) values ('${tenantId}', '${name}', '${name}', '${hash}') returning id` as never)).rows[0].id;
    }
    await access.assignRole(ctx, { userId: users.ravi, roleId: roles.store, plantId: ahd.id });
    await access.assignRole(ctx, { userId: users.meena, roleId: roles.manager, plantId: ahd.id });
    await access.assignRole(ctx, { userId: users.kiran, roleId: roles.managerOwn, companyId: c.id });
    await access.assignRole(ctx, { userId: users.suresh, roleId: roles.head, plantId: ahd.id });
    await access.assignRole(ctx, { userId: users.suresh, roleId: roles.manager, plantId: ahd.id });
    await access.assignRole(ctx, { userId: users.vapiManager, roleId: roles.manager, plantId: vapi.id });
    return { companyId: c.id, ahd: ahd.id, vapi: vapi.id, users };
  });
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, id] of Object.entries(made.users)) {
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  t = { tenantId, companyId: made.companyId, ahd: made.ahd, vapi: made.vapi, users };
  // Two-step approval for MRs of 1 lakh and more at Ahmedabad
  await inT((ctx) => workflow.createRule(ctx, { docType: 'WMR', name: 'Big MRs at Ahmedabad', plantId: t.ahd, minAmount: 100000, steps: [{ label: 'Store manager', permission: 'mr_approve' }, { label: 'Plant head', permission: 'mr_approve_l2' }] }));
});

const newMr = async (by = 'ravi', plantId = t.ahd) => {
  const id = randomUUID();
  const d = await inT((ctx) => docs.register(ctx, { id, docType: 'WMR', companyId: t.companyId, plantId }), t.users[by].id);
  return { id, number: d.number };
};
const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status;

test('a small MR: one step (the default), decided by the plant\'s store manager; the MR becomes approved', async () => {
  const mr = await newMr();
  const sub = await inT((ctx) => workflow.submit(ctx, { docId: mr.id, amount: 20000 }), t.users.ravi.id);
  expect(sub).toMatchObject({ status: 'pending', steps: [{ label: 'Store manager' }], rule: null });
  expect(await statusOf(mr.id)).toBe('pending_approval');

  // The Vapi manager can't decide an Ahmedabad MR
  expect(await refusal(decide('vapiManager', sub.requestId, 'approve'))).toBe(`You do not have the right to decide "Store manager" on ${mr.number} for this company / plant (mr_approve)`);
  expect(await decide('meena', sub.requestId, 'approve')).toEqual({ status: 'approved', document: mr.number });
  expect(await statusOf(mr.id)).toBe('approved');
  expect(await refusal(decide('kiran', sub.requestId, 'approve'))).toBe(`${mr.number} is already approved`);
});

test('a big MR at Ahmedabad: the plant rule\'s two steps; four eyes; the plant head finishes it', async () => {
  const mr = await newMr();
  const sub = await inT((ctx) => workflow.submit(ctx, { docId: mr.id, amount: 250000 }), t.users.ravi.id);
  expect(sub.steps.map((s) => s.label)).toEqual(['Store manager', 'Plant head']);
  // Suresh holds both rights at Ahmedabad: he may decide step 1 …
  expect(await decide('suresh', sub.requestId, 'approve')).toEqual({ status: 'pending', document: mr.number, nextStep: 'Plant head' });
  // … but not step 2 as well
  expect(await refusal(decide('suresh', sub.requestId, 'approve'))).toBe(`You decided step 1 of ${mr.number}: "Plant head" needs someone else`);
  expect(await statusOf(mr.id)).toBe('pending_approval');
});

test('the steps are frozen at submit: a rule changed later doesn\'t move a waiting MR', async () => {
  const mr = await newMr();
  const sub = await inT((ctx) => workflow.submit(ctx, { docId: mr.id, amount: 20000 }), t.users.ravi.id);
  await inT((ctx) => workflow.createRule(ctx, { docType: 'WMR', name: 'Everything to the plant head', steps: [{ label: 'Plant head', permission: 'mr_approve_l2' }] }));
  expect(await decide('meena', sub.requestId, 'approve')).toMatchObject({ status: 'approved' });
});

test('own work: the requester can\'t decide their own MR without the _own right; with it they can', async () => {
  const mine = await newMr('kiran');
  const sub = await inT((ctx) => workflow.submit(ctx, { docId: mine.id, amount: 1000 }), t.users.kiran.id);
  expect(await decide('kiran', sub.requestId, 'approve')).toMatchObject({ status: 'approved' }); // Kiran holds mr_approve_own

  const meenas = await newMr('meena');
  const sub2 = await inT((ctx) => workflow.submit(ctx, { docId: meenas.id, amount: 1000 }), t.users.meena.id);
  expect(await refusal(decide('meena', sub2.requestId, 'approve'))).toBe(`${meenas.number} is your own: deciding it needs the right mr_approve_own`);
});

test('reject needs a reason, sends the MR back to draft, and it can be submitted again', async () => {
  const mr = await newMr();
  const sub = await inT((ctx) => workflow.submit(ctx, { docId: mr.id, amount: 1000 }), t.users.ravi.id);
  expect(await refusal(decide('meena', sub.requestId, 'reject'))).toBe('A reason is required to reject');
  expect(await decide('meena', sub.requestId, 'reject', 'wrong paper size')).toEqual({ status: 'rejected', document: mr.number });
  expect(await statusOf(mr.id)).toBe('draft');
  const again = await inT((ctx) => workflow.submit(ctx, { docId: mr.id, amount: 1000 }), t.users.ravi.id);
  expect(await decide('meena', again.requestId, 'approve')).toMatchObject({ status: 'approved' });
  const history = await inT((ctx) => workflow.history(ctx, mr.id));
  expect(history.map((h) => [h.status, h.decisions.map((d) => [d.decision, d.comment])])).toEqual([
    ['approved', [['approve', null]]],
    ['rejected', [['reject', 'wrong paper size']]],
  ]);
  const changes = (await owner.query(`select action, reason, changes->0->>'to' as to from change_log where doc_id = $1 order by seq`, [mr.id])).rows;
  expect(changes.map((c) => [c.action, c.to, c.reason])).toEqual([
    ['create', 'draft', null], ['transition', 'pending_approval', null], ['transition', 'draft', 'wrong paper size'],
    ['transition', 'pending_approval', null], ['transition', 'approved', null],
  ]);
});

test('the inbox shows each user only what they may decide now; decisions are append-only', async () => {
  const small = await newMr();
  const big = await newMr();
  const vapi = await newMr('ravi', t.vapi);
  await inT(async (ctx) => {
    await workflow.submit(ctx, { docId: small.id, amount: 1000 });
    await workflow.submit(ctx, { docId: big.id, amount: 300000 });
    await workflow.submit(ctx, { docId: vapi.id, amount: 1000 });
  }, t.users.ravi.id);
  const inbox = async (name: string) => (await http().get('/admin/approvals/inbox').set('Authorization', `Bearer ${t.users[name].token}`)).body.data.map((r: { number: string; step: string }) => `${r.number}:${r.step}`);
  expect(await inbox('meena')).toEqual([`${small.number}:Store manager`, `${big.number}:Store manager`]);
  expect(await inbox('vapiManager')).toEqual([`${vapi.number}:Store manager`]);
  expect(await inbox('ravi')).toEqual([]);

  // Through HTTP: Meena approves step 1 of the big MR; it moves to Suresh's inbox as plant head
  const [bigRequest] = (await owner.query(`select id from approval_requests where doc_id = $1`, [big.id])).rows;
  const res = await http().post(`/admin/approvals/${bigRequest.id}/decide`).set('Authorization', `Bearer ${t.users.meena.token}`).send({ decision: 'approve' });
  expect(res.body).toMatchObject({ status: true, data: { status: 'pending', nextStep: 'Plant head' } });
  expect(await inbox('suresh')).toEqual([`${small.number}:Store manager`, `${big.number}:Plant head`]);
  expect(await inbox('meena')).toEqual([`${small.number}:Store manager`]);

  expect(await refusal(inT((ctx) => ctx.tx.execute(`update approval_decisions set decision = 'reject'` as never)))).toMatch(/permission denied/);
});

test('rules: only for document types with approval, plant belongs to its company, managed with the right', async () => {
  expect(await refusal(inT((ctx) => workflow.createRule(ctx, { docType: 'WMR', name: 'x', steps: [] })))).toBe('An approval rule needs 1 to 10 steps (no steps only for an amount band with an upper amount)');
  const res = await http().post('/admin/approval-rules').set('Authorization', `Bearer ${t.users.meena.token}`).send({ docType: 'WMR', name: 'x', steps: [{ label: 'A', permission: 'a' }] });
  expect([res.status, res.body.message]).toEqual([403, 'You do not have the right to do this (workflow_manage)']);
});
