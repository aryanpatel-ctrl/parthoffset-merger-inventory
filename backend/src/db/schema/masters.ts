import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';

/**
 * One item master for everything the factory buys and stocks (SAP: material master with material types; Dynamics
 * 365: released products). Common fields for every item, and the details of its type (paper: quality, GSM, size,
 * mill …) in `attributes`, checked against the type's definition in code.
 * Types as the current app's inventory: paper, ink (inks and chemicals), films, packing, other; and finished goods (one
 * per product, made by the platform: M0e).
 */
export const items = pgTable('items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  itemType: text('item_type').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  // Stock is kept and counted in this unit (paper: Sheets)
  stockUom: text('stock_uom').notNull(),
  hsnCode: text('hsn_code'),
  gstRate: numeric('gst_rate', { precision: 5, scale: 2 }),
  // Standard purchase rate per rateUom (the last agreed rate lives on POs)
  rate: numeric('rate', { precision: 18, scale: 4 }),
  rateUom: text('rate_uom'),
  // No minimum stock here: an item's reorder level is its company's (stock: item_reorder_rules, the one place; owner
  // 2026-11-02, the Reorder Levels page is what the store watches)
  // How many days a delivery keeps from its receipt, when the supplier gives no expiry date (null: it does not expire)
  shelfLifeDays: integer('shelf_life_days'),
  // Store Inventory or Floor Inventory (owner 2026-11-05): floor material is bought in big packs for many jobs and may
  // sit on the production floor; the rest stays in the store until it is issued to its job
  stockSection: text('stock_section').notNull().default('store'),
  attributes: jsonb('attributes').notNull().default(sql`'{}'::jsonb`),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('items_tenant_code').on(t.tenantId, t.code),
  check('items_item_type', sql`${t.itemType} in ('paper', 'ink', 'films', 'packing', 'other', 'finished')`),
  check('items_status', sql`${t.status} in (0, 1)`),
  unique('items_tenant_id').on(t.tenantId, t.id),
  index('items_tenant_type_status').on(t.tenantId, t.itemType, t.status),
  // A product's finished goods item: one per product, naming it (M0e)
  uniqueIndex('items_finished_per_product').on(t.tenantId, sql`(${t.attributes}->>'productId')`).where(sql`${t.itemType} = 'finished'`),
  check('items_finished_product', sql`${t.itemType} <> 'finished' or ${t.attributes} ? 'productId'`),
  check('items_stock_section', sql`${t.stockSection} in ('store', 'floor')`),
]);

/** The units an item is bought in, besides its stock unit: 1 <uom> = factor × stock unit (1 Ream = 500 Sheets) */
export const itemUoms = pgTable('item_uoms', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  itemId: uuid('item_id').notNull(),
  uom: text('uom').notNull(),
  factor: numeric('factor', { precision: 18, scale: 6 }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.itemId, t.uom] }),
  foreignKey({ name: 'item_uoms_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }).onDelete('cascade'),
]);

/**
 * Suppliers (SAP: business partner as supplier with its roles; Dynamics 365: vendors). Their roles say what they are
 * asked for: material (bought on RFQs and POs) and / or tooling (the vendors of plates, dies and blocks of the
 * process steps; the current app kept those in a separate Vendor master).
 */
export const suppliers = pgTable('suppliers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  mailingName: text('mailing_name'),
  // registered / composition / unregistered / sez / overseas
  gstRegistrationType: text('gst_registration_type').notNull().default('registered'),
  gstin: text('gstin'),
  pan: text('pan'),
  stateCode: text('state_code'),
  country: text('country').notNull().default('India'),
  state: text('state'),
  city: text('city'),
  pincode: text('pincode'),
  address: text('address'),
  factoryAddress: text('factory_address'),
  phone: text('phone'),
  email: text('email'),
  website: text('website'),
  contactName: text('contact_name'),
  contactPhone: text('contact_phone'),
  contactEmail: text('contact_email'),
  paymentTerms: text('payment_terms'),
  whatsappNumber: text('whatsapp_number'),
  // { given, at, by }: messages on WhatsApp only with the supplier's consent
  whatsappConsent: jsonb('whatsapp_consent'),
  // WhatsApp Web only: a group (its id, ending in the group suffix) that takes the supplier's messages instead of its number
  whatsappGroupId: text('whatsapp_group_id'),
  // What they supply (item types), for choosing whom to ask in an RFQ
  itemTypes: text('item_types').array().notNull().default(sql`'{}'::text[]`),
  // material / tooling, at least one (every supplier before the roles: material)
  roles: text('roles').array().notNull().default(sql`'{material}'::text[]`),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('suppliers_tenant_code').on(t.tenantId, t.code),
  check('suppliers_status', sql`${t.status} in (0, 1)`),
  unique('suppliers_tenant_id').on(t.tenantId, t.id),
  index('suppliers_tenant_gstin').on(t.tenantId, t.gstin),
  check('suppliers_roles', sql`cardinality(${t.roles}) > 0 and ${t.roles} <@ array['material', 'tooling', 'job_work']::text[]`),
]);

/** Running numbers for master codes (items, suppliers …), per tenant and kind */
export const masterCodeCounters = pgTable('master_code_counters', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  kind: text('kind').notNull(),
  nextValue: bigint('next_value', { mode: 'number' }).notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.kind] })]);
