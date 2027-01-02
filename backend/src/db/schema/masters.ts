import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { clients, paperTypes } from './order-masters';
import { hsnCodes, itemGroups, priceLists } from './item-masters';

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
  // Its GST HSN Code (0209: Master › GST HSN Code, linked by the code). Its GST: its taxes rows (item_taxes), not a field
  hsnCode: text('hsn_code'),
  // Standard purchase rate per rateUom (the last agreed rate lives on POs)
  rate: numeric('rate', { precision: 18, scale: 4 }),
  rateUom: text('rate_uom'),
  // No minimum stock here: an item's reorder level is its company's (stock: material_planning_policies, the one place;
  // owner 2026-11-02, the Reorder Levels page is what the store watches)
  // How many days a delivery keeps from its receipt, when the supplier gives no expiry date (null: it does not expire)
  shelfLifeDays: integer('shelf_life_days'),
  // Store Inventory or Floor Inventory (owner 2026-11-05): floor material is bought in big packs for many jobs and may
  // sit on the production floor; the rest stays in the store until it is issued to its job
  stockSection: text('stock_section').notNull().default('store'),
  attributes: jsonb('attributes').notNull().default(sql`'{}'::jsonb`),
  // A paper's Paper Type (Master › Paper Type, the order's; owner 2026-11-22): a real link (0195, was in its attributes)
  paperTypeId: uuid('paper_type_id'),
  // ERPNext's variants (0208): a template (has_variants: never bought, stocked or on a line) and the template a variant
  // is made from. Its attribute rows: item_variant_attributes (a paper's quality, GSM, mill and size; attributes keeps
  // their words for the readers, equal to the rows both ways by the database)
  hasVariants: boolean('has_variants').notNull().default(false),
  variantOf: uuid('variant_of'),
  // Its place in Master › Item Group (0212): a group of its own type; written with none, its type's group
  itemGroupId: uuid('item_group_id'),
  // The unit it is bought in (ERPNext: purchase_uom; 0211): RFQ, PO and MR buy lines start in it. One of its units
  purchaseUom: text('purchase_uom'),
  // ERPNext Item over_delivery_receipt_allowance (report 2026-12-01 item 20): how far above its PO line a GRN may
  // receive this item, and a dispatch may send it above its order (%); null: the plant's settings
  // (receiving.over_receipt_percent, dispatch.over_delivery_pct). Beyond it only with the right and a reason
  overDeliveryReceiptAllowance: numeric('over_delivery_receipt_allowance', { precision: 9, scale: 3 }),
  // A customer's own paper (owner 2027-01-01; 0373): that customer's item, used only for their jobs, bought by nobody; whose
  // its scrap is: customer / us
  ownerClientId: uuid('owner_client_id'),
  scrapOwner: text('scrap_owner'),
  // The platform's own item (0375): what reusable waste or blanks at a tooling vendor are kept under in the ledger
  systemKey: text('system_key'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('items_tenant_code').on(t.tenantId, t.code),
  uniqueIndex('items_system_key').on(t.tenantId, t.systemKey).where(sql`${t.systemKey} is not null`),
  check('items_system_inactive', sql`${t.systemKey} is null or ${t.status} = 0`),
  foreignKey({ name: 'items_variant_of_fk', columns: [t.tenantId, t.variantOf], foreignColumns: [t.tenantId, t.id] }),
  foreignKey({ name: 'items_item_group_fk', columns: [t.tenantId, t.itemGroupId, t.itemType], foreignColumns: [itemGroups.tenantId, itemGroups.id, itemGroups.itemType] }),
  foreignKey({ name: 'items_hsn_fk', columns: [t.tenantId, t.hsnCode], foreignColumns: [hsnCodes.tenantId, hsnCodes.hsnCode] }),
  foreignKey({ name: 'items_purchase_uom_fk', columns: [t.tenantId, t.purchaseUom], foreignColumns: [units.tenantId, units.code] }),
  foreignKey({ name: 'items_owner_client_fk', columns: [t.tenantId, t.ownerClientId], foreignColumns: [clients.tenantId, clients.id] }),
  index('items_owner_client_fk_idx').on(t.tenantId, t.ownerClientId),
  check('items_scrap_owner', sql`(${t.ownerClientId} is null and ${t.scrapOwner} is null) or (${t.ownerClientId} is not null and ${t.scrapOwner} in ('customer', 'us'))`),
  check('items_template_not_variant', sql`not (${t.hasVariants} and ${t.variantOf} is not null)`),
  check('items_variants_bought_only', sql`${t.itemType} <> 'finished' or (not ${t.hasVariants} and ${t.variantOf} is null)`),
  index('items_variant_of_fk_idx').on(t.tenantId, t.variantOf),
  index('items_item_group_id_fk_idx').on(t.tenantId, t.itemGroupId, t.itemType),
  index('items_hsn_code_fk_idx').on(t.tenantId, t.hsnCode),
  index('items_purchase_uom_fk_idx').on(t.tenantId, t.purchaseUom),
  foreignKey({ name: 'items_paper_type_fk', columns: [t.tenantId, t.paperTypeId], foreignColumns: [paperTypes.tenantId, paperTypes.id] }),
  // Its units are Master › Units' (0196): a unit can't vanish under an item
  foreignKey({ name: 'items_stock_uom_fk', columns: [t.tenantId, t.stockUom], foreignColumns: [units.tenantId, units.code] }),
  foreignKey({ name: 'items_rate_uom_fk', columns: [t.tenantId, t.rateUom], foreignColumns: [units.tenantId, units.code] }),
  check('items_paper_type_paper_only', sql`${t.itemType} = 'paper' or ${t.paperTypeId} is null`),
  index('items_paper_type').on(t.tenantId, t.paperTypeId).where(sql`${t.itemType} = 'paper'`),
  check('items_item_type', sql`${t.itemType} in ('paper', 'ink', 'films', 'packing', 'other', 'finished')`),
  check('items_status', sql`${t.status} in (0, 1)`),
  check('items_over_delivery_receipt_allowance', sql`${t.overDeliveryReceiptAllowance} between 0 and 1000`),
  unique('items_tenant_id').on(t.tenantId, t.id),
  index('items_tenant_type_status').on(t.tenantId, t.itemType, t.status),
  // A product's finished goods item: one per product, naming it (M0e)
  uniqueIndex('items_finished_per_product').on(t.tenantId, sql`(${t.attributes}->>'productId')`).where(sql`${t.itemType} = 'finished'`),
  check('items_finished_product', sql`${t.itemType} <> 'finished' or ${t.attributes} ? 'productId'`),
  check('items_stock_section', sql`${t.stockSection} in ('store', 'floor')`),
]);

/**
 * Units of measure (Master › Units; ERPNext: UOM): a company's units, each by the code documents and items keep (Sheets,
 * Kg; never changed once made), its words on the forms, the decimals a quantity of it keeps (0: whole numbers only), the
 * other spellings it is known by (kgs, sheet; lower case) and the item types whose forms offer it. Status 1 active, 0
 * inactive (no new item takes it; what keeps it stays). Migration 0191 gave each company the list the code had; since
 * 0196 a company is given it as it is made (the trigger tenants_starting_units), and items link their units by code
 */
export const units = pgTable('units', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  label: text('label').notNull(),
  decimals: integer('decimals').notNull().default(0),
  aliases: text('aliases').array().notNull().default(sql`'{}'::text[]`),
  itemTypes: text('item_types').array().notNull().default(sql`'{}'::text[]`),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('units_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('units_tenant_code').on(t.tenantId, sql`lower(${t.code})`),
  // What the items' links name (0196)
  unique('units_tenant_code_key').on(t.tenantId, t.code),
  check('units_status', sql`${t.status} in (0, 1)`),
  check('units_decimals', sql`${t.decimals} between 0 and 6`),
]);

/**
 * Master › Unit Conversions (ERPNext: UOM Conversion Factor): the company's conversions between two units, 1 from =
 * factor × to (1 g = 0.001 Kg). Read only when an item has no conversion of its own (item_uoms); either way round, one
 * a pair. A company starts with g → Kg and ml → Ltr (0196)
 */
export const unitConversions = pgTable('unit_conversions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  fromCode: text('from_code').notNull(),
  toCode: text('to_code').notNull(),
  factor: numeric('factor', { precision: 18, scale: 6 }).notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('unit_conversions_tenant_id').on(t.tenantId, t.id),
  unique('unit_conversions_pair').on(t.tenantId, t.fromCode, t.toCode),
  uniqueIndex('unit_conversions_one_way').on(t.tenantId, sql`least(${t.fromCode}, ${t.toCode})`, sql`greatest(${t.fromCode}, ${t.toCode})`),
  foreignKey({ name: 'unit_conversions_from_fk', columns: [t.tenantId, t.fromCode], foreignColumns: [units.tenantId, units.code] }),
  foreignKey({ name: 'unit_conversions_to_fk', columns: [t.tenantId, t.toCode], foreignColumns: [units.tenantId, units.code] }),
  check('unit_conversions_factor', sql`${t.factor} > 0`),
  check('unit_conversions_two_units', sql`${t.fromCode} <> ${t.toCode}`),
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
  foreignKey({ name: 'item_uoms_uom_fk', columns: [t.tenantId, t.uom], foreignColumns: [units.tenantId, units.code] }),
]);

/**
 * Payment terms as ERPNext keeps them (report 2026-12-01 item 12; owner 2026-12-01; 0216). Payment Term: one way of
 * paying a part of a bill (its name, invoice portion, due date based on, credit days and months)
 */
export const DUE_DATE_BASED_ON = ['Day(s) after invoice date', 'Day(s) after the end of the invoice month', 'Month(s) after the end of the invoice month'] as const;
export const paymentTerms = pgTable('payment_terms', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  paymentTermName: text('payment_term_name').notNull(),
  invoicePortion: numeric('invoice_portion', { precision: 5, scale: 2 }).notNull().default('100'),
  dueDateBasedOn: text('due_date_based_on').notNull().default('Day(s) after invoice date'),
  creditDays: integer('credit_days').notNull().default(0),
  creditMonths: integer('credit_months').notNull().default(0),
  description: text('description'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('payment_terms_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('payment_terms_tenant_name').on(t.tenantId, sql`lower(${t.paymentTermName})`),
  check('payment_terms_status', sql`${t.status} in (0, 1)`),
  check('payment_terms_invoice_portion', sql`${t.invoicePortion} > 0 and ${t.invoicePortion} <= 100`),
  check('payment_terms_credit', sql`${t.creditDays} between 0 and 999 and ${t.creditMonths} between 0 and 36`),
]);

/**
 * Payment Terms Template (ERPNext): its name, its schedule (payment_terms_template_details: the portions add up to 100%,
 * a deferred constraint trigger), allocate payment based on payment terms. Its code is the stable key the RFQs, quotes,
 * POs, suppliers and the setting purchasing.default_payment_terms keep (net_30 …); it never changes, the name may.
 * Suppliers, clients, RFQs, quotes and POs link it (payment_terms_template_id). Made inactive, never deleted
 */
export const paymentTermsTemplates = pgTable('payment_terms_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  templateName: text('template_name').notNull(),
  allocatePaymentBasedOnPaymentTerms: boolean('allocate_payment_based_on_payment_terms').notNull().default(false),
  description: text('description'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('payment_terms_templates_tenant_id').on(t.tenantId, t.id),
  unique('payment_terms_templates_tenant_code').on(t.tenantId, t.code),
  uniqueIndex('payment_terms_templates_tenant_name').on(t.tenantId, sql`lower(${t.templateName})`),
  check('payment_terms_templates_status', sql`${t.status} in (0, 1)`),
  check('payment_terms_templates_code', sql`${t.code} ~ '^[a-z0-9][a-z0-9_-]{0,19}$'`),
]);

/** A Payment Terms Template's schedule rows (ERPNext: Payment Terms Template Detail), numbered 1, 2, … */
export const paymentTermsTemplateDetails = pgTable('payment_terms_template_details', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  templateId: uuid('template_id').notNull(),
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  paymentTermId: uuid('payment_term_id').notNull(),
  description: text('description'),
  invoicePortion: numeric('invoice_portion', { precision: 5, scale: 2 }).notNull(),
  dueDateBasedOn: text('due_date_based_on').notNull().default('Day(s) after invoice date'),
  creditDays: integer('credit_days').notNull().default(0),
  creditMonths: integer('credit_months').notNull().default(0),
}, (t) => [
  unique('payment_terms_template_details_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('payment_terms_template_details_line_no').on(t.templateId, t.lineNo),
  foreignKey({ name: 'payment_terms_template_details_template_fk', columns: [t.tenantId, t.templateId], foreignColumns: [paymentTermsTemplates.tenantId, paymentTermsTemplates.id] }).onDelete('cascade'),
  foreignKey({ name: 'payment_terms_template_details_payment_term_fk', columns: [t.tenantId, t.paymentTermId], foreignColumns: [paymentTerms.tenantId, paymentTerms.id] }),
  index('payment_terms_template_details_template_id_fk_idx').on(t.tenantId, t.templateId),
  index('payment_terms_template_details_payment_term_id_fk_idx').on(t.tenantId, t.paymentTermId),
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
  // Its first active office and factory address (supplier_addresses), kept equal to the rows both ways by the database (0217)
  address: text('address'),
  factoryAddress: text('factory_address'),
  phone: text('phone'),
  email: text('email'),
  website: text('website'),
  // Its primary contact (party_contacts), kept equal to the row both ways by the database (0217)
  contactName: text('contact_name'),
  contactPhone: text('contact_phone'),
  contactEmail: text('contact_email'),
  // Its Payment Terms Template (0216), and that template's code, kept equal to it both ways by the database
  paymentTerms: text('payment_terms'),
  paymentTermsTemplateId: uuid('payment_terms_template_id'),
  // Its default Price List (0210; ERPNext Supplier.default_price_list): a buying list its PO rates start from
  defaultPriceListId: uuid('default_price_list_id'),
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
  foreignKey({ name: 'suppliers_payment_terms_template_fk', columns: [t.tenantId, t.paymentTermsTemplateId], foreignColumns: [paymentTermsTemplates.tenantId, paymentTermsTemplates.id] }),
  index('suppliers_payment_terms_template_id_fk_idx').on(t.tenantId, t.paymentTermsTemplateId),
  foreignKey({ name: 'suppliers_default_price_list_fk', columns: [t.tenantId, t.defaultPriceListId], foreignColumns: [priceLists.tenantId, priceLists.id] }),
  index('suppliers_default_price_list_id_fk_idx').on(t.tenantId, t.defaultPriceListId),
]);

/** Running numbers for master codes (items, suppliers …), per tenant and kind */
export const masterCodeCounters = pgTable('master_code_counters', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  kind: text('kind').notNull(),
  nextValue: bigint('next_value', { mode: 'number' }).notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.kind] })]);
