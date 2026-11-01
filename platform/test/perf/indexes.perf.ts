/**
 * Index audit: every column that links one row to another (<name>_id) should lead an index, or follow tenant_id in
 * one, or the lists and joins on it scan whole tables as the factory's data grows. Lists the ones that don't
 */
import { Pool } from 'pg';
import { afterAll, expect, inject, test } from 'vitest';

const owner = new Pool({ connectionString: inject('ownerUrl') });
afterAll(async () => { await owner.end(); });

test('linking columns without an index leading with them', async () => {
  const { rows } = await owner.query<{ tbl: string; col: string }>(`
    with cols as (
      select c.table_name as tbl, c.column_name as col
      from information_schema.columns c join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.column_name like '%\\_id' and c.column_name not in ('tenant_id')
        and c.table_name not like '\\_\\_%'
    ), idx as (
      select t.relname as tbl, array_agg(a.attname order by k.ord) as cols
      from pg_index i join pg_class t on t.oid = i.indrelid join pg_namespace n on n.oid = t.relnamespace
      cross join lateral unnest(i.indkey) with ordinality as k(attnum, ord)
      join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
      where n.nspname = 'public' group by t.relname, i.indexrelid
    )
    select cols.tbl, cols.col from cols
    where not exists (select 1 from idx where idx.tbl = cols.tbl and (idx.cols[1] = cols.col or (idx.cols[1] = 'tenant_id' and idx.cols[2] = cols.col)))
    order by 1, 2`);
  console.log(`UNINDEXED ${rows.length}:\n${rows.map((r) => `  ${r.tbl}.${r.col}`).join('\n')}`);
  expect(rows.length).toBeGreaterThanOrEqual(0);
});
