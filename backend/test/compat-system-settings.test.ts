/**
 * The System Settings screen's API (compat inventory/system-settings): every setting a person changes, for all
 * companies, a company or a plant, with the control its schema calls for; saves checked by SettingsService and audited;
 * the rights for each level; and every defined setting is either shown or left out on purpose.
 */
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { isLeftOut, SHOWN } from '../src/compat/inventory/stock/compat-system-settings.controller';
import { SettingsService } from '../src/core/settings/settings.service';
import { DbService } from '../src/db/db.service';
import * as schema from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { MANUFACTURING } from '../src/modules/production/manufacturing-settings.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
type Session = { token: string; org: { companyId: string; plantId: string } };
let s: Session;
let tenantId: string;
const PATH = '/compat/admin/inventory/system-settings';
const L = (uuid: string) => legacyId(uuid) as string;
const BATCH = 'receiving.batch_required';
const RFQ = 'purchasing.rfq_by_item_type';

const as = (token: string) => ({
  get: (query: Record<string, unknown> = {}) => http().get(PATH).query(query).set('Authorization', `Bearer ${token}`),
  put: (key: string, body: object) => http().put(`${PATH}/${key}`).set('Authorization', `Bearer ${token}`).send(body),
  clear: (key: string, query: Record<string, unknown> = {}) => http().delete(`${PATH}/${key}`).query(query).set('Authorization', `Bearer ${token}`),
});
const admin = () => as(s.token);
const company = () => ({ companyId: L(s.org.companyId) });
const plant = () => ({ plantId: L(s.org.plantId) });
const rowOf = async (key: string, query: Record<string, unknown> = {}) => {
  const res = await admin().get(query);
  expect(res.status).toBe(200);
  return (res.body.data.settings as Record<string, unknown>[]).find((r) => r.key === key) as Record<string, any>;
};
const inTenant = async <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0], who: Awaited<ReturnType<AuthService['principal']>>) => Promise<T>) => {
  const who = await app.get(AuthService).principal(s.token);
  return app.get(DbService).inContext({ tenantId, userId: who.userId }, (ctx) => work(ctx, who));
};
/** A user holding only these rights, tenant-wide or for one company or plant */
const userWith = async (name: string, permissions: string[], at: { companyId?: string; plantId?: string } = {}) => {
  const made = await inTenant(async (ctx, who) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `${name} role`, permissions });
    return app.get(UsersService).create(ctx, who, { name, userName: name.toLowerCase(), email: `patelaryan2707+a4-${name.toLowerCase()}@gmail.com`, roles: [{ roleId: role.id, ...at }] });
  });
  return app.get(DbService).forTenant(tenantId, async (tx) => {
    const [u] = await tx.select({ id: schema.users.id, tokenVersion: schema.users.tokenVersion }).from(schema.users).where(eq(schema.users.id, made.id));
    return (await app.get(AuthService).openSession(tx, tenantId, u)).accessToken;
  });
};

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  s = (await http().post('/__test/reset')).body;
  tenantId = (await app.get(AuthService).principal(s.token)).tenantId;
});

describe('the list', () => {
  test('every defined setting is shown or left out on purpose, and internal keys never appear', async () => {
    const defined = app.get(SettingsService).definitions().map((d) => d.key);
    expect(defined.filter((k) => !(k in SHOWN) && !isLeftOut(k))).toEqual([]);
    const res = await admin().get();
    const keys = (res.body.data.settings as { key: string }[]).map((r) => r.key);
    expect(keys).toEqual(Object.keys(SHOWN));
    expect(keys).toContain(RFQ);
    expect(keys.filter((k) => k.startsWith('code_pattern.') || k === 'production.process_inks')).toEqual([]);
  });

  test('the control follows the value, from the schema: limits, choices in words, default', async () => {
    expect(await rowOf(MANUFACTURING.stepTolerancePct)).toMatchObject({ control: 'number', min: 0, max: 100, whole: false, value: 0, default: 0, from: 'default' });
    expect(await rowOf('production.max_over_order')).toMatchObject({ control: 'number', min: 0, max: 1000000, whole: true });
    expect(await rowOf(BATCH)).toMatchObject({ control: 'yesNo', value: false, default: false });
    expect(await rowOf('masters.time_zone')).toMatchObject({ control: 'text', value: 'Asia/Kolkata' });
    expect(await rowOf('mail.reply_to')).toMatchObject({ control: 'text', nullable: true, value: null });
    const over = await rowOf(MANUFACTURING.overAllowance);
    expect(over.control).toBe('choice');
    expect(over.choices.map((c: { value: string }) => c.value)).toEqual(['warn', 'approve', 'block']);
    const res = await admin().get();
    for (const r of res.body.data.settings as { control: string; choices?: { value: string; label: string }[] }[]) {
      if (r.control === 'choice') for (const c of r.choices ?? []) expect(c.label).not.toBe(c.value);
    }
  });

  test('a value set at a level is cleared: the wider one reads again, audited; several-value settings save whole', async () => {
    const INK = 'production.ink_rates';
    const before = (await rowOf(INK, plant())).value;
    const saved = await admin().put(INK, { ...plant(), value: { ...before, coatedGsm: 1.5, uncoatedQualities: ['Maplitho', 'Bond'] } });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ control: 'form', from: 'plant', clearable: true, value: { coatedGsm: 1.5 } });
    expect((await admin().put(INK, { ...plant(), value: { ...before, coatedGsm: 'lots' } })).status).toBe(400);
    const cleared = await admin().clear(INK, plant());
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ from: 'default', clearable: false, value: before });
    expect((await admin().clear('code_pattern.supplier')).status).toBe(404);
    expect((await admin().clear(INK, { plantId: 'a'.repeat(24) })).status).toBe(404);
    const alerts = await admin().put('mail.alert_emails', { ...company(), value: { purchase: ['patelaryan2707+alert@gmail.com'], artwork: [], processSteps: [] } });
    expect(alerts.body.data.value.purchase).toEqual(['patelaryan2707+alert@gmail.com']);
    expect((await admin().put('mail.alert_emails', { ...company(), value: { purchase: ['not an email'], artwork: [], processSteps: [] } })).status).toBe(400);
  });

  test('the levels: all companies, the company, its plant; the first company by default', async () => {
    const res = await admin().get();
    expect(res.body.data.levels.map((l: { kind: string }) => l.kind)).toEqual(['tenant', 'company', 'plant']);
    expect(res.body.data.level).toMatchObject({ kind: 'company', companyId: L(s.org.companyId), plantId: null });
    expect((await admin().get({ level: 'tenant' })).body.data.level.kind).toBe('tenant');
    expect((await admin().get(plant())).body.data.level.kind).toBe('plant');
  });

  test('where a setting may not be set the row says where it may; unknown ids are 404', async () => {
    expect(await rowOf('auth.password_min_length')).toMatchObject({ canChange: false, setUnder: 'All companies' });
    expect(await rowOf('auth.password_min_length', { level: 'tenant' })).toMatchObject({ canChange: true, setUnder: null });
    expect(await rowOf(RFQ, plant())).toMatchObject({ canChange: false, setUnder: 'All companies or a company' });
    expect(await rowOf(BATCH, plant())).toMatchObject({ canChange: true });
    // Read without a company by the order form: a company's value would do nothing
    expect(await rowOf('orders.max_days_back')).toMatchObject({ canChange: false, setUnder: 'All companies' });
    expect((await admin().get({ plantId: 'b'.repeat(24) })).status).toBe(404);
    expect((await admin().get({ plantId: '11111111-1111-4111-8111-111111111111' })).status).toBe(404);
    expect((await admin().get({ companyId: '11111111-1111-4111-8111-111111111111' })).status).toBe(404);
  });
});

describe('saving', () => {
  test('a company value and a plant value: each read at its level, the plant wins, the default stays shown', async () => {
    const saved = await admin().put(BATCH, { value: true, ...company() });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ key: BATCH, value: true, from: 'company', default: false });
    expect(await rowOf(BATCH, plant())).toMatchObject({ value: true, from: 'company' });
    expect((await admin().put(BATCH, { value: false, ...plant() })).body.data).toMatchObject({ value: false, from: 'plant' });
    expect(await rowOf(BATCH, company())).toMatchObject({ value: true, from: 'company' });
    await inTenant(async (ctx) => {
      expect((await app.get(SettingsService).get(ctx, BATCH, { plantId: s.org.plantId })).value).toBe(false);
    });
  });

  test('all companies: no ids, a value read at every level below', async () => {
    expect((await admin().put('auth.password_min_length', { value: 10 })).body.data).toMatchObject({ value: 10, from: 'tenant' });
    expect(await rowOf('auth.password_min_length', plant())).toMatchObject({ value: 10, from: 'tenant' });
  });

  test('each save is audited with from and to', async () => {
    await admin().put(MANUFACTURING.overAllowance, { value: 'block', ...company() });
    const rows = await inTenant((ctx) => ctx.tx.select().from(schema.changeLog).where(eq(schema.changeLog.docType, 'SETTING')));
    expect(rows.length).toBe(1);
    expect(JSON.stringify(rows[0])).toContain(MANUFACTURING.overAllowance);
    expect(JSON.stringify(rows[0])).toContain('block');
  });

  test('refusals are the schema\'s and SettingsService\'s words, and nothing is saved', async () => {
    const big = await admin().put(MANUFACTURING.stepTolerancePct, { value: 101, ...company() });
    expect(big.status).toBe(400);
    expect(big.body.message).toContain('How much an operation may take');
    expect((await admin().put(MANUFACTURING.overAllowance, { value: 'maybe', ...company() })).status).toBe(400);
    expect((await admin().put(MANUFACTURING.stepTolerancePct, { ...company() })).status).toBe(400);
    expect((await admin().put('masters.time_zone', { value: 'Mars/Base' })).body.message).toContain('must be a time zone');
    const level = await admin().put(RFQ, { value: false, ...plant() });
    expect(level.status).toBe(400);
    expect(level.body.message).toContain("can't be set for a plant");
    expect(await rowOf(MANUFACTURING.stepTolerancePct)).toMatchObject({ value: 0, from: 'default' });
  });

  test('a key not on the screen is refused, even a real one; an unknown plant is 404', async () => {
    expect((await admin().put('production.process_inks', { value: {} })).status).toBe(404);
    expect((await admin().put('code_pattern.item', { value: 'X' })).status).toBe(404);
    expect((await admin().put('no.such.key', { value: 1 })).status).toBe(404);
    expect((await admin().put(BATCH, { value: true, plantId: '11111111-1111-4111-8111-111111111111' })).status).toBe(404);
  });

  test('a plant of another company is refused', async () => {
    const other = await inTenant(async (ctx) => (await ctx.tx.insert(schema.companies).values({ tenantId, code: 'OT', name: 'Other Co' }).returning())[0]);
    const res = await admin().put(BATCH, { value: true, companyId: L(other.id), ...plant() });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('another company');
  });

  test('the QC skip categories: picked as the screen holds ids, kept as ids, unknown ones refused, a nullable text cleared', async () => {
    const category = await inTenant(async (ctx) => (await ctx.tx.insert(schema.categories).values({ tenantId, code: 'BX', name: 'Box' }).returning())[0]);
    const before = await rowOf(MANUFACTURING.fgQcSkipCategories);
    expect(before).toMatchObject({ control: 'multiPick', value: [] });
    expect(before.choices).toEqual([{ value: L(category.id), label: 'Box' }]);
    const saved = await admin().put(MANUFACTURING.fgQcSkipCategories, { value: [L(category.id)], ...company() });
    expect(saved.status).toBe(200);
    expect(saved.body.data.value).toEqual([L(category.id)]);
    await inTenant(async (ctx) => {
      expect((await app.get(SettingsService).get(ctx, MANUFACTURING.fgQcSkipCategories, { companyId: s.org.companyId })).value).toEqual([category.id]);
    });
    expect((await admin().put(MANUFACTURING.fgQcSkipCategories, { value: ['11111111-1111-4111-8111-111111111111'], ...company() })).status).toBe(404);
    expect((await admin().put(MANUFACTURING.fgQcSkipCategories, { value: ['a'.repeat(24)], ...company() })).status).toBe(404);
    expect((await admin().put('mail.reply_to', { value: 'not an email', ...company() })).status).toBe(400);
    expect((await admin().put('mail.reply_to', { value: 'patelaryan2707+buyer@gmail.com', ...company() })).body.data.value).toBe('patelaryan2707+buyer@gmail.com');
    expect((await admin().put('mail.reply_to', { value: null, ...company() })).body.data.value).toBeNull();
  });
});

describe('rights', () => {
  test('no right: 403; settings_read only: sees, canChange false everywhere, a save 403', async () => {
    const none = await userWith('Nobody', ['item_read']);
    expect((await as(none).get()).status).toBe(403);
    const reader = await userWith('Reader', ['settings_read']);
    const res = await as(reader).get();
    expect(res.status).toBe(200);
    expect(res.body.data.mayChange).toBe(false);
    expect((res.body.data.settings as { canChange: boolean }[]).filter((r) => r.canChange)).toEqual([]);
    expect((await as(reader).put(BATCH, { value: true, ...company() })).status).toBe(403);
  });

  test('a right for one plant does not reach its company or all companies, and a company right not all companies', async () => {
    const plantUser = await userWith('PlantUser', ['settings_read', 'settings_manage'], { companyId: s.org.companyId, plantId: s.org.plantId });
    const page = (await as(plantUser).get()).body.data;
    expect(page.levels.map((l: { kind: string }) => l.kind)).toEqual(['plant']);
    expect(page.level.kind).toBe('plant');
    expect((await as(plantUser).get({ level: 'tenant' })).status).toBe(403);
    expect((await as(plantUser).get(company())).status).toBe(403);
    expect((await as(plantUser).put(BATCH, { value: true, ...plant() })).status).toBe(200);
    expect((await as(plantUser).put(BATCH, { value: true, ...company() })).status).toBe(403);
    expect((await as(plantUser).put(BATCH, { value: true })).status).toBe(403);

    const companyUser = await userWith('CompanyUser', ['settings_read', 'settings_manage'], { companyId: s.org.companyId });
    expect((await as(companyUser).put(BATCH, { value: true, ...company() })).status).toBe(200);
    expect((await as(companyUser).put(BATCH, { value: true, ...plant() })).status).toBe(200);
    expect((await as(companyUser).put('auth.password_min_length', { value: 9 })).status).toBe(403);
  });
});
