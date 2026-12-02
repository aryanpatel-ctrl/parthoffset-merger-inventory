/**
 * Migrations 0207–0213 on a database that already has data (as dev and live do): a throwaway database migrated up to
 * 0206, filled with the messy masters the old app left (quality and mill typed many ways, sizes, an odd GSM, HSN codes
 * with dots, GST rates on a few items, units in other spellings), then this package's migrations applied. One Item
 * Attribute value per spelling's key, named by the spelling most papers used; one template per quality × GSM × mill,
 * each paper its variant with its attribute rows and nothing lost; items' GST rates as their taxes rows; HSN rows; every
 * item in its type's group under All Item Groups; the starting price lists; the purchase unit from the rate's unit; the
 * new rights given as the item master's. After it, the database keeps it so: a paper written with words only becomes a
 * variant of its family's template, and a template is never put on a line.
 */
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';

const MINE = /^02(0[7-9]|1[0-3])_/;
const DRIZZLE = path.join(__dirname, '..', 'drizzle');
let adminUrl: string;
let dbName: string;
let pool: Pool;
let dir: string;
let tenant: string;

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await pool.query(text, params)).rows as T[];

beforeAll(async () => {
  const u = new URL(inject('ownerUrl'));
  u.pathname = '/postgres';
  adminUrl = u.toString();
  dbName = `backfill_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  await admin.end();
  u.pathname = `/${dbName}`;
  pool = new Pool({ connectionString: u.toString(), max: 1 });
  // The migrations before this package's
  dir = mkdtempSync(path.join(tmpdir(), 'backfill-'));
  cpSync(DRIZZLE, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8'));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 207);
  writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
  await migrate(drizzle(pool), { migrationsFolder: dir });

  // The old app's masters, as the data move left them
  [{ id: tenant }] = await q<{ id: string }>(`insert into tenants (code, name) values ('old', 'Old') returning id`);
  const [{ id: company }] = await q<{ id: string }>(`insert into companies (tenant_id, code, name) values ($1, 'C1', 'Company') returning id`, [tenant]);
  const item = async (code: string, type: string, name: string, attributes: object, extra: { hsn?: string | null; gst?: number | null; stockUom?: string; rateUom?: string | null; status?: number } = {}) =>
    (await q<{ id: string }>(`insert into items (tenant_id, code, item_type, name, stock_uom, attributes, hsn_code, gst_rate, rate_uom, status) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [tenant, code, type, name, extra.stockUom ?? 'Sheets', JSON.stringify(attributes), extra.hsn ?? null, extra.gst ?? null, extra.rateUom ?? null, extra.status ?? 1]))[0].id;
  await item('P1', 'paper', 'Art  Card - 300 GSM - BILT', { quality: 'Art  Card', gsm: 300, mill: 'BILT', widthIn: 20, lengthIn: 30 }, { hsn: '4810', gst: 12 });
  await item('P2', 'paper', 'ART CARD - 300 GSM - Bilt - 23 x 36 in', { quality: 'ART CARD', gsm: 300, mill: 'Bilt', widthIn: 23, lengthIn: 36 }, { hsn: '4810' });
  await item('P3', 'paper', 'Art Card - 300 GSM - BILT - 25.5 x 36 in', { quality: 'Art Card', gsm: 300, mill: 'BILT', widthIn: 25.5, lengthIn: 36 }, { hsn: '4810.00', gst: 12, status: 0 });
  await item('P4', 'paper', 'My own name for it', { quality: 'art-card', gsm: 250, mill: '-' }, { hsn: '12AB' });
  await item('P5', 'paper', 'FBB - 300 GSM', { quality: 'FBB', gsm: 300, widthIn: 20, lengthIn: 30 }, { rateUom: 'Ream' });
  await item('P6', 'paper', '- - 300 GSM', { quality: '-', gsm: 300 });
  await item('P7', 'paper', 'Odd - 0 GSM', { quality: 'Odd', gsm: 0 });
  await item('I1', 'ink', 'Cyan', {}, { hsn: '3215', gst: 18, stockUom: 'Kg' });
  await item('I2', 'ink', 'Magenta', {}, { hsn: '3215', gst: 0.25, stockUom: 'Kg' });
  await item('I3', 'ink', 'Black', {}, { hsn: '3208', stockUom: 'Kg' });
  const [{ id: p5 }] = await q<{ id: string }>(`select id from items where code = 'P5'`);
  await q(`insert into item_uoms (tenant_id, item_id, uom, factor) values ($1, $2, 'Ream', 500)`, [tenant, p5]);
  const [{ id: sup }] = await q<{ id: string }>(`insert into suppliers (tenant_id, code, name) values ($1, 'S1', 'Supplier') returning id`, [tenant]);
  const [{ id: i1 }] = await q<{ id: string }>(`select id from items where code = 'I1'`);
  const [{ id: i2 }] = await q<{ id: string }>(`select id from items where code = 'I2'`);
  await q(`insert into supplier_material_terms (tenant_id, company_id, supplier_id, item_id, purchase_uom) values ($1, $2, $3, $4, 'kgs'), ($1, $2, $3, $5, 'Bucket')`, [tenant, company, sup, i1, i2]);
  await q(`insert into roles (tenant_id, name, permissions) values ($1, 'Store', array['item_read', 'item_create']), ($1, 'Sales', array['orderreceivedreport_read', 'product_read']), ($1, 'Desk', array['orderreceivedreport_read'])`, [tenant]);

  // This package's migrations, statement by statement
  for (const file of readdirSync(DRIZZLE).filter((f) => MINE.test(f)).sort()) {
    for (const statement of readFileSync(path.join(DRIZZLE, file), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) await pool.query(statement);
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

const values = async (field: string) => (await q<{ v: string }>(`select v.attribute_value as v from item_attribute_values v join item_attributes a on a.id = v.attribute_id where a.paper_field = $1 order by v.line_no`, [field])).map((r) => r.v);
const paper = async (code: string) => (await q<{ name: string; attributes: Record<string, unknown>; template: string | null; template_name: string | null; hsn: string | null; purchase_uom: string | null }>(`
  select i.name, i.attributes, t.code as template, t.name as template_name, i.hsn_code as hsn, i.purchase_uom from items i left join items t on t.id = i.variant_of where i.code = $1`, [code]))[0];
/** An item's attribute rows: attribute → value (or number) */
const rows = async (code: string) => Object.fromEntries((await q<{ a: string; v: string | null }>(`
  select a.attribute_name as a, coalesce(v.attribute_value, rtrim(rtrim(x.numeric_value::text, '0'), '.')) as v from item_variant_attributes x
  join items i on i.id = x.item_id join item_attributes a on a.id = x.attribute_id left join item_attribute_values v on v.id = x.attribute_value_id where i.code = $1`, [code])).map((r) => [r.a, r.v]));

describe('the backfill of 0207–0213 on messy data', () => {
  test('one Item Attribute value per spelling\'s key, named by the spelling most papers used; the sizes papers come in; GSM numeric', async () => {
    expect(await values('quality')).toEqual(['Art Card', 'FBB', 'Odd', 'Not given']);
    expect(await values('mill')).toEqual(['BILT']);
    expect(await values('size')).toEqual(['20 x 30 in', '23 x 36 in', '25.5 x 36 in']);
    expect((await q(`select attribute_name, numeric_values, from_range::float as f, to_range::float as t, increment::float as i from item_attributes where paper_field = 'gsm'`))[0])
      .toEqual({ attribute_name: 'GSM', numeric_values: true, f: 1, t: 2000, i: 1 });
  });

  test('one template per quality × GSM × mill, active while a paper of it is; each paper its variant with its rows, words and made name in the value\'s spelling', async () => {
    const templates = await q<{ code: string; name: string; status: number; n: number }>(`select t.code, t.name, t.status, (select count(*)::int from items v where v.variant_of = t.id) as n from items t where t.has_variants order by t.name`);
    expect(templates.map((t) => [t.name, t.status, t.n])).toEqual([['Art Card - 250 GSM', 1, 1], ['Art Card - 300 GSM - BILT', 1, 3], ['FBB - 300 GSM', 1, 1], ['Not given - 300 GSM', 1, 1]]);
    expect(templates.every((t) => /^TPL\d{5}$/.test(t.code))).toBe(true);
    expect(await paper('P1')).toMatchObject({ name: 'Art Card - 300 GSM - BILT', template_name: 'Art Card - 300 GSM - BILT', attributes: { quality: 'Art Card', gsm: 300, mill: 'BILT', widthIn: 20, lengthIn: 30 } });
    expect(await paper('P2')).toMatchObject({ name: 'Art Card - 300 GSM - BILT - 23 x 36 in', template_name: 'Art Card - 300 GSM - BILT' });
    expect(await rows('P3')).toEqual({ 'Paper Quality': 'Art Card', GSM: '300', 'Paper Mill': 'BILT', Size: '25.5 x 36 in' });
    // The template fixes its family; its size is what its variants differ by
    expect(await rows((await paper('P1')).template as string)).toEqual({ 'Paper Quality': 'Art Card', GSM: '300', 'Paper Mill': 'BILT', Size: null });
    // A name of its own stays; a mill of no letters is no mill; a paper of no size has no Size row
    expect(await paper('P4')).toMatchObject({ name: 'My own name for it', template_name: 'Art Card - 250 GSM', attributes: { quality: 'Art Card', gsm: 250 } });
    expect(await rows('P4')).toEqual({ 'Paper Quality': 'Art Card', GSM: '250' });
    expect((await paper('P6')).attributes.quality).toBe('Not given');
    // A GSM that is no GSM: no family, nothing lost
    expect(await paper('P7')).toMatchObject({ template: null, attributes: { quality: 'Odd', gsm: 0 } });
    expect(await rows('P7')).toEqual({ 'Paper Quality': 'Odd' });
  });

  test('GST rates become taxes rows of their templates (one made for a slab the company lacked); HSN codes kept as digits, a code that is none taken off', async () => {
    expect((await q<{ title: string }>(`select title from item_tax_templates order by gst_rate, title`)).map((r) => r.title)).toEqual(['GST 0%', 'GST 0.25%', 'GST 5%', 'GST 12%', 'GST 18%', 'GST 28%']);
    const taxes = await q<{ code: string; title: string }>(`select i.code, t.title from item_taxes x join items i on i.id = x.item_id join item_tax_templates t on t.id = x.item_tax_template_id order by i.code`);
    expect(taxes).toEqual([{ code: 'I1', title: 'GST 18%' }, { code: 'I2', title: 'GST 0.25%' }, { code: 'P1', title: 'GST 12%' }, { code: 'P3', title: 'GST 12%' }]);
    expect((await q(`select column_name from information_schema.columns where table_name = 'items' and column_name = 'gst_rate'`)).length).toBe(0);
    expect((await q<{ hsn_code: string }>(`select hsn_code from hsn_codes order by hsn_code`)).map((r) => r.hsn_code)).toEqual(['3208', '3215', '4810', '481000']);
    expect((await q(`select 1 from hsn_code_taxes`)).length).toBe(0);
    expect((await paper('P3')).hsn).toBe('481000');
    expect((await paper('P4')).hsn).toBeNull();
  });

  test('every item in its type\'s group under All Item Groups; the starting price lists; the purchase unit; supplier terms\' units; the rights', async () => {
    const tree = await q<{ name: string; parent: string | null }>(`select g.item_group_name as name, p.item_group_name as parent from item_groups g left join item_groups p on p.id = g.parent_item_group_id order by g.created_at, g.item_group_name`);
    expect(tree.find((g) => g.parent === null)?.name).toBe('All Item Groups');
    expect(tree.filter((g) => g.parent === 'All Item Groups').map((g) => g.name).sort()).toEqual(['Films', 'Finished Goods', 'Ink & Chemical', 'Other Materials', 'Packing Material', 'Paper']);
    expect((await q<{ n: number }>(`select count(*)::int as n from items i join item_groups g on g.id = i.item_group_id where g.item_type = i.item_type`))[0].n).toBe((await q<{ n: number }>(`select count(*)::int as n from items`))[0].n);
    expect(await q(`select price_list_name, selling, buying, enabled from price_lists order by price_list_name`)).toEqual([
      { price_list_name: 'Standard Buying', selling: false, buying: true, enabled: true }, { price_list_name: 'Standard Selling', selling: true, buying: false, enabled: true },
    ]);
    expect((await paper('P5')).purchase_uom).toBe('Ream');
    expect((await paper('P1')).purchase_uom).toBeNull();
    expect((await q<{ u: string | null }>(`select purchase_uom as u from supplier_material_terms order by purchase_uom nulls last`)).map((r) => r.u)).toEqual(['Kg', null]);
    const perms = async (name: string) => (await q<{ permissions: string[] }>(`select permissions from roles where name = $1`, [name]))[0].permissions;
    expect(await perms('Store')).toEqual(expect.arrayContaining(['itemAttribute_read', 'itemAttribute_create', 'itemTaxTemplate_read', 'hsn_create', 'itemGroup_read', 'priceList_read', 'itemPrice_read']));
    expect(await perms('Store')).not.toContain('itemAttribute_update');
    expect(await perms('Store')).not.toContain('itemPrice_create');
    expect(await perms('Sales')).toEqual(['itemPrice_read', 'orderreceivedreport_read', 'priceList_read', 'product_read']);
    expect(await perms('Desk')).toEqual(['orderreceivedreport_read']);
  });

  test('after it: a paper written with words only becomes a variant of its family\'s template (made when there is none); a template is never put on a line', async () => {
    await q(`select set_config('app.tenant_id', $1, false)`, [tenant]);
    const [{ id }] = await q<{ id: string }>(`insert into items (tenant_id, code, item_type, name, stock_uom, attributes) values ($1, 'P8', 'paper', 'x', 'Sheets', '{"quality": "art card", "gsm": 300, "mill": "bilt", "widthIn": 28, "lengthIn": 40}') returning id`, [tenant]);
    expect(await paper('P8')).toMatchObject({ template_name: 'Art Card - 300 GSM - BILT', attributes: { quality: 'Art Card', mill: 'BILT', widthIn: 28, lengthIn: 40 } });
    expect(await rows('P8')).toEqual({ 'Paper Quality': 'Art Card', GSM: '300', 'Paper Mill': 'BILT', Size: '28 x 40 in' });
    await q(`insert into items (tenant_id, code, item_type, name, stock_uom, attributes) values ($1, 'P9', 'paper', 'y', 'Sheets', '{"quality": "Kraft", "gsm": 120}')`, [tenant]);
    expect((await paper('P9')).template_name).toBe('Kraft - 120 GSM');
    expect(await values('quality')).toContain('Kraft');
    // The rows written: the words follow
    await q(`update item_variant_attributes x set attribute_value_id = (select v.id from item_attribute_values v where v.attribute_value = '23 x 36 in') from items i where i.id = x.item_id and i.code = 'P8' and x.attribute_id = (select id from item_attributes where paper_field = 'size')`);
    expect((await paper('P8')).attributes).toMatchObject({ widthIn: 23, lengthIn: 36 });
    const template = (await q<{ id: string }>(`select variant_of as id from items where id = $1`, [id]))[0].id;
    const [{ id: company }] = await q<{ id: string }>(`select id from companies limit 1`);
    await expect(q(`insert into stock_batches (tenant_id, company_id, item_id, batch) values ($1, $2, $3, 'B1')`, [tenant, company, template])).rejects.toThrow(/is a template: choose one of its variants/);
    await expect(q(`update items set has_variants = false where id = $1`, [template])).rejects.toThrow(/has variants: it stays a template/);
  });
});
