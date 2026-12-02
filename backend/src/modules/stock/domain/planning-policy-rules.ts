import { checkDates, versionChange } from '../../../common/versions';
import { DomainError } from '../../../core/domain-error';

/**
 * How an item is planned and bought (domain: no database; owner 2026-11-06, SAP: the material's MRP views per plant): a
 * row for one item or for a whole item type, at one plant or the whole company, valid between two dates. Each figure
 * comes from the most specific row valid on the day that has it, so a reorder point on one shade keeps its ink default's
 * pack. No row at all leaves every figure empty, and each reader then does what it did before policies.
 */
export const BUYING_TYPES = ['job_specific', 'common_stock', 'replenishment'] as const;
export type BuyingType = (typeof BUYING_TYPES)[number];
/** How much one buy is (SAP: lot size; D365: coverage): a set quantity, exactly the gap, or up to the Max */
export const LOT_SIZINGS = ['fixed_quantity', 'lot_for_lot', 'min_max'] as const;
export type LotSizing = (typeof LOT_SIZINGS)[number];
/** When an item is looked at: on every change, or every so many days */
export const REVIEW_METHODS = ['continuous', 'periodic'] as const;
export type ReviewMethod = (typeof REVIEW_METHODS)[number];

const WORDS = ['buyingType', 'lotSizing', 'reviewMethod', 'preferredSupplierId'] as const;
// bufferDays: ERPNext's Item Lead Time › Buffer Time (0247), added to the Purchase Time (leadTimeDays) by MRP
const FIGURES = ['reorderPoint', 'reorderQty', 'maxStock', 'safetyStock', 'leadTimeDays', 'bufferDays', 'moq', 'packMultiple', 'reviewDays', ...WORDS] as const;
type Figure = (typeof FIGURES)[number];
export type PolicyFigures = { buyingType: BuyingType | null; lotSizing: LotSizing | null; reviewMethod: ReviewMethod | null; preferredSupplierId: string | null } & Record<Exclude<Figure, (typeof WORDS)[number]>, number | null>;

export interface PolicyRow extends PolicyFigures {
  id: string;
  plantId: string | null;
  itemId: string | null;
  itemType: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  autoRequisition: boolean;
}
export interface PolicyAt { plantId: string | null; itemId: string; itemType: string; on: string }

/** Lower is more specific: the item at the plant, the item, its type at the plant, its type; null: not for this */
const rankOf = (r: PolicyRow, at: PolicyAt): number | null => {
  if (r.plantId && r.plantId !== at.plantId) return null;
  const local = r.plantId ? 0 : 1;
  if (r.itemId) return r.itemId === at.itemId ? local : null;
  return r.itemType === at.itemType ? 2 + local : null;
};
const inForce = (r: PolicyRow, on: string) => r.effectiveFrom <= on && (!r.effectiveTo || on <= r.effectiveTo);

/** What applies to an item on a day, and which row gave each figure */
export const policyFor = (rows: PolicyRow[], at: PolicyAt) => {
  const ranked = rows.map((r) => ({ r, rank: rankOf(r, at) })).filter((x) => x.rank !== null && inForce(x.r, at.on)).sort((a, b) => (a.rank as number) - (b.rank as number));
  const out = { ...Object.fromEntries(FIGURES.map((f) => [f, null])) } as PolicyFigures;
  const sources: Partial<Record<Figure, string>> = {};
  for (const f of FIGURES) {
    const from = ranked.find((x) => x.r[f] !== null);
    if (from) { (out as Record<Figure, unknown>)[f] = from.r[f]; sources[f] = from.r.id; }
  }
  return { ...out, autoRequisition: ranked[0]?.r.autoRequisition ?? false, sources };
};

/** Where a row stands on a day: the words of the policy list */
export const policyState = (r: { status: string; effectiveFrom: string; effectiveTo: string | null }, today: string) => {
  if (r.status !== 'active') return 'removed';
  if (r.effectiveFrom > today) return 'waiting';
  return r.effectiveTo && r.effectiveTo < today ? 'ended' : 'in_force';
};

const figure = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new DomainError(`${what} must be a number`, 422);
  if (v < 0) throw new DomainError(`${what} can't be below 0`, 422);
  return v;
};

export interface PolicyInput {
  plantId?: string | null; itemId?: string | null; itemType?: string | null; effectiveFrom?: unknown; effectiveTo?: unknown; buyingType?: unknown; reorderPoint?: unknown; reorderQty?: unknown;
  safetyStock?: unknown; leadTimeDays?: unknown; bufferDays?: unknown; moq?: unknown; packMultiple?: unknown; preferredSupplierId?: string | null; autoRequisition?: unknown;
  maxStock?: unknown; lotSizing?: unknown; reviewMethod?: unknown; reviewDays?: unknown;
}

const oneOf = <T extends string>(v: unknown, list: readonly T[], what: string): T | null => {
  if (v === undefined || v === null || v === '') return null;
  if (!list.includes(v as T)) throw new DomainError(`${what} is one of: ${list.join(', ')}`, 422);
  return v as T;
};

/** The Max sits above the Min, the reorder point, or no buy would fill anything */
export const assertMaxAbove = (reorderPoint: number | null, maxStock: number | null) => {
  if (maxStock !== null && reorderPoint !== null && maxStock <= reorderPoint) throw new DomainError(`The Max (${maxStock}) must be above the reorder point (${reorderPoint})`, 422);
};

/** A policy row's values, checked; `today` in the company's time zone */
export const checkPolicy = (input: PolicyInput, today: string) => {
  if (!input.itemId === !input.itemType) throw new DomainError('A policy is for one item or one item type', 422);
  const reorderPoint = figure(input.reorderPoint, 'The reorder point');
  const reorderQty = figure(input.reorderQty, 'The reorder quantity');
  if (input.itemType && (reorderPoint !== null || reorderQty !== null)) throw new DomainError('A reorder point and quantity are for one item: on a whole type they would watch every item of it', 422);
  const maxStock = figure(input.maxStock, 'The Max');
  if (input.itemType && maxStock !== null) throw new DomainError('A Max is for one item: on a whole type it would fill every item of it to one figure', 422);
  if (maxStock === 0) throw new DomainError('The Max must be more than 0', 422);
  assertMaxAbove(reorderPoint, maxStock);
  const lotSizing = oneOf(input.lotSizing, LOT_SIZINGS, 'The lot sizing');
  if (lotSizing !== 'min_max' && lotSizing !== null && maxStock !== null) throw new DomainError('A Max is used only by Min-Max lot sizing: choose that, or leave the Max empty', 422);
  if (input.itemId && lotSizing === 'min_max' && maxStock === null) throw new DomainError('Min-Max lot sizing needs the Max: how far each buy fills', 422);
  if (input.itemId && lotSizing === 'fixed_quantity' && !reorderQty) throw new DomainError('Fixed quantity lot sizing needs the reorder quantity: how much each buy is', 422);
  const reviewMethod = oneOf(input.reviewMethod, REVIEW_METHODS, 'The review method');
  const reviewDays = figure(input.reviewDays, 'The review period');
  if (reviewDays !== null && (!Number.isInteger(reviewDays) || reviewDays < 1 || reviewDays > 365)) throw new DomainError('The review period is a whole number of days from 1 to 365', 422);
  if (reviewMethod === 'periodic' && reviewDays === null) throw new DomainError('A periodic review needs its period: every how many days', 422);
  if (reviewMethod !== 'periodic' && reviewDays !== null) throw new DomainError('A review period is only for a periodic review', 422);
  const packMultiple = figure(input.packMultiple, 'The pack multiple');
  if (packMultiple === 0) throw new DomainError('The pack multiple must be more than 0', 422);
  const lead = figure(input.leadTimeDays, 'Lead time');
  if (lead !== null && (!Number.isInteger(lead) || lead > 365)) throw new DomainError('Lead time is a whole number of days from 0 to 365', 422);
  const buffer = figure(input.bufferDays, 'Buffer Time');
  if (buffer !== null && (!Number.isInteger(buffer) || buffer > 365)) throw new DomainError('Buffer Time is a whole number of days from 0 to 365', 422);
  const buyingType = input.buyingType === undefined || input.buyingType === null || input.buyingType === '' ? null : input.buyingType as BuyingType;
  if (buyingType && !BUYING_TYPES.includes(buyingType)) throw new DomainError(`The buying type is one of: ${BUYING_TYPES.join(', ')}`, 422);
  const { effectiveFrom, effectiveTo } = checkDates(input, today);
  return {
    plantId: input.plantId ?? null, itemId: input.itemId ?? null, itemType: input.itemType ?? null, buyingType, reorderPoint, reorderQty, safetyStock: figure(input.safetyStock, 'The safety stock'), leadTimeDays: lead, bufferDays: buffer,
    moq: figure(input.moq, 'The minimum order quantity'), packMultiple, maxStock, lotSizing, reviewMethod, reviewDays, preferredSupplierId: input.preferredSupplierId ?? null, autoRequisition: input.autoRequisition === true, effectiveFrom, effectiveTo,
  };
};

export { versionChange };
