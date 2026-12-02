/**
 * The schema audit's fixes (2026-11-23, SCHEMA-*) and the masters they made (MASTERS-04/15, BUYING-07, JOBCARD-PLANNING-16,
 * ARTWORK-JOBSHEET-20, MANUFACTURING-16), on a database migrated from scratch: the new keys, checks and indexes are there;
 * an employee's role, payment terms and modes of transport come from the Reasons master; prepress checks from Process
 * Options (a rename keeps the check done); the Process Master's press and rework flags; a machine's department name
 * follows its rename.
 */
import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Principal } from '../src/core/authz/authz';
import { DomainError } from '../src/core/domain-error';
import { Ctx, DbService } from '../src/db/db.service';
import { suppliers } from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { FloorPeopleService } from '../src/modules/masters/floor-people.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OperationTypesService } from '../src/modules/masters/operation-types.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { prepressChecksOf } from '../src/modules/masters/process-option-views';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { ReasonsService } from '../src/modules/masters/reasons.service';
import { PaymentTermsService } from '../src/modules/masters/payment-terms.service';
import { addTemplate } from './fixtures/payment-terms';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { paymentTermsChecked, transportModeChecked, transportModeLabelOf, transportModesList } from '../src/modules/purchasing/terms-views';
import { DepartmentsService } from '../src/modules/users/people-masters.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let who: Principal;
let org: { companyId: string; plantId: string };

const inT = <T>(work: (ctx: Ctx) => Promise<T>) => app.get(DbService).inContext({ tenantId: who.tenantId, userId: who.userId }, work);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error) => (e instanceof DomainError ? e.message : e.message));

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  const reset = (await http().post('/__test/reset')).body;
  org = reset.org;
  who = await app.get(AuthService).principal(reset.token);
});

describe('the database keeps what the code writes (SCHEMA-01/02/03/04/11/12/15/16)', () => {
  test('the new keys, checks and indexes are there, and the dead column is gone', async () => {
    const found = await inT(async (ctx) => {
      const cons = await ctx.tx.execute<{ conname: string }>(sql`select conname from pg_constraint where conname in (
        'stock_movements_stock_type', 'stock_balances_stock_type', 'mr_lines_decision', 'mr_lines_quantities', 'po_lines_status', 'machines_status',
        'fg_moves_order_fk', 'production_receipt_lines_item_fk', 'approval_decisions_request_fk', 'event_handler_runs_event_fk', 'material_issues_issued_to_fk',
        'customer_return_lines_batch_fk', 'review_awards_rfq_line_fk', 'operation_cards_corrects_fk', 'machines_place_kind')`);
      const idx = await ctx.tx.execute<{ indexname: string }>(sql`select indexname from pg_indexes where indexname in (
        'stock_movements_special', 'stock_balances_special', 'orders_received_artwork_lower', 'orders_received_customer_po_id', 'stock_transfers_to_location_idx',
        'process_options_tenant_kind_code', 'dispatch_lines_order_batch')`);
      const col = await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.columns where table_name = 'mr_lines' and column_name = 'reordered_qty'`);
      const deferred = await ctx.tx.execute<{ d: boolean }>(sql`select condeferrable as d from pg_constraint where conname = 'customer_return_lines_batch_fk'`);
      return { cons: cons.rows.map((r) => r.conname).sort(), idx: idx.rows.map((r) => r.indexname).sort(), col: col.rows[0].n, deferred: deferred.rows[0]?.d };
    });
    expect(found.cons).toHaveLength(15);
    expect(found.idx).toHaveLength(7);
    expect(found.col).toBe(0);
    expect(found.deferred).toBe(true);
  });
});

describe('lists from the Reasons master (MASTERS-04/15, BUYING-07, JOBCARD-PLANNING-16)', () => {
  test('an employee\'s role: the starting four by code or words, one the factory adds, an unknown one refused', async () => {
    const people = app.get(FloorPeopleService);
    const helper = await inT((ctx) => people.create(ctx, who, { name: 'Ramesh', plantId: org.plantId, role: 'Helper' }));
    expect(helper.role).toBe('helper');
    const plain = await inT((ctx) => people.create(ctx, who, { name: 'Suresh', plantId: org.plantId }));
    expect(plain.role).toBe('operator');
    expect(await refusal(inT((ctx) => people.create(ctx, who, { name: 'Mahesh', plantId: org.plantId, role: 'driver' })))).toMatch(/^A role is one of: Operator, Assistant operator, Helper, Supervisor/);
    await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'floor_role', code: 'DRIVER', label: 'Forklift driver' }));
    const driver = await inT((ctx) => people.create(ctx, who, { name: 'Mahesh', plantId: org.plantId, role: 'driver' }));
    expect(driver.role).toBe('driver');
  });

  test('payment terms: a supplier\'s typed terms kept as the code, other text refused, an older one\'s text kept; a new term the factory adds', async () => {
    const svc = app.get(SuppliersService);
    const base = { gstRegistrationType: 'unregistered', itemTypes: ['ink'] };
    const s = await inT((ctx) => svc.create(ctx, { ...base, name: 'Ink House', paymentTerms: '30 days' } as never));
    expect(s.paymentTerms).toBe('net_30');
    expect(await refusal(inT((ctx) => svc.create(ctx, { ...base, name: 'Ink Mart', paymentTerms: 'half payment' } as never)))).toMatch(/^Choose a Payment Terms Template from the list \(advance, cod/);
    // An older record's text (from before the list: migration 0216 made it inactive terms of its own) stays while the
    // supplier is changed otherwise
    const half = await inT((ctx) => addTemplate(app, ctx, 'half_payment', 'Half payment'));
    await inT((ctx) => app.get(PaymentTermsService).setTemplateStatus(ctx, half.id, 0));
    await inT((ctx) => ctx.tx.update(suppliers).set({ paymentTerms: 'half_payment' }).where(eq(suppliers.id, s.id)));
    expect((await inT((ctx) => svc.update(ctx, s.id, { city: 'Surat' } as never))).paymentTerms).toBe('half_payment');
    await inT((ctx) => addTemplate(app, ctx, 'net_120', 'Net 120 days', 120));
    expect(await inT((ctx) => paymentTermsChecked(ctx, 'net_120'))).toBe('net_120');
    expect(await inT((ctx) => paymentTermsChecked(ctx, 'net_30'))).toBe('net_30');
  });

  test('modes of transport: the starting six; one made inactive is refused for new use and kept where it is', async () => {
    expect((await inT((ctx) => transportModesList(ctx))).map((t) => t.value)).toEqual(['road', 'rail', 'air', 'sea', 'courier', 'other']);
    const reasons = app.get(ReasonsService);
    const sea = await inT((ctx) => reasons.create(ctx, { kind: 'transport_mode', code: 'SEA', label: 'Sea' }));
    await inT((ctx) => reasons.setStatus(ctx, sea.id, 0));
    expect(await refusal(inT((ctx) => transportModeChecked(ctx, 'sea')))).toBe('Mode of transport is one of: road, rail, air, courier, other');
    expect(await inT((ctx) => transportModeChecked(ctx, 'sea', 'sea'))).toBe('sea');
    // The PO's PDF and supplier page say the master's words (BUYING-07: was a typed road → Road list): the factory's own,
    // an inactive one kept, a code the master never had as it is
    await inT((ctx) => reasons.create(ctx, { kind: 'transport_mode', code: 'TEMPO', label: 'Tempo (local)' }));
    expect(await inT(async (ctx) => Promise.all(['tempo', 'road', 'sea', 'bullock_cart', null].map((v) => transportModeLabelOf(ctx, v)))))
      .toEqual(['Tempo (local)', 'Road', 'Sea', 'bullock_cart', null]);
  });
});

describe('prepress checks from Process Options (ARTWORK-JOBSHEET-20)', () => {
  test('the starting seven until the company adds one; a new one gets its own key; a rename keeps the key', async () => {
    expect((await inT((ctx) => prepressChecksOf(ctx))).map((c) => c.key)).toEqual(['dieline', 'dimensions', 'bleed', 'colours', 'resolution', 'fonts_barcode', 'overprint']);
    const options = app.get(ProcessOptionsService);
    const varnish = await inT((ctx) => options.create(ctx, { kind: 'prepress_check', name: 'Varnish layer' }));
    expect(varnish.code).toBe('varnish_layer');
    const after = await inT((ctx) => prepressChecksOf(ctx));
    expect(after.map((c) => c.key)).toEqual(['dieline', 'dimensions', 'bleed', 'colours', 'resolution', 'fonts_barcode', 'overprint', 'varnish_layer']);
    await inT((ctx) => options.update(ctx, varnish.id, { name: 'Varnish plate layer' }));
    expect((await inT((ctx) => prepressChecksOf(ctx))).find((c) => c.key === 'varnish_layer')?.label).toBe('Varnish plate layer');
  });
});

describe('the Process Master\'s press and rework flags (MANUFACTURING-16)', () => {
  test('Printing is the press and Packing reworks until the factory says otherwise', async () => {
    const types = app.get(OperationTypesService);
    const before = await inT((ctx) => types.catalogue(ctx));
    expect([before.def('printing').isPress, before.def('coating').isPress, before.reworkDefault()]).toEqual([true, false, 'packing']);
    await inT((ctx) => types.setNeeds(ctx, 'packing', { defaultRework: false }));
    await inT((ctx) => types.setNeeds(ctx, 'folding', { defaultRework: true }));
    await inT((ctx) => types.setNeeds(ctx, 'coating', { isPress: true }));
    const after = await inT((ctx) => types.catalogue(ctx));
    expect([after.def('coating').isPress, after.reworkDefault()]).toEqual([true, 'folding']);
    // Its needs stay as they were
    expect(after.def('coating').materials).toEqual(before.def('coating').materials);
  });

  test('one step reworks by default: ticking another takes it off the first', async () => {
    const types = app.get(OperationTypesService);
    await inT((ctx) => types.setNeeds(ctx, 'packing', { defaultRework: true }));
    expect((await inT((ctx) => types.catalogue(ctx))).list().filter((d) => d.defaultRework).map((d) => d.code)).toEqual(['packing']);
    await inT((ctx) => types.setNeeds(ctx, 'pasting', { defaultRework: true }));
    const after = await inT((ctx) => types.catalogue(ctx));
    expect(after.list().filter((d) => d.defaultRework).map((d) => d.code)).toEqual(['pasting']);
    expect(after.reworkDefault()).toBe('pasting');
  });
});

describe('a machine\'s department (SCHEMA-09)', () => {
  test('its name follows the department\'s rename', async () => {
    const dept = await inT((ctx) => app.get(DepartmentsService).create(ctx, { name: 'Printing' }));
    const m = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Heidelberg CD 102', departmentId: dept.id, plantId: org.plantId }));
    expect(m.department).toBe('Printing');
    await inT((ctx) => app.get(DepartmentsService).update(ctx, dept.id, { name: 'Press room' }));
    expect((await inT((ctx) => app.get(MachinesService).get(ctx, m.id))).department).toBe('Press room');
  });

  test('the machine keeps only the link (no copied name, 0194); the list shows and searches the master\'s name', async () => {
    const dept = await inT((ctx) => app.get(DepartmentsService).create(ctx, { name: 'Post Press' }));
    const m = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Polar 115', departmentId: dept.id, plantId: org.plantId }));
    const col = await inT((ctx) => ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from information_schema.columns where table_name = 'machines' and column_name = 'department'`));
    expect(col.rows[0].n).toBe(0);
    await inT((ctx) => app.get(DepartmentsService).update(ctx, dept.id, { name: 'Finishing' }));
    const list = await inT((ctx) => app.get(MachinesService).list(ctx, { q: 'finish' }));
    expect(list.data.map((r) => [r.code, r.department])).toEqual([[m.code, 'Finishing']]);
    // Taken off: no department, and the change record names it
    const off = await inT((ctx) => app.get(MachinesService).update(ctx, m.id, { departmentId: null }));
    expect([off.departmentId, off.department]).toEqual([null, null]);
  });
});

describe('a paper\'s Paper Type is a real link (SCHEMA-14)', () => {
  test('kept in items.paper_type_id with its key, never in the attributes; paper only', async () => {
    const fbb = await inT((ctx) => app.get(PaperTypesService).create(ctx, { name: 'FBB' }));
    const paper = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Cyber XL', gsm: 350, mill: 'ITC', widthIn: 25, lengthIn: 36 }, paperTypeId: fbb.id }));
    expect([paper.paperTypeId, 'paperTypeId' in paper.attributes]).toEqual([fbb.id, false]);
    const row = await inT((ctx) => ctx.tx.execute<{ paper_type_id: string; attributes: Record<string, unknown> }>(sql`select paper_type_id, attributes from items where id = ${paper.id}`));
    expect([row.rows[0].paper_type_id, row.rows[0].attributes.paperTypeId]).toEqual([fbb.id, undefined]);
    // The old place is refused, as is a Paper Type on what is not paper
    expect(await refusal(inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Duplex', gsm: 300, paperTypeId: fbb.id } })))).toMatch(/paperTypeId/);
    expect(await refusal(inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'packing', name: 'Carton', paperTypeId: fbb.id })))).toBe('Only a paper has a Paper Type');
    // Taken off, and the database refuses a type that is not in the master
    expect((await inT((ctx) => app.get(ItemsService).update(ctx, paper.id, { paperTypeId: null }))).paperTypeId).toBeNull();
    const bad = await inT((ctx) => ctx.tx.execute(sql`update items set paper_type_id = gen_random_uuid() where id = ${paper.id}`)).then(() => null, (e: Error) => `${e.message} ${(e as { cause?: Error }).cause?.message ?? ''}`);
    expect(bad).toMatch(/items_paper_type_fk/);
    const idx = await inT((ctx) => ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from pg_indexes where indexname = 'items_paper_type'`));
    expect(idx.rows[0].n).toBe(1);
  });
});
