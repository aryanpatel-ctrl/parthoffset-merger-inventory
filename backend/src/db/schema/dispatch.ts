import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, time, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { clients } from './order-masters';
import { companies, plants } from './org';
import { reasons } from './production-masters';
import { suppliers } from './masters';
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
  // The delivery challan: one per company while not cancelled, whatever its letter case. Typed, or (none typed) the
  // next of the DCH number series when it is dispatched (GST delivery challan series; report 2026-12-01 item 16): a
  // draft may wait without one, a dispatched one always has it
  challanNo: text('challan_no'),
  // Taken from the DCH series (not typed)
  challanFromSeries: boolean('challan_from_series').notNull().default(false),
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
  // The Delivery Trip it goes on and its driver (ERPNext: Delivery Note › Delivery Trip, Driver Name), set by the trip
  deliveryTripId: uuid('delivery_trip_id'),
  driverName: text('driver_name'),
  // The invoice made for it in the accounts software (owner 2026-12-21, plan.txt step 37): typed, a date with a number
  invoiceNo: text('invoice_no'),
  invoiceDate: date('invoice_date'),
  // Proof of delivery (plan.txt step 38): when the customer had it, who received it, a note; who confirmed it and when.
  // The dispatch stays Dispatched; its lines say what came damaged or short (0306)
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  receivedBy: text('received_by'),
  deliveryNote: text('delivery_note'),
  deliveryConfirmedBy: uuid('delivery_confirmed_by'),
  deliveryConfirmedAt: timestamp('delivery_confirmed_at', { withTimezone: true }),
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
  // Its foreign key to delivery_trips is the migration's (0271): the trips are declared below
  index('dispatches_delivery_trip_id_fk_idx').on(t.tenantId, t.deliveryTripId),
  check('dispatches_boxes', sql`${t.boxesCount} >= 0`),
  check('dispatches_challan_when_dispatched', sql`${t.dispatchedAt} is null or ${t.challanNo} is not null`),
  check('dispatches_challan_series_numbered', sql`not ${t.challanFromSeries} or ${t.challanNo} is not null`),
  check('dispatches_gross_weight', sql`${t.grossWeight} >= 0`),
  check('dispatches_invoice_no', sql`${t.invoiceNo} is null or length(${t.invoiceNo}) between 1 and 60`),
  check('dispatches_invoice_date_with_no', sql`${t.invoiceDate} is null or ${t.invoiceNo} is not null`),
  check('dispatches_received_by', sql`${t.receivedBy} is null or length(${t.receivedBy}) between 1 and 120`),
  check('dispatches_delivery_note', sql`${t.deliveryNote} is null or length(${t.deliveryNote}) <= 2000`),
  check('dispatches_delivered_when_dispatched', sql`${t.deliveredAt} is null or (${t.dispatchedAt} is not null and ${t.receivedBy} is not null and ${t.deliveryConfirmedAt} is not null)`),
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
  // Its delivery (0306): pieces that came damaged, pieces short (missing); short_owed: the short ones count as still to
  // dispatch on the order (setting dispatch.short_delivery_owed when the delivery was confirmed)
  damagedQty: integer('damaged_qty').notNull().default(0),
  shortQty: integer('short_qty').notNull().default(0),
  shortOwed: boolean('short_owed').notNull().default(false),
}, (t) => [
  unique('dispatch_lines_tenant_id').on(t.tenantId, t.id),
  // An order's batch once per dispatch, and an order without batches once (no batch counts as one value)
  uniqueIndex('dispatch_lines_order_batch').on(t.tenantId, t.dispatchId, t.orderId, sql`coalesce(${t.batchId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
  index('dispatch_lines_order').on(t.tenantId, t.orderId),
  check('dispatch_lines_quantity', sql`${t.quantity} > 0`),
  check('dispatch_lines_delivery_figures', sql`${t.damagedQty} >= 0 and ${t.shortQty} >= 0 and ${t.damagedQty} + ${t.shortQty} <= ${t.quantity}`),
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
  // The Reasons master's (kind customer_return)
  reasonId: uuid('reason_id').notNull(),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('customer_returns_tenant_id').on(t.tenantId, t.id),
  index('customer_returns_dispatch').on(t.tenantId, t.dispatchId),
  foreignKey({ name: 'customer_returns_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'customer_returns_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }),
  foreignKey({ name: 'customer_returns_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
]);

/** A returned line: how many of the dispatch line came back */
export const customerReturnLines = pgTable('customer_return_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  returnId: uuid('return_id').notNull(),
  // Its order within the return (0205): numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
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
  foreignKey({ name: 'customer_return_lines_dispatch_line_fk', columns: [t.tenantId, t.dispatchLineId], foreignColumns: [dispatchLines.tenantId, dispatchLines.id] }),
  foreignKey({ name: 'customer_return_lines_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  // Checked at commit, as dispatch_lines_batch_fk (the migration makes it deferrable)
  foreignKey({ name: 'customer_return_lines_batch_fk', columns: [t.tenantId, t.batchId], foreignColumns: [orderBatches.tenantId, orderBatches.id] }),
]);

/**
 * Packing Slips (ERPNext: Packing Slip, owner 2026-12-02): a dispatch's packages From Package No. to To Package No.,
 * each dispatch line packed and how many, Net Weight (the lines' net weight per piece × quantity) and Gross Weight in
 * kg. Draft → submitted (counts in its lines' Packed Qty) → cancelled with a reason; cancelling the dispatch cancels them
 */
export const packingSlips = pgTable('packing_slips', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  dispatchId: uuid('dispatch_id').notNull(),
  fromCaseNo: integer('from_case_no').notNull(),
  toCaseNo: integer('to_case_no').notNull(),
  netWeightPkg: numeric('net_weight_pkg', { precision: 14, scale: 3 }).notNull().default('0'),
  grossWeightPkg: numeric('gross_weight_pkg', { precision: 14, scale: 3 }).notNull().default('0'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('packing_slips_tenant_id').on(t.tenantId, t.id),
  index('packing_slips_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('packing_slips_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('packing_slips_dispatch_id_fk_idx').on(t.tenantId, t.dispatchId),
  check('packing_slips_from_case_no', sql`${t.fromCaseNo} >= 1`),
  check('packing_slips_to_case_no', sql`${t.toCaseNo} >= ${t.fromCaseNo}`),
  check('packing_slips_weights', sql`${t.netWeightPkg} >= 0 and ${t.grossWeightPkg} >= 0`),
  foreignKey({ name: 'packing_slips_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'packing_slips_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'packing_slips_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'packing_slips_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }),
]);

/** A dispatch line packed on a slip: how many, and the net weight of one piece (kg) */
export const packingSlipItems = pgTable('packing_slip_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  slipId: uuid('slip_id').notNull(),
  // Numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  dispatchLineId: uuid('dispatch_line_id').notNull(),
  orderId: uuid('order_id').notNull(),
  productName: text('product_name').notNull(),
  batchNo: text('batch_no'),
  description: text('description'),
  qty: integer('qty').notNull(),
  netWeight: numeric('net_weight', { precision: 12, scale: 3 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('packing_slip_items_tenant_id').on(t.tenantId, t.id),
  index('packing_slip_items_slip_id_fk_idx').on(t.tenantId, t.slipId),
  index('packing_slip_items_dispatch_line_id_fk_idx').on(t.tenantId, t.dispatchLineId),
  index('packing_slip_items_order_id_fk_idx').on(t.tenantId, t.orderId),
  uniqueIndex('packing_slip_items_once').on(t.slipId, t.dispatchLineId),
  uniqueIndex('packing_slip_items_line_no').on(t.slipId, t.lineNo),
  check('packing_slip_items_line_no_positive', sql`${t.lineNo} > 0`),
  check('packing_slip_items_qty', sql`${t.qty} > 0`),
  check('packing_slip_items_net_weight', sql`${t.netWeight} is null or ${t.netWeight} >= 0`),
  foreignKey({ name: 'packing_slip_items_slip_fk', columns: [t.tenantId, t.slipId], foreignColumns: [packingSlips.tenantId, packingSlips.id] }).onDelete('cascade'),
  foreignKey({ name: 'packing_slip_items_dispatch_line_fk', columns: [t.tenantId, t.dispatchLineId], foreignColumns: [dispatchLines.tenantId, dispatchLines.id] }),
  foreignKey({ name: 'packing_slip_items_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
]);

/** A vehicle the goods go in (ERPNext: Vehicle): its License Plate once per company; active (1) or not (0), never deleted */
export const vehicles = pgTable('vehicles', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  licensePlate: text('license_plate').notNull(),
  make: text('make'),
  model: text('model'),
  // Petrol / Diesel / Natural Gas / Electric (ERPNext's Fuel Type)
  fuelType: text('fuel_type'),
  chassisNo: text('chassis_no'),
  acquisitionDate: date('acquisition_date'),
  lastOdometer: integer('last_odometer'),
  insuranceCompany: text('insurance_company'),
  policyNo: text('policy_no'),
  insuranceStartDate: date('insurance_start_date'),
  insuranceEndDate: date('insurance_end_date'),
  // Last Carbon Check (the PUC certificate's date)
  lastCarbonCheck: date('last_carbon_check'),
  color: text('color'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('vehicles_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('vehicles_license_plate_once').on(t.tenantId, t.companyId, sql`upper(${t.licensePlate})`),
  index('vehicles_company_id_fk_idx').on(t.tenantId, t.companyId),
  check('vehicles_status', sql`${t.status} in (0, 1)`),
  check('vehicles_fuel_type', sql`${t.fuelType} is null or ${t.fuelType} in ('Petrol', 'Diesel', 'Natural Gas', 'Electric')`),
  check('vehicles_license_plate', sql`length(${t.licensePlate}) between 1 and 20`),
  check('vehicles_odometer', sql`${t.lastOdometer} is null or ${t.lastOdometer} >= 0`),
  check('vehicles_insurance_dates', sql`${t.insuranceEndDate} is null or ${t.insuranceStartDate} is null or ${t.insuranceEndDate} >= ${t.insuranceStartDate}`),
  foreignKey({ name: 'vehicles_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
]);

/** A driver (ERPNext: Driver): Full Name, Status Active / Suspended / Left, Transporter (a supplier), license */
export const drivers = pgTable('drivers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  fullName: text('full_name').notNull(),
  driverStatus: text('driver_status').notNull().default('Active'),
  transporterId: uuid('transporter_id'),
  cellNumber: text('cell_number'),
  licenseNumber: text('license_number'),
  issuingDate: date('issuing_date'),
  expiryDate: date('expiry_date'),
  address: text('address'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('drivers_tenant_id').on(t.tenantId, t.id),
  index('drivers_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('drivers_transporter_id_fk_idx').on(t.tenantId, t.transporterId),
  check('drivers_status', sql`${t.driverStatus} in ('Active', 'Suspended', 'Left')`),
  check('drivers_full_name', sql`length(${t.fullName}) between 1 and 140`),
  check('drivers_license_dates', sql`${t.expiryDate} is null or ${t.issuingDate} is null or ${t.expiryDate} >= ${t.issuingDate}`),
  foreignKey({ name: 'drivers_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'drivers_transporter_fk', columns: [t.tenantId, t.transporterId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/**
 * Delivery Trips (ERPNext: Delivery Trip, owner 2026-12-02): a vehicle and its driver leaving at a time with stops in
 * order, each a customer's address and the dispatch delivered there. Draft → Scheduled (submitted: a driver set, no
 * draft dispatch on it) → In Transit (a stop visited) → Completed (every stop visited); Cancelled with a reason. Its
 * dispatches carry its vehicle, driver and the trip (cleared again when it is cancelled)
 */
export const deliveryTrips = pgTable('delivery_trips', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  vehicleId: uuid('vehicle_id').notNull(),
  driverId: uuid('driver_id'),
  driverName: text('driver_name'),
  departureTime: timestamp('departure_time', { withTimezone: true }).notNull(),
  // Total Estimated Distance, km (typed: ERPNext works it out with Google Maps)
  totalDistance: numeric('total_distance', { precision: 10, scale: 2 }),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('delivery_trips_tenant_id').on(t.tenantId, t.id),
  index('delivery_trips_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('delivery_trips_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('delivery_trips_vehicle_id_fk_idx').on(t.tenantId, t.vehicleId),
  index('delivery_trips_driver_id_fk_idx').on(t.tenantId, t.driverId),
  check('delivery_trips_distance', sql`${t.totalDistance} is null or ${t.totalDistance} >= 0`),
  foreignKey({ name: 'delivery_trips_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'delivery_trips_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'delivery_trips_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'delivery_trips_vehicle_fk', columns: [t.tenantId, t.vehicleId], foreignColumns: [vehicles.tenantId, vehicles.id] }),
  foreignKey({ name: 'delivery_trips_driver_fk', columns: [t.tenantId, t.driverId], foreignColumns: [drivers.tenantId, drivers.id] }),
]);

/** A trip's stop (ERPNext: Delivery Stop): a customer's address, the dispatch delivered there, Visited once there */
export const deliveryStops = pgTable('delivery_stops', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  tripId: uuid('trip_id').notNull(),
  // Numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  clientId: uuid('client_id'),
  address: text('address').notNull(),
  contact: text('contact'),
  dispatchId: uuid('dispatch_id'),
  visited: boolean('visited').notNull().default(false),
  visitedAt: timestamp('visited_at', { withTimezone: true }),
  estimatedArrival: timestamp('estimated_arrival', { withTimezone: true }),
  distance: numeric('distance', { precision: 10, scale: 2 }),
  details: text('details'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('delivery_stops_tenant_id').on(t.tenantId, t.id),
  index('delivery_stops_trip_id_fk_idx').on(t.tenantId, t.tripId),
  index('delivery_stops_client_id_fk_idx').on(t.tenantId, t.clientId),
  index('delivery_stops_dispatch_id_fk_idx').on(t.tenantId, t.dispatchId),
  uniqueIndex('delivery_stops_line_no').on(t.tripId, t.lineNo),
  check('delivery_stops_line_no_positive', sql`${t.lineNo} > 0`),
  check('delivery_stops_address', sql`length(${t.address}) between 1 and 1000`),
  check('delivery_stops_distance', sql`${t.distance} is null or ${t.distance} >= 0`),
  check('delivery_stops_details', sql`${t.details} is null or length(${t.details}) <= 2000`),
  check('delivery_stops_visited_at', sql`${t.visited} = (${t.visitedAt} is not null)`),
  foreignKey({ name: 'delivery_stops_trip_fk', columns: [t.tenantId, t.tripId], foreignColumns: [deliveryTrips.tenantId, deliveryTrips.id] }).onDelete('cascade'),
  foreignKey({ name: 'delivery_stops_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'delivery_stops_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }),
]);

/**
 * Shipments (ERPNext: Shipment, owner 2026-12-02): goods or documents sent by a courier or a parcel service, from a
 * company, customer or supplier to one, in parcels (each Weight more than 0, Count), with the Value of Goods, the pickup
 * date and times and the courier's details (AWB Number, Carrier, Tracking Status …). Draft → submitted → cancelled
 */
export const shipments = pgTable('shipments', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // Company / Customer / Supplier, and that party (one of the three, by the type)
  pickupFromType: text('pickup_from_type').notNull().default('Company'),
  pickupCompanyId: uuid('pickup_company_id'),
  pickupClientId: uuid('pickup_client_id'),
  pickupSupplierId: uuid('pickup_supplier_id'),
  pickupAddress: text('pickup_address').notNull(),
  pickupContact: text('pickup_contact'),
  deliveryToType: text('delivery_to_type').notNull().default('Customer'),
  deliveryCompanyId: uuid('delivery_company_id'),
  deliveryClientId: uuid('delivery_client_id'),
  deliverySupplierId: uuid('delivery_supplier_id'),
  deliveryAddress: text('delivery_address').notNull(),
  deliveryContact: text('delivery_contact'),
  pickupDate: date('pickup_date').notNull(),
  pickupFrom: time('pickup_from').notNull().default('09:00'),
  pickupTo: time('pickup_to').notNull().default('17:00'),
  // Goods / Documents; Pickup / Self delivery
  shipmentType: text('shipment_type').notNull().default('Goods'),
  pickupType: text('pickup_type').notNull().default('Pickup'),
  pallets: boolean('pallets').notNull().default(false),
  descriptionOfContent: text('description_of_content').notNull(),
  valueOfGoods: numeric('value_of_goods', { precision: 14, scale: 2 }).notNull().default('0'),
  // Kg: the parcels' weight × count
  totalWeight: numeric('total_weight', { precision: 14, scale: 3 }).notNull().default('0'),
  serviceProvider: text('service_provider'),
  carrier: text('carrier'),
  carrierService: text('carrier_service'),
  awbNumber: text('awb_number'),
  // ERPNext's Shipment ID (the courier's reference)
  shipmentRef: text('shipment_ref'),
  shipmentAmount: numeric('shipment_amount', { precision: 14, scale: 2 }),
  trackingUrl: text('tracking_url'),
  // In Progress / Delivered / Returned / Lost
  trackingStatus: text('tracking_status'),
  trackingStatusInfo: text('tracking_status_info'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('shipments_tenant_id').on(t.tenantId, t.id),
  index('shipments_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('shipments_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('shipments_pickup_company_id_fk_idx').on(t.tenantId, t.pickupCompanyId),
  index('shipments_pickup_client_id_fk_idx').on(t.tenantId, t.pickupClientId),
  index('shipments_pickup_supplier_id_fk_idx').on(t.tenantId, t.pickupSupplierId),
  index('shipments_delivery_company_id_fk_idx').on(t.tenantId, t.deliveryCompanyId),
  index('shipments_delivery_client_id_fk_idx').on(t.tenantId, t.deliveryClientId),
  index('shipments_delivery_supplier_id_fk_idx').on(t.tenantId, t.deliverySupplierId),
  check('shipments_pickup_party', sql`${t.pickupFromType} in ('Company', 'Customer', 'Supplier') and (${t.pickupCompanyId} is null or ${t.pickupFromType} = 'Company') and (${t.pickupClientId} is null or ${t.pickupFromType} = 'Customer') and (${t.pickupSupplierId} is null or ${t.pickupFromType} = 'Supplier')`),
  check('shipments_delivery_party', sql`${t.deliveryToType} in ('Company', 'Customer', 'Supplier') and (${t.deliveryCompanyId} is null or ${t.deliveryToType} = 'Company') and (${t.deliveryClientId} is null or ${t.deliveryToType} = 'Customer') and (${t.deliverySupplierId} is null or ${t.deliveryToType} = 'Supplier')`),
  check('shipments_pickup_times', sql`${t.pickupTo} >= ${t.pickupFrom}`),
  check('shipments_shipment_type', sql`${t.shipmentType} in ('Goods', 'Documents')`),
  check('shipments_pickup_type', sql`${t.pickupType} in ('Pickup', 'Self delivery')`),
  check('shipments_tracking_status', sql`${t.trackingStatus} is null or ${t.trackingStatus} in ('In Progress', 'Delivered', 'Returned', 'Lost')`),
  check('shipments_amounts', sql`${t.valueOfGoods} >= 0 and ${t.totalWeight} >= 0 and (${t.shipmentAmount} is null or ${t.shipmentAmount} >= 0)`),
  check('shipments_texts', sql`length(${t.pickupAddress}) <= 1000 and length(${t.deliveryAddress}) <= 1000 and length(${t.descriptionOfContent}) between 1 and 1000`),
  foreignKey({ name: 'shipments_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'shipments_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'shipments_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'shipments_pickup_company_fk', columns: [t.tenantId, t.pickupCompanyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'shipments_pickup_client_fk', columns: [t.tenantId, t.pickupClientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'shipments_pickup_supplier_fk', columns: [t.tenantId, t.pickupSupplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'shipments_delivery_company_fk', columns: [t.tenantId, t.deliveryCompanyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'shipments_delivery_client_fk', columns: [t.tenantId, t.deliveryClientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'shipments_delivery_supplier_fk', columns: [t.tenantId, t.deliverySupplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/** A shipment's parcels (ERPNext: Shipment Parcel): size in cm, Weight in kg (more than 0), Count */
export const shipmentParcels = pgTable('shipment_parcels', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  shipmentId: uuid('shipment_id').notNull(),
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  length: numeric('length', { precision: 10, scale: 2 }),
  width: numeric('width', { precision: 10, scale: 2 }),
  height: numeric('height', { precision: 10, scale: 2 }),
  weight: numeric('weight', { precision: 10, scale: 3 }).notNull(),
  count: integer('count').notNull(),
}, (t) => [
  unique('shipment_parcels_tenant_id').on(t.tenantId, t.id),
  index('shipment_parcels_shipment_id_fk_idx').on(t.tenantId, t.shipmentId),
  uniqueIndex('shipment_parcels_line_no').on(t.shipmentId, t.lineNo),
  check('shipment_parcels_line_no_positive', sql`${t.lineNo} > 0`),
  check('shipment_parcels_weight', sql`${t.weight} > 0`),
  check('shipment_parcels_count', sql`${t.count} >= 1`),
  check('shipment_parcels_size', sql`(${t.length} is null or ${t.length} >= 0) and (${t.width} is null or ${t.width} >= 0) and (${t.height} is null or ${t.height} >= 0)`),
  foreignKey({ name: 'shipment_parcels_shipment_fk', columns: [t.tenantId, t.shipmentId], foreignColumns: [shipments.tenantId, shipments.id] }).onDelete('cascade'),
]);

/** The dispatches a shipment carries (ERPNext: Shipment Delivery Note), each once */
export const shipmentDispatches = pgTable('shipment_dispatches', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  shipmentId: uuid('shipment_id').notNull(),
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  dispatchId: uuid('dispatch_id').notNull(),
}, (t) => [
  unique('shipment_dispatches_tenant_id').on(t.tenantId, t.id),
  index('shipment_dispatches_shipment_id_fk_idx').on(t.tenantId, t.shipmentId),
  index('shipment_dispatches_dispatch_id_fk_idx').on(t.tenantId, t.dispatchId),
  uniqueIndex('shipment_dispatches_line_no').on(t.shipmentId, t.lineNo),
  uniqueIndex('shipment_dispatches_once').on(t.shipmentId, t.dispatchId),
  check('shipment_dispatches_line_no_positive', sql`${t.lineNo} > 0`),
  foreignKey({ name: 'shipment_dispatches_shipment_fk', columns: [t.tenantId, t.shipmentId], foreignColumns: [shipments.tenantId, shipments.id] }).onDelete('cascade'),
  foreignKey({ name: 'shipment_dispatches_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }),
]);

/**
 * Certificates of Analysis (the old team's Certificate of Analysis screen, 2026-12-21): what a customer is told about
 * a product that went (or goes) to them. Made by a person from a dispatched product line (or from an SOB whose Job
 * Sheet is complete), never on its own. The header comes from the records (client and PO from the order, the product,
 * the batch); the invoice / challan number, the date and the quantity are printed as typed; coa_data keeps what it
 * prints (each specification row's value, finding and remark, the packing and the shippers). A document (COA-YYYY-####):
 * completed (saved) → cancelled with a reason. One live certificate per SOB, product and batch (0313)
 */
export const certificatesOfAnalysis = pgTable('certificates_of_analysis', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // The dispatch it certifies (none: made from the SOB before it went)
  dispatchId: uuid('dispatch_id'),
  orderId: uuid('order_id').notNull(),
  sobId: uuid('sob_id').notNull(),
  clientId: uuid('client_id').notNull(),
  productName: text('product_name').notNull(),
  // The batch or batches as printed ("B1, B2"); empty: none
  batchNo: text('batch_no').notNull().default(''),
  // Printed as its Invoice Number: the dispatch's invoice (else its challan), or typed
  challanNo: text('challan_no'),
  coaDate: date('coa_date'),
  // Printed as typed ("4000 PCS")
  quantity: text('quantity'),
  coaData: jsonb('coa_data').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('certificates_of_analysis_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('certificates_of_analysis_once').on(t.tenantId, t.sobId, sql`lower(${t.productName})`, sql`lower(${t.batchNo})`, sql`coalesce(${t.dispatchId}, '00000000-0000-0000-0000-000000000000'::uuid)`).where(sql`${t.cancelledAt} is null`),
  index('certificates_of_analysis_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('certificates_of_analysis_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('certificates_of_analysis_dispatch_id_fk_idx').on(t.tenantId, t.dispatchId),
  index('certificates_of_analysis_order_id_fk_idx').on(t.tenantId, t.orderId),
  index('certificates_of_analysis_sob_id_fk_idx').on(t.tenantId, t.sobId),
  index('certificates_of_analysis_client_id_fk_idx').on(t.tenantId, t.clientId),
  index('certificates_of_analysis_created').on(t.tenantId, t.createdAt),
  check('certificates_of_analysis_product_name', sql`length(${t.productName}) between 1 and 200`),
  check('certificates_of_analysis_batch_no', sql`length(${t.batchNo}) <= 500`),
  check('certificates_of_analysis_challan_no', sql`${t.challanNo} is null or length(${t.challanNo}) between 1 and 60`),
  check('certificates_of_analysis_quantity', sql`${t.quantity} is null or length(${t.quantity}) between 1 and 60`),
  check('certificates_of_analysis_coa_data', sql`jsonb_typeof(${t.coaData}) = 'object' and octet_length(${t.coaData}::text) <= 200000`),
  check('certificates_of_analysis_cancelled', sql`(${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  foreignKey({ name: 'certificates_of_analysis_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'certificates_of_analysis_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'certificates_of_analysis_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'certificates_of_analysis_dispatch_fk', columns: [t.tenantId, t.dispatchId], foreignColumns: [dispatches.tenantId, dispatches.id] }),
  foreignKey({ name: 'certificates_of_analysis_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'certificates_of_analysis_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'certificates_of_analysis_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
]);
