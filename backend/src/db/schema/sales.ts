import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { categories, clientAddresses, clients, orderModes, paperTypes, products } from './order-masters';
import { plants } from './org';

/**
 * Production options an order's process is chosen from (the current app's Coating, Lamination, Binding and Pesting
 * masters; SAP: customizing values). A coating may need its own coating plate (the current app: "Drip Off").
 */
export const processOptions = pgTable('process_options', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // coating / lamination / binding / pesting
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  needsPlate: boolean('needs_plate').notNull().default(false),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_options_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('process_options_tenant_kind_name').on(t.tenantId, t.kind, sql`lower(${t.name})`),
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
  clientId: uuid('client_id').notNull(),
  productId: uuid('product_id').notNull(),
  // As agreed on this order (the product's at the time, or a change recorded on the product from here)
  categoryId: uuid('category_id').notNull(),
  paperTypeId: uuid('paper_type_id'),
  gsm: integer('gsm').notNull(),
  rate: numeric('rate', { precision: 18, scale: 2 }),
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
  // Estimated days to complete (1–99), as the current app's ETC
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
  // The dashboard's orders per day
  index('orders_received_date').on(t.tenantId, t.orderDate),
  check('orders_received_quantity', sql`${t.quantity} > 0`),
  check('orders_received_etc', sql`${t.etcDays} between 1 and 99`),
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
  // front / back / both
  processSide: text('process_side'),
  referenceId: text('reference_id'),
  front: jsonb('front').$type<PrintSide>().notNull(),
  back: jsonb('back').$type<PrintSide>().notNull(),
  dieCut: boolean('die_cut').notNull().default(false),
  emboss: boolean('emboss').notNull().default(false),
  dieCutEmboss: boolean('die_cut_emboss').notNull().default(false),
  cutting: boolean('cutting').notNull().default(false),
  folding: boolean('folding').notNull().default(false),
  bindingId: uuid('binding_id'),
  pestingId: uuid('pesting_id'),
  backToBackPesting: boolean('back_to_back_pesting').notNull().default(false),
  windowPesting: boolean('window_pesting').notNull().default(false),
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
