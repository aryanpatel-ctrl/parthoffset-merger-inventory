/**
 * The Approval Rules and Routings screens' routes (src/compat/inventory/stock/compat-rules-routings.controller.ts), over
 * HTTP under /compat/admin: rules listed, added, changed, deactivated and activated on the workflow's own checks and
 * audited, chosen from the real lists; a later submission follows them and a started approval keeps its steps; a
 * category's or product's routing added, changed and deactivated on routingStepsOf's rules, with their refusals shown.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { OrgService } from '../src/core/org/org.service';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { DbService } from '../src/db/db.service';
import { changeLog, users } from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { OPERATION_KIND_LIST } from '../src/modules/masters/domain/operations';
import { MachinesService } from '../src/modules/masters/machines.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { RoutingsService } from '../src/modules/masters/routings.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
type Session = { token: string; org: { companyId: string; plantId: string; storeId: string } };
let s: Session;
let tenantId: string;
const L = (uuid: string) => legacyId(uuid) as string;
const UUID_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-/;
const UNKNOWN = '0123456789abcdef01234567';
const UNKNOWN_UUID = '7d5f4a52-0c3b-4c4e-9f1e-2b6c1d0e9a11';

const as = (token: string) => ({
  get: (path: string, query: Record<string, unknown> = {}) => http().get(`/compat/admin${path}`).query(query).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const admin = () => as(s.token);
const asAdmin = async <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0], who: Awaited<ReturnType<AuthService['principal']>>) => Promise<T>) => {
  const who = await app.get(AuthService).principal(s.token);
  return app.get(DbService).inContext({ tenantId, userId: who.userId }, (ctx) => work(ctx, who));
};
const userWith = async (name: string, permissions: string[]) => {
  const made = await asAdmin(async (ctx, who) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `${name} role`, permissions });
    return app.get(UsersService).create(ctx, who, { name, userName: name.toLowerCase(), email: `patelaryan2707+rules-${name.toLowerCase()}@gmail.com`, roles: [{ roleId: role.id }] });
  });
  return app.get(DbService).forTenant(tenantId, async (tx) => {
    const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, made.id));
    return (await app.get(AuthService).openSession(tx, tenantId, u)).accessToken;
  });
};
const auditOf = (id: string) => asAdmin((ctx) => ctx.tx.select({ docType: changeLog.docType, action: changeLog.action, changes: changeLog.changes, reason: changeLog.reason }).from(changeLog).where(eq(changeLog.docId, id)).orderBy(changeLog.seq));

const RULES = '/inventory/approval-rules';
const ROUTINGS = '/inventory/routings';
const TYPE = 'TRULE';
const ONE_STEP = [{ label: 'Store head', permission: 'stockAdjustment_approve' }];
const rule = (over: object = {}) => ({ docType: TYPE, name: 'Big ones', minAmount: 1000, maxAmount: 5000, steps: ONE_STEP, ...over });

beforeAll(async () => {
  ({ app, http } = await startApp());
  app.get(DocumentTypeRegistry).register({
    type: TYPE, label: 'Rule test document', numberPattern: 'TR-{####}', readRights: ['stockAdjustment_read'],
    lifecycle: defineLifecycle({
      initial: 'draft', closed: ['approved'],
      actions: { submit: { from: ['draft'], to: 'pending_approval' }, approve: { from: ['pending_approval'], to: 'approved' }, reject: { from: ['pending_approval'], to: 'draft', requiresReason: true } },
    }),
    approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Usual review', permission: 'stockAdjustment_approve' }] },
  });
});
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  s = (await http().post('/__test/reset')).body;
  tenantId = (await app.get(AuthService).principal(s.token)).tenantId;
});

describe('approval rules', () => {
  test('the lists are real: only types that go through approval, each with its usual steps; rights of the catalogue, no "_own" right', async () => {
    const res = await admin().get(`${RULES}/options`);
    expect(res.status).toBe(200);
    const { documentTypes, rights, companies, plants } = res.body.data;
    // STE: a Stock Entry made on its own (0231) is approved at its value, as the Stock Reconciliation (ADJ)
    // No Gang Job (GJ) since 2026-12-02: a Job Sheet is for one product
    expect(documentTypes.map((d: { type: string }) => d.type).sort()).toEqual(['ADJ', 'MR', 'PO', 'PRQ', 'SOB', 'STE', TYPE].sort());
    expect(documentTypes.find((d: { type: string }) => d.type === 'STE')).toEqual({ type: 'STE', label: 'Stock Entry', defaultSteps: [{ label: 'Approve', permission: 'stockEntry_approve' }] });
    // A PO goes through approval only when a rule asks it (owner 2026-11-17)
    expect(documentTypes.find((d: { type: string }) => d.type === 'PO')).toEqual({ type: 'PO', label: 'PO', defaultSteps: [] });
    expect(documentTypes.find((d: { type: string }) => d.type === 'MR')).toEqual({ type: 'MR', label: 'MR', defaultSteps: [{ label: 'Review', permission: 'materialRequisition_approve' }] });
    expect(rights.find((r: { key: string }) => r.key === 'stockAdjustment_approve')).toMatchObject({ label: 'Approve Stock Reconciliations', module: 'Inventory' });
    expect(rights.filter((r: { key: string }) => r.key.endsWith('_own'))).toEqual([]);
    expect(companies).toHaveLength(1);
    expect(plants[0]).toMatchObject({ _id: L(s.org.plantId), companyId: L(s.org.companyId) });
  });

  test('none yet: an empty list, and a document takes its usual steps as before', async () => {
    expect((await admin().get(RULES)).body.data).toEqual([]);
    expect((await submitted(2000)).steps).toEqual([{ label: 'Usual review', permission: 'stockAdjustment_approve' }]);
  });

  test('added (201, audited), listed with its names and 24-hex ids; the body says the plant, the company follows', async () => {
    const res = await admin().post(RULES, rule({ plantId: L(s.org.plantId) }));
    expect([res.status, res.body.status, res.body.message]).toEqual([201, true, 'Approval rule added']);
    const [row] = (await admin().get(RULES)).body.data;
    expect(row).toMatchObject({
      _id: res.body.data._id, docType: TYPE, docTypeLabel: 'Rule test document', name: 'Big ones', minAmount: 1000, maxAmount: 5000, status: 1, steps: ONE_STEP,
      plantId: L(s.org.plantId), companyId: L(s.org.companyId), companyName: expect.any(String), plantName: expect.any(String),
    });
    expect(JSON.stringify(row)).not.toMatch(UUID_TEXT);
    const audit = await auditOf(await asAdmin(async (ctx) => (await app.get(WorkflowService).listRules(ctx))[0].id));
    expect(audit).toMatchObject([{ docType: 'APPROVAL_RULE', action: 'create' }]);
  });

  test('refused in words: every check of the workflow, a document with no approval, a right off the list', async () => {
    const other = await asAdmin(async (ctx) => {
      const company = await app.get(OrgService).createCompany(ctx, { code: 'OTHER', name: 'Other Co' });
      return { company, plant: await app.get(OrgService).createPlant(ctx, { companyId: company.id, code: 'OP1', name: 'Other plant' }) };
    });
    const refused: [object, number, string | RegExp][] = [
      [rule({ docType: '' }), 400, 'Choose the document type'],
      [rule({ docType: 'NOPE' }), 400, 'Unknown document type NOPE'],
      [rule({ docType: 'MI' }), 400, 'Material issue documents do not go through approval'],
      [rule({ name: '  ' }), 400, 'An approval rule needs a name'],
      [rule({ docType: 'MR', minAmount: '', maxAmount: '', steps: [{ label: 'Store', permission: 'materialRequisition_approve' }, { label: 'Owner', permission: 'materialRequisition_approve' }] }), 400, 'An MR takes one approval step: the MR screens can\'t decide a second one, so MRs would stay waiting'],
      [rule({ maxAmount: null, steps: [] }), 400, 'An approval rule needs 1 to 10 steps (no steps only for an amount band with an upper amount)'],
      [rule({ steps: Array(11).fill(ONE_STEP[0]) }), 400, 'An approval rule needs 0 to 10 steps'],
      [rule({ steps: [{ label: '', permission: 'stockAdjustment_approve' }] }), 400, 'Step 1 needs a label and a permission'],
      [rule({ steps: [{ label: 5, permission: 7 }] }), 400, 'Step 1 needs a label and a permission'],
      [rule({ steps: [{ label: 'Boss', permission: 'made_up_right' }] }), 400, 'Step 1: made_up_right is not a right of the platform'],
      [rule({ steps: [{ label: 'Own', permission: 'stockAdjustment_approve_own' }] }), 400, 'Step 1: stockAdjustment_approve_own is not a right of the platform'],
      [rule({ minAmount: 5000, maxAmount: 1000 }), 400, "The band's upper amount must be above its lower amount"],
      [rule({ minAmount: -1 }), 400, "The amount band can't start below 0"],
      [rule({ minAmount: 'abc' }), 400, 'The lower amount must be a number'],
      [rule({ maxAmount: 1e30 }), 400, 'The upper amount must be a number'],
      [rule({ companyId: L(s.org.companyId), plantId: L(other.plant.id) }), 400, 'That plant belongs to another company'],
      [rule({ companyId: UNKNOWN }), 404, 'Company not found'],
      [rule({ companyId: UNKNOWN_UUID }), 404, 'Company not found'],
      [rule({ plantId: UNKNOWN }), 404, 'Plant not found'],
      [rule({ plantId: UNKNOWN_UUID }), 404, 'Plant not found'],
    ];
    for (const [body, status, message] of refused) {
      const res = await admin().post(RULES, body);
      expect([res.status, res.body.status, res.body.message]).toEqual([status, false, message]);
    }
    expect((await admin().get(RULES)).body.data).toEqual([]);
    // No steps is allowed below an upper amount: approved at once there, as before
    expect((await admin().post(RULES, rule({ minAmount: '', maxAmount: '500', steps: [] }))).status).toBe(201);
  });

  test('changed: the fields that differ audited, an unchanged save writes nothing, the document type stays, the checks hold', async () => {
    const id = (await admin().post(RULES, rule())).body.data._id;
    const res = await admin().put(`${RULES}/${id}`, rule({ name: 'Bigger ones', minAmount: '2000', maxAmount: null, plantId: L(s.org.plantId), steps: [ONE_STEP[0], { label: 'Plant head', permission: 'stockAdjustment_post' }], reason: 'New limit' }));
    expect([res.status, res.body.message]).toEqual([200, 'Approval rule saved']);
    expect(res.body.data).toMatchObject({ name: 'Bigger ones', minAmount: 2000, maxAmount: null, plantId: L(s.org.plantId), companyId: L(s.org.companyId) });
    expect(res.body.data.steps).toHaveLength(2);
    const uuid = await asAdmin(async (ctx) => (await app.get(WorkflowService).listRules(ctx))[0].id);
    const audit = await auditOf(uuid);
    expect(audit[1]).toMatchObject({ action: 'update', reason: 'New limit' });
    expect((audit[1].changes as { field: string }[]).map((c) => c.field).sort()).toEqual(['companyId', 'maxAmount', 'minAmount', 'name', 'plantId', 'steps']);
    expect((audit[1].changes as { field: string; from: unknown; to: unknown }[]).find((c) => c.field === 'minAmount')).toEqual({ field: 'minAmount', from: 1000, to: 2000 });

    await admin().put(`${RULES}/${id}`, res.body.data);
    expect(await auditOf(uuid)).toHaveLength(2);
    // What is not sent stays
    expect((await admin().put(`${RULES}/${id}`, { name: 'Only the name' })).body.data).toMatchObject({ name: 'Only the name', minAmount: 2000, plantId: L(s.org.plantId) });

    const refused = await admin().put(`${RULES}/${id}`, { docType: 'MR' });
    expect([refused.status, refused.body.message]).toEqual([400, "A rule's document type stays: make a new rule for another"]);
    expect((await admin().put(`${RULES}/${id}`, { steps: [{ label: 'x', permission: 'nope' }] })).body.message).toBe('Step 1: nope is not a right of the platform');
    expect((await admin().put(`${RULES}/${id}`, { minAmount: 9, maxAmount: 3 })).status).toBe(400);
    expect((await admin().get(RULES)).body.data[0]).toMatchObject({ name: 'Only the name', minAmount: 2000 });
  });

  test('deactivated (out of the list, seen with status=all), activated, audited; a bad status and an unknown rule refused', async () => {
    const id = (await admin().post(RULES, rule())).body.data._id;
    const off = await admin().post(`${RULES}/${id}/status`, { status: 0, reason: 'Not used' });
    expect([off.status, off.body.data.status]).toEqual([200, 0]);
    expect((await admin().get(RULES)).body.data).toEqual([]);
    expect((await admin().get(RULES, { status: 'all' })).body.data).toMatchObject([{ _id: id, status: 0 }]);
    expect((await admin().post(`${RULES}/${id}/status`, { status: 0 })).body.data.status).toBe(0);
    expect((await admin().post(`${RULES}/${id}/status`, { status: 1 })).body.data.status).toBe(1);
    const uuid = await asAdmin(async (ctx) => (await app.get(WorkflowService).listRules(ctx))[0].id);
    expect(await auditOf(uuid)).toMatchObject([{ action: 'create' }, { action: 'update', reason: 'Not used', changes: [{ field: 'status', from: 1, to: 0 }] }, { action: 'update', changes: [{ field: 'status', from: 0, to: 1 }] }]);

    expect((await admin().post(`${RULES}/${id}/status`, { status: 2 })).body.message).toBe('Status is 1 (active) or 0 (inactive)');
    expect((await admin().post(`${RULES}/${id}/status`, {})).status).toBe(400);
    for (const bad of [UNKNOWN, UNKNOWN_UUID, 'garbage']) {
      expect((await admin().put(`${RULES}/${bad}`, { name: 'x' })).status).toBe(404);
      expect((await admin().post(`${RULES}/${bad}/status`, { status: 0 })).status).toBe(404);
    }
  });

  /** A real document of the test type, submitted for approval */
  const submitted = (amount: number) => asAdmin(async (ctx) => {
    const docId = randomUUID();
    await app.get(DocumentService).register(ctx, { id: docId, docType: TYPE, companyId: s.org.companyId, plantId: s.org.plantId });
    return app.get(WorkflowService).submit(ctx, { docId, amount });
  });

  test('the workflow follows the screen: a rule in its band takes over, out of it or deactivated the usual steps, a started approval keeps its steps', async () => {
    const id = (await admin().post(RULES, rule())).body.data._id;
    const started = await submitted(2000);
    expect(started.steps).toEqual(ONE_STEP);
    expect((await submitted(9000)).steps).toEqual([{ label: 'Usual review', permission: 'stockAdjustment_approve' }]);

    await admin().put(`${RULES}/${id}`, { steps: [{ label: 'Changed', permission: 'stockAdjustment_post' }] });
    expect((await submitted(2000)).steps).toEqual([{ label: 'Changed', permission: 'stockAdjustment_post' }]);
    const kept = await asAdmin((ctx) => ctx.tx.execute<{ steps: unknown }>(`select steps from approval_requests where id = '${started.requestId}'` as never));
    expect(kept.rows[0].steps).toEqual(ONE_STEP);

    await admin().post(`${RULES}/${id}/status`, { status: 0 });
    expect((await submitted(2000)).steps).toEqual([{ label: 'Usual review', permission: 'stockAdjustment_approve' }]);
    await admin().post(`${RULES}/${id}/status`, { status: 1 });
    expect((await submitted(2000)).rule).toBeTruthy();
  });

  test('workflow_manage only: every route refused without it, all open with it', async () => {
    const id = (await admin().post(RULES, rule())).body.data._id;
    const none = as(await userWith('Noright', ['routing_read']));
    for (const res of [await none.get(RULES), await none.get(`${RULES}/options`), await none.post(RULES, rule()), await none.put(`${RULES}/${id}`, { name: 'x' }), await none.post(`${RULES}/${id}/status`, { status: 0 })]) expect(res.status).toBe(403);
    const manager = as(await userWith('Rulekeeper', ['workflow_manage']));
    expect((await manager.get(RULES)).body.data).toHaveLength(1);
    expect((await manager.post(`${RULES}/${id}/status`, { status: 0 })).status).toBe(200);
  });

  test('the platform\'s own API answers the same service: list, change, status', async () => {
    const api = (method: 'get' | 'patch' | 'post', path: string) => http()[method](`/admin${path}`).set('Authorization', `Bearer ${s.token}`);
    const made = (await api('post', '/approval-rules').send(rule())).body.data;
    expect(made.status).toBe(1);
    expect((await api('get', '/approval-rules')).body.data[0]).toMatchObject({ id: made.id, minAmount: 1000 });
    expect((await api('patch', `/approval-rules/${made.id}`).send({ name: 'Renamed' })).body.data.name).toBe('Renamed');
    const off = await api('post', `/approval-rules/${made.id}/status`).send({ status: 0 });
    expect([off.status, off.body.data.status]).toEqual([200, 0]);
    expect((await api('get', '/approval-rules')).body.data).toEqual([]);
    expect((await api('patch', `/approval-rules/${UNKNOWN_UUID}`).send({ name: 'x' })).status).toBe(404);
  });
});

describe('routings', () => {
  const masters = () => asAdmin(async (ctx, who) => {
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const box = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const label = await app.get(CategoriesService).create(ctx, { name: 'Label', paperTypeIds: [pt.id] });
    const client = await app.get(ClientsService).create(ctx, { name: 'Mehta Pharma', gstRegistrationType: 'unregistered', addresses: [{ kind: 'office', address: 'Ahmedabad', country: 'India', state: 'Gujarat', city: 'Ahmedabad', district: 'Ahmedabad', pincode: '380001' }] });
    const carton = await app.get(ProductsService).create(ctx, { name: 'Carton', categoryId: box.id, clientId: client.id, gsm: 300 });
    const tag = await app.get(ProductsService).create(ctx, { name: 'Tag', categoryId: label.id, clientId: client.id, gsm: 300 });
    const standard = await app.get(RoutingsService).create(ctx, who, { standard: true, plantId: s.org.plantId, steps: [{ operation: 'printing' }, { operation: 'die_cut' }, { operation: 'packing', required: true }] });
    return { box: box.id, label: label.id, carton: carton.id, tag: tag.id, standard: standard.id };
  });
  const STEPS = [{ operation: 'printing', required: true }, { operation: 'pasting' }, { operation: 'packing', required: true }];

  test('the standard routing with its steps, the options, a category\'s active products', async () => {
    const m = await masters();
    const [row] = (await admin().get(ROUTINGS)).body.data;
    expect(row).toMatchObject({ _id: L(m.standard), standard: true, plantId: L(s.org.plantId), status: 1 });
    expect(row.steps.map((x: { label: string; required: boolean }) => [x.label, x.required])).toEqual([['Printing', false], ['Die-cut', false], ['Packing', true]]);
    expect(JSON.stringify(row)).not.toMatch(UUID_TEXT);
    const { plants, mainPlantId, operations, categories } = (await admin().get(`${ROUTINGS}/options`)).body.data;
    expect(mainPlantId).toBe(L(s.org.plantId));
    expect(plants.map((p: { _id: string }) => p._id)).toEqual([L(s.org.plantId)]);
    // Every operation but Gang separation, off the list since 2026-12-02 (a Job Sheet is for one product)
    expect(operations).toHaveLength(OPERATION_KIND_LIST.filter((k) => k !== 'gang_separation').length);
    expect(operations[0]).toMatchObject({ code: 'sheeting', label: 'Sheeting' });
    expect(categories.map((c: { name: string }) => c.name)).toEqual(['Box', 'Label']);
    expect((await admin().get(`${ROUTINGS}/products`, { categoryId: L(m.box) })).body.data).toMatchObject([{ _id: L(m.carton), name: 'Carton' }]);
    expect((await admin().get(`${ROUTINGS}/products`)).status).toBe(404);
  });

  test('a category\'s and a product\'s routing added and taken by a job, each over the standard; a second one for the same refused', async () => {
    const m = await masters();
    const cat = await admin().post(ROUTINGS, { categoryId: L(m.box), steps: STEPS });
    expect([cat.status, cat.body.message]).toEqual([201, 'Routing added']);
    expect(cat.body.data).toMatchObject({ categoryName: 'Box', productName: null, standard: false, plantId: L(s.org.plantId) });
    const prod = await admin().post(ROUTINGS, { categoryId: L(m.box), productId: L(m.carton), plantId: L(s.org.plantId), steps: [{ operation: 'packing', required: true }] });
    expect(prod.body.data).toMatchObject({ categoryName: 'Box', productName: 'Carton' });

    const taken = (categoryId: string, productId?: string) => asAdmin((ctx) => app.get(RoutingsService).forJob(ctx, { plantId: s.org.plantId, categoryId, productId }));
    expect((await taken(m.box, m.carton))?.takenFrom).toBe('product');
    expect((await taken(m.box))?.takenFrom).toBe('category');
    expect((await taken(m.label, m.tag))?.takenFrom).toBe('standard');

    const again = await admin().post(ROUTINGS, { categoryId: L(m.box), steps: STEPS });
    expect([again.status, again.body.message]).toEqual([409, 'That category already has an active routing at this plant: edit that one']);
  });

  test('routingStepsOf and the scope checks, refused in their own words', async () => {
    const m = await masters();
    const refused: [object, number, string | RegExp][] = [
      [{ categoryId: L(m.box), steps: [] }, 400, 'A routing has at least one step'],
      [{ categoryId: L(m.box) }, 400, 'A routing has at least one step'],
      [{ categoryId: L(m.box), steps: [{ operation: 'packing' }, { operation: 'printing' }] }, 400, /^Printing can't come after Packing/],
      [{ categoryId: L(m.box), steps: [{ operation: 'stripping' }] }, 400, 'Stripping comes after a die-cut: add the die-cut before it'],
      [{ categoryId: L(m.box), steps: [{ operation: 'packing' }, { operation: 'packing' }] }, 400, 'Packing runs once on a job: it is in the routing twice'],
      [{ categoryId: L(m.box), steps: [{ operation: '' }] }, 400, /^An operation is one of/],
      [{ categoryId: L(m.box), steps: 'x' }, 400, 'A routing has at least one step'],
      [{ categoryId: L(m.box), steps: ['x'] }, 400, 'Step 1: an operation and its settings'],
      [{ categoryId: L(m.box), steps: [{ operation: 'packing', workCentreId: UNKNOWN }] }, 404, 'Work centre not found'],
      [{ steps: STEPS }, 400, /^Which category is the routing for/],
      [{ categoryId: L(m.box), productId: L(m.tag), steps: STEPS }, 400, "Tag is not of that category: a product's routing is under its own category"],
      [{ categoryId: UNKNOWN, steps: STEPS }, 404, 'Category not found'],
      [{ categoryId: UNKNOWN_UUID, steps: STEPS }, 404, 'Category not found'],
      [{ productId: UNKNOWN_UUID, steps: STEPS }, 404, 'Product not found'],
      [{ plantId: UNKNOWN_UUID, categoryId: L(m.box), steps: STEPS }, 404, 'Plant not found (or not active)'],
    ];
    for (const [body, status, message] of refused) {
      const res = await admin().post(ROUTINGS, body);
      expect([res.status, res.body.status]).toEqual([status, false]);
      expect(res.body.message).toMatch(typeof message === 'string' ? new RegExp(`^${message.replace(/[()]/g, '\\$&')}$`) : message);
    }
    expect((await admin().get(ROUTINGS)).body.data).toHaveLength(1);
  });

  test('changed: the steps replaced in the order sent, a work centre it had kept, its scope stays; refusals leave it as it was; audited', async () => {
    const m = await masters();
    const bench = await asAdmin((ctx) => app.get(MachinesService).create(ctx, { name: 'Bench', machineType: 'Finishing', operationKinds: ['packing'] }));
    const id = (await admin().post(ROUTINGS, { categoryId: L(m.box), steps: STEPS })).body.data._id;
    const res = await admin().put(`${ROUTINGS}/${id}`, { categoryId: L(m.label), steps: [{ operation: 'printing' }, { operation: 'coating', required: true }, { operation: 'packing', required: true, workCentreId: L(bench.id), mayRunOutside: false }] });
    expect([res.status, res.body.message]).toEqual([200, 'Routing saved']);
    expect(res.body.data.categoryName).toBe('Box');
    expect(res.body.data.steps.map((x: { seq: number; operation: string; required: boolean }) => [x.seq, x.operation, x.required])).toEqual([[1, 'printing', false], [2, 'coating', true], [3, 'packing', true]]);
    expect(res.body.data.steps[2]).toMatchObject({ workCentreId: L(bench.id), workCentreName: 'Bench' });

    const bad = await admin().put(`${ROUTINGS}/${id}`, { steps: [{ operation: 'packing' }, { operation: 'printing' }] });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/^Printing can't come after Packing/);
    expect((await admin().get(ROUTINGS)).body.data.find((r: { _id: string }) => r._id === id).steps).toHaveLength(3);
    const uuid = await asAdmin(async (ctx) => (await app.get(RoutingsService).list(ctx, {})).data.find((r) => !r.standard)!.id);
    expect(await auditOf(uuid)).toMatchObject([{ docType: 'ROUTING', action: 'create' }, { docType: 'ROUTING', action: 'update' }]);
  });

  test('deactivated (seen with status=all), a new one made, the old one can\'t come back beside it; unknown ids 404', async () => {
    const m = await masters();
    const id = (await admin().post(ROUTINGS, { categoryId: L(m.box), steps: STEPS })).body.data._id;
    const off = await admin().post(`${ROUTINGS}/${id}/status`, { status: 0 });
    expect([off.status, off.body.data.status]).toEqual([200, 0]);
    expect((await admin().get(ROUTINGS)).body.data.map((r: { _id: string }) => r._id)).not.toContain(id);
    expect((await admin().get(ROUTINGS, { status: 'all' })).body.data.find((r: { _id: string }) => r._id === id).status).toBe(0);

    const other = (await admin().post(ROUTINGS, { categoryId: L(m.box), steps: STEPS })).body.data._id;
    const back = await admin().post(`${ROUTINGS}/${id}/status`, { status: 1 });
    expect([back.status, back.body.message]).toEqual([409, 'That category already has an active routing at this plant: edit that one']);
    await admin().post(`${ROUTINGS}/${other}/status`, { status: 0 });
    expect((await admin().post(`${ROUTINGS}/${id}/status`, { status: 1 })).body.data.status).toBe(1);

    expect((await admin().post(`${ROUTINGS}/${id}/status`, {})).status).toBe(400);
    for (const bad of [UNKNOWN, UNKNOWN_UUID, 'garbage']) {
      expect((await admin().put(`${ROUTINGS}/${bad}`, { steps: STEPS })).status).toBe(404);
      expect((await admin().post(`${ROUTINGS}/${bad}/status`, { status: 0 })).status).toBe(404);
    }
  });

  test('the rights: routing_read reads only, routing_create adds, routing_update changes', async () => {
    const m = await masters();
    const id = (await admin().post(ROUTINGS, { categoryId: L(m.box), steps: STEPS })).body.data._id;
    const none = as(await userWith('Norouting', ['workflow_manage']));
    for (const res of [await none.get(ROUTINGS), await none.get(`${ROUTINGS}/options`), await none.get(`${ROUTINGS}/products`, { categoryId: L(m.box) })]) expect(res.status).toBe(403);
    const reader = as(await userWith('Reader', ['routing_read']));
    expect((await reader.get(ROUTINGS)).status).toBe(200);
    expect((await reader.get(`${ROUTINGS}/options`)).status).toBe(200);
    for (const res of [await reader.post(ROUTINGS, { categoryId: L(m.label), steps: STEPS }), await reader.put(`${ROUTINGS}/${id}`, { steps: STEPS }), await reader.post(`${ROUTINGS}/${id}/status`, { status: 0 })]) expect(res.status).toBe(403);
    const maker = as(await userWith('Maker', ['routing_create']));
    expect((await maker.post(ROUTINGS, { categoryId: L(m.label), steps: STEPS })).status).toBe(201);
    expect((await maker.post(`${ROUTINGS}/${id}/status`, { status: 0 })).status).toBe(403);
    const changer = as(await userWith('Changer', ['routing_update']));
    expect((await changer.put(`${ROUTINGS}/${id}`, { steps: [{ operation: 'packing', required: true }] })).status).toBe(200);
    expect((await changer.post(ROUTINGS, { categoryId: L(m.box), steps: STEPS })).status).toBe(403);
  });

  test('the standard routing is the Process Master\'s: the routes refuse to change or stop it', async () => {
    const m = await masters();
    const steps = [{ operation: 'packing', required: true }];
    const change = await admin().put(`${ROUTINGS}/${L(m.standard)}`, { steps });
    expect([change.status, change.body.message]).toEqual([400, expect.stringMatching(/kept by the Process Master/)]);
    expect((await admin().post(`${ROUTINGS}/${L(m.standard)}/status`, { status: 0, reason: 'x' })).status).toBe(400);
    const [row] = (await admin().get(ROUTINGS)).body.data;
    expect([row.status, row.steps.length]).toEqual([1, 3]);
  });
});
