import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { documents } from './documents';
import { items, suppliers } from './masters';
import { plants, storageLocations } from './org';
import { poLines, purchaseOrders } from './purchasing';
import { reasons } from './production-masters';

/**
 * Goods receipts (SAP: goods receipt into quality inspection stock, 101 → stock type Q; Dynamics 365: product
 * receipt + quality order). Made against a sent PO, its lines are PO lines; sending it to QC posts its stock into
 * quality inspection at the chosen store location. The GRN's number, status and flow are in the document registry.
 */
export const grns = pgTable('grns', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  poId: uuid('po_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  // Where the goods are put (a store location of the PO's plant)
  storageLocationId: uuid('storage_location_id').notNull(),
  // The day the goods came: the receipt's posting date
  receiptDate: date('receipt_date').notNull(),
  challanNo: text('challan_no'),
  challanDate: date('challan_date'),
  vehicleNo: text('vehicle_no'),
  lrNo: text('lr_no'),
  remarks: text('remarks'),
  // Who received it (the receiver is not the inspector: grn_qc_own)
  createdBy: uuid('created_by'),
  sentToQcAt: timestamp('sent_to_qc_at', { withTimezone: true }),
  sentToQcBy: uuid('sent_to_qc_by'),
  // The receipt into quality inspection, and its reversal when the GRN was cancelled before QC
  receiptDocId: uuid('receipt_doc_id'),
  reversalDocId: uuid('reversal_doc_id'),
  // The gate entry the goods came in by (S5b): one GRN takes it at a time (a cancelled GRN gives it back)
  gateEntryId: uuid('gate_entry_id'),
  // The QC's stock posting (accepted goods usable, rejected goods blocked) and who posted it: at the QC itself when the
  // inspector may post (grn_post), else later by someone who may (S5b: the current app's Post to stock)
  postedDocId: uuid('posted_doc_id'),
  // The accepted goods of a PO delivered to a tooling vendor, out of stock again into the vendor's count (0351)
  vendorDocId: uuid('vendor_doc_id'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  postedBy: uuid('posted_by'),
  // Which inspection is the GRN's own: a QC reset before posting (SAP: usage decision changed before the stock
  // posting) starts the next round; earlier rounds stay as they were recorded
  qcRound: integer('qc_round').notNull().default(1),
  // Received beyond the over-receipt allowance (item or plant; report 2026-12-01 item 20): why, and who (right
  // overDeliveryReceipt_allow) let it; its PO lines then take what its QC accepts
  overReceiptReason: text('over_receipt_reason'),
  overReceiptBy: uuid('over_receipt_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('grns_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'grns_vendor_doc_fk', columns: [t.tenantId, t.vendorDocId], foreignColumns: [documents.tenantId, documents.id] }),
  index('grns_vendor_doc_fk_idx').on(t.tenantId, t.vendorDocId),
  check('grns_over_receipt', sql`(${t.overReceiptReason} is null) = (${t.overReceiptBy} is null)`),
  index('grns_over_receipt_by_fk_idx').on(t.tenantId, t.overReceiptBy),
  foreignKey({ name: 'grns_over_receipt_by_fk', columns: [t.tenantId, t.overReceiptBy], foreignColumns: [users.tenantId, users.id] }),
  index('grns_gate_entry').on(t.tenantId, t.gateEntryId),
  index('grns_po').on(t.tenantId, t.poId),
  // The GRN list: the newest receipt first
  index('grns_list').on(t.tenantId, t.receiptDate, t.createdAt),
  foreignKey({ name: 'grns_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'grns_po_fk', columns: [t.tenantId, t.poId], foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id] }),
  foreignKey({ name: 'grns_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'grns_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'grns_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'grns_receipt_doc_fk', columns: [t.tenantId, t.receiptDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'grns_reversal_doc_fk', columns: [t.tenantId, t.reversalDocId], foreignColumns: [documents.tenantId, documents.id] }),
  // The registry, not gate_entries: gate_entries.grn_id points back here, and a typed FK both ways is a cycle the schema
  // types can't hold (gate_entries_grn_fk keeps the link typed one way)
  foreignKey({ name: 'grns_gate_entry_fk', columns: [t.tenantId, t.gateEntryId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'grns_posted_doc_fk', columns: [t.tenantId, t.postedDocId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/** One PO line received: as counted in the PO line's unit, and in the item's stock unit */
export const grnLines = pgTable('grn_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  grnId: uuid('grn_id').notNull(),
  lineNo: integer('line_no').notNull(),
  poLineId: uuid('po_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  // Counted, in the PO line's unit
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  // In stock units by the PO line's own conversion: what the PO, QC, returns and debit notes count
  receivedStock: numeric('received_stock', { precision: 18, scale: 3 }).notNull(),
  // A delivery bought in another unit and counted in stock units (owner 2026-11-03: paper bought by the Kg, its sheets
  // counted; SAP / D365: catch weight): the accepted goods take the count at QC, their value stays the weight's
  countedStock: numeric('counted_stock', { precision: 18, scale: 3 }),
  // What the supplier's challan says (PO unit); a difference needs its reason
  challanQuantity: numeric('challan_quantity', { precision: 18, scale: 3 }),
  varianceReason: text('variance_reason'),
  varianceNote: text('variance_note'),
  // The supplier's batch as given ('' when none); the lot's batch: that, else the GRN number
  supplierBatch: text('supplier_batch').notNull().default(''),
  batch: text('batch').notNull(),
  // The expiry the delivery came with (kept as received) and where it came from: supplier (entered), shelf_life
  // (receipt date + the item's shelf life), batch (the batch already had it); null: it does not expire
  expiryDate: date('expiry_date'),
  expiryFrom: text('expiry_from'),
}, (t) => [
  unique('grn_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('grn_lines_no').on(t.grnId, t.lineNo),
  // A delivery counted pallet by pallet has a line a pallet (0373)
  index('grn_lines_grn_po_line').on(t.grnId, t.poLineId),
  index('grn_lines_po_line_all').on(t.tenantId, t.poLineId),
  check('grn_lines_counted', sql`${t.countedStock} is null or ${t.countedStock} > 0`),
  foreignKey({ name: 'grn_lines_grn_fk', columns: [t.tenantId, t.grnId], foreignColumns: [grns.tenantId, grns.id] }).onDelete('cascade'),
  foreignKey({ name: 'grn_lines_po_line_fk', columns: [t.tenantId, t.poLineId], foreignColumns: [poLines.tenantId, poLines.id] }),
  foreignKey({ name: 'grn_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
]);

/**
 * The quality check of a GRN (SAP: usage decision of the inspection lot), as the inspector recorded it. Append-only:
 * later events (material review, returns, debit notes) never rewrite it. `seq` orders the deliveries of a PO for the
 * replacement rule (two QCs in one second still have an order).
 */
export const grnInspections = pgTable('grn_inspections', {
  id: uuid('id').primaryKey().defaultRandom(),
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  grnId: uuid('grn_id').notNull(),
  inspectedBy: uuid('inspected_by'),
  inspectedOn: date('inspected_on').notNull(),
  notes: text('notes'),
  // Where rejected goods went (blocked stock)
  rejectLocationId: uuid('reject_location_id'),
  // The stock posting made with the QC itself (null: posted later, grns.posted_doc_id)
  materialDocId: uuid('material_doc_id'),
  // The GRN's QC round this is (a reset before posting starts the next one; S5b)
  round: integer('round').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('grn_inspections_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('grn_inspections_one_per_round').on(t.grnId, t.round),
  foreignKey({ name: 'grn_inspections_grn_fk', columns: [t.tenantId, t.grnId], foreignColumns: [grns.tenantId, grns.id] }),
  foreignKey({ name: 'grn_inspections_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'grn_inspections_location_fk', columns: [t.tenantId, t.rejectLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/** Per GRN line: accepted + rejected = received (stock units), with the rejection reason. Append-only */
export const grnInspectionLines = pgTable('grn_inspection_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  inspectionId: uuid('inspection_id').notNull(),
  // Its order within the inspection (0205): numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  grnLineId: uuid('grn_line_id').notNull(),
  acceptedStock: numeric('accepted_stock', { precision: 18, scale: 3 }).notNull(),
  rejectedStock: numeric('rejected_stock', { precision: 18, scale: 3 }).notNull(),
  // As the inspector gave them, in the GRN line's (the PO's) unit: 95 Kg / 35 Kg; the stock figures come from them
  acceptedQty: numeric('accepted_qty', { precision: 18, scale: 3 }),
  rejectedQty: numeric('rejected_qty', { precision: 18, scale: 3 }),
  // Why any was rejected: the Reasons master's (kind grn_reject)
  rejectionReasonId: uuid('rejection_reason_id'),
  rejectionNote: text('rejection_note'),
  remarks: text('remarks'),
}, (t) => [
  uniqueIndex('grn_inspection_lines_line').on(t.inspectionId, t.grnLineId),
  foreignKey({ name: 'grn_inspection_lines_inspection_fk', columns: [t.tenantId, t.inspectionId], foreignColumns: [grnInspections.tenantId, grnInspections.id] }),
  foreignKey({ name: 'grn_inspection_lines_grn_line_fk', columns: [t.tenantId, t.grnLineId], foreignColumns: [grnLines.tenantId, grnLines.id] }),
  foreignKey({ name: 'grn_inspection_lines_reason_fk', columns: [t.tenantId, t.rejectionReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
]);

/**
 * Purchase returns (SAP: return delivery 122 + quality notification; Dynamics 365: return order): the goods a QC
 * rejected, made by the QC itself. A manager reviews them first (keep, retest, scrap, return), the return is sent to
 * the supplier, the supplier decides (replacement or debit note, for the whole return or split per line), the goods go
 * back out of blocked stock; finished when the goods are back, the debit note settled and the replacements in. Amounts: what is still to go back, at the PO line's taxable value per unit.
 */
export const purchaseReturns = pgTable('purchase_returns', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  grnId: uuid('grn_id').notNull(),
  poId: uuid('po_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  // The QC that raised it (deliveries after it may replace its goods)
  raisedSeq: bigint('raised_seq', { mode: 'number' }).notNull(),
  isInterState: boolean('is_inter_state').notNull(),
  taxableAmount: numeric('taxable_amount', { precision: 18, scale: 2 }).notNull(),
  cgstAmount: numeric('cgst_amount', { precision: 18, scale: 2 }).notNull(),
  sgstAmount: numeric('sgst_amount', { precision: 18, scale: 2 }).notNull(),
  igstAmount: numeric('igst_amount', { precision: 18, scale: 2 }).notNull(),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentBy: uuid('sent_by'),
  sentVia: text('sent_via'),
  // replacement / debit_note / mixed (split per line): the supplier's decision, recorded by staff
  decision: text('decision'),
  decisionAt: timestamp('decision_at', { withTimezone: true }),
  decisionBy: uuid('decision_by'),
  decisionRemarks: text('decision_remarks'),
  promisedDate: date('promised_date'),
  debitNoteId: uuid('debit_note_id'),
  // The goods sent back (once)
  dispatchDate: date('dispatch_date'),
  dispatchChallanNo: text('dispatch_challan_no'),
  dispatchVehicleNo: text('dispatch_vehicle_no'),
  dispatchLrNo: text('dispatch_lr_no'),
  dispatchDocId: uuid('dispatch_doc_id'),
  dispatchedBy: uuid('dispatched_by'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closeReason: text('close_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('purchase_returns_tenant_id').on(t.tenantId, t.id),
  // One per GRN and PO: a GRN of several POs makes one return per PO whose goods it rejected (report 2026-12-01 item 18)
  uniqueIndex('purchase_returns_one_per_grn').on(t.grnId, t.poId),
  index('purchase_returns_po').on(t.tenantId, t.poId),
  // The purchase return list: newest first
  index('purchase_returns_list').on(t.tenantId, t.createdAt),
  foreignKey({ name: 'purchase_returns_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'purchase_returns_grn_fk', columns: [t.tenantId, t.grnId], foreignColumns: [grns.tenantId, grns.id] }),
  foreignKey({ name: 'purchase_returns_po_fk', columns: [t.tenantId, t.poId], foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id] }),
  foreignKey({ name: 'purchase_returns_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'purchase_returns_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'purchase_returns_dispatch_doc_fk', columns: [t.tenantId, t.dispatchDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'purchase_returns_debit_note_fk', columns: [t.tenantId, t.debitNoteId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/**
 * One rejected GRN line and what became of it (stock units). The rejected quantity is the QC's, copied (frozen);
 * the others are kept by the review, the retest, the dispatch and the debit note. Still to go back = rejected − kept
 * − passed retest − scrapped − waiting for retest.
 */
export const purchaseReturnLines = pgTable('purchase_return_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  returnId: uuid('return_id').notNull(),
  lineNo: integer('line_no').notNull(),
  grnLineId: uuid('grn_line_id').notNull(),
  poLineId: uuid('po_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  rejectedStock: numeric('rejected_stock', { precision: 18, scale: 3 }).notNull(),
  // The same in the PO line's unit, as rejected at QC: a part of the goods takes its share by this line's own ratio
  rejectedQty: numeric('rejected_qty', { precision: 18, scale: 3 }),
  // The HSN code of the PO line it returns (the debit note prints it)
  hsnCode: text('hsn_code'),
  // What of it was settled on the PO so far (kept, passed a retest, scrapped, debited), in the PO line's unit
  settledQty: numeric('settled_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  // The QC's reject reason (Reasons kind grn_reject)
  rejectionReasonId: uuid('rejection_reason_id').notNull(),
  keptStock: numeric('kept_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  retestStock: numeric('retest_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  retestPassedStock: numeric('retest_passed_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  scrappedStock: numeric('scrapped_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  returnedStock: numeric('returned_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  // Closed short on the PO line: by the debit note, by scrapping
  debitedStock: numeric('debited_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  scrapClosedStock: numeric('scrap_closed_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  // The PO line's taxable value per stock unit and GST % when the goods were received (point-in-time)
  unitValue: numeric('unit_value', { precision: 18, scale: 6 }).notNull(),
  gstPercent: numeric('gst_percent', { precision: 5, scale: 2 }).notNull(),
  // The blocked lot holding the goods, and where kept goods go (the GRN's store, the line's batch)
  blockedLocationId: uuid('blocked_location_id').notNull(),
  blockedBatch: text('blocked_batch').notNull(),
  keepLocationId: uuid('keep_location_id').notNull(),
  keepBatch: text('keep_batch').notNull(),
}, (t) => [
  unique('purchase_return_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('purchase_return_lines_no').on(t.returnId, t.lineNo),
  index('purchase_return_lines_po_line').on(t.tenantId, t.poLineId),
  foreignKey({ name: 'purchase_return_lines_return_fk', columns: [t.tenantId, t.returnId], foreignColumns: [purchaseReturns.tenantId, purchaseReturns.id] }).onDelete('cascade'),
  foreignKey({ name: 'purchase_return_lines_grn_line_fk', columns: [t.tenantId, t.grnLineId], foreignColumns: [grnLines.tenantId, grnLines.id] }),
  foreignKey({ name: 'purchase_return_lines_po_line_fk', columns: [t.tenantId, t.poLineId], foreignColumns: [poLines.tenantId, poLines.id] }),
  foreignKey({ name: 'purchase_return_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'purchase_return_lines_blocked_fk', columns: [t.tenantId, t.blockedLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'purchase_return_lines_keep_fk', columns: [t.tenantId, t.keepLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'purchase_return_lines_reason_fk', columns: [t.tenantId, t.rejectionReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
]);

/**
 * Debit notes: only from a purchase return's debit-note decision (no manual debit notes). Amounts frozen when it is
 * raised (the return lines' receipt values, GST engine), the supplier's details as on that day; settled once.
 */
export const debitNotes = pgTable('debit_notes', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  returnId: uuid('return_id').notNull(),
  poId: uuid('po_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  isInterState: boolean('is_inter_state').notNull(),
  taxableAmount: numeric('taxable_amount', { precision: 18, scale: 2 }).notNull(),
  cgstAmount: numeric('cgst_amount', { precision: 18, scale: 2 }).notNull(),
  sgstAmount: numeric('sgst_amount', { precision: 18, scale: 2 }).notNull(),
  igstAmount: numeric('igst_amount', { precision: 18, scale: 2 }).notNull(),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull(),
  supplierSnapshot: jsonb('supplier_snapshot').notNull(),
  settledAt: timestamp('settled_at', { withTimezone: true }),
  settledBy: uuid('settled_by'),
  settlementReference: text('settlement_reference'),
  settlementRemarks: text('settlement_remarks'),
  // The PO's freight and other charges on the debited goods, left out by whoever raised it: why, and how much it was
  chargesLeftOutReason: text('charges_left_out_reason'),
  chargesLeftOutAmount: numeric('charges_left_out_amount', { precision: 18, scale: 2 }),
  // The automatic "Freight and charges on rejected goods" share (the proposal) when it was raised, and why whoever
  // raised it charged another amount (owner decision 2026-10-31: editable, with the reason when it differs)
  chargesProposed: numeric('charges_proposed', { precision: 18, scale: 2 }),
  chargesReason: text('charges_reason'),
  // Notes kept on it after it is raised (the current app's allow-on-submit remarks)
  remarks: text('remarks'),
  // The supplier disputes it (S5b): why, recorded by whom; settled by the supplier agreeing after all or by cancelling it
  disputeReason: text('dispute_reason'),
  disputedAt: timestamp('disputed_at', { withTimezone: true }),
  disputedBy: uuid('disputed_by'),
  // The supplier's discount on damaged goods kept (the review's keep): closes nothing short, its return goes on without it
  isDiscount: boolean('is_discount').notNull().default(false),
  // Withdrawn after a dispute: its return is open again for the supplier's decision (the next debit note is a new one)
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('debit_notes_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('debit_notes_one_per_return').on(t.returnId).where(sql`${t.cancelledAt} is null and not ${t.isDiscount}`),
  // The debit note list: newest first
  index('debit_notes_list').on(t.tenantId, t.createdAt),
  foreignKey({ name: 'debit_notes_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'debit_notes_return_fk', columns: [t.tenantId, t.returnId], foreignColumns: [purchaseReturns.tenantId, purchaseReturns.id] }),
  foreignKey({ name: 'debit_notes_po_fk', columns: [t.tenantId, t.poId], foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id] }),
  foreignKey({ name: 'debit_notes_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/**
 * What a debit note debits, frozen (append-only): the rejected goods (kind goods: a return line, its PO line and item)
 * and the PO's freight and other charges that belong to them (kind charges: one line, "Freight and charges on rejected
 * goods", no item)
 */
export const debitNoteLines = pgTable('debit_note_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  debitNoteId: uuid('debit_note_id').notNull(),
  lineNo: integer('line_no').notNull(),
  // goods / charges / discount (damaged goods kept: quantity kept, the discount its amount)
  kind: text('kind').notNull().default('goods'),
  // A charges line's words
  description: text('description'),
  returnLineId: uuid('return_line_id'),
  poLineId: uuid('po_line_id'),
  itemId: uuid('item_id'),
  // Stock units (a charges line: 1)
  // A goods line in the PO's unit at its price (SAP: the debit memo bills the order unit: 50 Kg × the Kg's price);
  // older lines, in the stock unit, say so in uom. quantity_stock: what it closed short on the PO, in stock units
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom'),
  quantityStock: numeric('quantity_stock', { precision: 18, scale: 3 }),
  // The HSN code of the goods it debits (GST: a debit note names it)
  hsnCode: text('hsn_code'),
  unitValue: numeric('unit_value', { precision: 18, scale: 6 }).notNull(),
  taxableAmount: numeric('taxable_amount', { precision: 18, scale: 2 }).notNull(),
  gstPercent: numeric('gst_percent', { precision: 5, scale: 2 }).notNull(),
  cgstAmount: numeric('cgst_amount', { precision: 18, scale: 2 }).notNull(),
  sgstAmount: numeric('sgst_amount', { precision: 18, scale: 2 }).notNull(),
  igstAmount: numeric('igst_amount', { precision: 18, scale: 2 }).notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
}, (t) => [
  uniqueIndex('debit_note_lines_no').on(t.debitNoteId, t.lineNo),
  check('debit_note_lines_kind', sql`(${t.kind} in ('goods', 'discount') and ${t.returnLineId} is not null and ${t.poLineId} is not null and ${t.itemId} is not null and ${t.uom} is not null)
    or (${t.kind} = 'charges' and ${t.returnLineId} is null and ${t.poLineId} is null and ${t.itemId} is null and ${t.description} is not null)`),
  foreignKey({ name: 'debit_note_lines_note_fk', columns: [t.tenantId, t.debitNoteId], foreignColumns: [debitNotes.tenantId, debitNotes.id] }),
  foreignKey({ name: 'debit_note_lines_return_line_fk', columns: [t.tenantId, t.returnLineId], foreignColumns: [purchaseReturnLines.tenantId, purchaseReturnLines.id] }),
  foreignKey({ name: 'debit_note_lines_po_line_fk', columns: [t.tenantId, t.poLineId], foreignColumns: [poLines.tenantId, poLines.id] }),
  foreignKey({ name: 'debit_note_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
]);

/**
 * Gate entries (SAP: inbound delivery / gate entry; Dynamics 365: arrival journal): the lorry at the gate before any
 * stock moves: vehicle, driver, the supplier's challan and bill, packages, what the challan says is on board. A GRN is
 * made from it (one at a time); a delivery with no PO, or with lines not on the PO, is unordered: linked to the
 * supplier's own PO or sent back at the gate. The number, status (open → received / returned / cancelled) and flow are
 * in the document registry.
 */
export const gateEntries = pgTable('gate_entries', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  poId: uuid('po_id'),
  supplierId: uuid('supplier_id'),
  // The name on the challan (typed for a delivery from no known supplier, else the supplier's at the gate)
  supplierName: text('supplier_name').notNull(),
  // The supplier as at the gate (a known supplier only)
  supplierSnapshot: jsonb('supplier_snapshot'),
  gateInAt: timestamp('gate_in_at', { withTimezone: true }).notNull(),
  vehicleNo: text('vehicle_no'),
  driverName: text('driver_name'),
  driverPhone: text('driver_phone'),
  transporterName: text('transporter_name'),
  lrNo: text('lr_no'),
  challanNo: text('challan_no'),
  challanDate: date('challan_date'),
  supplierInvoiceNo: text('supplier_invoice_no'),
  supplierInvoiceDate: date('supplier_invoice_date'),
  packages: integer('packages'),
  // No PO, or a challan line not on it
  unordered: boolean('unordered').notNull(),
  // The GRN that took it (received)
  grnId: uuid('grn_id'),
  returnReason: text('return_reason'),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
  returnedBy: uuid('returned_by'),
  remarks: text('remarks'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('gate_entries_tenant_id').on(t.tenantId, t.id),
  index('gate_entries_list').on(t.tenantId, t.gateInAt),
  index('gate_entries_po').on(t.tenantId, t.poId),
  check('gate_entries_packages', sql`${t.packages} is null or ${t.packages} >= 0`),
  foreignKey({ name: 'gate_entries_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'gate_entries_po_fk', columns: [t.tenantId, t.poId], foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id] }),
  foreignKey({ name: 'gate_entries_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'gate_entries_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'gate_entries_grn_fk', columns: [t.tenantId, t.grnId], foreignColumns: [grns.tenantId, grns.id] }),
]);

/** What the challan says is on board: a PO line (ordered) or an item typed by name (unordered), in the challan's unit */
export const gateEntryLines = pgTable('gate_entry_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  gateEntryId: uuid('gate_entry_id').notNull(),
  lineNo: integer('line_no').notNull(),
  poLineId: uuid('po_line_id'),
  itemName: text('item_name').notNull(),
  uom: text('uom'),
  challanQuantity: numeric('challan_quantity', { precision: 18, scale: 3 }).notNull(),
}, (t) => [
  uniqueIndex('gate_entry_lines_no').on(t.gateEntryId, t.lineNo),
  check('gate_entry_lines_quantity', sql`${t.challanQuantity} >= 0`),
  foreignKey({ name: 'gate_entry_lines_entry_fk', columns: [t.tenantId, t.gateEntryId], foreignColumns: [gateEntries.tenantId, gateEntries.id] }).onDelete('cascade'),
  foreignKey({ name: 'gate_entry_lines_po_line_fk', columns: [t.tenantId, t.poLineId], foreignColumns: [poLines.tenantId, poLines.id] }),
]);
