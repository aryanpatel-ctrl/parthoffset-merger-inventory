import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { suppliers } from './masters';
import { holidayLists } from './holiday-lists';

/**
 * Organisation levels (SAP: company code → plant → storage location; Dynamics 365: legal entity → site → warehouse).
 * A customer (tenant) has one or more companies (legal entities, each with its GSTIN); a company has plants; a plant
 * has storage locations. Every document and stock row knows its company and plant.
 */
export const companies = pgTable('companies', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  gstin: text('gstin'),
  stateCode: text('state_code'),
  // Dates (document numbers by year, "today") are this company's local dates
  timeZone: text('time_zone').notNull().default('Asia/Kolkata'),
  // The financial year starts in this month (India: April)
  fyStartMonth: integer('fy_start_month').notNull().default(4),
  // ERPNext: Company › Default Holiday List (0234): the days off of its plants and machines that name none of their own
  defaultHolidayListId: uuid('default_holiday_list_id'),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('companies_tenant_code').on(t.tenantId, t.code),
  unique('companies_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'companies_default_holiday_list_fk', columns: [t.tenantId, t.defaultHolidayListId], foreignColumns: [holidayLists.tenantId, holidayLists.id] }),
  index('companies_default_holiday_list_id_fk_idx').on(t.tenantId, t.defaultHolidayListId),
]);

export const plants = pgTable('plants', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  address: text('address'),
  // Its default Holiday List (0234; was plant_holidays): none, its company's
  defaultHolidayListId: uuid('default_holiday_list_id'),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('plants_tenant_code').on(t.tenantId, t.code),
  unique('plants_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'plants_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'plants_default_holiday_list_fk', columns: [t.tenantId, t.defaultHolidayListId], foreignColumns: [holidayLists.tenantId, holidayLists.id] }),
  index('plants_default_holiday_list_id_fk_idx').on(t.tenantId, t.defaultHolidayListId),
]);

export const storageLocations = pgTable('storage_locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  // store / quarantine / production / scrap / transit, and the manufacturing places wip / fg / vendor / dispatch / tooling: what stock in it
  // may be used for (core/org/location-kinds)
  kind: text('kind').notNull().default('store'),
  // A job worker's place (kind vendor): that supplier
  supplierId: uuid('supplier_id'),
  /**
   * Racks and bins (ERPNext: the Warehouse tree; migration 0218): the group it sits under (same plant and kind; none:
   * top level), and whether it is a group. Stock is kept only in a location that is not a group (the ledger and the
   * database refuse a posting to a group); a location with stock movements never becomes a group
   */
  parentId: uuid('parent_id'),
  isGroup: boolean('is_group').notNull().default(false),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('storage_locations_plant_code').on(t.tenantId, t.plantId, t.code),
  unique('storage_locations_tenant_id').on(t.tenantId, t.id),
  unique('storage_locations_tenant_plant_id').on(t.tenantId, t.plantId, t.id),
  foreignKey({ name: 'storage_locations_parent_fk', columns: [t.tenantId, t.plantId, t.parentId], foreignColumns: [t.tenantId, t.plantId, t.id] }),
  index('storage_locations_parent_id_fk_idx').on(t.tenantId, t.plantId, t.parentId),
  check('storage_locations_parent_not_self', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  check('storage_locations_group_kind', sql`not ${t.isGroup} or ${t.kind} not in ('wip', 'vendor')`),
  check('storage_locations_status', sql`${t.status} in (0, 1)`),
  foreignKey({ name: 'storage_locations_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'storage_locations_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  check('storage_locations_kind', sql`${t.kind} in ('store', 'quarantine', 'production', 'scrap', 'transit', 'wip', 'fg', 'vendor', 'dispatch', 'tooling')`),
  check('storage_locations_vendor', sql`(${t.kind} = 'vendor') = (${t.supplierId} is not null)`),
  // One work in process per plant; one place per job worker and plant (active)
  uniqueIndex('storage_locations_one_wip').on(t.tenantId, t.plantId).where(sql`${t.kind} = 'wip' and ${t.status} = 1`),
  uniqueIndex('storage_locations_one_vendor').on(t.tenantId, t.plantId, t.supplierId).where(sql`${t.kind} = 'vendor' and ${t.status} = 1`),
]);
