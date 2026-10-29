import { foreignKey, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';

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
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('companies_tenant_code').on(t.tenantId, t.code),
  unique('companies_tenant_id').on(t.tenantId, t.id),
]);

export const plants = pgTable('plants', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  address: text('address'),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('plants_tenant_code').on(t.tenantId, t.code),
  unique('plants_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'plants_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
]);

export const storageLocations = pgTable('storage_locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  // store / quarantine / production / scrap …: what stock in it may be used for
  kind: text('kind').notNull().default('store'),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('storage_locations_plant_code').on(t.tenantId, t.plantId, t.code),
  unique('storage_locations_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'storage_locations_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);
