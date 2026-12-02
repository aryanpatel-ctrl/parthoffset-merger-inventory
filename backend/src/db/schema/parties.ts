import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { suppliers } from './masters';
import { clients } from './order-masters';

/**
 * Address and Contact as ERPNext keeps them (report 2026-12-01 item 13; owner 2026-12-01; 0217): an address or a contact
 * of its own, linked to the suppliers and clients it belongs to (dynamic_links, ERPNext's Links table). A party's
 * primary address and primary contact are marked on its link: one each per party, an active one. The party's single
 * fields (suppliers.contact_* / address / factory_address, clients.contact_*) are kept equal to them by the database.
 * Made inactive (disabled), never deleted. Was client_addresses (dropped: masters/address-views reads them)
 */
export const ADDRESS_TYPES = ['Billing', 'Shipping', 'Office', 'Plant', 'Warehouse', 'Other'] as const;

export const addresses = pgTable('addresses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  addressTitle: text('address_title'),
  addressType: text('address_type').notNull().default('Billing'),
  addressLine1: text('address_line1').notNull(),
  addressLine2: text('address_line2'),
  city: text('city'),
  district: text('district'),
  state: text('state'),
  pincode: text('pincode'),
  country: text('country').notNull().default('India'),
  gstin: text('gstin'),
  phone: text('phone'),
  emailId: text('email_id'),
  isShippingAddress: boolean('is_shipping_address').notNull().default(false),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('addresses_tenant_id').on(t.tenantId, t.id),
  check('addresses_address_type', sql`${t.addressType} in ('Billing', 'Shipping', 'Office', 'Plant', 'Warehouse', 'Other')`),
  check('addresses_status', sql`${t.status} in (0, 1)`),
]);

export const contacts = pgTable('contacts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  firstName: text('first_name').notNull(),
  lastName: text('last_name'),
  designation: text('designation'),
  emailId: text('email_id'),
  phone: text('phone'),
  mobileNo: text('mobile_no'),
  // What they are for (modules/masters/domain/contacts CONTACT_PURPOSES): RFQs and POs go to a supplier's purchase contacts
  purposes: text('purposes').array().notNull().default(sql`'{general}'::text[]`),
  // The address they sit at (ERPNext: Contact.address)
  addressId: uuid('address_id'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('contacts_tenant_id').on(t.tenantId, t.id),
  check('contacts_purposes', sql`cardinality(${t.purposes}) > 0 and ${t.purposes} <@ array['purchase', 'accounts', 'dispatch', 'quality', 'general']::text[]`),
  check('contacts_status', sql`${t.status} in (0, 1)`),
  foreignKey({ name: 'contacts_address_fk', columns: [t.tenantId, t.addressId], foreignColumns: [addresses.tenantId, addresses.id] }),
  index('contacts_address_id_fk_idx').on(t.tenantId, t.addressId),
]);

/** Which supplier or client an address or contact belongs to (ERPNext: Dynamic Link); the primary mark per party */
export const dynamicLinks = pgTable('dynamic_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // address / contact
  parentType: text('parent_type').notNull(),
  addressId: uuid('address_id'),
  contactId: uuid('contact_id'),
  // supplier / client
  linkDoctype: text('link_doctype').notNull(),
  supplierId: uuid('supplier_id'),
  clientId: uuid('client_id'),
  isPrimary: boolean('is_primary').notNull().default(false),
  position: integer('position').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('dynamic_links_tenant_id').on(t.tenantId, t.id),
  check('dynamic_links_parent_type', sql`${t.parentType} in ('address', 'contact')`),
  check('dynamic_links_link_doctype', sql`${t.linkDoctype} in ('supplier', 'client')`),
  foreignKey({ name: 'dynamic_links_address_fk', columns: [t.tenantId, t.addressId], foreignColumns: [addresses.tenantId, addresses.id] }),
  foreignKey({ name: 'dynamic_links_contact_fk', columns: [t.tenantId, t.contactId], foreignColumns: [contacts.tenantId, contacts.id] }),
  foreignKey({ name: 'dynamic_links_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'dynamic_links_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  index('dynamic_links_address_id_fk_idx').on(t.tenantId, t.addressId),
  index('dynamic_links_contact_id_fk_idx').on(t.tenantId, t.contactId),
  index('dynamic_links_supplier_id_fk_idx').on(t.tenantId, t.supplierId),
  index('dynamic_links_client_id_fk_idx').on(t.tenantId, t.clientId),
  uniqueIndex('dynamic_links_one_primary').on(t.tenantId, t.parentType, sql`coalesce(${t.supplierId}, ${t.clientId})`).where(sql`${t.isPrimary}`),
]);
