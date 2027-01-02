import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { plants } from './org';

/**
 * A save's key (0374): kept in the save's own transaction, so the same save sent again (its answer was lost on the way)
 * is never done twice; its answer is given again. Older than two days: removed
 */
export const requestKeys = pgTable('request_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  key: text('key').notNull(),
  hash: text('hash').notNull(),
  statusCode: integer('status_code'),
  answer: jsonb('answer'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('request_keys_of').on(t.tenantId, t.key),
  index('request_keys_created_idx').on(t.createdAt),
  check('request_keys_key', sql`length(${t.key}) between 8 and 100`),
]);

/** A scanner or computer the factory scans with (0375): registered from itself, known by the hash of its key */
export const scanners = pgTable('scanners', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull(),
  status: integer('status').notNull().default(1),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('scanners_tenant_id').on(t.tenantId, t.id),
  unique('scanners_key').on(t.tenantId, t.keyHash),
  uniqueIndex('scanners_name').on(t.tenantId, sql`lower(${t.name})`),
  index('scanners_created_by_fk_idx').on(t.tenantId, t.createdBy),
  foreignKey({ name: 'scanners_created_by_fk', columns: [t.tenantId, t.createdBy], foreignColumns: [users.tenantId, users.id] }),
]);

/** A scan that was refused (and why), or a label printed (printNo 2 and more: printed again) (0374) */
export const scanRecords = pgTable('scan_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  kind: text('kind').notNull(),
  code: text('code').notNull(),
  /** Where it was scanned, or what was printed ("Pallets", "Racks") */
  place: text('place'),
  reason: text('reason'),
  printNo: integer('print_no'),
  /** When it was scanned, if it was sent later (the scanner had no internet) */
  scannedAt: timestamp('scanned_at', { withTimezone: true }),
  userId: uuid('user_id'),
  /** The registered scanner it came from */
  scannerId: uuid('scanner_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('scan_records_list').on(t.tenantId, t.kind, t.createdAt),
  index('scan_records_code').on(t.tenantId, sql`lower(${t.code})`),
  index('scan_records_user_fk_idx').on(t.tenantId, t.userId),
  check('scan_records_kind', sql`(${t.kind} = 'refused' and ${t.reason} is not null and ${t.printNo} is null) or (${t.kind} = 'label' and ${t.printNo} >= 1)`),
  index('scan_records_scanner_fk_idx').on(t.tenantId, t.scannerId),
  foreignKey({ name: 'scan_records_scanner_fk', columns: [t.tenantId, t.scannerId], foreignColumns: [scanners.tenantId, scanners.id] }),
  foreignKey({ name: 'scan_records_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
]);

/** A box of the floor map, in squares of its grid: a rack, a machine, a storage place, or words only */
export interface FloorShape { kind: 'rack' | 'machine' | 'place' | 'label'; refId: string | null; label: string | null; x: number; y: number; w: number; h: number }

/** The floor map of a plant (0374): every save is a new version and waits for another person's approval; the last approved one is shown (0375) */
export const floorMaps = pgTable('floor_maps', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  version: integer('version').notNull(),
  shapes: jsonb('shapes').$type<FloorShape[]>().notNull(),
  /** waiting / approved / refused */
  status: text('status').notNull().default('waiting'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedNote: text('decided_note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('floor_maps_of').on(t.tenantId, t.plantId, t.version),
  index('floor_maps_plant_fk_idx').on(t.tenantId, t.plantId),
  index('floor_maps_created_by_fk_idx').on(t.tenantId, t.createdBy),
  check('floor_maps_shapes', sql`jsonb_typeof(${t.shapes}) = 'array'`),
  foreignKey({ name: 'floor_maps_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  check('floor_maps_status', sql`${t.status} in ('waiting', 'approved', 'refused')`),
  index('floor_maps_decided_by_fk_idx').on(t.tenantId, t.decidedBy),
  foreignKey({ name: 'floor_maps_decided_by_fk', columns: [t.tenantId, t.decidedBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'floor_maps_created_by_fk', columns: [t.tenantId, t.createdBy], foreignColumns: [users.tenantId, users.id] }),
]);
