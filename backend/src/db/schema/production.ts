import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { artworks } from './artwork';
import { tenants, users } from './core';
import { documents } from './documents';
import { items } from './masters';
import { plants } from './org';
import { machines } from './production-masters';
import { orderBatches, ordersReceived, salesOrderBookings } from './sales';

export type PlateKind = 'process' | 'spot' | 'technical';
/** One plate of a job's PDF */

export interface InkPlate {
  name: string;
  kind: PlateKind;
  colour: 'c' | 'm' | 'y' | 'k' | null;
  /** Share of the PDF's page, % */
  coveragePct: number;
  /** m² of ink a printing sheet, as if printed solid */
  inkedSqm: number;
}

/**
 * What a job's PDF prints, read when it was uploaded (a side of a Job Sheet takes one): the page and its plates, each
 * with its coverage and inked m² a sheet (InkReaderService). The file itself is not kept (a job PDF runs to tens of MB
 * and prepress holds it): its name and SHA-256 say which file gave the figures. Never edited: a new PDF is a new row.
 */
export const inkReadings = pgTable('ink_readings', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  fileName: text('file_name').notNull(),
  sha256: text('sha256').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  pageAreaSqm: numeric('page_area_sqm', { precision: 10, scale: 5 }).notNull(),
  // The page in inches, for the check against the sheet; none on a reading older than the check
  pageWidthIn: numeric('page_width_in', { precision: 7, scale: 2 }),
  pageLengthIn: numeric('page_length_in', { precision: 7, scale: 2 }),
  plates: jsonb('plates').$type<InkPlate[]>().notNull(),
  warnings: jsonb('warnings').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  readBy: uuid('read_by'),
  readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('ink_readings_tenant_id').on(t.tenantId, t.id),
  check('ink_readings_area', sql`${t.pageAreaSqm} > 0`),
  foreignKey({ name: 'ink_readings_read_by_fk', columns: [t.tenantId, t.readBy], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * Job Sheets (the current app's Job Sheet Preparation; SAP: a production plan, gang printing): one or more artworks
 * (each an order's, through its SOB) printed together on one paper and sheet size. The source of the Job Card.
 * Number, status and flow are in the document registry; the quantities ordered are the order's (never copied).
 */
export const jobSheets = pgTable('job_sheets', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // ERPNext's Production Plan Posting Date (0241): the plan's own date, today where its company is when not given;
  // changed only while it is pending
  postingDate: date('posting_date').notNull().default(sql`current_date`),
  // The paper it is printed on (an item of type paper)
  paperItemId: uuid('paper_item_id').notNull(),
  jobSize: text('job_size'),
  // Printing sheets cut from one paper sheet
  paperCut: integer('paper_cut').notNull(),
  // Extra printing sheets for make-ready and spoilage
  wastage: integer('wastage').notNull().default(0),
  // The machine it is printed on (a work centre of its plant), and its name as it was then
  machineId: uuid('machine_id'),
  machineName: text('machine_name'),
  frontImageUrl: text('front_image_url').notNull(),
  backImageUrl: text('back_image_url'),
  // What each side's PDF prints (the job's ink is worked out from it; no PDF: estimated from the sheets)
  frontInkReadingId: uuid('front_ink_reading_id'),
  backInkReadingId: uuid('back_ink_reading_id'),
  notes: text('notes'),
  // Printing sheets: the most any position (a row, or each batch of a row) needs, ceil(production ÷ UPS), kept with
  // the rows it comes from (production-rules sheetQuantityOf)
  sheetQuantity: integer('sheet_quantity').notNull().default(0),
  // Goes up each time the completed plan is reopened (its edits while pending are that revision): a Job Card made from
  // an earlier revision is not brought back
  revision: integer('revision').notNull().default(1),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  // What the technical checks said at Complete: they warn and never stop it, and stay on record
  completionWarnings: jsonb('completion_warnings').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_sheets_tenant_id').on(t.tenantId, t.id),
  index('job_sheets_posting_date').on(t.tenantId, t.postingDate),
  check('job_sheets_paper_cut', sql`${t.paperCut} > 0`),
  check('job_sheets_wastage', sql`${t.wastage} >= 0`),
  check('job_sheets_sheet_quantity', sql`${t.sheetQuantity} >= 0`),
  foreignKey({ name: 'job_sheets_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_sheets_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'job_sheets_paper_fk', columns: [t.tenantId, t.paperItemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'job_sheets_front_ink_fk', columns: [t.tenantId, t.frontInkReadingId], foreignColumns: [inkReadings.tenantId, inkReadings.id] }),
  foreignKey({ name: 'job_sheets_back_ink_fk', columns: [t.tenantId, t.backInkReadingId], foreignColumns: [inkReadings.tenantId, inkReadings.id] }),
  foreignKey({ name: 'job_sheets_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
]);

/**
 * One artwork on a Job Sheet: its ArtWork document, the SOB and order it is for, its UPS (copies on one printing
 * sheet) and production. An order in batches plans per batch (job_sheet_batches): UPS and production there.
 */
export const jobSheetRows = pgTable('job_sheet_rows', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  sheetId: uuid('sheet_id').notNull(),
  lineNo: integer('line_no').notNull(),
  // The ArtWork document (the ArtWork module's; its approval makes the sheet completable)
  artworkId: uuid('artwork_id').notNull(),
  sobId: uuid('sob_id').notNull(),
  orderId: uuid('order_id').notNull(),
  // Without batches: the row's own; with batches: their sum (kept with them)
  ups: integer('ups').notNull(),
  productionQty: integer('production_qty').notNull(),
  completedQty: integer('completed_qty').notNull().default(0),
  // The approved ArtWork revision the sheet was completed on (empty until then, and after a reopen)
  artworkVersion: integer('artwork_version'),
  // Packing configuration: finished pieces in one pack
  piecesPerPack: integer('pieces_per_pack'),
  // A ganged sheet cut into stacks after printing: each stack's sheet, and how many one printed sheet gives this product
  separatedWidthIn: numeric('separated_width_in', { precision: 7, scale: 2 }),
  separatedLengthIn: numeric('separated_length_in', { precision: 7, scale: 2 }),
  separatedSheetsPerParent: integer('separated_sheets_per_parent'),
}, (t) => [
  unique('job_sheet_rows_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_sheet_rows_artwork').on(t.sheetId, t.artworkId),
  index('job_sheet_rows_order').on(t.tenantId, t.orderId),
  index('job_sheet_rows_artwork_any').on(t.tenantId, t.artworkId),
  check('job_sheet_rows_ups', sql`${t.ups} > 0`),
  check('job_sheet_rows_production', sql`${t.productionQty} > 0`),
  check('job_sheet_rows_completed', sql`${t.completedQty} >= 0`),
  check('job_sheet_rows_pieces_per_pack', sql`${t.piecesPerPack} is null or ${t.piecesPerPack} > 0`),
  check('job_sheet_rows_separated', sql`(${t.separatedWidthIn} is null and ${t.separatedLengthIn} is null and ${t.separatedSheetsPerParent} is null) or (${t.separatedWidthIn} > 0 and ${t.separatedLengthIn} > 0 and ${t.separatedSheetsPerParent} > 0)`),
  foreignKey({ name: 'job_sheet_rows_sheet_fk', columns: [t.tenantId, t.sheetId], foreignColumns: [jobSheets.tenantId, jobSheets.id] }).onDelete('cascade'),
  foreignKey({ name: 'job_sheet_rows_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [artworks.tenantId, artworks.id] }),
  foreignKey({ name: 'job_sheet_rows_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'job_sheet_rows_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
]);

/**
 * One of the order's batches planned on a Job Sheet row (a batch may be split across sheets until nothing of it is
 * pending). The batch's name is kept as planned: a batch later taken off the order stays readable here.
 */
export const jobSheetBatches = pgTable('job_sheet_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rowId: uuid('row_id').notNull(),
  lineNo: integer('line_no').notNull(),
  // Null once the order no longer has the batch (cleared by the quantity hook)
  batchId: uuid('batch_id'),
  batchName: text('batch_name').notNull(),
  ups: integer('ups').notNull(),
  productionQty: integer('production_qty').notNull(),
  completedQty: integer('completed_qty').notNull().default(0),
}, (t) => [
  unique('job_sheet_batches_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_sheet_batches_batch').on(t.rowId, t.batchId),
  index('job_sheet_batches_batch_any').on(t.tenantId, t.batchId),
  check('job_sheet_batches_ups', sql`${t.ups} > 0`),
  check('job_sheet_batches_production', sql`${t.productionQty} > 0`),
  check('job_sheet_batches_completed', sql`${t.completedQty} >= 0`),
  foreignKey({ name: 'job_sheet_batches_row_fk', columns: [t.tenantId, t.rowId], foreignColumns: [jobSheetRows.tenantId, jobSheetRows.id] }).onDelete('cascade'),
  // Checked at commit (deferred, see the tenant isolation migration): an order edit that drops a batch lets the Job
  // Sheet's quantity hook clear it here in the same transaction
  foreignKey({ name: 'job_sheet_batches_batch_fk', columns: [t.tenantId, t.batchId], foreignColumns: [orderBatches.tenantId, orderBatches.id] }),
]);

/**
 * Pending quantities closed by hand (the current app's "Set to 0" on the Pending Qty report): what was left of an
 * order, or of one of its batches, when someone closed it on its latest Job Sheet, and why. From then on the order's
 * still to plan, its Job Sheets' pending and the report count from there: a shortfall is closed short, an excess
 * written off. Append-only: a later order increase or a cancelled sheet shows its difference as pending again.
 */
export const jobSheetPendingClosures = pgTable('job_sheet_pending_closures', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // The Job Sheet it was closed on (its change log has the entry)
  sheetId: uuid('sheet_id').notNull(),
  orderId: uuid('order_id').notNull(),
  // The order's batch (none: an order not in batches); no foreign key: a batch the order later drops keeps its history
  batchId: uuid('batch_id'),
  batchName: text('batch_name'),
  // The figures it was closed on: the order's (batch's) quantity, what the sheets planned then, and the pending closed
  orderQty: integer('order_qty').notNull(),
  producedQty: integer('produced_qty').notNull(),
  // Above 0: a shortfall closed short; below 0: an excess written off; never 0
  pendingQty: integer('pending_qty').notNull(),
  reason: text('reason').notNull(),
  closedBy: uuid('closed_by'),
  closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_sheet_pending_closures_tenant_id').on(t.tenantId, t.id),
  index('job_sheet_pending_closures_order').on(t.tenantId, t.orderId),
  check('job_sheet_pending_closures_qty', sql`${t.pendingQty} <> 0`),
  check('job_sheet_pending_closures_reason', sql`length(btrim(${t.reason})) >= 5`),
  foreignKey({ name: 'job_sheet_pending_closures_sheet_fk', columns: [t.tenantId, t.sheetId], foreignColumns: [jobSheets.tenantId, jobSheets.id] }),
  foreignKey({ name: 'job_sheet_pending_closures_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'job_sheet_pending_closures_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'job_sheet_pending_closures_by_fk', columns: [t.tenantId, t.closedBy], foreignColumns: [users.tenantId, users.id] }),
]);
