import { roundTo } from '../../../common/numbers';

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
/**
 * The buckets' upper limits in days (setting reports.stock_aging_limits; owner 2026-11-22: were typed; ERPNext's Stock
 * Ageing ranges): [30, 60, 90, 180] gives 0–30, 31–60, 61–90, 91–180 and over 180
 */
export const AGING_LIMITS = 'reports.stock_aging_limits';
export const DEFAULT_AGING_LIMITS = [30, 60, 90, 180];
export type AgingBucket = string;
export interface AgingBucketDef { key: AgingBucket; label: string; maxDays: number | null }

/** The limits as they are used: whole days above 0, rising, each once; none given: the starting ones */
export const agingLimitsOf = (limits: readonly number[] | null | undefined): number[] => {
  const list = [...new Set((Array.isArray(limits) ? limits : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  return list.length ? list : DEFAULT_AGING_LIMITS;
};

/** The buckets of those limits, youngest first: '0_30' "0–30 days" … 'over_180' "Over 180 days" */
export const agingBucketsOf = (limits: readonly number[] | null | undefined = DEFAULT_AGING_LIMITS): AgingBucketDef[] => {
  const list = agingLimitsOf(limits);
  return [
    ...list.map((max, i) => {
      const min = i === 0 ? 0 : list[i - 1] + 1;
      return { key: `${min}_${max}`, label: `${min}–${max} days`, maxDays: max };
    }),
    { key: `over_${list[list.length - 1]}`, label: `Over ${list[list.length - 1]} days`, maxDays: null },
  ];
};

/** A bucket's words from its key, whatever the limits: '31_60' "31–60 days", 'over_180' "Over 180 days" */
export const agingBucketLabel = (key: unknown): string => {
  const k = String(key ?? '');
  const over = /^over_(\d+)$/.exec(k);
  if (over) return `Over ${over[1]} days`;
  const range = /^(\d+)_(\d+)$/.exec(k);
  return range ? `${range[1]}–${range[2]} days` : k;
};

/** The bucket of an age in days (the query's CASE is the same) */
export const bucketOf = (days: number, limits: readonly number[] = DEFAULT_AGING_LIMITS): AgingBucket => {
  const buckets = agingBucketsOf(limits);
  return (buckets.find((b) => b.maxDays !== null && days <= b.maxDays) ?? buckets[buckets.length - 1]).key;
};

export const isBucket = (value: unknown, limits: readonly number[] = DEFAULT_AGING_LIMITS): value is AgingBucket => agingBucketsOf(limits).some((b) => b.key === value);

/** One lot of the ledger check: what its balance says and what its movements add up to, and the difference */
export const ledgerDifferenceOf = (r: { balanceQty: number | null; ledgerQty: number; balanceValue: number | null; ledgerValue: number }) => ({
  quantityDifference: roundTo((r.balanceQty ?? 0) - r.ledgerQty, 3),
  valueDifference: roundTo((r.balanceValue ?? 0) - r.ledgerValue, 4),
  missingBalance: r.balanceQty === null,
});
