import { sql } from 'drizzle-orm';
import type { Ctx } from '../db/db.service';
import { CompatError } from './compat-http';

/**
 * The current app's optimistic concurrency (#63, core/utils/docVersion.js): a form sends back the `__v` it loaded and
 * a save made after someone else's is refused with 409 ERR_3004, on which the screens show their one "Reload" dialog.
 * On the platform `__v` is the moment the document's own row was last written (its updated_at, in milliseconds); a
 * form that sends none (older clients, scripts) is not checked, as in the current app
 */
export const versionOf = (updatedAt: Date | string | null | undefined): number => (updatedAt ? new Date(updatedAt).getTime() : 0);

const expectedVersionOf = (body: unknown): number | null => {
  const v = (body as { __v?: unknown } | null)?.__v;
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

export const VERSION_CONFLICT = 'ERR_3004';

/**
 * Refuse a save made on an older copy: the row locked (for update, so two saves can't both pass) and its updated_at
 * compared with the `__v` the form loaded; in the current app's words
 */
export type VersionedTable = 'material_requisitions' | 'purchase_orders' | 'grns' | 'gate_entries' | 'stock_transfers' | 'material_issues' | 'job_cards'
  // The order flow's documents too (owner 2026-11-09, the ERP check: a second save silently overwrote the first)
  | 'customer_pos' | 'orders_received' | 'sales_order_bookings' | 'artworks' | 'job_sheets'
  // A document's registry row: the Production Job's and a Production Receipt's actions (ERPNext comparison 2026-12-01;
  // their status and every change through their pages move its updated_at)
  | 'documents';

export const assertFresh = async (ctx: Ctx, table: VersionedTable, id: string, body: unknown, label: string) => {
  const expected = expectedVersionOf(body);
  if (expected === null) return;
  const res = await ctx.tx.execute<{ updated_at: Date | string | null }>(sql`select updated_at from ${sql.identifier(table)} where id = ${id} for update`);
  if (versionOf(res.rows[0]?.updated_at) !== expected) {
    throw new CompatError(409, `${label || 'This document'} was changed by someone else after you opened it. Reload to see their changes.`, { errorCode: VERSION_CONFLICT });
  }
};
