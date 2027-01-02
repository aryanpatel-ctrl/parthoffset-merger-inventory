import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { departments, tenants, users } from './core';
import { documents } from './documents';
import { items, suppliers } from './masters';
import { plants, storageLocations } from './org';
import { materialRequisitions, mrLines } from './stock-requisitions';

/**
 * Stock transfers (SAP: transfer posting 311 / 343 / 551 as a document; Dynamics 365: transfer journal): goods move
 * between storage locations of one plant without changing the stock (putaway, a plain transfer, a release from
 * quarantine), or leave it as scrap. A draft is edited; Submit posts it in one material document (each line out of its
 * lot, into the same item and batch at the destination, at the lot's rate); Cancel reverses that posting. The number,
 * status (draft → submitted → cancelled) and flow are in the document registry.
 */
export const stockTransfers = pgTable('stock_transfers', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // putaway / transfer / release_from_quarantine / scrap / send_to_vendor
  purpose: text('purpose').notNull(),
  // ERPNext's Stock Entry Type, of purpose Material Transfer (0233: never empty in the database, its trigger gives the
  // standard type when none is given)
  stockEntryTypeId: uuid('stock_entry_type_id'),
  // Where the goods leave (every line's lot is there when it is given) and where they go (none for a scrap)
  fromLocationId: uuid('from_location_id'),
  toLocationId: uuid('to_location_id'),
  // To another plant of the company (0374): only sent and then confirmed there; none: within the plant
  toPlantId: uuid('to_plant_id'),
  // send_to_vendor (0351): the tooling vendor our blanks go to, and which count of ours there they add to
  toSupplierId: uuid('to_supplier_id'),
  vendorStockKind: text('vendor_stock_kind'),
  transferDate: date('transfer_date').notNull(),
  reason: text('reason'),
  // On its way (0373): sent by one place, still a draft; its stock is in transit (0375) until all of it is received or settled
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentBy: uuid('sent_by'),
  postedDocId: uuid('posted_doc_id'),
  postedBy: uuid('posted_by'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  reversalDocId: uuid('reversal_doc_id'),
  // A draft deleted from the list: kept, cancelled, with its deletion flag (as a draft PO)
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('stock_transfers_tenant_id').on(t.tenantId, t.id),
  index('stock_transfers_list').on(t.tenantId, t.createdAt),
  // What is on its way to a location (the floor's top-ups)
  index('stock_transfers_to_location_idx').on(t.tenantId, t.toLocationId),
  check('stock_transfers_purpose', sql`${t.purpose} in ('putaway', 'transfer', 'release_from_quarantine', 'scrap', 'send_to_vendor')`),
  check('stock_transfers_vendor', sql`case when ${t.purpose} = 'send_to_vendor' then ${t.toSupplierId} is not null and ${t.vendorStockKind} is not null and ${t.toLocationId} is null else ${t.toSupplierId} is null and ${t.vendorStockKind} is null end`),
  check('stock_transfers_vendor_kind', sql`${t.vendorStockKind} in ('printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss')`),
  foreignKey({ name: 'stock_transfers_to_plant_fk', columns: [t.tenantId, t.toPlantId], foreignColumns: [plants.tenantId, plants.id] }),
  index('stock_transfers_to_plant_fk_idx').on(t.tenantId, t.toPlantId),
  foreignKey({ name: 'stock_transfers_sent_by_fk', columns: [t.tenantId, t.sentBy], foreignColumns: [users.tenantId, users.id] }),
  index('stock_transfers_sent_by_fk_idx').on(t.tenantId, t.sentBy),
  foreignKey({ name: 'stock_transfers_to_supplier_fk', columns: [t.tenantId, t.toSupplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  index('stock_transfers_to_supplier_fk_idx').on(t.tenantId, t.toSupplierId),
  foreignKey({ name: 'stock_transfers_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_transfers_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'stock_transfers_from_fk', columns: [t.tenantId, t.fromLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'stock_transfers_to_fk', columns: [t.tenantId, t.toLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'stock_transfers_posted_fk', columns: [t.tenantId, t.postedDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_transfers_reversal_fk', columns: [t.tenantId, t.reversalDocId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/** One lot moved (stock units): the lot it leaves (location, batch, stock type) */
export const stockTransferLines = pgTable('stock_transfer_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  transferId: uuid('transfer_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  batch: text('batch').notNull().default(''),
  stockType: text('stock_type').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  // The number a part of a pallet moves under: its own, never the pallet's it left (0375); none: the same batch
  toBatch: text('to_batch'),
  // Sent to another place (0375): of the quantity, what arrived, what was found at the sender again and what is lost;
  // the rest is in transit
  receivedQuantity: numeric('received_quantity', { precision: 18, scale: 3 }).notNull().default('0'),
  returnedQuantity: numeric('returned_quantity', { precision: 18, scale: 3 }).notNull().default('0'),
  lostQuantity: numeric('lost_quantity', { precision: 18, scale: 3 }).notNull().default('0'),
  remarks: text('remarks'),
}, (t) => [
  uniqueIndex('stock_transfer_lines_no').on(t.transferId, t.lineNo),
  check('stock_transfer_lines_quantity', sql`${t.quantity} > 0`),
  check('stock_transfer_lines_settled', sql`${t.receivedQuantity} >= 0 and ${t.returnedQuantity} >= 0 and ${t.lostQuantity} >= 0 and ${t.receivedQuantity} + ${t.returnedQuantity} + ${t.lostQuantity} <= ${t.quantity}`),
  check('stock_transfer_lines_stock_type', sql`${t.stockType} in ('unrestricted', 'quality', 'blocked')`),
  index('stock_transfer_lines_item_idx').on(t.tenantId, t.itemId),
  foreignKey({ name: 'stock_transfer_lines_transfer_fk', columns: [t.tenantId, t.transferId], foreignColumns: [stockTransfers.tenantId, stockTransfers.id] }).onDelete('cascade'),
  foreignKey({ name: 'stock_transfer_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_transfer_lines_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/**
 * Material issues (SAP: goods issue 261 to the order's reservation, with its 262 returns; Dynamics 365: picking list
 * journal): an issue slip of an approved MR's lines to the person who takes them. A draft is edited; Issue posts it
 * (from the line's own reservation and free stock, earliest expiry first, through MrService.issue); stock that comes
 * back is a return (usable stock, or quarantine); an issue with nothing returned may be cancelled (its posting
 * reversed). The number, status (draft → issued → partially returned → returned; cancelled) and flow are in the
 * document registry.
 */
export const materialIssues = pgTable('material_issues', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  mrId: uuid('mr_id').notNull(),
  issueDate: date('issue_date').notNull(),
  // Who takes the goods, the machine operator (both users: the issue slip picks them from the users), the department
  issuedTo: uuid('issued_to').notNull(),
  operatorId: uuid('operator_id'),
  departmentId: uuid('department_id'),
  remarks: text('remarks'),
  postedDocId: uuid('posted_doc_id'),
  issuedAt: timestamp('issued_at', { withTimezone: true }),
  issuedBy: uuid('issued_by'),
  reversalDocId: uuid('reversal_doc_id'),
  // The floor confirms what arrived (0293, setting stock.issue_receiver_confirms, decided when the slip is issued)
  needsReceipt: boolean('needs_receipt').notNull().default(false),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  receivedBy: uuid('received_by'),
  receiveNote: text('receive_note'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('material_issues_tenant_id').on(t.tenantId, t.id),
  index('material_issues_list').on(t.tenantId, t.createdAt),
  index('material_issues_mr').on(t.tenantId, t.mrId),
  foreignKey({ name: 'material_issues_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_issues_mr_fk', columns: [t.tenantId, t.mrId], foreignColumns: [materialRequisitions.tenantId, materialRequisitions.id] }),
  foreignKey({ name: 'material_issues_issued_to_fk', columns: [t.tenantId, t.issuedTo], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'material_issues_operator_fk', columns: [t.tenantId, t.operatorId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'material_issues_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'material_issues_department_fk', columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ name: 'material_issues_posted_fk', columns: [t.tenantId, t.postedDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_issues_reversal_fk', columns: [t.tenantId, t.reversalDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_issues_received_by_fk', columns: [t.tenantId, t.receivedBy], foreignColumns: [users.tenantId, users.id] }),
]);

/** One MR line issued (stock units): asked on the slip, and per lot what was taken (material_issue_lots) */
export const materialIssueLines = pgTable('material_issue_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  issueId: uuid('issue_id').notNull(),
  lineNo: integer('line_no').notNull(),
  mrLineId: uuid('mr_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  // A lot asked for (none: the earliest expiry first, then the oldest)
  storageLocationId: uuid('storage_location_id'),
  batch: text('batch'),
  remarks: text('remarks'),
  // What the floor confirmed arrived (0293; null: not asked, or not confirmed yet)
  receivedQty: numeric('received_qty', { precision: 18, scale: 3 }),
}, (t) => [
  unique('material_issue_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('material_issue_lines_no').on(t.issueId, t.lineNo),
  index('material_issue_lines_mr_line').on(t.tenantId, t.mrLineId),
  check('material_issue_lines_quantity', sql`${t.quantity} > 0`),
  check('material_issue_lines_received_qty', sql`${t.receivedQty} is null or ${t.receivedQty} >= 0`),
  foreignKey({ name: 'material_issue_lines_issue_fk', columns: [t.tenantId, t.issueId], foreignColumns: [materialIssues.tenantId, materialIssues.id] }).onDelete('cascade'),
  foreignKey({ name: 'material_issue_lines_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'material_issue_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'material_issue_lines_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/** What an issue took from each lot when it was issued (stock units), at the value it left with. Written once */
export const materialIssueLots = pgTable('material_issue_lots', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  lineId: uuid('line_id').notNull(),
  // Its order within the slip's line (0205): numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  storageLocationId: uuid('storage_location_id').notNull(),
  batch: text('batch').notNull().default(''),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  value: numeric('value', { precision: 18, scale: 4 }).notNull(),
  materialDocId: uuid('material_doc_id').notNull(),
  // Into the job's work in process (manufacturing F3): that WIP; none: issued plainly out of the store
  wipLocationId: uuid('wip_location_id'),
}, (t) => [
  unique('material_issue_lots_tenant_id').on(t.tenantId, t.id),
  index('material_issue_lots_line').on(t.tenantId, t.lineId),
  foreignKey({ name: 'material_issue_lots_line_fk', columns: [t.tenantId, t.lineId], foreignColumns: [materialIssueLines.tenantId, materialIssueLines.id] }).onDelete('cascade'),
  foreignKey({ name: 'material_issue_lots_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'material_issue_lots_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_issue_lots_wip_fk', columns: [t.tenantId, t.wipLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/**
 * Stock back from the floor on an issue (SAP 262): into the lot it left (usable stock) or the plant's quarantine
 * (blocked: damaged at the machine), with the reason; a return is cancelled by reversing its posting
 */
export const materialIssueReturns = pgTable('material_issue_returns', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  issueId: uuid('issue_id').notNull(),
  lineId: uuid('line_id').notNull(),
  returnNo: integer('return_no').notNull(),
  returnDate: date('return_date').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  // stock / quarantine
  returnTo: text('return_to').notNull(),
  reason: text('reason').notNull(),
  materialDocId: uuid('material_doc_id').notNull(),
  returnedBy: uuid('returned_by'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('material_issue_returns_no').on(t.issueId, t.returnNo),
  check('material_issue_returns_quantity', sql`${t.quantity} > 0`),
  check('material_issue_returns_to', sql`${t.returnTo} in ('stock', 'quarantine')`),
  foreignKey({ name: 'material_issue_returns_issue_fk', columns: [t.tenantId, t.issueId], foreignColumns: [materialIssues.tenantId, materialIssues.id] }),
  foreignKey({ name: 'material_issue_returns_line_fk', columns: [t.tenantId, t.lineId], foreignColumns: [materialIssueLines.tenantId, materialIssueLines.id] }),
  foreignKey({ name: 'material_issue_returns_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [documents.tenantId, documents.id] }),
]);
