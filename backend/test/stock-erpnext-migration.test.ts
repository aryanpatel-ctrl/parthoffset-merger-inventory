/**
 * Migrations 0229–0233 (package P4: Stock Settings, Stock Entry Type, Stock Entry, Stock Reconciliation) on a database
 * unlike dev's: a throwaway database migrated up to 0228, filled with what live may have (two companies, one with a
 * closed stock period, an open window set for a company and for a plant, roles with the old rights, stock adjustments
 * of every type with their lines, approvals and ledger rows, a stock count's adjustment, a stock transfer, an ADJ
 * approval rule), then 0229–0233 applied statement by statement. Checked: the closed period is Stock Frozen Up To and
 * the window Freeze Stocks Older Than (Days); the rights given; the increases and decreases are Stock Entries with the
 * same ids, numbers, lines, approvals and ledger source; the rest Stock Reconciliations with their purpose; the
 * standard Stock Entry Types; the transfer names its type; the ledger's new movement types are accepted.
 */
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';

const DRIZZLE = path.join(__dirname, '..', 'drizzle');
let adminUrl: string;
let dbName: string;
let pool: Pool;
let dir: string;
let tenant: string;
const ids: Record<string, string> = {};

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await pool.query(text, params)).rows as T[];

/** A stock adjustment as the old platform kept it: its registry row, head, lines, posting and approval */
const adjustment = async (key: string, o: { type: string; status: string; number: string; lines: { qty: number; rate: number; loc: string; item: string }[]; countId?: string }) => {
  const id = randomUUID();
  ids[key] = id;
  await q(`insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id) values ($1, $2, 'ADJ', $3, $4, $5, $6)`, [id, tenant, o.number, o.status, ids.c1, ids.p1]);
  let postingDoc: string | null = null;
  if (o.status === 'posted') {
    postingDoc = randomUUID();
    await q(`insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id) values ($1, $2, 'MATDOC', $3, 'posted', $4, $5)`, [postingDoc, tenant, `MD-${o.number}`, ids.c1, ids.p1]);
    await q(`insert into material_documents (id, tenant_id, company_id, posting_date, moment, reference_doc_id) values ($1, $2, $3, '2026-10-05', '2026-10-05T10:00:00Z', $4)`, [postingDoc, tenant, ids.c1, id]);
  }
  await q(`insert into stock_adjustments (id, tenant_id, company_id, plant_id, adjustment_type, reason_id, posting_date, count_id, submitted_value, posted_value, posting_doc_id)
           values ($1, $2, $3, $4, $5, $6, '2026-10-05', $7, 100, $8, $9)`, [id, tenant, ids.c1, ids.p1, o.type, ids.reason, o.countId ?? null, o.status === 'posted' ? 100 : null, postingDoc]);
  for (const [i, l] of o.lines.entries()) {
    const lineId = randomUUID();
    ids[`${key}.${i}`] = lineId;
    await q(`insert into stock_adjustment_lines (id, tenant_id, adjustment_id, line_no, item_id, storage_location_id, batch, stock_type, quantity, entry_quantity, entry_uom, system_qty, rate, value, given_rate)
             values ($1, $2, $3, $4, $5, $6, '', 'unrestricted', $7::numeric, $7::numeric, 'sheets', 1000, $8::numeric, abs($7::numeric) * $8::numeric, $9::numeric)`, [lineId, tenant, id, i + 1, ids[l.item], ids[l.loc], l.qty, l.rate, l.qty > 0 ? l.rate : null]);
    if (postingDoc) {
      await q(`insert into stock_movements (tenant_id, material_doc_id, line_no, movement_type, item_id, storage_location_id, plant_id, company_id, stock_type, quantity, value, entry_quantity, entry_uom, moment, source_doc_type, source_line_id)
               values ($1, $2, $3, $4, $5, $6, $7, $8, 'unrestricted', $9::numeric, $9::numeric * $10::numeric, $9::numeric, 'Sheets', '2026-10-05T10:00:00Z', 'ADJ', $11)`,
        [tenant, postingDoc, i + 1, l.qty > 0 ? 'adjustment_in' : 'adjustment_out', ids[l.item], ids[l.loc], ids.p1, ids.c1, l.qty, l.rate, lineId]);
    }
  }
  if (o.status !== 'draft') {
    await q(`insert into approval_requests (tenant_id, doc_id, steps, status) values ($1, $2, $3, $4)`,
      [tenant, id, JSON.stringify([{ label: 'Approve', permission: 'stockAdjustment_approve' }]), o.status === 'pending_approval' ? 'pending' : 'approved']);
  }
  await q(`insert into change_log (tenant_id, doc_type, doc_id, action, changes) values ($1, 'ADJ', $2, 'create', '[]')`, [tenant, id]);
};

beforeAll(async () => {
  const u = new URL(inject('ownerUrl'));
  u.pathname = '/postgres';
  adminUrl = u.toString();
  dbName = `p4stock_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  await admin.end();
  u.pathname = `/${dbName}`;
  pool = new Pool({ connectionString: u.toString(), max: 1 });
  dir = mkdtempSync(path.join(tmpdir(), 'p4stock-'));
  cpSync(DRIZZLE, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8'));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 229);
  writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
  await migrate(drizzle(pool), { migrationsFolder: dir });

  [{ id: tenant }] = await q<{ id: string }>(`insert into tenants (code, name) values ('old', 'Old') returning id`);
  // A second tenant with nothing in it: it gets its standard types too
  await q(`insert into tenants (code, name) values ('other', 'Other')`);
  [{ id: ids.c1 }] = await q<{ id: string }>(`insert into companies (tenant_id, code, name) values ($1, 'C1', 'Closed co') returning id`, [tenant]);
  [{ id: ids.c2 }] = await q<{ id: string }>(`insert into companies (tenant_id, code, name) values ($1, 'C2', 'Window co') returning id`, [tenant]);
  [{ id: ids.p1 }] = await q<{ id: string }>(`insert into plants (tenant_id, company_id, code, name) values ($1, $2, 'P1', 'Main') returning id`, [tenant, ids.c1]);
  [{ id: ids.p2 }] = await q<{ id: string }>(`insert into plants (tenant_id, company_id, code, name) values ($1, $2, 'P2', 'Other') returning id`, [tenant, ids.c2]);
  [{ id: ids.store }] = await q<{ id: string }>(`insert into storage_locations (tenant_id, plant_id, code, name) values ($1, $2, 'ST', 'Store') returning id`, [tenant, ids.p1]);
  [{ id: ids.shelf }] = await q<{ id: string }>(`insert into storage_locations (tenant_id, plant_id, code, name) values ($1, $2, 'SH', 'Shelf') returning id`, [tenant, ids.p1]);
  await q(`insert into units (tenant_id, code, label) values ($1, 'Sheets', 'Sheets') on conflict do nothing`, [tenant]);
  [{ id: ids.paper }] = await q<{ id: string }>(`insert into items (tenant_id, code, item_type, name, stock_uom) values ($1, 'X-1', 'other', 'Board', 'Sheets') returning id`, [tenant]);
  [{ id: ids.reason }] = await q<{ id: string }>(`insert into reasons (tenant_id, kind, code, label) values ($1, 'stock_adjustment', 'damaged', 'Damaged') on conflict (tenant_id, kind, code) do update set label = excluded.label returning id`, [tenant]);
  // Opening stock, so the lots the adjustments moved are there
  const md = randomUUID();
  await q(`insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id) values ($1, $2, 'MATDOC', 'MD-OPEN', 'posted', $3, $4)`, [md, tenant, ids.c1, ids.p1]);
  await q(`insert into material_documents (id, tenant_id, company_id, posting_date, moment) values ($1, $2, $3, '2026-10-01', '2026-10-01T10:00:00Z')`, [md, tenant, ids.c1]);
  await q(`insert into stock_movements (tenant_id, material_doc_id, line_no, movement_type, item_id, storage_location_id, plant_id, company_id, stock_type, quantity, value, entry_quantity, entry_uom, moment)
           values ($1, $2, 1, 'opening', $3, $4, $5, $6, 'unrestricted', 1000, 5000, 1000, 'Sheets', '2026-10-01T10:00:00Z'), ($1, $2, 2, 'opening', $3, $7, $5, $6, 'unrestricted', 100, 500, 100, 'Sheets', '2026-10-01T10:00:00Z')`, [tenant, md, ids.paper, ids.store, ids.p1, ids.c1, ids.shelf]);
  // The old stock settings: C1 closed through September, C2 a three-month window, P1 a whole-year window; one bad value
  await q(`insert into stock_period_closes (tenant_id, company_id, closed_through) values ($1, $2, '2026-09')`, [tenant, ids.c1]);
  await q(`insert into settings (tenant_id, company_id, plant_id, key, value) values ($1, $2, null, 'stock.open_months_back', '3'), ($1, null, $3, 'stock.open_months_back', '12'), ($1, null, null, 'stock.open_months_back', '"x"')`, [tenant, ids.c2, ids.p1]);
  // Roles with the old rights
  await q(`insert into roles (tenant_id, name, permissions) values
    ($1, 'Store', array['stock_post', 'stock_read', 'stock_update']), ($1, 'Closer', array['stockPeriod_close', 'stockPeriod_reopen']),
    ($1, 'Adjuster', array['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_post', 'stockAdjustment_approve_own']),
    ($1, 'Receiver', array['grn_create']), ($1, 'Desk', array['orderreceivedreport_read'])`, [tenant]);
  await q(`insert into users (tenant_id, user_name, name, password_hash, extra_permissions) values ($1, 'u1', 'U1', 'x', array['stock_post', 'stockPeriod_close'])`, [tenant]);
  await q(`insert into approval_rules (tenant_id, doc_type, name, steps, min_amount) values ($1, 'ADJ', 'Above 1000', $2, 1000)`, [tenant, JSON.stringify([{ label: 'Approve', permission: 'stockAdjustment_approve' }])]);

  // A stock count with its adjustment
  ids.count = randomUUID();
  await q(`insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id) values ($1, $2, 'AUD', 'AUD-2026-0001', 'completed', $3, $4)`, [ids.count, tenant, ids.c1, ids.p1]);
  await q(`insert into stock_counts (id, tenant_id, company_id, plant_id, title, count_type, count_date) values ($1, $2, $3, $4, 'October count', 'full', '2026-10-04')`, [ids.count, tenant, ids.c1, ids.p1]);
  await adjustment('increase', { type: 'increase', status: 'posted', number: 'ADJ-2026-0001', lines: [{ qty: 50, rate: 5, loc: 'store', item: 'paper' }] });
  await adjustment('decrease', { type: 'decrease', status: 'pending_approval', number: 'ADJ-2026-0002', lines: [{ qty: -20, rate: 5, loc: 'store', item: 'paper' }] });
  await adjustment('writeOff', { type: 'write_off', status: 'posted', number: 'ADJ-2026-0003', lines: [{ qty: -10, rate: 5, loc: 'store', item: 'paper' }] });
  await adjustment('correction', { type: 'correction', status: 'posted', number: 'ADJ-2026-0004', lines: [{ qty: 5, rate: 5, loc: 'store', item: 'paper' }, { qty: -3, rate: 5, loc: 'shelf', item: 'paper' }] });
  await adjustment('opening', { type: 'opening', status: 'draft', number: 'ADJ-2026-0005', lines: [{ qty: 7, rate: 6, loc: 'store', item: 'paper' }] });
  await adjustment('audit', { type: 'audit', status: 'approved', number: 'ADJ-2026-0006', countId: ids.count, lines: [{ qty: -2, rate: 5, loc: 'store', item: 'paper' }] });
  await q(`update stock_counts set adjustment_id = $1 where id = $2`, [ids.audit, ids.count]);
  // A stock transfer made before 0233
  ids.trf = randomUUID();
  await q(`insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id) values ($1, $2, 'TRF', 'TRF-2026-0001', 'draft', $3, $4)`, [ids.trf, tenant, ids.c1, ids.p1]);
  await q(`insert into stock_transfers (id, tenant_id, company_id, plant_id, purpose, transfer_date) values ($1, $2, $3, $4, 'transfer', '2026-10-06')`, [ids.trf, tenant, ids.c1, ids.p1]);

  for (const file of ['0229_stock_settings_frozen_backdate', '0230_stock_entry_types', '0231_stock_entries', '0232_stock_reconciliation', '0233_stock_entry_type_links']) {
    for (const statement of readFileSync(path.join(DRIZZLE, `${file}.sql`), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) await pool.query(statement);
  }
}, 240_000);

afterAll(async () => {
  await pool?.end();
  if (dir) rmSync(dir, { recursive: true, force: true });
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});

describe('0229: Stock Settings', () => {
  test('the closed period is Stock Frozen Up To (its last day); the window Freeze Stocks Older Than (Days), 31 × (months + 1), at its level; the old rows and table gone', async () => {
    const rows = await q<{ key: string; company: string | null; plant: string | null; value: unknown }>(`
      select key, (select code from companies c where c.id = s.company_id) as company, (select code from plants p where p.id = s.plant_id) as plant, value
      from settings s where key like 'stock.%' order by key, company nulls first, plant nulls first`);
    expect(rows).toEqual([
      { key: 'stock.stock_frozen_upto', company: 'C1', plant: null, value: '2026-09-30' },
      { key: 'stock.stock_frozen_upto_days', company: null, plant: 'P1', value: 403 },
      { key: 'stock.stock_frozen_upto_days', company: 'C2', plant: null, value: 124 },
    ]);
    expect((await q(`select to_regclass('stock_period_closes') as t`))[0].t).toBeNull();
  });

  test('stock_backdate to whoever posts stock on a date (stock_post, stockAdjustment_post, grn_create …), stock_frozen_edit to whoever could reopen a period; the period rights gone; a user\'s own rights too', async () => {
    const roles = Object.fromEntries((await q<{ name: string; permissions: string[] }>(`select name, permissions from roles where tenant_id = $1`, [tenant])).map((r) => [r.name, [...r.permissions].sort()]));
    expect(roles.Store).toEqual(expect.arrayContaining(['stock_backdate', 'stock_post', 'stockEntryType_read', 'stockEntryType_create', 'stockEntryType_update']));
    expect(roles.Closer).toEqual(['stock_frozen_edit']);
    expect(roles.Adjuster).toEqual(['stockAdjustment_approve_own', 'stockAdjustment_create', 'stockAdjustment_post', 'stockAdjustment_read', 'stockEntry_approve_own', 'stockEntry_create', 'stockEntry_post', 'stockEntry_read', 'stock_backdate'].sort());
    expect(roles.Receiver).toEqual(['grn_create', 'stock_backdate']);
    expect(roles.Desk).toEqual(['orderreceivedreport_read']);
    expect([...(await q<{ p: string[] }>(`select extra_permissions as p from users where user_name = 'u1'`))[0].p].sort()).toEqual(['stock_backdate', 'stock_post'].sort());
  });
});

describe('0230–0233: Stock Entry Type, Stock Entry, Stock Reconciliation', () => {
  test('one standard Stock Entry Type per ERPNext purpose for every tenant; the stock transfer names Material Transfer, and a new one gets it by itself', async () => {
    const types = await q<{ tenant: string; n: number }>(`select (select code from tenants t where t.id = x.tenant_id) as tenant, count(*)::int as n from stock_entry_types x where is_standard group by 1 order by 1`);
    expect(types).toEqual([{ tenant: 'old', n: 8 }, { tenant: 'other', n: 8 }]);
    const [trf] = await q<{ name: string }>(`select t.name from stock_transfers s join stock_entry_types t on t.id = s.stock_entry_type_id where s.id = $1`, [ids.trf]);
    expect(trf.name).toBe('Material Transfer');
    // A transfer may not take a type of another purpose
    const repack = (await q<{ id: string }>(`select id from stock_entry_types where tenant_id = $1 and purpose = 'repack'`, [tenant]))[0].id;
    await expect(q(`update stock_transfers set stock_entry_type_id = $1 where id = $2`, [repack, ids.trf])).rejects.toThrow(/takes a Stock Entry Type of purpose material_transfer, not repack/);
  });

  test('the increases and decreases are Stock Entries (Material Receipt / Issue), same ids, numbers and lines; their registry, ledger source, change log and approval follow; their adjustment rows gone', async () => {
    const entries = await q<{ id: string; number: string; status: string; doc_type: string; purpose: string; type: string; incoming: string | null; outgoing: string | null }>(`
      select e.id, d.number, d.status, d.doc_type, e.purpose, t.name as type, e.total_incoming_value as incoming, e.total_outgoing_value as outgoing
      from stock_entries e join documents d on d.id = e.id join stock_entry_types t on t.id = e.stock_entry_type_id order by d.number`);
    expect(entries.map((e) => [e.number, e.doc_type, e.status, e.purpose, e.type, e.incoming, e.outgoing])).toEqual([
      ['ADJ-2026-0001', 'STE', 'submitted', 'material_receipt', 'Material Receipt', '100.00', null],
      ['ADJ-2026-0002', 'STE', 'pending_approval', 'material_issue', 'Material Issue', null, '100.00'],
      ['ADJ-2026-0003', 'STE', 'submitted', 'material_issue', 'Material Issue', null, '100.00'],
    ]);
    expect(entries.map((e) => e.id)).toEqual([ids.increase, ids.decrease, ids.writeOff]);
    const rows = await q<{ id: string; source: string | null; target: string | null; qty: string; transfer_qty: string; uom: string; basic_rate: string | null }>(`
      select id, source_storage_location_id as source, target_storage_location_id as target, qty, transfer_qty, uom, basic_rate from stock_entry_details order by line_no, qty`);
    expect(rows.find((r) => r.id === ids['increase.0'])).toMatchObject({ source: null, target: ids.store, qty: '50.000', transfer_qty: '50.000', uom: 'Sheets', basic_rate: '5.000000' });
    expect(rows.find((r) => r.id === ids['writeOff.0'])).toMatchObject({ source: ids.store, target: null, qty: '10.000', uom: 'Sheets', basic_rate: null });
    const sources = await q<{ type: string; line: string }>(`select source_doc_type as type, source_line_id as line from stock_movements where source_line_id is not null order by source_doc_type, line_no`);
    expect(sources.filter((s) => s.type === 'STE').map((s) => s.line).sort()).toEqual([ids['increase.0'], ids['writeOff.0']].sort());
    expect((await q(`select doc_type from change_log where doc_id = $1`, [ids.increase]))[0].doc_type).toBe('STE');
    expect((await q<{ steps: { permission: string }[] }>(`select steps from approval_requests where doc_id = $1`, [ids.decrease]))[0].steps[0].permission).toBe('stockEntry_approve');
    expect(await q(`select id from stock_adjustments where id = any($1)`, [[ids.increase, ids.decrease, ids.writeOff]])).toEqual([]);
  });

  test('the rest are Stock Reconciliations with ERPNext\'s purpose; their lines keep their difference and get the amount difference; the count keeps its reconciliation', async () => {
    const recs = await q<{ number: string; purpose: string; count_id: string | null }>(`select d.number, a.purpose, a.count_id from stock_adjustments a join documents d on d.id = a.id order by d.number`);
    expect(recs).toEqual([
      { number: 'ADJ-2026-0004', purpose: 'stock_reconciliation', count_id: null },
      { number: 'ADJ-2026-0005', purpose: 'opening_stock', count_id: null },
      { number: 'ADJ-2026-0006', purpose: 'stock_reconciliation', count_id: ids.count },
    ]);
    const lines = await q<{ quantity: string; qty: string | null; amount_difference: string }>(`select quantity, qty, amount_difference from stock_adjustment_lines where adjustment_id = $1 order by line_no`, [ids.correction]);
    expect(lines).toEqual([{ quantity: '5.000', qty: null, amount_difference: '25.00' }, { quantity: '-3.000', qty: null, amount_difference: '-15.00' }]);
    expect((await q(`select adjustment_id from stock_counts where id = $1`, [ids.count]))[0].adjustment_id).toBe(ids.audit);
    expect((await q(`select column_name from information_schema.columns where table_name = 'stock_adjustments' and column_name = 'adjustment_type'`))).toEqual([]);
  });

  test('the ADJ approval rule is copied for STE, its steps\' rights as the Stock Entry\'s; STE statuses known; the ledger takes a value-only row and the new movement types', async () => {
    const rules = await q<{ doc_type: string; steps: { permission: string }[]; min_amount: string }>(`select doc_type, steps, min_amount from approval_rules where tenant_id = $1 order by doc_type`, [tenant]);
    expect(rules.map((r) => [r.doc_type, r.steps[0].permission, r.min_amount])).toEqual([['ADJ', 'stockAdjustment_approve', '1000.00'], ['STE', 'stockEntry_approve', '1000.00']]);
    expect((await q<{ s: string }>(`select string_agg(status, ',' order by status) as s from meta.doc_type_statuses where doc_type = 'STE'`))[0].s).toBe('approved,cancelled,draft,pending_approval,rejected,submitted');
    const md = randomUUID();
    await q(`insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id) values ($1, $2, 'MATDOC', 'MD-REVAL', 'posted', $3, $4)`, [md, tenant, ids.c1, ids.p1]);
    await q(`insert into material_documents (id, tenant_id, company_id, posting_date, moment) values ($1, $2, $3, '2026-10-07', '2026-10-07T10:00:00Z')`, [md, tenant, ids.c1]);
    await q(`insert into stock_movements (tenant_id, material_doc_id, line_no, movement_type, item_id, storage_location_id, plant_id, company_id, stock_type, quantity, value, entry_quantity, entry_uom, moment)
             values ($1, $2, 1, 'revaluation', $3, $4, $5, $6, 'unrestricted', 0, 120, 0, 'Sheets', '2026-10-07T10:00:00Z')`, [tenant, md, ids.paper, ids.store, ids.p1, ids.c1]);
    await expect(q(`insert into stock_movements (tenant_id, material_doc_id, line_no, movement_type, item_id, storage_location_id, plant_id, company_id, stock_type, quantity, value, entry_quantity, entry_uom, moment)
             values ($1, $2, 2, 'revaluation', $3, $4, $5, $6, 'unrestricted', 5, 120, 5, 'Sheets', '2026-10-07T10:00:00Z')`, [tenant, md, ids.paper, ids.store, ids.p1, ids.c1])).rejects.toThrow(/stock_movements_quantity_kind/);
  });
});
