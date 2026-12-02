/**
 * Masters kept by id (audit 2026-11-23, SCHEMA-05 and SCHEMA-08), on a database migrated from scratch: an SOB's box style
 * and label type, a product's box style and an ArtWork's NVZ areas point at Process Options; the reasons of finished
 * goods moves, stock adjustments, customer returns, MR purposes, GRN QC and purchase return lines and incoming supply
 * moves point at the Reasons master. The old name / code text columns are gone, and the foreign keys refuse an id the
 * master does not hold.
 */
import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Principal } from '../src/core/authz/authz';
import { Ctx, DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let who: Principal;

const inT = <T>(work: (ctx: Ctx) => Promise<T>) => app.get(DbService).inContext({ tenantId: who.tenantId, userId: who.userId }, work);

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  const reset = (await http().post('/__test/reset')).body;
  who = await app.get(AuthService).principal(reset.token);
});

const FKS = [
  'sales_order_bookings_box_style_fk', 'sales_order_bookings_label_type_fk', 'products_box_style_fk',
  'fg_moves_reason_fk', 'stock_adjustments_reason_fk', 'customer_returns_reason_fk', 'material_requisitions_purpose_fk',
  'grn_inspection_lines_reason_fk', 'purchase_return_lines_reason_fk', 'supply_moves_reason_fk',
  'operation_card_rows_not_accounted_reason_fk', 'operation_card_rows_over_waste_reason_fk',
];

const OLD_COLUMNS: [string, string][] = [
  ['sales_order_bookings', 'box_style'], ['sales_order_bookings', 'label_type'], ['products', 'box_style'], ['artworks', 'nvz'],
  ['fg_moves', 'reason_code'], ['stock_adjustments', 'reason_code'], ['customer_returns', 'reason_code'],
  ['material_requisitions', 'purpose_category'], ['grn_inspection_lines', 'rejection_reason'], ['purchase_return_lines', 'rejection_reason'],
  ['supply_moves', 'reason'],
];

describe('options and reasons by id (SCHEMA-05, SCHEMA-08)', () => {
  test('every reference is a foreign key to its master, and the old text columns are gone', async () => {
    const found = await inT(async (ctx) => {
      const cons = await ctx.tx.execute<{ conname: string; target: string }>(sql`select conname, confrelid::regclass::text as target from pg_constraint
        where contype = 'f' and conname in (${sql.join(FKS.map((n) => sql`${n}`), sql`, `)})`);
      const cols = await ctx.tx.execute<{ t: string; c: string }>(sql`select table_name as t, column_name as c from information_schema.columns
        where table_schema = 'public' and (table_name, column_name) in (${sql.join(OLD_COLUMNS.map(([t, c]) => sql`(${t}, ${c})`), sql`, `)})`);
      const nvz = await ctx.tx.execute<{ c: string; type: string }>(sql`select column_name as c, udt_name as type from information_schema.columns
        where table_name = 'artworks' and column_name in ('nvz_ids', 'nvz_none') order by 1`);
      return { cons: Object.fromEntries(cons.rows.map((r) => [r.conname, r.target])), cols: cols.rows, nvz: nvz.rows };
    });
    expect(Object.keys(found.cons).sort()).toEqual([...FKS].sort());
    for (const name of FKS) expect([name, found.cons[name]]).toEqual([name, name.includes('_box_style_') || name.includes('_label_type_') ? 'process_options' : 'reasons']);
    expect(found.cols).toEqual([]);
    expect(found.nvz).toEqual([{ c: 'nvz_ids', type: '_uuid' }, { c: 'nvz_none', type: 'bool' }]);
  });

  test('each key is the company and the id (a document can\'t point at another company\'s option or reason); "No" NVZ stands alone', async () => {
    const defs = await inT((ctx) => ctx.tx.execute<{ conname: string; def: string }>(sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint
      where conname in ('sales_order_bookings_label_type_fk', 'material_requisitions_purpose_fk', 'supply_moves_reason_fk', 'artworks_nvz_none') order by conname`));
    expect(defs.rows.map((r) => [r.conname, r.def.replace(/public\./g, '')])).toEqual([
      ['artworks_nvz_none', 'CHECK (((NOT nvz_none) OR ((cardinality(nvz_ids) = 0) AND (other_nvz IS NULL))))'],
      ['material_requisitions_purpose_fk', 'FOREIGN KEY (tenant_id, purpose_reason_id) REFERENCES reasons(tenant_id, id)'],
      ['sales_order_bookings_label_type_fk', 'FOREIGN KEY (tenant_id, label_type_id) REFERENCES process_options(tenant_id, id)'],
      ['supply_moves_reason_fk', 'FOREIGN KEY (tenant_id, reason_id) REFERENCES reasons(tenant_id, id)'],
    ]);
  });
});
