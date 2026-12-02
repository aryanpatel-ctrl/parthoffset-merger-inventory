/**
 * The cross-cutting audit fixes of 2026-11-28 over HTTP (the platform's /api/v1/admin routes): a right held for one
 * plant changes that plant's settings, rules and organisation, never every company's; the platform's approval-rule
 * routes check a step's right and the MR's one step as the screens' do; the default GST % takes only a rate slab; an
 * organisation name missing is refused in words, not a 500.
 */
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DbService } from '../src/db/db.service';
import { users } from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
type Session = { token: string; org: { companyId: string; plantId: string; storeId: string } };
let s: Session;
let tenantId: string;

const api = (token: string) => ({
  put: (path: string, body: object) => http().put(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  post: (path: string, body: object) => http().post(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path: string, body: object) => http().patch(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
/** A user holding `permissions` only at the session's plant (or for the whole tenant) */
const userWith = async (name: string, permissions: string[], at: 'plant' | 'tenant' = 'plant') => {
  const who = await app.get(AuthService).principal(s.token);
  const made = await app.get(DbService).inContext({ tenantId, userId: who.userId }, async (ctx) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `${name} role`, permissions });
    return app.get(UsersService).create(ctx, who, {
      name, userName: name.toLowerCase(), email: `patelaryan2707+shared-${name.toLowerCase()}@gmail.com`,
      roles: [{ roleId: role.id, ...(at === 'plant' ? { plantId: s.org.plantId } : {}) }],
    });
  });
  return app.get(DbService).forTenant(tenantId, async (tx) => {
    const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, made.id));
    return (await app.get(AuthService).openSession(tx, tenantId, u)).accessToken;
  });
};

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  s = (await http().post('/__test/reset')).body;
  tenantId = (await app.get(AuthService).principal(s.token)).tenantId;
});

describe('a right held for one plant reaches that plant only (BACKEND-SHARED-01)', () => {
  test('settings: the plant\'s value, never the whole tenant\'s', async () => {
    const plant = api(await userWith('Plantset', ['settings_manage', 'settings_read']));
    const tenantWide = await plant.put('/settings/auth.login_max_failures', { value: 1000 });
    expect([tenantWide.status, tenantWide.body.message]).toEqual([403, 'You do not have the right to change this setting for all companies (settings_manage)']);
    const own = await plant.put('/settings/purchasing.default_gst_percent', { value: 12, plantId: s.org.plantId });
    expect([own.status, own.body.data?.value]).toEqual([200, 12]);
    expect((await plant.put('/settings/purchasing.default_gst_percent', { value: 12, companyId: s.org.companyId })).status).toBe(403);
    // The whole tenant's holder sets it for everyone
    expect((await api(s.token).put('/settings/auth.login_max_failures', { value: 20 })).status).toBe(200);
  });

  test('approval rules: the plant\'s rule, not one for every company; one of every company not changed from a plant', async () => {
    const plant = api(await userWith('Plantrules', ['workflow_manage']));
    const step = [{ label: 'Purchase head', permission: 'purchaseOrder_approve' }];
    const everyone = await plant.post('/approval-rules', { docType: 'PO', name: 'All POs', steps: step });
    expect([everyone.status, everyone.body.message]).toEqual([403, 'You do not have the right to set approval rules for all companies (workflow_manage)']);
    const own = await plant.post('/approval-rules', { docType: 'PO', name: 'This plant\'s POs', plantId: s.org.plantId, steps: step });
    expect(own.status).toBe(201);
    const wide = (await api(s.token).post('/approval-rules', { docType: 'PO', name: 'Big POs', minAmount: 100000, steps: step })).body.data;
    expect((await plant.patch(`/approval-rules/${wide.id}`, { name: 'Mine now', plantId: s.org.plantId })).status).toBe(403);
    expect((await plant.post(`/approval-rules/${wide.id}/status`, { status: 0 })).status).toBe(403);
  });

  test('the organisation: no new company from a plant, no other plant\'s change', async () => {
    const plant = api(await userWith('Plantorg', ['org_manage']));
    expect((await plant.post('/org/companies', { code: 'NEWCO', name: 'New Co' })).status).toBe(403);
    expect((await plant.post('/org/plants', { companyId: s.org.companyId, code: 'P9', name: 'Another' })).status).toBe(403);
    const renamed = await plant.patch(`/org/plants/${s.org.plantId}`, { name: 'Renamed plant' });
    expect([renamed.status, renamed.body.data?.name]).toEqual([200, 'Renamed plant']);
  });
});

describe('the platform\'s approval-rule routes check as the screens do (BACKEND-SHARED-02)', () => {
  test('a typed right not on the catalogue, an "_own" right, a two-step MR rule: refused', async () => {
    const admin = api(s.token);
    const typo = await admin.post('/approval-rules', { docType: 'PO', name: 'CFO', steps: [{ label: 'CFO', permission: 'po_aprove' }] });
    expect(typo.status).toBe(422);
    expect((await admin.post('/approval-rules', { docType: 'PO', name: 'Own', steps: [{ label: 'Own', permission: 'purchaseOrder_approve_own' }] })).status).toBe(422);
    const twoStep = await admin.post('/approval-rules', { docType: 'MR', name: 'Two', steps: [{ label: 'A', permission: 'materialRequisition_approve' }, { label: 'B', permission: 'materialRequisition_approve' }] });
    expect([twoStep.status, twoStep.body.message]).toEqual([422, 'An MR takes one approval step: the MR screens can\'t decide a second one, so MRs would stay waiting']);
  });
});

describe('settings and names refused in words', () => {
  test('the default GST % is a rate slab: 7 refused, 40 taken (BACKEND-SHARED-06)', async () => {
    const admin = api(s.token);
    expect((await admin.put('/settings/purchasing.default_gst_percent', { value: 7 })).status).toBe(422);
    expect((await admin.put('/settings/purchasing.default_gst_percent', { value: 40 })).body.data?.value).toBe(40);
  });

  test('an organisation name missing or not text: a 422, not a 500 (BACKEND-SHARED-16)', async () => {
    const admin = api(s.token);
    const noName = await admin.post('/org/plants', { companyId: s.org.companyId, code: 'P2' });
    expect([noName.status, noName.body.message]).toEqual([422, 'The plant needs a name']);
    expect((await admin.patch(`/org/plants/${s.org.plantId}`, { name: 123 })).status).toBe(422);
    expect((await admin.post('/org/companies', { code: 'CO2' })).status).toBe(422);
  });
});
