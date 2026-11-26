import { sql } from 'drizzle-orm';
import { check, boolean, date, foreignKey, index, integer, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';

/**
 * The order flow's masters: paper types, categories (with the paper types an order of the category may use), order
 * modes, clients (customers, with their office and factory addresses) and products (a client's printed products).
 * Tenant-wide (no company or plant), like items and suppliers. Status 1 active, 0 inactive: an inactive record stays
 * on old documents but can't be chosen on new ones.
 */

/** Paper types an order is printed on (Art Paper, Maplitho, FBB …) */
export const paperTypes = pgTable('paper_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // A short label (AP for Art Paper), worked out from the name when none is given; not unique, as in the current app
  code: text('code'),
  name: text('name').notNull(),
  /** A calendar's binding is offered on this paper (owner 2026-11-21: was a list of names in the form) */
  allowsBinding: boolean('allows_binding').notNull().default(false),
  // Uncoated paper (owner 2026-11-22): the ink calculator lays its uncoated g/m² on it (was a list of quality names)
  uncoated: boolean('uncoated').notNull().default(false),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('paper_types_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('paper_types_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
]);

/** Product categories (Box, Label, Leaflet …); the code is part of product codes (P00001BO) */
export const categories = pgTable('categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  // A product's size has 2 (L x B) or 3 (L x B x H: boxes, catch covers) measures
  sizeDimensions: integer('size_dimensions').notNull().default(2),
  /** Which process selection its order shows (owner 2026-11-21: from the master, never from its name) */
  processForm: text('process_form').notNull().default('general'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('categories_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('categories_tenant_code').on(t.tenantId, t.code),
  uniqueIndex('categories_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
]);

/** The paper types an order of a category may be printed on (at least one per category) */
export const categoryPaperTypes = pgTable('category_paper_types', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  categoryId: uuid('category_id').notNull(),
  paperTypeId: uuid('paper_type_id').notNull(),
}, (t) => [
  primaryKey({ columns: [t.categoryId, t.paperTypeId] }),
  foreignKey({ name: 'category_paper_types_category_fk', columns: [t.tenantId, t.categoryId], foreignColumns: [categories.tenantId, categories.id] }).onDelete('cascade'),
  foreignKey({ name: 'category_paper_types_paper_type_fk', columns: [t.tenantId, t.paperTypeId], foreignColumns: [paperTypes.tenantId, paperTypes.id] }),
]);

/** How an order reaches us (Courier, EMail, Physical, Whatsapp …) */
export const orderModes = pgTable('order_modes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('order_modes_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('order_modes_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
]);

/** Clients (SAP: business partner as customer; Dynamics 365: customers) */
export const clients = pgTable('clients', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  mailingName: text('mailing_name'),
  // registered / composition / unregistered / sez / overseas
  gstRegistrationType: text('gst_registration_type').notNull(),
  gstin: text('gstin'),
  pan: text('pan'),
  // The GST state code (place of supply: IGST or CGST + SGST): from the GSTIN, else the billing address's state
  // (owner decision 2026-10-31); none for an overseas client (export)
  stateCode: text('state_code'),
  // An overseas client's own tax number (VAT, EIN …)
  taxId: text('tax_id'),
  phone: text('phone'),
  email: text('email'),
  website: text('website'),
  contactName: text('contact_name'),
  contactPhone: text('contact_phone'),
  contactEmail: text('contact_email'),
  // Its open orders' value may not pass it without a release (SAP's credit limit); null: no limit
  creditLimit: numeric('credit_limit', { precision: 18, scale: 2 }),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('clients_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('clients_tenant_code').on(t.tenantId, t.code),
  // A GSTIN or email may be on two clients (one company's divisions): saved with a warning, found by these
  index('clients_tenant_gstin').on(t.tenantId, t.gstin),
  index('clients_tenant_email').on(t.tenantId, sql`lower(${t.email})`),
]);

/** A client's addresses: its office and its factories (where orders are delivered) */
export const clientAddresses = pgTable('client_addresses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  clientId: uuid('client_id').notNull(),
  // office / factory
  kind: text('kind').notNull(),
  // The unit's own name ("Unit 2, Sanand"), if any
  name: text('name'),
  address: text('address').notNull(),
  country: text('country').notNull().default('India'),
  state: text('state'),
  city: text('city'),
  district: text('district'),
  pincode: text('pincode'),
  contactName: text('contact_name'),
  contactPhone: text('contact_phone'),
  contactEmail: text('contact_email'),
  position: integer('position').notNull().default(0),
}, (t) => [
  unique('client_addresses_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'client_addresses_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }).onDelete('cascade'),
  index('client_addresses_client').on(t.tenantId, t.clientId),
]);

/** Products: what a client orders (a box, a label …), with its category, GSM, size and agreed rate */
export const products = pgTable('products', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  categoryId: uuid('category_id').notNull(),
  clientId: uuid('client_id').notNull(),
  gsm: integer('gsm').notNull(),
  // "L x B" or "L x B x H", as the current app keeps it
  size: text('size'),
  artwork: text('artwork'),
  // Its usual specs (owner 2026-11-17: a repeat order starts from them): the box style and the board's grain as its SOB
  // keeps them, and the UPS its Job Sheet usually prints; filled from its first approved SOB and Job Sheet when empty
  boxStyle: text('box_style'),
  boardDirection: text('board_direction'),
  ups: integer('ups'),
  // The agreed rate per piece, and the last change of it (why, from when, made where)
  // Up to 4 decimals: per-piece rates such as ₹0.185 (owner decision 2026-11-03)
  rate: numeric('rate', { precision: 18, scale: 4 }),
  rateChangeReason: text('rate_change_reason'),
  rateEffectiveDate: date('rate_effective_date'),
  rateChangeSource: text('rate_change_source'),
  rateChangeRef: text('rate_change_ref'),
  gsmChangeReason: text('gsm_change_reason'),
  gsmEffectiveDate: date('gsm_effective_date'),
  gsmChangeSource: text('gsm_change_source'),
  gsmChangeRef: text('gsm_change_ref'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('products_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('products_tenant_code').on(t.tenantId, t.code),
  check('products_ups', sql`${t.ups} is null or ${t.ups} between 1 and 500`),
  foreignKey({ name: 'products_category_fk', columns: [t.tenantId, t.categoryId], foreignColumns: [categories.tenantId, categories.id] }),
  foreignKey({ name: 'products_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  index('products_tenant_client').on(t.tenantId, t.clientId),
  index('products_tenant_category').on(t.tenantId, t.categoryId),
  // One active product per name, category and client
  uniqueIndex('products_tenant_active_name').on(t.tenantId, sql`lower(${t.name})`, t.categoryId, t.clientId).where(sql`status = 1`),
]);

/**
 * Production options an order's process is chosen from (the current app's Coating, Lamination, Binding and Pesting
 * masters; SAP: customizing values). A coating may need its own coating plate (the current app: "Drip Off").
 */
export const processOptions = pgTable('process_options', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // coating / lamination / binding / pesting / emboss
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  needsPlate: boolean('needs_plate').notNull().default(false),
  /** A lamination that is a base (Silver) or a finish laid over one (Thermal, Velvet); none: on its own */
  role: text('role'),
  /** The categories it is offered for (none: every category) */
  categoryIds: uuid('category_ids').array().notNull().default(sql`'{}'::uuid[]`),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_options_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('process_options_tenant_kind_name').on(t.tenantId, t.kind, sql`lower(${t.name})`),
]);
