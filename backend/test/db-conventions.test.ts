/**
 * The database's own rules (ERPNext comparison 2026-12-01, items 4, 5 and 7): fixed values checked against their lists
 * in code; every foreign key has an index it can use; ids kept in arrays are checked like foreign keys; the line
 * tables number their lines; updated_at follows every change. Read from the test database the migrations made, so a
 * new table, key or value in code without its migration fails here.
 */
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { GST_REGISTRATION } from '../src/modules/masters/domain/parties';
import { ADDRESS_TYPES } from '../src/modules/masters/domain/contacts';
import { ARTWORK_KINDS, BATCH_MODES } from '../src/modules/sales/domain/order-rules';
import { COUNT_TYPES } from '../src/modules/stock/domain/adjustment-rules';
import { MOVEMENT_TYPES } from '../src/modules/stock/domain/movement-types';

let owner: Pool;
beforeAll(() => { owner = new Pool({ connectionString: inject('ownerUrl') }); });
afterAll(async () => { await owner.end(); });

/** The values a check constraint allows (… = ANY (ARRAY['a'::text, …]) / IN (…)) */
const allowed = async (name: string) => {
  const [row] = (await owner.query(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = $1`, [name])).rows;
  if (!row) return null;
  return [...String(row.def).matchAll(/'([^']*)'::text|(?<![\w.])(\d+)(?![\w.])/g)].map((m) => m[1] ?? Number(m[2])).sort();
};
const sorted = (xs: readonly (string | number)[]) => [...xs].sort();

describe('fixed values are checked by the database, as their lists in code', () => {
  test.each([
    ['stock_movements_movement_type', Object.keys(MOVEMENT_TYPES)],
    ['clients_gst_registration_type', GST_REGISTRATION],
    ['suppliers_gst_registration_type', GST_REGISTRATION],
    // ERPNext's Address types (0217: client_addresses' office / factory became Office / Plant)
    ['addresses_address_type', ADDRESS_TYPES],
    ['orders_received_batch_mode', BATCH_MODES],
    ['orders_received_artwork_kind', ARTWORK_KINDS],
    ['stock_counts_count_type', Object.keys(COUNT_TYPES)],
    ['auth_attempts_kind', ['login', 'password', 'reset']],
    ['data_move_runs_mode', ['apply', 'dry_run']],
  ] as [string, readonly string[]][])('%s', async (name, list) => {
    // A value added in code needs a migration changing this check
    expect(await allowed(name)).toEqual(sorted(list));
  });

  test.each(['users', 'roles', 'plants', 'companies', 'tenants', 'approval_rules'])('%s: status 1 active, 0 inactive', async (t) => {
    expect(await allowed(`${t}_status`)).toEqual([0, 1]);
  });
  test('a shipping label: 1, 2 deleted', async () => { expect(await allowed('shipping_labels_status')).toEqual([1, 2]); });
});

describe('conventions every table keeps', () => {
  test('every foreign key has an index that starts with its columns', async () => {
    const missing = (await owner.query(`
      select t.relname || ' (' || array_to_string(array(select a.attname from unnest(c.conkey) k join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k), ', ') || ')' as fk
      from pg_constraint c join pg_class t on t.oid = c.conrelid
      where c.contype = 'f' and t.relnamespace = 'public'::regnamespace
        and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indpred is null
          and (select bool_and(k = any((string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)])) from unnest(c.conkey) k))
      order by 1`)).rows.map((r) => r.fk);
    // A new foreign key adds its index (tenant_id, column) in the same migration
    expect(missing).toEqual([]);
  });

  test('every table with updated_at has the set_updated_at trigger', async () => {
    const missing = (await owner.query(`
      select c.table_name from information_schema.columns c join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
      where c.table_schema = 'public' and c.column_name = 'updated_at' and tb.table_type = 'BASE TABLE'
        and not exists (select 1 from pg_trigger g join pg_proc p on p.oid = g.tgfoid where g.tgrelid = ('public.' || quote_ident(c.table_name))::regclass and p.proname = 'set_updated_at')
      order by 1`)).rows.map((r) => r.table_name);
    // Add: CREATE TRIGGER "<table>_updated_at" BEFORE UPDATE ON "<table>" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    expect(missing).toEqual([]);
  });
});

describe('rows written (in a transaction rolled back)', () => {
  const inTx = async (work: (c: PoolClient, t: { tenantId: string; companyId: string; plantId: string }) => Promise<void>) => {
    const c = await owner.connect();
    try {
      await c.query('begin');
      const [{ id: tenantId }] = (await c.query(`insert into tenants (code, name) values ($1, 'Conventions') returning id`, [`cv${Date.now()}`])).rows;
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const [{ id: companyId }] = (await c.query(`insert into companies (tenant_id, code, name) values ($1, 'CV', 'Conventions') returning id`, [tenantId])).rows;
      const [{ id: plantId }] = (await c.query(`insert into plants (tenant_id, company_id, code, name) values ($1, $2, 'P1', 'Plant') returning id`, [tenantId, companyId])).rows;
      await work(c, { tenantId, companyId, plantId });
    } finally {
      await c.query('rollback');
      c.release();
    }
  };
  const said = async (c: PoolClient, q: string, params: unknown[]) => {
    await c.query('savepoint s');
    try { await c.query(q, params); await c.query('release savepoint s'); return null; } catch (e) { await c.query('rollback to savepoint s'); return (e as Error).message; }
  };

  test('ids in an array must be rows of their table, of the same company and kind', async () => {
    await inTx(async (c, t) => {
      const loc = (await c.query(`insert into storage_locations (tenant_id, plant_id, code, name) values ($1, $2, 'S1', 'Store') returning id`, [t.tenantId, t.plantId])).rows[0].id;
      // A stock count is a document (AUD): its registry row first
      const countDoc = async () => { const id = randomUUID(); await c.query(`insert into documents (id, tenant_id, doc_type, status, company_id) values ($1, $2, 'AUD', 'draft', $3)`, [id, t.tenantId, t.companyId]); return id; };
      const count = async (ids: string[]) => said(c, `insert into stock_counts (id, tenant_id, company_id, plant_id, title, count_type, count_date, location_ids) values ($1, $2, $3, $4, 'Count', 'full', current_date, $5)`, [await countDoc(), t.tenantId, t.companyId, t.plantId, ids]);
      expect(await count([loc])).toBeNull();
      const stranger = randomUUID();
      expect(await count([loc, stranger])).toBe(`stock_counts.location_ids: ${stranger} is not a row of storage_locations of this company`);
      // Another table's id is not a category
      const [{ id: laminate }] = (await c.query(`insert into process_options (tenant_id, kind, name) values ($1, 'lamination', 'Thermal') returning id`, [t.tenantId])).rows;
      const [{ id: emboss }] = (await c.query(`insert into process_options (tenant_id, kind, name) values ($1, 'emboss_type', 'Brail') returning id`, [t.tenantId])).rows;
      expect(await said(c, `update process_options set category_ids = array[$1::uuid] where id = $2`, [laminate, emboss])).toBe(`process_options.category_ids: ${laminate} is not a row of categories of this company`);
      // An old row keeps an id it had: only what a change adds is checked
      await c.query(`alter table stock_counts disable trigger stock_counts_location_ids_exist`);
      const [{ id: old }] = (await c.query(`insert into stock_counts (id, tenant_id, company_id, plant_id, title, count_type, count_date, location_ids) values ($1, $2, $3, $4, 'Old', 'full', current_date, $5) returning id`, [await countDoc(), t.tenantId, t.companyId, t.plantId, [stranger]])).rows;
      await c.query(`alter table stock_counts enable trigger stock_counts_location_ids_exist`);
      expect(await said(c, `update stock_counts set location_ids = location_ids || $1::uuid, title = 'Old, more' where id = $2`, [loc, old])).toBeNull();
      // A list of one kind (an SOB's emboss types, an ArtWork's NVZ areas): an option of another kind is refused
      await c.query(`create temp table kinds_t (tenant_id uuid not null, ids uuid[] not null) on commit drop`);
      await c.query(`create trigger kinds_t_ids before insert or update on kinds_t for each row execute function public.ids_exist('ids', 'uuid[]', 'process_options', 'emboss_type')`);
      expect(await said(c, `insert into kinds_t values ($1, array[$2::uuid])`, [t.tenantId, emboss])).toBeNull();
      expect(await said(c, `insert into kinds_t values ($1, array[$2::uuid])`, [t.tenantId, laminate])).toBe(`kinds_t.ids: ${laminate} is not a row of process_options (kind emboss_type) of this company`);
      // Another company's id is not this one's
      const [{ id: elsewhere }] = (await c.query(`insert into tenants (code, name) values ($1, 'Elsewhere') returning id`, [`ew${Date.now()}`])).rows;
      expect(await said(c, `insert into kinds_t values ($1, array[$2::uuid])`, [elsewhere, emboss])).toBe(`kinds_t.ids: ${emboss} is not a row of process_options (kind emboss_type) of this company`);
      // A category of the company is one; a list kept as jsonb (a QC check list's categories) is checked the same
      const [{ id: cat }] = (await c.query(`insert into categories (tenant_id, code, name) values ($1, 'MC', 'Mono carton') returning id`, [t.tenantId])).rows;
      expect(await said(c, `update process_options set category_ids = array[$1::uuid] where id = $2`, [cat, emboss])).toBeNull();
      await c.query(`create temp table json_t (tenant_id uuid not null, ids jsonb not null) on commit drop`);
      await c.query(`create trigger json_t_ids before insert or update on json_t for each row execute function public.ids_exist('ids', 'jsonb', 'categories')`);
      expect(await said(c, `insert into json_t values ($1, $2)`, [t.tenantId, JSON.stringify([cat])])).toBeNull();
      expect(await said(c, `insert into json_t values ($1, $2)`, [t.tenantId, JSON.stringify([cat, laminate])])).toBe(`json_t.ids: ${laminate} is not a row of categories of this company`);
    });
  });

  test('the line tables number their lines within the parent, in the order written, one statement or several', async () => {
    const tables = ['customer_return_lines', 'grn_inspection_lines', 'quote_lines', 'review_awards', 'material_issue_lots', 'operation_card_row_materials', 'operation_card_row_waste', 'job_card_materials', 'production_receipt_operations'];
    const set = (await owner.query(`
      select c.relname from pg_class c
      where c.relname = any($1) and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'line_no' and a.attnotnull)
        and exists (select 1 from pg_trigger g join pg_proc p on p.oid = g.tgfoid where g.tgrelid = c.oid and p.proname = 'next_line_no')
        and exists (select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid = c.oid and i.indisunique and ic.relname = c.relname || '_line_no')`, [tables])).rows.map((r) => r.relname);
    expect(set.sort()).toEqual([...tables].sort());
    await inTx(async (c) => {
      // The same function on a table of the test's own
      await c.query(`create temp table lines_t (parent uuid not null, line_no integer not null, what text) on commit drop`);
      await c.query(`create trigger lines_t_no before insert on lines_t for each row execute function public.next_line_no('parent')`);
      const [a, b] = [randomUUID(), randomUUID()];
      await c.query(`insert into lines_t (parent, what) values ($1, 'one'), ($1, 'two'), ($2, 'other')`, [a, b]);
      await c.query(`insert into lines_t (parent, what) values ($1, 'three')`, [a]);
      // Given: kept
      await c.query(`insert into lines_t (parent, line_no, what) values ($1, 10, 'ten')`, [a]);
      expect((await c.query(`select parent = $1 as of_a, line_no, what from lines_t order by parent = $1 desc, line_no`, [a])).rows.map((r) => [r.of_a, r.line_no, r.what]))
        .toEqual([[true, 1, 'one'], [true, 2, 'two'], [true, 3, 'three'], [true, 10, 'ten'], [false, 1, 'other']]);
    });
  });

  test('updated_at follows a change; a write that sets its own time keeps it', async () => {
    await inTx(async (c, t) => {
      const [{ id }] = (await c.query(`insert into categories (tenant_id, code, name) values ($1, 'MC', 'Mono carton') returning id`, [t.tenantId])).rows;
      const at = async () => new Date((await c.query(`select updated_at from categories where id = $1`, [id])).rows[0].updated_at).getTime();
      await c.query(`update categories set updated_at = '2000-01-01T00:00:00Z' where id = $1`, [id]);
      expect(await at()).toBe(Date.parse('2000-01-01T00:00:00Z'));
      // Changed without saying when: now (the transaction's time)
      await c.query(`update categories set name = 'Mono cartons' where id = $1`, [id]);
      expect(await at()).toBeGreaterThan(Date.parse('2020-01-01T00:00:00Z'));
      // A write that changes nothing leaves it
      await c.query(`update categories set updated_at = '2000-01-01T00:00:00Z' where id = $1`, [id]);
      await c.query(`update categories set name = name where id = $1`, [id]);
      expect(await at()).toBe(Date.parse('2000-01-01T00:00:00Z'));
      await c.query(`update categories set name = 'Mono', updated_at = '2001-01-01T00:00:00Z' where id = $1`, [id]);
      expect(await at()).toBe(Date.parse('2001-01-01T00:00:00Z'));
    });
  });
});
