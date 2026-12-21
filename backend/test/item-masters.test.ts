/**
 * The item master's own masters as ERPNext keeps them (report 2026-12-01, items 8, 9, 11, 15 and customer prices; owner
 * 2026-12-01: ERPNext's design and names):
 *   Item Attribute: a value once however cased, spaced or punctuated; a paper's typed words find their value (or add one:
 *   setting masters.add_typed_values); a value in use is never removed but merged (its items, made names and families
 *   follow); a renamed value's items follow.
 *   Variants: a paper is a variant of its family's template (quality × GSM × mill), made when there is none; Create
 *   Variants makes the sizes ticked; a variant copies the template's listed fields and follows its changes; a template is
 *   never bought, stocked or put on a line (the service and the database) and never offered by a picker.
 *   Item Tax Template and GST HSN Code: a line's GST as ERPNext's get_item_tax_template finds it (the item's taxes valid on
 *   the date, its item group's up the tree, its HSN's, the setting).
 *   Item Group: one tree under All Item Groups; never under itself; an item in a group of its own type; defaults per company.
 *   Price List and Item Price: a line's rate as get_price_list_rate finds it (the party's own price, the list's, valid on
 *   the date, in the line's unit or the stock unit's times the factor, a variant's template's; else as before).
 *   The purchase unit (ERPNext purchase_uom): one of the item's units, where RFQ and PO lines start.
 */
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { Ctx, DbService } from '../src/db/db.service';
import { localToday } from '../src/common/local-dates';
import { HsnCodesService } from '../src/modules/masters/hsn-codes.service';
import { ItemAttributesService } from '../src/modules/masters/item-attributes.service';
import { ItemGroupsService } from '../src/modules/masters/item-groups.service';
import { ItemPricesService, PriceListsService } from '../src/modules/masters/item-prices.service';
import { ItemTaxService, ItemTaxTemplatesService } from '../src/modules/masters/item-tax.service';
import { ItemVariantsService } from '../src/modules/masters/item-variants.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { DirectPoService } from '../src/modules/purchasing/direct-po.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { MrService } from '../src/modules/stock/mr.service';
import { StoragePolicyService } from '../src/modules/stock/storage-policy.service';
import { CustomerPosService } from '../src/modules/sales/customer-pos.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let admin: string;

const attributes = () => app.get(ItemAttributesService);
const items = () => app.get(ItemsService);
const variants = () => app.get(ItemVariantsService);
const groups = () => app.get(ItemGroupsService);
const hsn = () => app.get(HsnCodesService);
const taxTemplates = () => app.get(ItemTaxTemplatesService);
const lists = () => app.get(PriceListsService);
const prices = () => app.get(ItemPricesService);
const inT = <T>(work: (ctx: Ctx) => Promise<T>) => s.inT(work);
const today = () => localToday('Asia/Kolkata');
const daysFrom = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() + n * 864e5));

/** A user with these rights at Ahmedabad, signed in */
const userWith = async (name: string, permissions: string[]) => {
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, permissions])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
  return (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken as string;
};
const api = (token: string) => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
/** A paper; `sized`: named with its size too, as Create Variants names them */
const paper = (quality: string, gsm: number, mill: string | undefined, widthIn = 20, lengthIn = 30, sized = false) => inT((ctx) => items().create(ctx, {
  itemType: 'paper', attributes: { quality, gsm, ...(mill ? { mill } : {}), widthIn, lengthIn }, ...(sized ? { name: `${quality} - ${gsm} GSM${mill ? ` - ${mill}` : ''} - ${widthIn} x ${lengthIn} in` } : {}),
}));
const itemRow = async (id: string) => (await owner.query(`select i.name, i.attributes, i.variant_of, i.has_variants, i.item_group_id, i.purchase_uom, i.status, t.name as template from items i left join items t on t.id = i.variant_of where i.id = $1`, [id])).rows[0];
/** An item's attribute rows: attribute → value (or number) */
const rowsOf = async (id: string) => Object.fromEntries((await owner.query(`
  select a.attribute_name as a, coalesce(v.attribute_value, rtrim(rtrim(x.numeric_value::text, '0'), '.')) as v from item_variant_attributes x
  join item_attributes a on a.id = x.attribute_id left join item_attribute_values v on v.id = x.attribute_value_id where x.item_id = $1`, [id])).rows.map((r) => [r.a, r.v]));
const quality = () => inT((ctx) => attributes().ofPaper(ctx, 'quality'));
const valueId = async (field: 'quality' | 'mill' | 'size', name: string) => (await inT((ctx) => attributes().options(ctx, field))).find((v) => v.attributeValue === name)?.id as string;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  admin = await userWith('boss', ['item_read', 'item_create', 'item_update', 'item_pick', 'itemAttribute_read', 'itemAttribute_create', 'itemAttribute_update', 'itemTaxTemplate_read',
    'itemTaxTemplate_create', 'itemTaxTemplate_update', 'hsn_read', 'hsn_create', 'hsn_update', 'itemGroup_read', 'itemGroup_create', 'itemGroup_update', 'priceList_read', 'priceList_create',
    'priceList_update', 'itemPrice_read', 'itemPrice_create', 'itemPrice_update', 'purchaseOrder_create', 'purchaseOrder_read', 'purchaseOrder_update', 'product_read', 'product_update']);
});

describe('Item Attribute', () => {
  test('a value once however cased, spaced or punctuated; a paper\'s typed words find their value; new words are added, or refused by the setting', async () => {
    const q = await quality();
    const added = await inT(async (ctx) => attributes().update(ctx, q.id, { values: [...(await attributes().get(ctx, q.id)).attributeValues.map((v) => ({ id: v.id, attributeValue: v.attributeValue, abbr: v.abbr })), { attributeValue: ' Sinar  Mas ' }] }));
    expect(added.attributeValues.map((v) => v.attributeValue)).toEqual(['Art Card', 'Sinar Mas']);
    expect(await refusal(inT(async (ctx) => attributes().update(ctx, q.id, { values: [...added.attributeValues, { attributeValue: 'SINAR-MAS.' }] })))).toMatch(/is in the list twice/);
    expect(await refusal(inT((ctx) => attributes().create(ctx, { attributeName: 'paper quality' })))).toBe('Item attribute Paper Quality already exists');
    expect(await refusal(inT((ctx) => attributes().setDisabled(ctx, q.id, true)))).toMatch(/is built in .*it stays enabled/);
    // The fixture's paper typed Art Card / ITC; a new one typed another way takes the same values and template
    const p = await paper('ART  card', 250, 'itc', 25, 36);
    expect(await itemRow(p.id)).toMatchObject({ name: 'Art Card - 250 GSM - ITC', attributes: expect.objectContaining({ quality: 'Art Card', mill: 'ITC' }), template: 'Art Card - 250 GSM - ITC' });
    expect(await rowsOf(p.id)).toEqual({ 'Paper Quality': 'Art Card', GSM: '250', 'Paper Mill': 'ITC', Size: '25 x 36 in' });
    expect((await inT((ctx) => attributes().options(ctx, 'quality'))).map((v) => v.attributeValue)).toEqual(['Art Card', 'Sinar Mas']);
    // A value in use stays: merged instead
    expect(await refusal(inT(async (ctx) => attributes().update(ctx, q.id, { values: [] })))).toMatch(/^Art Card is on \d items: it can't be removed\. Merge it into another value instead/);
    await paper('Royal Board', 300, undefined);
    expect((await inT((ctx) => attributes().options(ctx, 'quality'))).map((v) => v.attributeValue)).toContain('Royal Board');
    await inT((ctx) => app.get(SettingsService).set(ctx, 'masters.add_typed_values', false));
    expect(await refusal(paper('Brand New Board', 300, undefined))).toBe('Paper Quality Brand New Board is not one of Master › Item Attribute › Paper Quality\'s values: add it there first');
    // A numeric attribute keeps every number in use in its range
    const gsm = await inT((ctx) => attributes().ofPaper(ctx, 'gsm'));
    expect(await refusal(inT((ctx) => attributes().update(ctx, gsm.id, { toRange: 250 })))).toMatch(/An item has GSM 300, which the new range leaves out/);
  });

  test('merge (ERPNext\'s rename-merge): items take the other value, a family that becomes another\'s hands its papers over, made names follow, the value goes; history both sides', async () => {
    const a = await paper('Carte Lumina', 300, 'ITC', 20, 30, true);
    const b = await paper('Cart Lumina', 300, 'ITC', 23, 36, true);
    const c = await paper('Carte Lumina', 250, 'ITC', 20, 30, true);
    const [ta, tb] = [(await itemRow(a.id)).variant_of, (await itemRow(b.id)).variant_of];
    expect(ta).not.toBe(tb);
    const q = await quality();
    const [carte, cart] = [await valueId('quality', 'Carte Lumina'), await valueId('quality', 'Cart Lumina')];
    expect(await refusal(inT((ctx) => attributes().mergeValue(ctx, q.id, carte, carte)))).toBe('A value can\'t be merged into itself');
    const done = await inT((ctx) => attributes().mergeValue(ctx, q.id, carte, cart, 'Same board, two spellings'));
    expect(done).toMatchObject({ itemsMoved: 3, templatesMerged: 1 });
    // a's family (300 GSM ITC) is b's now: a moves to b's template, its own goes inactive; c keeps its template, renamed in words
    expect(await itemRow(a.id)).toMatchObject({ variant_of: tb, name: 'Cart Lumina - 300 GSM - ITC - 20 x 30 in', attributes: expect.objectContaining({ quality: 'Cart Lumina' }) });
    expect(await itemRow(ta)).toMatchObject({ status: 0, attributes: expect.objectContaining({ quality: 'Cart Lumina' }) });
    expect(await rowsOf(c.id)).toMatchObject({ 'Paper Quality': 'Cart Lumina' });
    expect((await itemRow(c.id)).template).toBe('Cart Lumina - 250 GSM - ITC');
    expect(await valueId('quality', 'Carte Lumina')).toBeUndefined();
    const history = (await owner.query(`select doc_type, doc_id, changes, reason from change_log where doc_type in ('ITEM_ATTRIBUTE', 'ITEM') and action = 'update' order by seq`)).rows;
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ doc_type: 'ITEM_ATTRIBUTE', doc_id: q.id, reason: 'Same board, two spellings', changes: [expect.objectContaining({ field: 'merged', from: 'Carte Lumina', to: 'Cart Lumina' })] }),
      expect.objectContaining({ doc_id: a.id, changes: [expect.objectContaining({ field: 'name', from: 'Carte Lumina - 300 GSM - ITC - 20 x 30 in', to: 'Cart Lumina - 300 GSM - ITC - 20 x 30 in' })] }),
    ]));
  });

  test('renamed: its items\' words, rows and made names follow', async () => {
    const p = await paper('Cyber XL', 280, 'JK');
    const q = await inT(async (ctx) => attributes().get(ctx, (await attributes().ofPaper(ctx, 'quality')).id));
    await inT((ctx) => attributes().update(ctx, q.id, { values: q.attributeValues.map((v) => (v.attributeValue === 'Cyber XL' ? { id: v.id, attributeValue: 'Cyber XL Gloss', abbr: v.abbr } : { id: v.id, attributeValue: v.attributeValue, abbr: v.abbr })) }));
    expect(await itemRow(p.id)).toMatchObject({ name: 'Cyber XL Gloss - 280 GSM - JK', attributes: expect.objectContaining({ quality: 'Cyber XL Gloss' }), template: 'Cyber XL Gloss - 280 GSM - JK' });
  });
});

describe('templates and variants', () => {
  test('Create Variants makes the sizes ticked (a size it has is said, not made twice); each copies the template\'s listed fields; a template\'s change reaches them', async () => {
    const templateId = (await itemRow(s.t.paper)).variant_of as string;
    const gst5 = await inT((ctx) => taxTemplates().ofRate(ctx, 5));
    await inT((ctx) => items().update(ctx, templateId, { hsnCode: '4802', taxes: [{ itemTaxTemplateId: gst5 }] }));
    const made = await inT(async (ctx) => variants().createVariants(ctx, templateId, { sizeValueIds: [await valueId('size', '23 x 36 in')], newSizes: [{ widthIn: 25, lengthIn: 36 }, { widthIn: 28, lengthIn: 40 }] }));
    expect(made.skipped).toEqual([expect.objectContaining({ size: '23 x 36 in' })]);
    expect(made.made.map((m) => m.name)).toEqual(['Art Card - 300 GSM - ITC - 25 x 36 in', 'Art Card - 300 GSM - ITC - 28 x 40 in']);
    const v = await inT((ctx) => items().get(ctx, made.made[0].id));
    expect(v).toMatchObject({ variantOf: templateId, hsnCode: '4802', gstRate: 5, attributes: expect.objectContaining({ widthIn: 25, lengthIn: 36 }) });
    expect(await rowsOf(v.id)).toEqual({ 'Paper Quality': 'Art Card', GSM: '300', 'Paper Mill': 'ITC', Size: '25 x 36 in' });
    // The template page: its variants with their stock, smallest first
    await inT(async (ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: v.id, storageLocationId: s.t.store, batch: 'OP-1', quantity: 400, rate: 1 }] }));
    const page = await inT((ctx) => variants().get(ctx, templateId));
    expect(page.variantItems.map((x) => [x.size, x.stock])).toEqual([['23 x 36 in', 0], ['25 x 36 in', 400], ['28 x 40 in', 0]]);
    // The template's HSN changes: its variants follow (Item Variant Settings); the setting off: they don't
    await inT((ctx) => items().update(ctx, templateId, { hsnCode: '4810' }));
    expect((await inT((ctx) => items().get(ctx, v.id))).hsnCode).toBe('4810');
    await inT((ctx) => app.get(SettingsService).set(ctx, 'masters.item_variant_update', false));
    await inT((ctx) => items().update(ctx, templateId, { hsnCode: '4802' }));
    expect((await inT((ctx) => items().get(ctx, v.id))).hsnCode).toBe('4810');
    // A template with variants keeps its family
    expect(await refusal(inT((ctx) => items().update(ctx, templateId, { attributes: { quality: 'Art Card', gsm: 350, mill: 'ITC' } })))).toMatch(/has 3 variants: its quality, GSM and mill are theirs too/);
    // A variant's family changes: it moves to that family's template (made now)
    await inT((ctx) => items().update(ctx, v.id, { attributes: { quality: 'Art Card', gsm: 350, mill: 'ITC', widthIn: 25, lengthIn: 36 } }));
    expect((await itemRow(v.id)).template).toBe('Art Card - 350 GSM - ITC');
  });

  test('a template is never bought, stocked or put on a line (the service and the database), and no picker offers it', async () => {
    const templateId = (await itemRow(s.t.paper)).variant_of as string;
    const jobId = await inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
    expect(await refusal(s.inT((ctx) => app.get(MrService).create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: templateId, quantity: 100 }] }), 'ravi'))).toMatch(/is a template: choose one of its variants/);
    expect(await refusal(inT(async (ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), lines: [{ itemId: templateId, quantity: 10, rate: 2 }] }))))
      .toMatch(/is a template: choose one of its variants/);
    expect(await refusal(inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: templateId, storageLocationId: s.t.store, batch: 'X', quantity: 1, rate: 1 }] })))).toMatch(/is a template/);
    await expect(owner.query(`insert into stock_batches (tenant_id, company_id, item_id, batch) values ($1, $2, $3, 'B')`, [s.t.tenantId, s.t.companyId, templateId])).rejects.toThrow(/is a template: choose one of its variants/);
    // An item with stock never becomes a template
    await inT(async (ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'I-1', quantity: 2, rate: 1 }] }));
    await expect(owner.query(`update items set has_variants = true where id = $1`, [s.t.ink])).rejects.toThrow(/has stock: it can't be a template/);
    // The pickers and lists: variants only; the templates' own list and a paper's variants
    const boss = api(admin);
    const listed = (await boss.get('/paper?page=1&limit=100')).body.data.data.map((r: { name: string; hasVariants: boolean }) => r.hasVariants);
    expect(listed).toEqual([false]);
    const tpl = (await boss.get('/inventory/item-templates')).body.data;
    expect(tpl.data.map((r: { name: string; variants: number }) => [r.name, r.variants])).toEqual([['Art Card - 300 GSM - ITC', 1]]);
    const family = (await boss.get(`/paper/${s.t.paper}/variants`)).body.data;
    expect(family.template.name).toBe('Art Card - 300 GSM - ITC');
    expect(family.variants.map((v: { current: boolean; size: string }) => [v.size, v.current])).toEqual([['23 x 36 in', true]]);
    // The paper form picks a template and a size; the quality and mill are the template's
    // The paper form asks its Paper Type (setting masters.paper_needs_type)
    await inT((ctx) => app.get(PaperTypesService).create(ctx, { name: 'Variant Board' }));
    const made = (await boss.post('/paper', { template: tpl.data[0]._id, paperType: 'Variant Board', sizeWidth: '20', sizeLength: '30', quality: 'ignored', gsm: 999 })).body.data;
    expect(made).toMatchObject({ name: 'Art Card - 300 GSM - ITC - 20 x 30 in', quality: 'Art Card', mill: 'ITC', gsm: 300, variantOf: tpl.data[0]._id });
  });
});

describe('Item Tax Template and GST HSN Code (ERPNext get_item_tax_template)', () => {
  test('a line\'s GST: the item\'s taxes valid on the date, else its group\'s up the tree, else its HSN\'s, else the setting', async () => {
    const tax = (date?: string) => inT(async (ctx) => (await app.get(ItemTaxService).taxOf(ctx, [s.t.ink], {}, date)).get(s.t.ink));
    const [gst5, gst12, gst28] = await inT(async (ctx) => Promise.all([5, 12, 28].map((r) => taxTemplates().ofRate(ctx, r))));
    // The fixture's ink was given GST 18 (its own taxes row)
    expect(await tax()).toMatchObject({ gstPercent: 18, source: 'item' });
    // Dated rows: the latest valid on the date
    await inT((ctx) => items().update(ctx, s.t.ink, { taxes: [{ itemTaxTemplateId: gst5 }, { itemTaxTemplateId: gst12, validFrom: daysFrom(10) }] }));
    expect([(await tax())?.gstPercent, (await tax(daysFrom(11)))?.gstPercent]).toEqual([5, 12]);
    // None of its own: its group's, walking up the tree
    const root = (await inT((ctx) => groups().options(ctx, 'ink')))[0];
    const inks = await inT((ctx) => groups().create(ctx, { itemGroupName: 'Inks', parentItemGroupId: root.id, isGroup: true, taxes: [{ itemTaxTemplateId: gst28 }] }));
    const process = await inT((ctx) => groups().create(ctx, { itemGroupName: 'Process inks', parentItemGroupId: inks.id }));
    await inT((ctx) => items().update(ctx, s.t.ink, { taxes: [], itemGroupId: process.id }));
    expect(await tax()).toMatchObject({ gstPercent: 28, source: 'item_group', title: 'GST 28%' });
    // None in the tree: its HSN code's
    await inT((ctx) => groups().update(ctx, inks.id, { taxes: [] }));
    const code = (await inT((ctx) => hsn().list(ctx, { q: '3215' })))[0];
    await inT((ctx) => hsn().update(ctx, code.id, { taxes: [{ itemTaxTemplateId: gst12 }] }));
    expect(await tax()).toMatchObject({ gstPercent: 12, source: 'hsn' });
    // A disabled template is not taken; none left: the setting
    await inT((ctx) => taxTemplates().setDisabled(ctx, gst12, true));
    await inT((ctx) => app.get(SettingsService).set(ctx, 'purchasing.default_gst_percent', 5));
    expect(await tax()).toMatchObject({ gstPercent: 5, source: 'setting' });
    // A PO line with no GST takes it
    const line = (await http().post('/admin/purchase-orders').set({ Authorization: `Bearer ${admin}` })
      .send({ supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), lines: [{ itemId: s.t.ink, quantity: 10, rate: 9 }] })).body.data.lines[0];
    expect(line.gstPercent).toBe(5);
  });

  test('templates: a title once, a slab, untaxed treatments 0%; HSN codes once, 4, 6 or 8 digits, never changed; a disabled one is not taken by a new item', async () => {
    expect(await refusal(inT((ctx) => taxTemplates().create(ctx, { title: 'gst 18%', gstRate: 18 })))).toBe('Item tax template GST 18% already exists');
    expect(await refusal(inT((ctx) => taxTemplates().create(ctx, { title: 'Odd', gstRate: 7 })))).toMatch(/GST 7% is not an allowed rate/);
    expect(await refusal(inT((ctx) => taxTemplates().create(ctx, { title: 'Exempt 5', gstRate: 5, gstTreatment: 'Exempted' })))).toBe('A Exempted template is 0%: only a Taxable one has a rate');
    await expect(owner.query(`insert into item_tax_templates (tenant_id, title, gst_rate, gst_treatment) values ($1, 'Bad', 5, 'Non-GST')`, [s.t.tenantId])).rejects.toThrow(/item_tax_templates_untaxed_zero/);
    expect(await refusal(inT((ctx) => hsn().create(ctx, { hsnCode: '4810' })))).toBe('HSN code 4810 already exists');
    expect(await refusal(inT((ctx) => hsn().create(ctx, { hsnCode: '48101' })))).toBe('An HSN code is 4, 6 or 8 digits ("48101")');
    const h = await inT((ctx) => hsn().create(ctx, { hsnCode: '4802', description: 'Uncoated paper' }));
    expect(await refusal(inT((ctx) => hsn().update(ctx, h.id, { hsnCode: '4803' })))).toMatch(/^An HSN code stays 4802/);
    await inT((ctx) => hsn().setDisabled(ctx, h.id, true));
    expect(await refusal(inT((ctx) => items().create(ctx, { itemType: 'ink', name: 'Glue', hsnCode: '4802' })))).toBe('HSN code 4802 is disabled in Master › GST HSN Code: choose an enabled one');
    await expect(owner.query(`update hsn_codes set hsn_code = '9999' where hsn_code = '4810'`)).rejects.toThrow(/items_hsn_fk/);
    // The screens: the list and the boxes
    expect((await api(admin).get('/inventory/hsn-codes/options')).body.data.map((o: { hsnCode: string }) => o.hsnCode)).toEqual(['3215', '4810']);
  });
});

describe('Item Group (a tree with defaults)', () => {
  test('one tree under All Item Groups; a group only under a group, never under itself or its branch (the service and the database); an item in a group of its own type', async () => {
    const tree = await inT((ctx) => groups().tree(ctx));
    expect(tree[0]).toMatchObject({ itemGroupName: 'All Item Groups', root: true, itemType: null });
    expect(tree.filter((g) => g.depth === 1).map((g) => g.itemGroupName)).toEqual(['Paper', 'Ink & Chemical', 'Films', 'Packing Material', 'Other Materials', 'Finished Goods']);
    const paperGroup = tree.find((g) => g.depth === 1 && g.itemType === 'paper')!;
    const inkGroup = tree.find((g) => g.depth === 1 && g.itemType === 'ink')!;
    expect((await itemRow(s.t.paper)).item_group_id).toBe(paperGroup.id);
    const board = await inT((ctx) => groups().create(ctx, { itemGroupName: 'Board', parentItemGroupId: paperGroup.id, isGroup: true }));
    const fbb = await inT((ctx) => groups().create(ctx, { itemGroupName: 'FBB', parentItemGroupId: board.id, isGroup: true }));
    const wfbb = await inT((ctx) => groups().create(ctx, { itemGroupName: 'WFBB', parentItemGroupId: fbb.id }));
    expect(wfbb).toMatchObject({ itemType: 'paper', depth: 4, path: ['All Item Groups', 'Paper', 'Board', 'FBB'] });
    expect(await refusal(inT((ctx) => groups().create(ctx, { itemGroupName: 'board', parentItemGroupId: paperGroup.id })))).toBe('Item group Board already exists');
    expect(await refusal(inT((ctx) => groups().create(ctx, { itemGroupName: 'Under WFBB', parentItemGroupId: wfbb.id })))).toBe('WFBB is not a group: tick its Is Group first, or choose another');
    expect(await refusal(inT((ctx) => groups().update(ctx, board.id, { parentItemGroupId: fbb.id })))).toBe('It can\'t go under itself or a group under it (FBB)');
    expect(await refusal(inT((ctx) => groups().update(ctx, board.id, { parentItemGroupId: inkGroup.id })))).toBe('Board has items or groups in it: its item type stays Paper'.replace('items or groups', 'groups'));
    expect(await refusal(inT((ctx) => groups().create(ctx, { itemGroupName: 'Loose', parentItemGroupId: tree[0].id })))).toBe('A group right under All Item Groups says its item type');
    await expect(owner.query('update item_groups set parent_item_group_id = $1 where id = $2', [fbb.id, board.id])).rejects.toThrow(/can't go under itself or a group under it/);
    await inT((ctx) => items().update(ctx, s.t.paper, { itemGroupId: fbb.id }));
    expect(await refusal(inT((ctx) => items().update(ctx, s.t.ink, { itemGroupId: fbb.id })))).toBe('Item group FBB is for Paper, not Ink & chemical');
    await expect(owner.query('update items set item_group_id = $1 where id = $2', [inkGroup.id, s.t.paper])).rejects.toThrow(/items_item_group_fk/);
    expect(await refusal(inT((ctx) => groups().setDisabled(ctx, board.id, true)))).toBe('FBB under it is enabled: disable the groups under it first');
    // A list filtered by a group shows its whole branch
    const page = (await api(admin).get(`/paper?page=1&limit=50&itemGroup=${board.id}`)).body.data;
    expect(page.data).toHaveLength(1);
  });

  test('defaults per company (ERPNext Item Group Defaults): a store of the company, a supplier, a buying price list; read for the group\'s own items', async () => {
    const paperGroup = (await inT((ctx) => groups().options(ctx, 'paper')))[0];
    const buying = (await inT((ctx) => lists().list(ctx, { kind: 'buying' })))[0];
    const selling = (await inT((ctx) => lists().list(ctx, { kind: 'selling' })))[0];
    expect(await refusal(inT((ctx) => groups().update(ctx, paperGroup.id, { defaults: [{ companyId: s.t.companyId, defaultPriceListId: selling.id }] })))).toMatch(/is not a buying list/);
    expect(await refusal(inT((ctx) => groups().update(ctx, paperGroup.id, { defaults: [{ companyId: s.t.companyId, defaultWarehouseId: s.t.qc }] })))).toMatch(/QC area is not a store/);
    expect(await refusal(inT((ctx) => groups().update(ctx, paperGroup.id, { defaults: [{ companyId: s.t.companyId }, { companyId: s.t.companyId }] })))).toMatch(/one per company/);
    await inT((ctx) => groups().update(ctx, paperGroup.id, { defaults: [{ companyId: s.t.companyId, defaultWarehouseId: s.t.store, defaultSupplierId: s.t.local, defaultPriceListId: buying.id }] }));
    expect(await inT((ctx) => groups().defaultsFor(ctx, s.t.paper, s.t.companyId))).toEqual({ companyId: s.t.companyId, defaultWarehouseId: s.t.store, defaultSupplierId: s.t.local, defaultPriceListId: buying.id });
    expect(await inT((ctx) => groups().defaultsFor(ctx, s.t.ink, s.t.companyId))).toBeNull();
    // Where its items are received when their storage policy names no place: the group's default store at that plant
    const policy = (itemId: string, plantId: string) => inT(async (ctx) => (await app.get(StoragePolicyService).of(ctx, { plantId, item: { id: itemId, itemType: 'paper' } })).receivingLocationId);
    expect([await policy(s.t.paper, s.t.ahd), await policy(s.t.paper, s.t.vapi)]).toEqual([s.t.store, null]);
    // A PO drafted from an MR asks the group's default supplier when the items were never bought
    const draft = (await http().post('/admin/purchase-orders/from-mr/preview').set({ Authorization: `Bearer ${admin}` }).send({ mrId: (await s.approvedMr()).id, itemType: 'paper' })).body.data.po;
    expect(draft.supplierId).toBe(s.t.local);
    await expect(owner.query(`update item_group_defaults set default_price_list_id = $1`, [selling.id])).rejects.toThrow(/is not a buying list/);
  });
});

describe('Price List and Item Price (ERPNext get_price_list_rate)', () => {
  const setup = () => inT(async (ctx) => {
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [{ kind: 'office', address: '17 B Mahal', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const product = await app.get(ProductsService).create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 0.6 });
    const [selling] = await lists().list(ctx, { kind: 'selling' });
    const [buying] = await lists().list(ctx, { kind: 'buying' });
    return { pt: pt.id, mode: mode.id, client: client.id, product: product.id, selling: selling.id, buying: buying.id };
  });

  test('a list sells or buys; a product\'s price is on a selling list, an item\'s on a buying one, a customer only selling (the service and the database); never two valid on one day', async () => {
    const t = await setup();
    expect(await refusal(inT((ctx) => lists().create(ctx, { priceListName: 'Nothing' })))).toBe('A price list is for selling, buying or both: tick one');
    expect(await refusal(inT((ctx) => lists().create(ctx, { priceListName: 'standard selling', selling: true })))).toBe('Price list Standard Selling already exists');
    expect(await refusal(inT((ctx) => prices().create(ctx, { priceListId: t.buying, productId: t.product, priceListRate: 1 })))).toMatch(/does not sell/);
    expect(await refusal(inT((ctx) => prices().create(ctx, { priceListId: t.selling, itemId: s.t.paper, priceListRate: 1 })))).toMatch(/does not buy/);
    await expect(owner.query(`insert into item_prices (tenant_id, price_list_id, selling, buying, item_id, uom, price_list_rate) values ($1, $2, true, false, $3, 'Sheets', 1)`, [s.t.tenantId, t.selling, s.t.paper])).rejects.toThrow(/item_prices_item_buying/);
    const base = await inT((ctx) => prices().create(ctx, { priceListId: t.selling, productId: t.product, priceListRate: 0.5, validFrom: '2026-01-01' }));
    expect(base).toMatchObject({ uom: 'Nos', priceListName: 'Standard Selling', state: 'current' });
    expect(await refusal(inT((ctx) => prices().create(ctx, { priceListId: t.selling, productId: t.product, priceListRate: 0.55, validFrom: '2026-03-01' }))))
      .toBe('A price on Standard Selling for the same party (anyone) and unit is already valid from 2026-01-01 with no end: end that one first, or change the dates');
    await expect(owner.query(`insert into item_prices (tenant_id, price_list_id, selling, buying, product_id, uom, price_list_rate, valid_from) values ($1, $2, true, false, $3, 'Nos', 0.4, '2026-06-01')`, [s.t.tenantId, t.selling, t.product])).rejects.toThrow(/already valid from 2026-01-01 to open/);
    // A customer's own price beside it is another party: allowed
    await inT((ctx) => prices().create(ctx, { priceListId: t.selling, productId: t.product, customerId: t.client, priceListRate: 0.45, validFrom: '2026-01-01', validUpto: daysFrom(300) }));
    // A price in force is ended, not removed; one not yet in force may go
    expect(await refusal(inT((ctx) => prices().remove(ctx, base.id)))).toBe('This price has been valid since 2026-01-01: end it (set its valid upto) instead of removing it');
    const later = await inT((ctx) => prices().create(ctx, { priceListId: t.selling, productId: t.product, customerId: t.client, priceListRate: 0.52, validFrom: daysFrom(400) }));
    await expect(inT((ctx) => prices().remove(ctx, later.id))).resolves.toEqual({ removed: later.id });
    // A customer's default list sells (the service and the database)
    expect(await refusal(inT((ctx) => app.get(ClientsService).update(ctx, t.client, { defaultPriceListId: t.buying })))).toBe('Price list Standard Buying is not a selling list');
    await expect(owner.query(`update clients set default_price_list_id = $1 where id = $2`, [t.buying, t.client])).rejects.toThrow(/is not a selling list/);
    // The Product page's Item Price connection
    expect((await api(admin).get(`/inventory/item-prices?product=${t.product}`)).body.data.map((p: { priceListRate: number }) => p.priceListRate).sort()).toEqual([0.45, 0.5]);
    expect((await api(await userWith('viewer', ['product_read'])).post('/inventory/item-prices', { priceList: t.selling, product: t.product, priceListRate: 1 })).status).toBe(403);
  });

  test('a Customer PO line\'s rate: the customer\'s own price, else the list\'s, valid on the PO date, on the client\'s default list else the selling setting\'s; none: as before', async () => {
    const t = await setup();
    const rateOn = (date: string) => inT(async (ctx) => (await prices().sellingRate(ctx, { clientId: t.client, productId: t.product, date }))?.rate ?? null);
    expect(await rateOn(today())).toBeNull();
    await inT((ctx) => prices().create(ctx, { priceListId: t.selling, productId: t.product, priceListRate: 0.5, validFrom: daysFrom(-60), validUpto: daysFrom(-10) }));
    await inT((ctx) => prices().create(ctx, { priceListId: t.selling, productId: t.product, priceListRate: 0.48, validFrom: daysFrom(-9) }));
    expect([await rateOn(daysFrom(-30)), await rateOn(today()), await rateOn(daysFrom(-90))]).toEqual([0.5, 0.48, null]);
    await inT((ctx) => prices().create(ctx, { priceListId: t.selling, productId: t.product, customerId: t.client, priceListRate: 0.45, validFrom: daysFrom(-20) }));
    expect([await rateOn(daysFrom(-30)), await rateOn(today())]).toEqual([0.5, 0.45]);
    // The client's own default list: its prices, not the setting's list's
    const special = await inT((ctx) => lists().create(ctx, { priceListName: 'Pharma', selling: true }));
    await inT((ctx) => prices().create(ctx, { priceListId: special.id, productId: t.product, priceListRate: 0.4, validFrom: daysFrom(-5) }));
    await inT((ctx) => app.get(ClientsService).update(ctx, t.client, { defaultPriceListId: special.id }));
    expect(await rateOn(today())).toBe(0.4);
    const cpo = await inT((ctx) => app.get(CustomerPosService).create(ctx, {
      plantId: s.t.ahd, clientId: t.client, orderModeId: t.mode, poNo: 'SUN/1', poDate: daysFrom(-2), requestedDelivery: daysFrom(30),
      lines: [{ productId: t.product, paperTypeId: t.pt, quantity: 500 }, { productId: t.product, paperTypeId: t.pt, quantity: 3000, rate: 0.39 }],
    }));
    expect(cpo.lines.map((l) => l.rate)).toEqual([0.4, 0.39]);
    // Before any price: no rate (its Order the product's own, as before); the form's rate says where it came from
    const old = await inT((ctx) => app.get(CustomerPosService).create(ctx, { plantId: s.t.ahd, clientId: t.client, orderModeId: t.mode, poNo: 'SUN/2', poDate: daysFrom(-90), requestedDelivery: daysFrom(30), lines: [{ productId: t.product, paperTypeId: t.pt, quantity: 500 }] }));
    expect(old.lines[0].rate).toBeNull();
    expect((await api(admin).get(`/inventory/item-prices/selling-rate?product=${t.product}&date=${daysFrom(-90)}`)).body.data).toMatchObject({ rate: 0.6, source: 'product' });
    expect((await api(admin).get(`/inventory/item-prices/selling-rate?product=${t.product}&date=${today()}`)).body.data).toMatchObject({ rate: 0.4, source: 'price_list', priceListName: 'Pharma' });
  });

  test('a PO line\'s rate: the supplier\'s own price, else the list\'s, in the line\'s unit else the stock unit\'s times the factor, a variant\'s template\'s; the supplier\'s, group\'s or setting\'s list; none: as before', async () => {
    const t = await setup();
    const rate = (uom: string, supplierId = s.t.mumbai, itemId = s.t.paper) => inT(async (ctx) => (await prices().buyingRate(ctx, { supplierId, itemId, uom, date: today(), companyId: s.t.companyId }))?.rate ?? null);
    expect(await rate('Sheets')).toBeNull();
    // On the template: every variant takes it (ERPNext: a variant's price, else its template's)
    const templateId = (await itemRow(s.t.paper)).variant_of as string;
    await inT((ctx) => prices().create(ctx, { priceListId: t.buying, itemId: templateId, uom: 'Sheets', priceListRate: 2, validFrom: daysFrom(-5) }));
    expect(await rate('Sheets')).toBe(2);
    await inT((ctx) => prices().create(ctx, { priceListId: t.buying, itemId: s.t.paper, uom: 'Sheets', priceListRate: 2.2, validFrom: daysFrom(-5) }));
    // In Ream (500 sheets) with no Ream price: the Sheets price times 500; a Ream price: that
    expect([await rate('Sheets'), await rate('Ream')]).toEqual([2.2, 1100]);
    await inT((ctx) => prices().create(ctx, { priceListId: t.buying, itemId: s.t.paper, uom: 'Ream', priceListRate: 1000, validFrom: daysFrom(-5) }));
    expect(await rate('Ream')).toBe(1000);
    // The supplier's own price beats the general one; another supplier gets the general one
    await inT((ctx) => prices().create(ctx, { priceListId: t.buying, itemId: s.t.paper, supplierId: s.t.mumbai, uom: 'Sheets', priceListRate: 1.9, validFrom: daysFrom(-5) }));
    expect([await rate('Sheets'), await rate('Sheets', s.t.local)]).toEqual([1.9, 2.2]);
    // The item group's default list, then the supplier's own default list
    const contract = await inT((ctx) => lists().create(ctx, { priceListName: 'Board contract', buying: true }));
    await inT((ctx) => prices().create(ctx, { priceListId: contract.id, itemId: s.t.paper, uom: 'Sheets', priceListRate: 1.5, validFrom: daysFrom(-5) }));
    const paperGroup = (await inT((ctx) => groups().options(ctx, 'paper')))[0];
    await inT((ctx) => groups().update(ctx, paperGroup.id, { defaults: [{ companyId: s.t.companyId, defaultPriceListId: contract.id }] }));
    expect(await rate('Sheets', s.t.local)).toBe(1.5);
    await inT((ctx) => app.get(SuppliersService).update(ctx, s.t.local, { defaultPriceListId: t.buying }));
    expect(await rate('Sheets', s.t.local)).toBe(2.2);
    // A direct PO line with no rate takes it (Shree Paper Mart has no list of its own: the group's, its general price);
    // an item with no price still needs its rate typed (as before)
    const po = await inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), lines: [{ itemId: s.t.paper, quantity: 100, uom: 'Sheets' }] }));
    expect(po.lines[0].rate).toBe(1.5);
    expect(await refusal(inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), lines: [{ itemId: s.t.ink, quantity: 1 }] })))).toBe('Line 1: Rate is required');
  });
});

describe('the purchase unit (ERPNext: purchase_uom)', () => {
  test('one of the item\'s units (the service and the database); a unit taken off the item can\'t stay its purchase unit', async () => {
    expect((await inT((ctx) => items().update(ctx, s.t.paper, { purchaseUom: 'ream' }))).purchaseUom).toBe('Ream');
    expect(await refusal(inT((ctx) => items().update(ctx, s.t.paper, { purchaseUom: 'Box' })))).toBe('It can\'t be bought in Box: Box is not one of its units (give it a conversion from Box to Sheets first)');
    expect(await refusal(inT((ctx) => items().update(ctx, s.t.paper, { purchaseUoms: [{ uom: 'Kg', factor: 16.5 }] })))).toMatch(/It can't be bought in Ream/);
    expect((await inT((ctx) => items().update(ctx, s.t.ink, { purchaseUom: 'g' }))).purchaseUom).toBe('g');
    await expect(owner.query(`update items set purchase_uom = 'Box' where id = $1`, [s.t.paper])).rejects.toThrow(/is not one of its units/);
    await expect(owner.query(`delete from item_uoms where item_id = $1 and uom = 'Ream'`, [s.t.paper])).rejects.toThrow(/is not one of its units/);
  });

  test('an RFQ line and a PO draft start in it', async () => {
    await inT((ctx) => items().update(ctx, s.t.paper, { purchaseUom: 'Ream' }));
    const mr = await s.approvedMr();
    const rfq = await s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: mr.lines[0].id }], suppliers: [s.t.mumbai], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    expect((await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).lines[0]).toMatchObject({ askedUom: 'Ream', askedQuantity: 6, quantity: 3000 });
    const mr2 = await s.approvedMr();
    const draft = (await http().post('/admin/purchase-orders/from-mr/preview').set({ Authorization: `Bearer ${admin}` }).send({ mrId: mr2.id, itemType: 'paper' })).body.data.po;
    expect(draft.lines[0]).toMatchObject({ quantity: 6, uom: 'Ream', quantityStock: 3000 });
  });
});
