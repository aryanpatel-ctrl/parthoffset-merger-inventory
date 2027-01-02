import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';

/**
 * Documents whose stored progress must be worked out again (report 2026-12-01 item 19; ERPNext: set_status /
 * update_prevdoc_status after a child document is submitted). Database triggers queue an MR, an Order or a Customer PO
 * whenever a row its progress is read from changes (mr_lines, po_lines, supply_moves, dispatch_lines,
 * customer_return_lines, orders_received, a document's status); core/progress ProgressQueue works them out again at
 * the end of the same transaction and takes them off. A row left (written outside the app) is taken by the next
 * transaction that drains, or by the daily check.
 */
export const progressQueue = pgTable('progress_queue', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // mr: a material_requisitions row; order: an orders_received row; cpo: a customer_pos row; vendor_stock: a tooling vendor whose count of ours
  // moved; reusable_waste: a work order whose reusable waste changed (both posted in the stock ledger, 0375)
  kind: text('kind').notNull(),
  refId: uuid('ref_id').notNull(),
  queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('progress_queue_kind', sql`${t.kind} in ('mr', 'order', 'cpo', 'vendor_stock', 'reusable_waste')`),
  index('progress_queue_tenant').on(t.tenantId, t.kind),
]);
