/**
 * The core on a real PostgreSQL: organisation levels, number ranges, the document registry / lifecycle / flow,
 * change documents, business events and settings.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { z } from 'zod';
import { DomainError } from '../src/core/domain-error';
import { AuditService } from '../src/core/audit/audit.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { EventDispatcher, MAX_ATTEMPTS } from '../src/core/events/event-dispatcher';
import { EventMonitorService } from '../src/core/events/event-monitor.service';
import { OutboxService } from '../src/core/events/outbox.service';
import { NumberingService } from '../src/core/numbering/numbering.service';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { Ctx, DbService } from '../src/db/db.service';
import { startApp } from './helpers';

let app: INestApplication;
let owner: Pool;
let db: DbService;
let docs: DocumentService;
let numbering: NumberingService;
let org: OrgService;
let settings: SettingsService;
let audit: AuditService;
let events: EventDispatcher;
let tenantId: string;
let otherTenantId: string;
let companyId: string;
let plantId: string;

const inTenant = <T>(work: (ctx: Ctx) => Promise<T>, t = tenantId) => db.inContext({ tenantId: t }, work);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));

// Test document types: an order, and an SOB made from it
const orderLifecycle = defineLifecycle({
  initial: 'pending',
  closed: ['complete', 'cancelled'],
  actions: {
    complete: { from: ['pending'], to: 'complete' },
    cancel: { from: ['pending', 'complete'], to: 'cancelled', requiresReason: true, requiresNoOpenSuccessors: true },
  },
});

beforeAll(async () => {
  ({ app } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  docs = app.get(DocumentService);
  numbering = app.get(NumberingService);
  org = app.get(OrgService);
  settings = app.get(SettingsService);
  audit = app.get(AuditService);
  events = app.get(EventDispatcher);
  const types = app.get(DocumentTypeRegistry);
  types.register({ type: 'TORDER', label: 'Order', numberPattern: 'OR-{#}', readRights: ['orderreceivedreport_read'], lifecycle: orderLifecycle });
  types.register({ type: 'TSOB', label: 'SOB', numberPattern: 'SOB-{#}', readRights: ['salesOrderBooking_read'], lifecycle: orderLifecycle });
  types.register({ type: 'TPO', label: 'PO', numberPattern: 'PO/{FY}/{####}', readRights: ['purchaseOrder_read'], lifecycle: orderLifecycle });
  settings.define({ key: 'reorder_auto_approve', label: 'Approve re-order MRs at once', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
  settings.define({ key: 'company_only', label: 'A company-only setting', schema: z.number().int().min(0), default: 5, scopes: ['company'] });
  // Orchestration: when an order is completed, the "sales" module makes its SOB (as the current app does)
  events.on('TORDER.complete', 'sales.createSob', async (ctx, event) => {
    const [o] = (await ctx.tx.execute<{ company_id: string }>(`select company_id from documents where id = '${event.docId}'` as never)).rows;
    await docs.register(ctx, { id: randomUUID(), docType: 'TSOB', companyId: o.company_id, from: { id: event.docId as string } });
  });
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  [{ id: tenantId }, { id: otherTenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme'), ('bravo', 'Bravo') returning id`)).rows;
  ({ companyId, plantId } = await inTenant(async (ctx) => {
    const c = await org.createCompany(ctx, { code: 'ACME', name: 'Acme Cartons Pvt Ltd', gstin: '24AAACA1234A1ZQ' });
    const p = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad plant' });
    return { companyId: c.id, plantId: p.id };
  }));
});

describe('database guards', () => {
  test('every table holding a tenant\'s rows has row-level security, forced, with the tenant_isolation policy', async () => {
    const res = await owner.query(`
      select c.relname as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
             exists (select 1 from pg_policies p where p.tablename = c.relname and p.policyname = 'tenant_isolation') as policy
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and exists (select 1 from information_schema.columns k where k.table_schema = 'public' and k.table_name = c.relname and k.column_name = 'tenant_id')
      order by 1`);
    expect(res.rows.length).toBeGreaterThanOrEqual(14);
    expect(res.rows.filter((r) => !(r.enabled && r.forced && r.policy)).map((r) => r.table)).toEqual([]);
  });

  test('a row can\'t point at another tenant\'s row (composite keys), even by its id', async () => {
    const msg = await refusal(inTenant((ctx) => ctx.tx.execute(`insert into plants (tenant_id, company_id, code, name) values ('${otherTenantId}', '${companyId}', 'X', 'X')` as never), otherTenantId));
    expect(msg).toMatch(/violates foreign key constraint "plants_company_fk"/);
  });

  test('change documents are append-only for the app', async () => {
    const id = randomUUID();
    await inTenant((ctx) => docs.register(ctx, { id, docType: 'TORDER', companyId }));
    expect(await refusal(inTenant((ctx) => ctx.tx.execute(`update change_log set reason = 'rewritten'` as never)))).toMatch(/permission denied/);
    expect(await refusal(inTenant((ctx) => ctx.tx.execute(`delete from change_log` as never)))).toMatch(/permission denied/);
  });
});

describe('organisation levels', () => {
  test('company → plant → storage location, codes unique, GSTIN checked, state from the GSTIN', async () => {
    const s = await inTenant(async (ctx) => {
      await org.createStorageLocation(ctx, { plantId, code: 'STORE', name: 'Main store' });
      await org.createStorageLocation(ctx, { plantId, code: 'QC', name: 'Quarantine', kind: 'quarantine' });
      return org.structure(ctx);
    });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ code: 'ACME', stateCode: '24', timeZone: 'Asia/Kolkata', fyStartMonth: 4 });
    expect(s[0].plants[0].storageLocations.map((l) => [l.code, l.kind])).toEqual([['QC', 'quarantine'], ['STORE', 'store']]);
    expect(await refusal(inTenant((ctx) => org.createCompany(ctx, { code: 'ACME', name: 'Again' })))).toBe('A company with code ACME already exists');
    expect(await refusal(inTenant((ctx) => org.createCompany(ctx, { code: 'B2', name: 'B', gstin: '24ABC' })))).toBe('Not a valid GSTIN: 24ABC');
    expect(await refusal(inTenant((ctx) => org.createStorageLocation(ctx, { plantId, code: 'X', name: 'X', kind: 'roof' })))).toMatch(/kind is one of/);
    // Another tenant may use the same codes
    await inTenant((ctx) => org.createCompany(ctx, { code: 'ACME', name: 'Bravo\'s Acme' }), otherTenantId);
  });
});

describe('number ranges', () => {
  test('one after another, per company; a company\'s own pattern wins', async () => {
    const second = await inTenant((ctx) => org.createCompany(ctx, { code: 'ACME2', name: 'Acme Two' }));
    const take = (c: string) => inTenant((ctx) => numbering.next(ctx, { docType: 'TORDER', companyId: c }));
    expect([await take(companyId), await take(companyId), await take(second.id)]).toEqual(['OR-1', 'OR-2', 'OR-1']);
    await inTenant((ctx) => numbering.setPattern(ctx, { docType: 'TORDER', companyId: second.id, pattern: 'A2/{#####}' }));
    expect([await take(second.id), await take(companyId)]).toEqual(['A2/00002', 'OR-3']);
    expect(await refusal(inTenant((ctx) => numbering.setPattern(ctx, { docType: 'TORDER', pattern: 'OR-{YYYY}' })))).toMatch(/exactly one running number/);
  });

  test('the financial-year series starts again at 1 April (India time)', async () => {
    const at = (iso: string) => inTenant((ctx) => numbering.next(ctx, { docType: 'TPO', companyId, at: new Date(iso) }));
    expect(await at('2027-03-31T10:00:00Z')).toBe('PO/2026-27/0001');
    expect(await at('2027-03-31T18:29:00Z')).toBe('PO/2026-27/0002');
    expect(await at('2027-03-31T18:31:00Z')).toBe('PO/2027-28/0001');
  });

  test('40 documents at the same moment: 40 different numbers, no gaps; a rolled-back document gives its number back', async () => {
    const got = await Promise.all(Array.from({ length: 40 }, () => inTenant((ctx) => numbering.next(ctx, { docType: 'TORDER', companyId }))));
    expect(got.map((n) => Number(n.slice(3))).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    await refusal(inTenant(async (ctx) => { await numbering.next(ctx, { docType: 'TORDER', companyId }); throw new Error('saving the document failed'); }));
    expect(await inTenant((ctx) => numbering.next(ctx, { docType: 'TORDER', companyId }))).toBe('OR-41');
  });
});

describe('documents: lifecycle, flow, change documents, events', () => {
  test('register: number, first status, change document, event', async () => {
    const id = randomUUID();
    const d = await inTenant((ctx) => docs.register(ctx, { id, docType: 'TORDER', companyId, plantId }));
    expect(d).toEqual({ id, number: 'OR-1', label: 'OR-1', status: 'pending' });
    const history = await inTenant((ctx) => audit.history(ctx, id));
    expect(history.map((h) => [h.action, h.changes])).toEqual([['create', [{ field: 'status', from: null, to: 'pending' }, { field: 'number', from: null, to: 'OR-1' }]]]);
    expect((await owner.query(`select type, payload->>'number' as number from outbox_events where doc_id = $1`, [id])).rows).toEqual([{ type: 'TORDER.create', number: 'OR-1' }]);
  });

  test('a number typed for an import: used, refused when the type already has it, and skipped by the number range', async () => {
    const reg = (number?: string | null, docType = 'TORDER') => inTenant((ctx) => docs.register(ctx, { id: randomUUID(), docType, companyId, number }));
    expect((await reg('OR-2')).number).toBe('OR-2');
    expect(await refusal(reg(' OR-2 '))).toBe('Order number OR-2 is already used');
    expect(await refusal(reg('OR 9'))).toBe('A Order number is letters, digits, / _ . or -, up to 30 characters ("OR 9")');
    // Another type may have the same number; the range goes past the typed one
    expect((await reg('OR-2', 'TSOB')).number).toBe('OR-2');
    expect([(await reg()).number, (await reg()).number]).toEqual(['OR-1', 'OR-3']);
    const history = await owner.query(`select changes from change_log where action = 'create' and changes @> '[{"field": "number", "to": "OR-2"}]'::jsonb`);
    expect(history.rowCount).toBe(2);
  });

  test('orchestration: completing the order makes its SOB through the event, linked in the document flow', async () => {
    const orderId = randomUUID();
    await inTenant((ctx) => docs.register(ctx, { id: orderId, docType: 'TORDER', companyId }));
    await inTenant((ctx) => docs.transition(ctx, { id: orderId, action: 'complete' }));
    // Nothing made yet: the SOB comes from the event handler, after the order's transaction committed
    expect((await inTenant((ctx) => docs.flow(ctx, orderId)))).toEqual([]);
    expect(await events.drain()).toMatchObject({ done: 3, retried: 0, failed: 0 }); // order create, order complete, SOB create
    const flow = await inTenant((ctx) => docs.flow(ctx, orderId));
    expect(flow.map((f) => [f.docType, f.number, f.status, f.relation, f.depth])).toEqual([['TSOB', 'SOB-1', 'pending', 'created_from', 1]]);
    // Each handler runs once per event: draining again makes nothing new
    await events.drain();
    expect((await owner.query(`select count(*)::int as n from documents where doc_type = 'TSOB'`)).rows[0].n).toBe(1);
  });

  test('cancel is refused while a document made from it is open, with the reason; allowed afterwards', async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await inTenant(async (ctx) => {
      await docs.register(ctx, { id: a, docType: 'TORDER', companyId });
      await docs.register(ctx, { id: b, docType: 'TSOB', companyId, from: { id: a } });
      await docs.register(ctx, { id: c, docType: 'TSOB', companyId, from: { id: b, relation: 'amends' } });
    });
    const flowB = await inTenant((ctx) => docs.flow(ctx, b));
    expect(flowB.map((f) => [f.number, f.depth])).toEqual([['OR-1', -1], ['SOB-2', 1]]);
    expect(await refusal(inTenant((ctx) => docs.transition(ctx, { id: a, action: 'cancel' })))).toBe('A reason is required to cancel OR-1');
    expect(await refusal(inTenant((ctx) => docs.transition(ctx, { id: a, action: 'cancel', reason: 'client dropped' }))))
      .toBe("Can't cancel OR-1: SOB-1 (pending), SOB-2 (pending) are still open. Deal with them first.");
    await inTenant(async (ctx) => {
      await docs.transition(ctx, { id: c, action: 'cancel', reason: 'client dropped' });
      await docs.transition(ctx, { id: b, action: 'cancel', reason: 'client dropped' });
    });
    expect(await inTenant((ctx) => docs.transition(ctx, { id: a, action: 'cancel', reason: 'client dropped' }))).toMatchObject({ status: 'cancelled' });
    const history = await inTenant((ctx) => audit.history(ctx, a));
    expect(history.at(-1)).toMatchObject({ action: 'cancel', reason: 'client dropped', changes: [{ field: 'status', from: 'pending', to: 'cancelled' }] });
    expect(await refusal(inTenant((ctx) => docs.transition(ctx, { id: a, action: 'complete' })))).toBe("Can't complete OR-1: it is cancelled");
  });

  test('another tenant can\'t see or move this tenant\'s documents', async () => {
    const id = randomUUID();
    await inTenant((ctx) => docs.register(ctx, { id, docType: 'TORDER', companyId }));
    expect(await refusal(inTenant((ctx) => docs.transition(ctx, { id, action: 'complete' }), otherTenantId))).toBe('Document not found');
  });
});

describe('business events: order', () => {
  test('events saved in one transaction are handled in the order they were saved (they share its timestamp)', async () => {
    const seen: string[] = [];
    for (const type of ['ORDERTEST.a', 'ORDERTEST.b', 'ORDERTEST.c', 'ORDERTEST.d', 'ORDERTEST.e']) {
      events.on(type, `test.${type}`, async () => { seen.push(type); });
    }
    const outbox = app.get(OutboxService);
    await inTenant(async (ctx) => {
      for (const type of ['ORDERTEST.e', 'ORDERTEST.a', 'ORDERTEST.d', 'ORDERTEST.b', 'ORDERTEST.c']) await outbox.publish(ctx, { type });
    });
    await events.drain();
    expect(seen).toEqual(['ORDERTEST.e', 'ORDERTEST.a', 'ORDERTEST.d', 'ORDERTEST.b', 'ORDERTEST.c']);
  });
});

describe('business events: retries', () => {
  test('a failing handler: its effects undone, retried with a wait, failed after the last attempt; a rolled-back change sends no event', async () => {
    let calls = 0;
    events.on('TPO.complete', 'test.alwaysFails', async (ctx) => {
      calls += 1;
      await ctx.tx.execute(`insert into settings (tenant_id, key, value) values ('${ctx.tenantId}', 'reorder_auto_approve', 'true')` as never);
      throw new Error('supplier portal down');
    });
    const id = randomUUID();
    await inTenant((ctx) => docs.register(ctx, { id, docType: 'TPO', companyId }));
    await inTenant((ctx) => docs.transition(ctx, { id, action: 'complete' }));
    await refusal(inTenant(async (ctx) => { await docs.transition(ctx, { id: randomUUID(), action: 'complete' }); }));

    expect(await events.drain()).toMatchObject({ retried: 1 });
    const ev = (await owner.query(`select status, attempts, last_error, run_after > now() as waits from outbox_events where type = 'TPO.complete'`)).rows;
    expect(ev).toEqual([{ status: 'pending', attempts: 1, last_error: 'supplier portal down', waits: true }]);
    // The handler's own write was rolled back with it
    expect((await owner.query(`select count(*)::int as n from settings`)).rows[0].n).toBe(0);

    for (let i = 1; i < MAX_ATTEMPTS; i += 1) {
      await owner.query(`update outbox_events set run_after = now() where type = 'TPO.complete'`);
      await events.drain();
    }
    expect((await owner.query(`select status, attempts from outbox_events where type = 'TPO.complete'`)).rows[0]).toEqual({ status: 'failed', attempts: MAX_ATTEMPTS });
    expect(calls).toBe(MAX_ATTEMPTS);
  });
});

describe('the event monitor (robustness check 2026-11-03)', () => {
  test('a failed event is seen with its error and sent again; once its cause is gone it goes through; a done one is not sent twice', async () => {
    const monitor = app.get(EventMonitorService);
    let down = true;
    let calls = 0;
    events.on('TMON.ping', 'test.portal', async () => {
      calls += 1;
      if (down) throw new Error('supplier portal down');
    });
    const id = await inTenant((ctx) => app.get(OutboxService).publish(ctx, { type: 'TMON.ping', payload: { po: 'PO-1' } }));
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      await owner.query(`update outbox_events set run_after = now() where id = $1`, [id]);
      await events.drain();
    }
    expect(await inTenant((ctx) => monitor.summary(ctx))).toMatchObject({ failed: 1, retrying: 0, maxAttempts: MAX_ATTEMPTS });
    const failed = (await inTenant((ctx) => monitor.list(ctx, { view: 'failed' }))).data;
    expect(failed.map((e) => [e.id, e.type, e.attempts, e.lastError])).toEqual([[id, 'TMON.ping', MAX_ATTEMPTS, 'supplier portal down']]);
    // Another tenant sees none of it
    expect((await inTenant((ctx) => monitor.list(ctx, { view: 'failed' }), otherTenantId)).data).toEqual([]);

    // The cause gone, sent again: it goes through once, its change document says so
    down = false;
    expect(await inTenant((ctx) => monitor.retry(ctx, id, 'portal back'))).toMatchObject({ status: 'pending', alreadyHandled: [] });
    expect(await events.drain()).toMatchObject({ done: 1 });
    expect(calls).toBe(MAX_ATTEMPTS + 1);
    expect((await inTenant((ctx) => monitor.list(ctx, { view: 'done' }))).data.find((e) => e.id === id)?.handled).toEqual(['test.portal']);
    expect(await refusal(inTenant((ctx) => monitor.retry(ctx, id)))).toBe('That TMON.ping event is done: only a failed event is sent again');
    expect((await owner.query(`select reason from change_log where doc_type = 'OUTBOX_EVENT' and doc_id = $1`, [id])).rows).toEqual([{ reason: 'portal back' }]);
    expect(await refusal(inTenant((ctx) => monitor.list(ctx, { view: 'lost' })))).toBe('The view is one of: failed, retrying, stuck, done');
  });
});

describe('settings', () => {
  test('plant → company → tenant → default; a plant id alone is enough; checked when set; changes recorded', async () => {
    const get = (scope = {}) => inTenant((ctx) => settings.get(ctx, 'reorder_auto_approve', scope));
    expect(await get({ plantId })).toEqual({ value: false, from: 'default' });
    await inTenant((ctx) => settings.set(ctx, 'reorder_auto_approve', true));
    expect(await get({ plantId })).toEqual({ value: true, from: 'tenant' });
    await inTenant((ctx) => settings.set(ctx, 'reorder_auto_approve', false, { companyId }));
    expect(await get({ plantId })).toEqual({ value: false, from: 'company' });
    await inTenant((ctx) => settings.set(ctx, 'reorder_auto_approve', true, { plantId }));
    expect(await get({ plantId })).toEqual({ value: true, from: 'plant' });
    expect(await get({ companyId })).toEqual({ value: false, from: 'company' });

    expect(await refusal(inTenant((ctx) => settings.set(ctx, 'reorder_auto_approve', 'yes')))).toMatch(/Approve re-order MRs at once: /);
    expect(await refusal(inTenant((ctx) => settings.set(ctx, 'company_only', 3)))).toBe("A company-only setting can't be set for a tenant (only: company)");
    expect(await refusal(inTenant((ctx) => settings.get(ctx, 'no_such_setting')))).toBe('Unknown setting no_such_setting');
    const changes = (await owner.query(`select changes from change_log where doc_type = 'SETTING' order by seq`)).rows.map((r) => r.changes[0].to);
    expect(changes).toEqual([true, false, true]);
  });
});
