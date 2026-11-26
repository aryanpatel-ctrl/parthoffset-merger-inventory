import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { categories, clientAddresses, clients, orderModes, paperTypes, processOptions, products } from './order-masters';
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
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('customer_pos_tenant_id').on(t.tenantId, t.id),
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
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('orders_received_tenant_id').on(t.tenantId, t.id),
  index('orders_received_client').on(t.tenantId, t.clientId),
  index('orders_received_artwork').on(t.tenantId, t.artworkNumber),
  // One customer PO: its product Orders together, however its number was spaced or cased
  index('orders_received_customer_po').on(t.tenantId, t.clientId, sql`lower(btrim(${t.poNo}))`),
  // The dashboard's orders per day
  index('orders_received_date').on(t.tenantId, t.orderDate),
  check('orders_received_quantity', sql`${t.quantity} > 0`),
  check('orders_received_etc', sql`${t.etcDays} between 1 and 365`),
  foreignKey({ name: 'orders_received_customer_po_fk', columns: [t.tenantId, t.customerPoId], foreignColumns: [customerPos.tenantId, customerPos.id] }),
  foreignKey({ name: 'orders_received_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'orders_received_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'orders_received_mode_fk', columns: [t.tenantId, t.orderModeId], foreignColumns: [orderModes.tenantId, orderModes.id] }),
  foreignKey({ name: 'orders_received_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'orders_received_product_fk', columns: [t.tenantId, t.productId], foreignColumns: [products.tenantId, products.id] }),
  foreignKey({ name: 'orders_received_category_fk', columns: [t.tenantId, t.categoryId], foreignColumns: [categories.tenantId, categories.id] }),
  foreignKey({ name: 'orders_received_paper_type_fk', columns: [t.tenantId, t.paperTypeId], foreignColumns: [paperTypes.tenantId, paperTypes.id] }),
  foreignKey({ name: 'orders_received_delivery_client_fk', columns: [t.tenantId, t.deliveryClientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'orders_received_delivery_address_fk', columns: [t.tenantId, t.deliveryAddressId], foreignColumns: [clientAddresses.tenantId, clientAddresses.id] }),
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
  // RTI / Auto Lock Bottom / Crash Lock Bottom / Universal / Mailer Box / Other
  boxStyle: text('box_style'),
  // A label's type (Normal / Sticker …): Master › Process Options › Label type (owner 2026-11-22: was a list in the form, and not kept)
  labelType: text('label_type'),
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
