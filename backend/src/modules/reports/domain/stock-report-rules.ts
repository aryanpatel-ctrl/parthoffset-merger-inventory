import { roundTo } from '../../inventory/domain/movement-types';

/**
 * Stock report rules (domain: no database), as the current app's Stock Aging (the agreed inbound standard's "Stock
 * Aging Engine") has them, on the stock ledger. The stock reports service works them out in the database (one query,
 * window functions and GROUP BY, no ledger row loaded into the app); these are the rules it follows:
 *  - age per lot (item × storage location × batch × stock type) from its receipt: a batch's first receipt (goods
 *    receipt or opening stock, not reversed; a batch made from another one follows that one), or the lot's oldest
 *    stock since it was last empty, whichever is older; so a transfer, a QC release, a return from production or a
 *    top-up never makes old stock young. Moved stock keeps the age it had where it came from (owner decisions
 *    2026-10-30 and 2026-10-31): out of a lot without a batch that lot's age, out of a batch the batch's (into another
 *    batch or none too); the stock ledger keeps it on the movement (aged_from: that lot's age at the posting). Every
 *    reversal of an out movement (transfer, issue, scrap, count difference …) puts the stock back with the age it left
 *    with; stock in that was reversed (a receipt, a transfer in …) gives the lot no age. Days are calendar days in the
 *    company's time zone
 *  - buckets 0–30, 31–60, 61–90, 91–180, over 180 days (bucketOf); the value is the lot's ledger value
 *  - held: stock not usable (quality or blocked stock, a quarantine / scrap … location, a batch a retest blocked):
 *    listed and flagged, kept out of the bucket totals, the lot count and the total value (summary.held has them)
 *  - expired from the day after the expiry date; retest suggested when older than the company's
 *    reports.stock_aging_retest_days (0: never) and without an expiry date
 *  - the ledger check: a lot's balance against the sum of its movements (quantity and value), and movements without
 *    a balance row
 */
export const AGING_BUCKETS = ['0_30', '31_60', '61_90', '91_180', 'over_180'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** The bucket of an age in days (the query's CASE is the same) */
export const bucketOf = (days: number): AgingBucket => (days <= 30 ? '0_30' : days <= 60 ? '31_60' : days <= 90 ? '61_90' : days <= 180 ? '91_180' : 'over_180');

export const isBucket = (value: unknown): value is AgingBucket => AGING_BUCKETS.includes(value as AgingBucket);

/** One lot of the ledger check: what its balance says and what its movements add up to, and the difference */
export const ledgerDifferenceOf = (r: { balanceQty: number | null; ledgerQty: number; balanceValue: number | null; ledgerValue: number }) => ({
  quantityDifference: roundTo((r.balanceQty ?? 0) - r.ledgerQty, 3),
  valueDifference: roundTo((r.balanceValue ?? 0) - r.ledgerValue, 4),
  missingBalance: r.balanceQty === null,
});
