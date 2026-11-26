import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { clients } from './order-masters';
import { companies, plants } from './org';
import { orderBatches, ordersReceived, salesOrderBookings } from './sales';

/**
 * Dispatches (the current app's Dispatch / delivery challan; SAP: outbound delivery with goods issue): what left the
 * plant for a client against which orders, under the challan made in the billing software (its number typed or read
 * from its PDF), with the vehicle, LR and e-way bill. Draft (edited) → dispatched (counts against its orders; an
 * order fully dispatched is closed) → cancelled with a reason. Number, status and flow (order → dispatch) are in the
 * document registry. Dispatched, its pieces leave the finished goods store (manufacturing F7, ERPNext: Delivery Note):
 * the order's usable lots, posted as one `delivery` material document.
 */
export const dispatches = pgTable('dispatches', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  // The plant it leaves from (its orders' plant)
  plantId: uuid('plant_id').notNull(),
  // The delivery challan: one per company while not cancelled, whatever its letter case
  challanNo: text('challan_no').notNull(),
  challanDate: date('challan_date').notNull(),
  // standard (the current app's default) or the challan's own kind
  dispatchType: text('dispatch_type').notNull().default('standard'),
  clientId: uuid('client_id').notNull(),
  poNo: text('po_no'),
  shipToAddress: text('ship_to_address'),
  transporter: text('transporter'),
  lrDocketNo: text('lr_docket_no'),
  vehicleNo: text('vehicle_no'),
  eWayBillNo: text('e_way_bill_no'),
  boxesCount: integer('boxes_count').notNull().default(0),
  // Kg
  grossWeight: numeric('gross_weight', { precision: 14, scale: 3 }).notNull().default('0'),
  // When its lines' figures were taken (saved as a draft, then again when dispatched)
  figuresAt: timestamp('figures_at', { withTimezone: true }).notNull().defaultNow(),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  // Its delivery out of the finished goods store (reversed when it is cancelled); none on a dispatch the move brought
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('dispatches_tenant_id').on(t.tenantId, t.id),
  // A challan saved twice is refused (the current app's "already saved in the system"); a cancelled one frees it
  uniqueIndex('dispatches_challan').on(t.tenantId, t.companyId, sql`lower(${t.challanNo})`).where(sql`${t.cancelledAt} is null`),
  index('dispatches_client').on(t.tenantId, t.clientId),
  check('dispatches_boxes', sql`${t.boxesCount} >= 0`),
  check('dispatches_gross_weight', sql`${t.grossWeight} >= 0`),
  foreignKey({ name: 'dispatches_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'dispatches_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'dispatches_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'dispatches_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
]);

/**
 * One order (or one of its batches) on a dispatch and how many pieces went. The figures it was checked on are kept
 * with it (point in time: ordered, produced, dispatched before, balance and the line's status as the current app
 * saves them); the order's live figures are the dispatch module's order status.
 */
export const dispatchLines = pgTable('dispatch_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  dispatchId: uuid('dispatch_id').notNull(),
  lineNo: integer('line_no').notNull(),
  orderId: uuid('order_id').notNull(),
  // The order's SOB then (its number on the challan, as the current app's sobNo)
  sobId: uuid('sob_id'),
  // An order in batches is dispatched per batch; the name is kept as dispatched (the id is cleared on a cancelled
  // dispatch when the order drops the batch)
  batchId: uuid('batch_id'),
  batchName: text('batch_name'),
  productName: text('product_name').notNull(),
  quantity: integer('quantity').notNull(),
  ordered: integer('ordered').notNull(),
  produced: integer('produced').notNull(),
  alreadyDispatched: integer('already_dispatched').notNull(),
  // The current app's balance: what is still to go, or how much more than ordered went (Completed (Extra))
  balance: integer('balance').notNull(),
  // Open / Partial / Completed / Completed (Extra)
  lineStatus: text('line_status').notNull(),
  // The finished goods batch chosen to go (owner 2026-11-22: the job's batch; none: the oldest first)
  fgBatch: text('fg_batch'),
}, (t) => [
  unique('dispatch_lines_tenant_id').on(t.tenantId, t.id),
  // An order's batch once per dispatch (an order without batches once: checked by the service)
  uniqueIndex('dispatch_lines_order_batch').on(t.dispatchId, t.orderId, t.batchId),
  index('dispatch_lines_order').on(t.tenantId, t.orderId),
  check('dispatch_lines_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'dispatch_lines_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }).onDelete('cascade'),
  foreignKey({ name: 'dispatch_lines_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'dispatch_lines_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  // Checked at commit (deferred, see the tenant isolation migration): an order edit that drops a batch on a dispatch
  // is refused by the dispatch module's quantity hook with its own message first
  foreignKey({ name: 'dispatch_lines_batch_fk', columns: [t.tenantId, t.batchId], foreignColumns: [orderBatches.tenantId, orderBatches.id] }),
]);

/**
 * Shipping labels (the current app's Shipping Label): what is printed on each shipper (box), 8 to an A4 page: the
 * receiver and sender, product, batch, packing, quantity per box, shipper size and weights, "Box n of N". Typed (or
 * filled from a dispatch line and then typed); the label prints what was saved. Field names as the current app's
 * (contact is the batch number it prints). Status 1 active, 2 deleted (kept, read-only).
 */
export const shippingLabels = pgTable('shipping_labels', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // The dispatch line it was filled from, if any
  dispatchId: uuid('dispatch_id'),
  dispatchLineId: uuid('dispatch_line_id'),
  // The receiver, and its client and product records (owner 2026-11-21: found by id, never by name)
  clientId: uuid('client_id'),
  productId: uuid('product_id'),
  companyName: text('company_name').notNull(),
  senderCompanyName: text('sender_company_name').notNull(),
  // Printed as "Batch No"
  contact: text('contact'),
  productName: text('product_name').notNull(),
  packing: text('packing').notNull(),
  // Pieces in all
  quantity: integer('quantity').notNull(),
  // Pieces per bundle and bundles per shipper (both or neither)
  nos: integer('nos'),
  bundle: integer('bundle'),
  // L x W x H in cm
  shipperDimension: text('shipper_dimension'),
  netWt: text('net_wt'),
  grossWt: text('gross_wt'),
  shippingAddress: text('shipping_address').notNull(),
  // office / factory / unit_<n> / consignee / other: which address the receiver's is
  deliveryAtType: text('delivery_at_type'),
  consigneeName: text('consignee_name'),
  consigneeAddress: text('consignee_address'),
  consigneeGst: text('consignee_gst'),
  // The sender's address
  billingAddress: text('billing_address').notNull(),
  totalBoxes: integer('total_boxes').notNull(),
  // separate (a last, part-filled shipper) / add_to_last (the leftover goes into the last shipper)
  partialShipperHandling: text('partial_shipper_handling'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('shipping_labels_tenant_id').on(t.tenantId, t.id),
  index('shipping_labels_created').on(t.tenantId, t.createdAt),
  index('shipping_labels_dispatch').on(t.tenantId, t.dispatchId),
  check('shipping_labels_boxes', sql`${t.totalBoxes} >= 1`),
  check('shipping_labels_quantity', sql`${t.quantity} > 0`),
  check('shipping_labels_nos_bundle', sql`(${t.nos} is null and ${t.bundle} is null) or (${t.nos} >= 1 and ${t.bundle} >= 1)`),
  foreignKey({ name: 'shipping_labels_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'shipping_labels_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'shipping_labels_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }),
  foreignKey({ name: 'shipping_labels_dispatch_line_fk', columns: [t.tenantId, t.dispatchLineId], foreignColumns: [dispatchLines.tenantId, dispatchLines.id] }),
]);

/**
 * A customer's return against a dispatch (owner 2026-11-22, the ERPNext check: a Delivery Note's sales return): pieces
 * of its lines back, with a reason (Reasons kind customer_return), into the plant's quarantine as their order's blocked
 * stock at the value they left with. The order's dispatched figure counts them back (a closed order opens for dispatch
 * again). Posted; cancelled with a reason while the pieces are still there
 */
export const customerReturns = pgTable('customer_returns', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  dispatchId: uuid('dispatch_id').notNull(),
  returnDate: date('return_date').notNull(),
  reasonCode: text('reason_code').notNull(),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('customer_returns_tenant_id').on(t.tenantId, t.id),
  index('customer_returns_dispatch').on(t.tenantId, t.dispatchId),
  foreignKey({ name: 'customer_returns_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'customer_returns_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }),
]);

/** A returned line: how many of the dispatch line came back */
export const customerReturnLines = pgTable('customer_return_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  returnId: uuid('return_id').notNull(),
  dispatchLineId: uuid('dispatch_line_id').notNull(),
  orderId: uuid('order_id').notNull(),
  batchId: uuid('batch_id'),
  quantity: integer('quantity').notNull(),
}, (t) => [
  unique('customer_return_lines_tenant_id').on(t.tenantId, t.id),
  index('customer_return_lines_return').on(t.tenantId, t.returnId),
  index('customer_return_lines_order').on(t.tenantId, t.orderId),
  check('customer_return_lines_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'customer_return_lines_return_fk', columns: [t.tenantId, t.returnId], foreignColumns: [customerReturns.tenantId, customerReturns.id] }).onDelete('cascade'),
]);
