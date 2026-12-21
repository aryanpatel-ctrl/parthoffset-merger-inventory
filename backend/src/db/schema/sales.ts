import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { documents } from './documents';
import { categories, clients, orderModes, paperTypes, processOptions, products } from './order-masters';
import { addresses } from './parties';
import { plants } from './org';

/**
 * The customer's purchase order (doc type CPO): a commercial request, not a manufacturing instruction. One per client and
 * PO number, however the number was spaced or cased, with its original file and product lines. Accepted, each line
 * becomes an Order; an Order taken directly with a PO number makes or joins one, so a PO is never entered twice.
 */
export const customerPos = pgTable('customer_pos', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  clientId: uuid('client_id').notNull(),
  orderModeId: uuid('order_mode_id').notNull(),
  poNo: text('po_no').notNull(),
  poDate: date('po_date'),
  requestedDelivery: date('requested_delivery'),
  notes: text('notes'),
  cancelReason: text('cancel_reason'),
  // ERPNext Sales Order per_delivered (report 2026-12-01 item 19): its live Orders' pieces delivered (net of customer
  // returns, each Order counted up to what it ordered) as a % of what they order; kept by the progress queue
  perDelivered: numeric('per_delivered', { precision: 9, scale: 3 }).notNull().default('0'),
  // On hold (ERPNext: Sales Order Hold; report item 17): its open Orders are held with it; nothing is made or dispatched
  heldAt: timestamp('held_at', { withTimezone: true }),
  heldBy: uuid('held_by'),
  holdReason: text('hold_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('customer_pos_tenant_id').on(t.tenantId, t.id),
  check('customer_pos_per_delivered', sql`${t.perDelivered} between 0 and 100`),
  check('customer_pos_hold', sql`(${t.heldAt} is null) = (${t.holdReason} is null) and (${t.heldAt} is null) = (${t.heldBy} is null)`),
  index('customer_pos_held_by_fk_idx').on(t.tenantId, t.heldBy),
  foreignKey({ name: 'customer_pos_held_by_fk', columns: [t.tenantId, t.heldBy], foreignColumns: [users.tenantId, users.id] }),
  uniqueIndex('customer_pos_client_po').on(t.tenantId, t.clientId, sql`lower(btrim(${t.poNo}))`),
  foreignKey({ name: 'customer_pos_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'customer_pos_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'customer_pos_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'customer_pos_mode_fk', columns: [t.tenantId, t.orderModeId], foreignColumns: [orderModes.tenantId, orderModes.id] }),
]);

/** A product the PO asks: its Order once made. One product may come twice, for two designs */
export const customerPoLines = pgTable('customer_po_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  poId: uuid('po_id').notNull(),
  lineNo: integer('line_no').notNull(),
  productId: uuid('product_id').notNull(),
  quantity: integer('quantity').notNull(),
  rate: numeric('rate', { precision: 18, scale: 4 }),
  deliveryDate: date('delivery_date'),
  // A client's PO names the product, not the board: entered here, it is the Order's, needed before the PO is accepted
  paperTypeId: uuid('paper_type_id'),
  /** The client's artwork number, as on their PO (owner 2026-11-26): its Order's, so the SOB doesn't type it again */
  artworkNumber: text('artwork_number'),
  orderId: uuid('order_id'),
}, (t) => [
  foreignKey({ name: 'customer_po_lines_paper_type_fk', columns: [t.tenantId, t.paperTypeId], foreignColumns: [paperTypes.tenantId, paperTypes.id] }),
  uniqueIndex('customer_po_lines_no').on(t.poId, t.lineNo),
  uniqueIndex('customer_po_lines_order').on(t.tenantId, t.orderId),
  check('customer_po_lines_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'customer_po_lines_po_fk', columns: [t.tenantId, t.poId], foreignColumns: [customerPos.tenantId, customerPos.id] }).onDelete('cascade'),
  foreignKey({ name: 'customer_po_lines_product_fk', columns: [t.tenantId, t.productId], foreignColumns: [products.tenantId, products.id] }),
  foreignKey({ name: 'customer_po_lines_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
]);

/**
 * Orders received (the client's purchase order, taken in): who ordered what, how many (in batches for pharma
 * cartons), at which rate, delivered where. It owns the order's commercial figures; its SOB owns the process. One
 * product per order (several products: several orders, saved together). Number, status and flow are in the
 * document registry.
 */
export const ordersReceived = pgTable('orders_received', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  // Where it is made (the Job Card and its MR are at this plant)
  plantId: uuid('plant_id').notNull(),
  orderDate: date('order_date').notNull(),
  orderModeId: uuid('order_mode_id').notNull(),
  poNo: text('po_no'),
  poDate: date('po_date'),
  // The customer's PO it belongs to (none: taken with no PO number)
  customerPoId: uuid('customer_po_id'),
  clientId: uuid('client_id').notNull(),
  productId: uuid('product_id').notNull(),
  // As agreed on this order (the product's at the time, or a change recorded on the product from here)
  categoryId: uuid('category_id').notNull(),
  paperTypeId: uuid('paper_type_id'),
  gsm: integer('gsm').notNull(),
  // Up to 4 decimals, as the product's (owner decision 2026-11-03)
  rate: numeric('rate', { precision: 18, scale: 4 }),
  // Pieces (cartons, labels); with batches, their sum
  quantity: integer('quantity').notNull(),
  batchRequired: boolean('batch_required').notNull().default(false),
  // auto / manual (how the client's batches were made on the form)
  batchMode: text('batch_mode').notNull().default('auto'),
  // Delivered to a client's office or factory (its address copied: the order keeps where it was to go)
  deliveryClientId: uuid('delivery_client_id'),
  deliveryAddressId: uuid('delivery_address_id'),
  deliveryAddress: text('delivery_address'),
  consigneeName: text('consignee_name'),
  consigneeAddress: text('consignee_address'),
  consigneeGstin: text('consignee_gstin'),
  // new / repeat (a repeat order reuses the design number)
  artworkKind: text('artwork_kind').notNull().default('new'),
  artworkNumber: text('artwork_number'),
  // Days from the order date to its delivery, 1 to 365: the one due date, set from the Customer PO's delivery date
  etcDays: integer('etc_days').notNull().default(15),
  extraNotes: text('extra_notes'),
  // The order's own Comment (TEAM's, up to 1000 characters; 0309): shown when it is opened again
  comment: text('comment'),
  cancelReason: text('cancel_reason'),
  // ERPNext Sales Order Item delivered_qty / per_delivered (report 2026-12-01 item 19): pieces dispatched, net of
  // customer returns (cancelled ones not counted), and that as a % of the quantity (at most 100); kept by the progress
  // queue in the same transaction
  deliveredQty: integer('delivered_qty').notNull().default(0),
  perDelivered: numeric('per_delivered', { precision: 9, scale: 3 }).notNull().default('0'),
  // On hold (ERPNext: Sales Order Hold; report item 17): no Job Sheet, MR or dispatch for it until it is resumed.
  // heldWithCpo: held by its Customer PO's hold (that PO's Resume resumes it), not on its own
  heldAt: timestamp('held_at', { withTimezone: true }),
  heldBy: uuid('held_by'),
  holdReason: text('hold_reason'),
  heldWithCpo: boolean('held_with_cpo').notNull().default(false),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('orders_received_tenant_id').on(t.tenantId, t.id),
  index('orders_received_client').on(t.tenantId, t.clientId),
  index('orders_received_artwork').on(t.tenantId, t.artworkNumber),
  // An artwork number is one product's (OrdersService.assertArtworkNumberFree compares lower case)
  index('orders_received_artwork_lower').on(t.tenantId, sql`lower(${t.artworkNumber})`),
  // A Customer PO's orders (its accept and cancel, the order-flow credit)
  index('orders_received_customer_po_id').on(t.tenantId, t.customerPoId),
  // One customer PO: its product Orders together, however its number was spaced or cased
  index('orders_received_customer_po').on(t.tenantId, t.clientId, sql`lower(btrim(${t.poNo}))`),
  // The dashboard's orders per day
  index('orders_received_date').on(t.tenantId, t.orderDate),
  check('orders_received_quantity', sql`${t.quantity} > 0`),
  check('orders_received_etc', sql`${t.etcDays} between 1 and 365`),
  check('orders_received_delivered', sql`${t.deliveredQty} >= 0 and ${t.perDelivered} between 0 and 100`),
  check('orders_received_hold', sql`(${t.heldAt} is null) = (${t.holdReason} is null) and (${t.heldAt} is null) = (${t.heldBy} is null) and (${t.heldAt} is not null or not ${t.heldWithCpo})`),
  index('orders_received_held_by_fk_idx').on(t.tenantId, t.heldBy),
  foreignKey({ name: 'orders_received_held_by_fk', columns: [t.tenantId, t.heldBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'orders_received_customer_po_fk', columns: [t.tenantId, t.customerPoId], foreignColumns: [customerPos.tenantId, customerPos.id] }),
  foreignKey({ name: 'orders_received_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'orders_received_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'orders_received_mode_fk', columns: [t.tenantId, t.orderModeId], foreignColumns: [orderModes.tenantId, orderModes.id] }),
  foreignKey({ name: 'orders_received_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'orders_received_product_fk', columns: [t.tenantId, t.productId], foreignColumns: [products.tenantId, products.id] }),
  foreignKey({ name: 'orders_received_category_fk', columns: [t.tenantId, t.categoryId], foreignColumns: [categories.tenantId, categories.id] }),
  foreignKey({ name: 'orders_received_paper_type_fk', columns: [t.tenantId, t.paperTypeId], foreignColumns: [paperTypes.tenantId, paperTypes.id] }),
  foreignKey({ name: 'orders_received_delivery_client_fk', columns: [t.tenantId, t.deliveryClientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'orders_received_delivery_address_fk', columns: [t.tenantId, t.deliveryAddressId], foreignColumns: [addresses.tenantId, addresses.id] }),
]);

/** An order's batches (the client's pharma batches: name, quantity, manufacturing and expiry month); ids stay on edits */
export const orderBatches = pgTable('order_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  orderId: uuid('order_id').notNull(),
  lineNo: integer('line_no').notNull(),
  name: text('name').notNull(),
  quantity: integer('quantity').notNull(),
  mfgDate: date('mfg_date'),
  expDate: date('exp_date'),
  duration: text('duration'),
}, (t) => [
  unique('order_batches_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('order_batches_name').on(t.orderId, sql`lower(${t.name})`),
  check('order_batches_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'order_batches_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }).onDelete('cascade'),
]);

/** One side's printing: CMYK and Pantone (the inks), coatings and laminations (process options), foils, spot UV, pages */
export interface PrintSide {
  colors: { c: boolean; m: boolean; y: boolean; k: boolean; pantone: boolean };
  pantoneInkIds: string[];
  coatingIds: string[];
  laminationIds: string[];
  foils: boolean;
  foilsDetails: string[];
  spotUv: boolean;
  pages: string | null;
}

/**
 * Sales order bookings (SOB): how an order received is made (size, box style, each side's printing, finishing). One
 * per order, made when the order is completed; the order's commercial figures stay on the order.
 */
export const salesOrderBookings = pgTable('sales_order_bookings', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  orderId: uuid('order_id').notNull(),
  sizeInMm: text('size_in_mm'),
  // Its box style (RTI, Auto Lock Bottom …) and a label's type (Normal, Sticker …): Master › Process Options, by id, so a
  // rename there shows on every SOB (audit 2026-11-23: were kept as the option's name)
  boxStyleId: uuid('box_style_id'),
  labelTypeId: uuid('label_type_id'),
  // The board's grain against the carton: along its length or its width
  boardDirection: text('board_direction'),
  // V01 at its first approval, then one more with each approved change: the current one of sob_revisions
  revision: integer('revision').notNull().default(0),
  approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  // front / back / both
  processSide: text('process_side'),
  referenceId: text('reference_id'),
  front: jsonb('front').$type<PrintSide>().notNull(),
  back: jsonb('back').$type<PrintSide>().notNull(),
  dieCut: boolean('die_cut').notNull().default(false),
  emboss: boolean('emboss').notNull().default(false),
  /** The emboss types it chose (the Emboss master: Brand Name, Brail, Picture …); emboss is whether there is any */
  embossTypeIds: uuid('emboss_type_ids').array().notNull().default(sql`'{}'::uuid[]`),
  dieCutEmboss: boolean('die_cut_emboss').notNull().default(false),
  cutting: boolean('cutting').notNull().default(false),
  folding: boolean('folding').notNull().default(false),
  bindingId: uuid('binding_id'),
  // Every binding asked (the old team's calendar binding is several: Spiral, Wire-O …); bindingId is the first of them
  bindingIds: uuid('binding_ids').array().notNull().default(sql`'{}'::uuid[]`),
  pestingId: uuid('pesting_id'),
  backToBackPesting: boolean('back_to_back_pesting').notNull().default(false),
  windowPesting: boolean('window_pesting').notNull().default(false),
  // The factory's own process types it asks (Setup › Process Types: their codes; owner 2026-11-17)
  otherOperations: text('other_operations').array().notNull().default(sql`'{}'::text[]`),
  comment: text('comment'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('sales_order_bookings_tenant_id').on(t.tenantId, t.id),
  // One open SOB per order (checked with the order locked; a cancelled one stays, and a new one may follow)
  index('sales_order_bookings_order').on(t.tenantId, t.orderId),
  foreignKey({ name: 'sales_order_bookings_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'sales_order_bookings_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'sales_order_bookings_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'sales_order_bookings_binding_fk', columns: [t.tenantId, t.bindingId], foreignColumns: [processOptions.tenantId, processOptions.id] }),
  foreignKey({ name: 'sales_order_bookings_pesting_fk', columns: [t.tenantId, t.pestingId], foreignColumns: [processOptions.tenantId, processOptions.id] }),
  foreignKey({ name: 'sales_order_bookings_box_style_fk', columns: [t.tenantId, t.boxStyleId], foreignColumns: [processOptions.tenantId, processOptions.id] }),
  foreignKey({ name: 'sales_order_bookings_label_type_fk', columns: [t.tenantId, t.labelTypeId], foreignColumns: [processOptions.tenantId, processOptions.id] }),
]);

/** Each approved revision of an SOB's process, frozen: the history stays when the SOB moves on */
export const sobRevisions = pgTable('sob_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  sobId: uuid('sob_id').notNull(),
  revision: integer('revision').notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
  reason: text('reason'),
  approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('sob_revisions_one').on(t.tenantId, t.sobId, t.revision),
  foreignKey({ name: 'sob_revisions_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
]);
