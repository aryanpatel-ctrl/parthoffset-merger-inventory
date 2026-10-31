import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';

/**
 * The current app's stock row id for a platform lot. The current app keeps one stock row per item + bin + batch (its
 * InventoryStock _id); the platform keeps one balance per lot (storage location × item × batch × stock type), whose
 * key is those four columns and has no id of its own. The screens keep a 24-hex id per stock row (StockLotRedirect,
 * the adjustment form's "stock" pick, the quarantine page), so a lot's id is the first 24 hex characters of the md5 of
 * its key: the same lot always has the same id, and it is found again by the same expression in the database
 * (LOT_ID_SQL, over stock_balances / stock_movements of the tenant: a lookup, never stored).
 */
export interface LotKey { storageLocationId: string; itemId: string; batch: string; stockType: string }

export const lotIdOf = (l: LotKey): string =>
  createHash('md5').update(`${l.storageLocationId}|${l.itemId}|${l.batch ?? ''}|${l.stockType}`).digest('hex').slice(0, 24);

/** The same id worked out in SQL over a table with the lot's four columns (stock_balances, stock_movements …) */
export const lotIdSql = (alias?: string) => {
  const a = alias ? `${alias}.` : '';
  return sql.raw(`left(md5(${a}storage_location_id::text || '|' || ${a}item_id::text || '|' || ${a}batch || '|' || ${a}stock_type), 24)`);
};

export const LOT_ID = /^[0-9a-f]{24}$/;
