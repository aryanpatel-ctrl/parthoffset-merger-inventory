import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { items } from './masters';
import { clients } from './order-masters';
import { plants, storageLocations } from './org';

/**
 * The new inventory's own tables (owner 2027-01-01; 0373). Everything else it shows is the stock ledger's, purchasing's
 * and receiving's.
 * Racks of a store: where a pallet stands. A label on a lot, not a stock place: putting away posts nothing
 */
export const storeRacks = pgTable('store_racks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  storageLocationId: uuid('storage_location_id').notNull(),
  name: text('name').notNull(),
  /** How many pallets it holds; none: no limit said (0374) */
  maxPallets: integer('max_pallets'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('store_racks_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('store_racks_of').on(t.tenantId, t.storageLocationId, sql`lower(${t.name})`),
  check('store_racks_max_pallets', sql`${t.maxPallets} is null or ${t.maxPallets} between 1 and 100000`),
  check('store_racks_status', sql`${t.status} in (0, 1)`),
  check('store_racks_name', sql`length(btrim(${t.name})) between 1 and 40`),
  foreignKey({ name: 'store_racks_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/** The rack a lot stands in; none yet (rackId null): it waits to be put away. A lot with no row was there before racks */
export const lotRacks = pgTable('lot_racks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  batch: text('batch').notNull(),
  rackId: uuid('rack_id'),
  placedBy: uuid('placed_by'),
  placedAt: timestamp('placed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('lot_racks_tenant_id').on(t.tenantId, t.id),
  unique('lot_racks_of').on(t.tenantId, t.storageLocationId, t.itemId, t.batch),
  check('lot_racks_placed', sql`(${t.rackId} is null) = (${t.placedAt} is null)`),
  foreignKey({ name: 'lot_racks_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'lot_racks_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'lot_racks_rack_fk', columns: [t.tenantId, t.rackId], foreignColumns: [storeRacks.tenantId, storeRacks.id] }),
  index('lot_racks_item_fk_idx').on(t.tenantId, t.itemId),
  index('lot_racks_rack_fk_idx').on(t.tenantId, t.rackId),
]);

/**
 * A customer's own paper coming in (receipt: counted, QC, then stock at no value) and what is left of it going back
 * (return). The number and status (waiting_qc → done; cancelled) are in the document registry
 */
export const customerPapers = pgTable('customer_papers', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  direction: text('direction').notNull(),
  clientId: uuid('client_id').notNull(),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  docDate: date('doc_date').notNull(),
  challanNo: text('challan_no'),
  vehicleNo: text('vehicle_no'),
  challanQuantity: numeric('challan_quantity', { precision: 18, scale: 3 }),
  qcBy: uuid('qc_by'),
  qcAt: timestamp('qc_at', { withTimezone: true }),
  postedDocId: uuid('posted_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('customer_papers_tenant_id').on(t.tenantId, t.id),
  check('customer_papers_direction', sql`${t.direction} in ('receipt', 'return')`),
  foreignKey({ name: 'customer_papers_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'customer_papers_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'customer_papers_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'customer_papers_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'customer_papers_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  index('customer_papers_plant_fk_idx').on(t.tenantId, t.plantId),
  index('customer_papers_client_fk_idx').on(t.tenantId, t.clientId),
  index('customer_papers_item_fk_idx').on(t.tenantId, t.itemId),
  index('customer_papers_location_fk_idx').on(t.tenantId, t.storageLocationId),
]);

/** Its pallets: counted, then whether they match and the damaged sheets at QC */
export const customerPaperLines = pgTable('customer_paper_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  paperId: uuid('paper_id').notNull(),
  lineNo: integer('line_no').notNull(),
  batch: text('batch').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  matches: boolean('matches'),
  damaged: numeric('damaged', { precision: 18, scale: 3 }).notNull().default('0'),
  // Its damaged or wrong sheets given back to the customer (they were never our stock)
  badReturnedAt: timestamp('bad_returned_at', { withTimezone: true }),
}, (t) => [
  unique('customer_paper_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('customer_paper_lines_no').on(t.paperId, t.lineNo),
  check('customer_paper_lines_figures', sql`${t.quantity} > 0 and ${t.damaged} >= 0 and ${t.damaged} <= ${t.quantity}`),
  foreignKey({ name: 'customer_paper_lines_paper_fk', columns: [t.tenantId, t.paperId], foreignColumns: [customerPapers.tenantId, customerPapers.id] }).onDelete('cascade'),
  index('customer_paper_lines_paper_fk_idx').on(t.tenantId, t.paperId),
]);
