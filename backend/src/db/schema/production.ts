import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { documents } from './documents';
import { items } from './masters';
import { plants } from './org';
import { machines } from './production-masters';
import { orderBatches, ordersReceived, salesOrderBookings } from './sales';
import type { PrintSide } from './sales';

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
  // What each side's PDF prints (the job's ink is worked out from it; no PDF: 1 Kg a colour)
  frontInkReadingId: uuid('front_ink_reading_id'),
  backInkReadingId: uuid('back_ink_reading_id'),
  notes: text('notes'),
  // Printing sheets: the most any position (a row, or each batch of a row) needs, ceil(production ÷ UPS), kept with
  // the rows it comes from (production-rules sheetQuantityOf)
  sheetQuantity: integer('sheet_quantity').notNull().default(0),
  // Goes up with every change of the plan: a Job Card made from an earlier revision is not brought back
  revision: integer('revision').notNull().default(1),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_sheets_tenant_id').on(t.tenantId, t.id),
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
}, (t) => [
  unique('job_sheet_rows_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_sheet_rows_artwork').on(t.sheetId, t.artworkId),
  index('job_sheet_rows_order').on(t.tenantId, t.orderId),
  index('job_sheet_rows_artwork_any').on(t.tenantId, t.artworkId),
  check('job_sheet_rows_ups', sql`${t.ups} > 0`),
  check('job_sheet_rows_production', sql`${t.productionQty} > 0`),
  check('job_sheet_rows_completed', sql`${t.completedQty} >= 0`),
  foreignKey({ name: 'job_sheet_rows_sheet_fk', columns: [t.tenantId, t.sheetId], foreignColumns: [jobSheets.tenantId, jobSheets.id] }).onDelete('cascade'),
  foreignKey({ name: 'job_sheet_rows_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [documents.tenantId, documents.id] }),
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

/** A Job Card's row as the services hand it on (job_card_rows with its job_card_row_batches): the sheet's row as it was when the card was made, with the order's figures then */
export interface JobCardRow {
  artworkId: string;
  artworkNumber: string;
  sobId: string;
  sobNumber: string;
  orderId: string;
  orderNumber: string;
  clientName: string;
  productName: string;
  ups: number;
  orderQuantity: number;
  productionQty: number;
  batches: { batchId: string | null; name: string; orderQuantity: number | null; ups: number; productionQty: number }[];
}

/** The process the card is made with: each SOB's, as it was, and the colours of all of them together (what the MR asks) */
export interface JobCardProcess {
  sobs: { sobId: string; sobNumber: string; processSide: string | null; boxStyle: string | null; sizeInMm: string | null; front: PrintSide; back: PrintSide; finishing: Record<string, unknown> }[];
  colours: { c: boolean; m: boolean; y: boolean; k: boolean; pantoneInkIds: string[] };
}

/**
 * Job Cards (SAP: production order released to the floor): made from a complete Job Sheet whose artworks are all
 * approved, one open card per sheet. They keep the figures of the moment they were made: the sheet's quantity,
 * wastage, paper cut and paper, the paper sheets to buy, the rows (job_card_rows) and the SOBs' process. Material is
 * asked by MRs made from the card (their job document).
 */
export const jobCards = pgTable('job_cards', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  sheetId: uuid('sheet_id').notNull(),
  // The sheet's revision it was made from
  sheetRevision: integer('sheet_revision').notNull(),
  // The number was typed (an import), not taken from the number range
  typedNumber: boolean('typed_number').notNull().default(false),
  paperItemId: uuid('paper_item_id').notNull(),
  paperName: text('paper_name').notNull(),
  jobSize: text('job_size'),
  // Its sheet's machine (a work centre of its plant), and the name as it was then
  machineId: uuid('machine_id'),
  machineName: text('machine_name'),
  sheetQuantity: integer('sheet_quantity').notNull(),
  wastage: integer('wastage').notNull(),
  paperCut: integer('paper_cut').notNull(),
  // ceil((sheet quantity + wastage) ÷ paper cut): what the MR asks
  paperSheets: integer('paper_sheets').notNull(),
  process: jsonb('process').$type<JobCardProcess>().notNull(),
  // classic (today's flow: open → complete) or manufacturing (released, produced, then complete): set when the card is
  // made, by whether its plant follows manufacturing that day (E9); the cards made before stay classic
  flow: text('flow').notNull().default('classic'),
  notes: text('notes'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_cards_tenant_id').on(t.tenantId, t.id),
  // One open card per sheet: checked with the sheet locked (a cancelled card stays, and a new one may follow)
  index('job_cards_sheet').on(t.tenantId, t.sheetId),
  check('job_cards_quantities', sql`${t.sheetQuantity} > 0 and ${t.wastage} >= 0 and ${t.paperCut} > 0 and ${t.paperSheets} > 0`),
  foreignKey({ name: 'job_cards_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_cards_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'job_cards_sheet_fk', columns: [t.tenantId, t.sheetId], foreignColumns: [jobSheets.tenantId, jobSheets.id] }),
  foreignKey({ name: 'job_cards_paper_fk', columns: [t.tenantId, t.paperItemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'job_cards_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  check('job_cards_flow', sql`${t.flow} in ('classic', 'manufacturing')`),
]);

/**
 * A Job Card's rows (SAP: a production order's items): each artwork on the card's sheet, with its SOB and order, its
 * UPS and production, as the card was made (point in time: the numbers and names then), its quantities grown by an
 * order increase. Updated in place, so a row keeps its id for what refers to it. In batches: job_card_row_batches
 */
export const jobCardRows = pgTable('job_card_rows', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  lineNo: integer('line_no').notNull(),
  artworkId: uuid('artwork_id').notNull(),
  artworkNumber: text('artwork_number').notNull(),
  sobId: uuid('sob_id').notNull(),
  sobNumber: text('sob_number').notNull(),
  orderId: uuid('order_id').notNull(),
  orderNumber: text('order_number').notNull(),
  clientName: text('client_name').notNull(),
  productName: text('product_name').notNull(),
  // Without batches: the row's own; with batches: their sum (kept with them)
  ups: integer('ups').notNull(),
  orderQuantity: integer('order_quantity').notNull(),
  productionQty: integer('production_qty').notNull(),
}, (t) => [
  unique('job_card_rows_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_card_rows_line').on(t.tenantId, t.cardId, t.lineNo),
  index('job_card_rows_order').on(t.tenantId, t.orderId),
  index('job_card_rows_sob').on(t.tenantId, t.sobId),
  // Production 0 only on cards moved from the current app (its own sheets plan more than 0)
  check('job_card_rows_figures', sql`${t.ups} > 0 and ${t.orderQuantity} >= 0 and ${t.productionQty} >= 0`),
  foreignKey({ name: 'job_card_rows_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_card_rows_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_card_rows_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'job_card_rows_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
]);

/**
 * One of the order's batches on a Job Card row, as the card was made. Its batch id is kept as it was, without a link:
 * an Update Quantity may replace the order's batches, and the card keeps the batch's name and figures
 */
export const jobCardRowBatches = pgTable('job_card_row_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rowId: uuid('row_id').notNull(),
  lineNo: integer('line_no').notNull(),
  batchId: uuid('batch_id'),
  name: text('name').notNull(),
  // The batch's order quantity then (none when it was not known)
  orderQuantity: integer('order_quantity'),
  ups: integer('ups').notNull(),
  productionQty: integer('production_qty').notNull(),
}, (t) => [
  unique('job_card_row_batches_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_card_row_batches_line').on(t.tenantId, t.rowId, t.lineNo),
  index('job_card_row_batches_batch').on(t.tenantId, t.batchId),
  check('job_card_row_batches_figures', sql`${t.ups} >= 0 and (${t.orderQuantity} is null or ${t.orderQuantity} >= 0) and ${t.productionQty} >= 0`),
  foreignKey({ name: 'job_card_row_batches_row_fk', columns: [t.tenantId, t.rowId], foreignColumns: [jobCardRows.tenantId, jobCardRows.id] }),
]);

/**
 * An order increase taken onto an open Job Card (the current app's order increase → supplementary MR): the card's row
 * grew to the order's new quantity and its printing sheets as far as a grown position needs more than the card
 * printed (0 when the card already prints the extra copies); a supplementary MR asks the extra paper. Undone (the card
 * back as it was) when that MR is cancelled.
 */
/**
 * A Job Card's stock checks (the current app's Verify Stock / auto verify): the result decided then (stock available /
 * shortfall), how (by hand or worked out from the stock), and the material figures at that moment (point-in-time: kept
 * beside the live ones, owner rule), by whom and when. Append-only: the latest one is the card's stock status.
 */
export const jobCardStockChecks = pgTable('job_card_stock_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  // stock_available / stock_shortfall
  result: text('result').notNull(),
  // manual (the user's decision) / auto (worked out from the stock at that moment)
  method: text('method').notNull(),
  remarks: text('remarks'),
  // The material at the check: each line's needed, issued, reserved, free and short, as JobCardService.materials gave them
  figures: jsonb('figures').$type<{ materials: unknown[]; skipped: string[] }>().notNull(),
  checkedBy: uuid('checked_by'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_card_stock_checks_tenant_id').on(t.tenantId, t.id),
  index('job_card_stock_checks_card').on(t.tenantId, t.cardId, t.checkedAt),
  check('job_card_stock_checks_result', sql`${t.result} in ('stock_available', 'stock_shortfall')`),
  check('job_card_stock_checks_method', sql`${t.method} in ('manual', 'auto')`),
  foreignKey({ name: 'job_card_stock_checks_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
]);

export const jobCardIncreases = pgTable('job_card_increases', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  orderId: uuid('order_id').notNull(),
  fromQty: integer('from_qty').notNull(),
  toQty: integer('to_qty').notNull(),
  extraSheets: integer('extra_sheets').notNull(),
  // The card's rows and figures before the increase (put back by the undo)
  before: jsonb('before').$type<{ sheetQuantity: number; paperSheets: number; rows: JobCardRow[] }>().notNull(),
  paperSheetsAfter: integer('paper_sheets_after').notNull(),
  // The supplementary MR asking the extra paper; none when the card had no submitted MR yet (its MR asks it all)
  mrId: uuid('mr_id'),
  undoneAt: timestamp('undone_at', { withTimezone: true }),
  undoReason: text('undo_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_card_increases_tenant_id').on(t.tenantId, t.id),
  index('job_card_increases_card').on(t.tenantId, t.cardId),
  uniqueIndex('job_card_increases_mr').on(t.tenantId, t.mrId),
  check('job_card_increases_quantities', sql`${t.toQty} > ${t.fromQty} and ${t.extraSheets} >= 0`),
  foreignKey({ name: 'job_card_increases_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_card_increases_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'job_card_increases_mr_fk', columns: [t.tenantId, t.mrId], foreignColumns: [documents.tenantId, documents.id] }),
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
