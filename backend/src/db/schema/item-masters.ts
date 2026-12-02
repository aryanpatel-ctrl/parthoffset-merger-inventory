import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { items, suppliers, units } from './masters';
import { clients, products } from './order-masters';
import { companies, storageLocations } from './org';

/**
 * The item master's own masters, as ERPNext keeps them (report 2026-12-01, items 8, 9, 11; owner 2026-12-01: ERPNext's
 * design and names): Item Attribute (with its values) and an item's variant attributes; Item Tax Template, GST HSN Code
 * and the taxes rows of an item, an item group and an HSN code; the Item Group tree with its defaults; Price List and
 * Item Price. Tenant-wide like items. Migrations 0207–0212.
 */

/** Item Attribute (0207): a name once per company; numeric (GSM: from, to, by) or a list of values; disabled, never deleted */
export const itemAttributes = pgTable('item_attributes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  attributeName: text('attribute_name').notNull(),
  numericValues: boolean('numeric_values').notNull().default(false),
  fromRange: numeric('from_range', { precision: 18, scale: 3 }),
  toRange: numeric('to_range', { precision: 18, scale: 3 }),
  increment: numeric('increment', { precision: 18, scale: 3 }),
  // The paper detail it holds in items.attributes (quality, mill, gsm, size): built in, renamed but never disabled
  paperField: text('paper_field'),
  disabled: boolean('disabled').notNull().default(false),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('item_attributes_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('item_attributes_tenant_name').on(t.tenantId, sql`lower(${t.attributeName})`),
  uniqueIndex('item_attributes_tenant_paper_field').on(t.tenantId, t.paperField).where(sql`${t.paperField} is not null`),
  check('item_attributes_paper_field', sql`${t.paperField} is null or ${t.paperField} in ('quality', 'mill', 'gsm', 'size')`),
]);

/** Item Attribute Value (0207): once per attribute however cased, spaced or punctuated (value_key); abbr once per attribute */
export const itemAttributeValues = pgTable('item_attribute_values', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  attributeId: uuid('attribute_id').notNull(),
  // Numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  attributeValue: text('attribute_value').notNull(),
  valueKey: text('value_key').generatedAlwaysAs(sql`attribute_value_key("attribute_value")`),
  abbr: text('abbr').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('item_attribute_values_tenant_id').on(t.tenantId, t.id),
  unique('item_attribute_values_of_attribute').on(t.tenantId, t.attributeId, t.id),
  foreignKey({ name: 'item_attribute_values_attribute_fk', columns: [t.tenantId, t.attributeId], foreignColumns: [itemAttributes.tenantId, itemAttributes.id] }),
  uniqueIndex('item_attribute_values_key').on(t.tenantId, t.attributeId, t.valueKey),
  uniqueIndex('item_attribute_values_line_no').on(t.attributeId, t.lineNo),
]);

/**
 * Item Variant Attribute (0208): an item's attribute rows. On a template, a row with a value fixes it for every variant
 * and one without is what they differ by; a variant has its template's fixed values (checked at commit)
 */
export const itemVariantAttributes = pgTable('item_variant_attributes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  itemId: uuid('item_id').notNull(),
  // Numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  attributeId: uuid('attribute_id').notNull(),
  attributeValueId: uuid('attribute_value_id'),
  numericValue: numeric('numeric_value', { precision: 18, scale: 3 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('item_variant_attributes_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'item_variant_attributes_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'item_variant_attributes_attribute_fk', columns: [t.tenantId, t.attributeId], foreignColumns: [itemAttributes.tenantId, itemAttributes.id] }),
  foreignKey({ name: 'item_variant_attributes_value_fk', columns: [t.tenantId, t.attributeId, t.attributeValueId], foreignColumns: [itemAttributeValues.tenantId, itemAttributeValues.attributeId, itemAttributeValues.id] }),
  uniqueIndex('item_variant_attributes_one').on(t.itemId, t.attributeId),
  index('item_variant_attributes_item_id_fk_idx').on(t.tenantId, t.itemId),
]);

/** Item Tax Template (0209): a GST rate slab and its treatment; disabled, never deleted */
export const itemTaxTemplates = pgTable('item_tax_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  title: text('title').notNull(),
  gstRate: numeric('gst_rate', { precision: 5, scale: 2 }).notNull(),
  // Taxable, Nil-Rated, Exempted, Non-GST (domain/item-tax GST_TREATMENTS)
  gstTreatment: text('gst_treatment').notNull().default('Taxable'),
  disabled: boolean('disabled').notNull().default(false),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('item_tax_templates_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('item_tax_templates_tenant_title').on(t.tenantId, sql`lower(${t.title})`),
  check('item_tax_templates_gst_treatment', sql`${t.gstTreatment} in ('Taxable', 'Nil-Rated', 'Exempted', 'Non-GST')`),
]);

/** GST HSN Code (0209): a code once per company, its words and its taxes rows (hsn_code_taxes); items link it by the code */
export const hsnCodes = pgTable('hsn_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  hsnCode: text('hsn_code').notNull(),
  description: text('description'),
  disabled: boolean('disabled').notNull().default(false),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('hsn_codes_tenant_id').on(t.tenantId, t.id),
  unique('hsn_codes_tenant_code').on(t.tenantId, t.hsnCode),
]);

/** The taxes rows (ERPNext Item Tax) of an item, an item group and an HSN code: a template from a date (none: always) */
const taxesColumns = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // Numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  itemTaxTemplateId: uuid('item_tax_template_id').notNull(),
  validFrom: date('valid_from'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const hsnCodeTaxes = pgTable('hsn_code_taxes', { ...taxesColumns(), hsnCodeId: uuid('hsn_code_id').notNull() }, (t) => [
  foreignKey({ name: 'hsn_code_taxes_hsn_fk', columns: [t.tenantId, t.hsnCodeId], foreignColumns: [hsnCodes.tenantId, hsnCodes.id] }),
  foreignKey({ name: 'hsn_code_taxes_template_fk', columns: [t.tenantId, t.itemTaxTemplateId], foreignColumns: [itemTaxTemplates.tenantId, itemTaxTemplates.id] }),
  index('hsn_code_taxes_hsn_code_id_fk_idx').on(t.tenantId, t.hsnCodeId),
]);

export const itemTaxes = pgTable('item_taxes', { ...taxesColumns(), itemId: uuid('item_id').notNull() }, (t) => [
  foreignKey({ name: 'item_taxes_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'item_taxes_template_fk', columns: [t.tenantId, t.itemTaxTemplateId], foreignColumns: [itemTaxTemplates.tenantId, itemTaxTemplates.id] }),
  index('item_taxes_item_id_fk_idx').on(t.tenantId, t.itemId),
]);

/**
 * Item Group (0212): one tree per company under "All Item Groups" (no item type); every other group of one item type,
 * its parent's; only under a group (is_group), never under itself (the trigger item_groups_tree). hsn_code: a new item's
 * default HSN. Disabled, never deleted
 */
export const itemGroups = pgTable('item_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  itemGroupName: text('item_group_name').notNull(),
  parentItemGroupId: uuid('parent_item_group_id'),
  isGroup: boolean('is_group').notNull().default(false),
  itemType: text('item_type'),
  hsnCode: text('hsn_code'),
  disabled: boolean('disabled').notNull().default(false),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('item_groups_tenant_id').on(t.tenantId, t.id),
  unique('item_groups_tenant_id_type').on(t.tenantId, t.id, t.itemType),
  foreignKey({ name: 'item_groups_parent_fk', columns: [t.tenantId, t.parentItemGroupId], foreignColumns: [t.tenantId, t.id] }),
  foreignKey({ name: 'item_groups_hsn_fk', columns: [t.tenantId, t.hsnCode], foreignColumns: [hsnCodes.tenantId, hsnCodes.hsnCode] }),
  uniqueIndex('item_groups_one_root').on(t.tenantId).where(sql`${t.parentItemGroupId} is null`),
  uniqueIndex('item_groups_tenant_name').on(t.tenantId, sql`lower(${t.itemGroupName})`),
  index('item_groups_parent_item_group_id_fk_idx').on(t.tenantId, t.parentItemGroupId),
]);

/** Item Group Defaults (0212; ERPNext Item Default): per company, the default store, supplier and buying price list */
export const itemGroupDefaults = pgTable('item_group_defaults', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  itemGroupId: uuid('item_group_id').notNull(),
  // Numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  companyId: uuid('company_id').notNull(),
  defaultWarehouseId: uuid('default_warehouse_id'),
  defaultSupplierId: uuid('default_supplier_id'),
  defaultPriceListId: uuid('default_price_list_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('item_group_defaults_tenant_id').on(t.tenantId, t.id),
  unique('item_group_defaults_one_per_company').on(t.itemGroupId, t.companyId),
  foreignKey({ name: 'item_group_defaults_group_fk', columns: [t.tenantId, t.itemGroupId], foreignColumns: [itemGroups.tenantId, itemGroups.id] }),
  foreignKey({ name: 'item_group_defaults_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'item_group_defaults_warehouse_fk', columns: [t.tenantId, t.defaultWarehouseId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'item_group_defaults_supplier_fk', columns: [t.tenantId, t.defaultSupplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'item_group_defaults_price_list_fk', columns: [t.tenantId, t.defaultPriceListId], foreignColumns: [priceLists.tenantId, priceLists.id] }),
  index('item_group_defaults_item_group_id_fk_idx').on(t.tenantId, t.itemGroupId),
]);

export const itemGroupTaxes = pgTable('item_group_taxes', { ...taxesColumns(), itemGroupId: uuid('item_group_id').notNull() }, (t) => [
  foreignKey({ name: 'item_group_taxes_group_fk', columns: [t.tenantId, t.itemGroupId], foreignColumns: [itemGroups.tenantId, itemGroups.id] }),
  foreignKey({ name: 'item_group_taxes_template_fk', columns: [t.tenantId, t.itemTaxTemplateId], foreignColumns: [itemTaxTemplates.tenantId, itemTaxTemplates.id] }),
  index('item_group_taxes_item_group_id_fk_idx').on(t.tenantId, t.itemGroupId),
]);

/** Price List (0210): selling and / or buying, enabled; never deleted */
export const priceLists = pgTable('price_lists', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  priceListName: text('price_list_name').notNull(),
  currency: text('currency').notNull().default('INR'),
  selling: boolean('selling').notNull().default(false),
  buying: boolean('buying').notNull().default(false),
  enabled: boolean('enabled').notNull().default(true),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('price_lists_tenant_id').on(t.tenantId, t.id),
  unique('price_lists_tenant_id_kind').on(t.tenantId, t.id, t.selling, t.buying),
  uniqueIndex('price_lists_tenant_name').on(t.tenantId, sql`lower(${t.priceListName})`),
  check('price_lists_kind', sql`${t.selling} or ${t.buying}`),
]);

/**
 * Item Price (0210): a rate on a price list for a product (selling) or an item (buying), for one customer / supplier or
 * anyone, in a unit, valid from a date to a date or open. Its list's selling / buying copied (and kept) by the key.
 * Two of one list, product or item, party and unit never valid on one day (the trigger item_prices_no_overlap)
 */
export const itemPrices = pgTable('item_prices', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  priceListId: uuid('price_list_id').notNull(),
  selling: boolean('selling').notNull(),
  buying: boolean('buying').notNull(),
  productId: uuid('product_id'),
  itemId: uuid('item_id'),
  customerId: uuid('customer_id'),
  supplierId: uuid('supplier_id'),
  uom: text('uom').notNull(),
  priceListRate: numeric('price_list_rate', { precision: 18, scale: 4 }).notNull(),
  validFrom: date('valid_from').notNull().default(sql`CURRENT_DATE`),
  validUpto: date('valid_upto'),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('item_prices_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'item_prices_price_list_fk', columns: [t.tenantId, t.priceListId, t.selling, t.buying], foreignColumns: [priceLists.tenantId, priceLists.id, priceLists.selling, priceLists.buying] }).onUpdate('cascade'),
  foreignKey({ name: 'item_prices_product_fk', columns: [t.tenantId, t.productId], foreignColumns: [products.tenantId, products.id] }),
  foreignKey({ name: 'item_prices_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'item_prices_customer_fk', columns: [t.tenantId, t.customerId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'item_prices_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'item_prices_uom_fk', columns: [t.tenantId, t.uom], foreignColumns: [units.tenantId, units.code] }),
  index('item_prices_product_id_fk_idx').on(t.tenantId, t.productId, t.validFrom),
  index('item_prices_item_id_fk_idx').on(t.tenantId, t.itemId, t.validFrom),
  check('item_prices_one_of', sql`num_nonnulls(${t.productId}, ${t.itemId}) = 1`),
]);
