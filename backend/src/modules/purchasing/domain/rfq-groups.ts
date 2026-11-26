import { roundTo } from '../../../common/numbers';
import type { LinkQuoteLine } from './quote-rules';

/**
 * One RFQ asks one line per MR line (its quotes, award and PO line stay pegged to that MR line), so an RFQ made of
 * several MRs asks the same item more than once. The supplier sees it once (owner 2026-11-26: "the same item twice"):
 * lines of one item, specification and asked unit are one group, its quantity their sum; the group is known by its
 * first line's id. What the supplier answers on it goes to each of its lines (spreadAnswers)
 */
export interface Groupable { id: string; itemId: string; specification: string; askedUom: string; askedQuantity: number; quantity: number }
export interface RfqGroup<T extends Groupable> { first: T; lines: T[]; askedQuantity: number; quantity: number }

export const rfqGroups = <T extends Groupable>(lines: readonly T[]): RfqGroup<T>[] => {
  const groups = new Map<string, RfqGroup<T>>();
  for (const l of lines) {
    const key = `${l.itemId}|${(l.specification ?? '').trim().toLowerCase()}|${l.askedUom}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { first: l, lines: [l], askedQuantity: l.askedQuantity, quantity: l.quantity });
    else {
      g.lines.push(l);
      g.askedQuantity = roundTo(g.askedQuantity + l.askedQuantity, 3);
      g.quantity = roundTo(g.quantity + l.quantity, 3);
    }
  }
  return [...groups.values()];
};

/**
 * A supplier's answer on a group, given to each of its lines: the same rate, GST, discount and days (or not available);
 * the quantity offered shared in proportion to what each asks, to 3 decimals, the last line taking what rounding
 * leaves. An answer for a line that leads no group passes as it is
 */
export const spreadAnswers = <T extends Groupable>(given: readonly LinkQuoteLine[], groups: readonly RfqGroup<T>[]): LinkQuoteLine[] => given.flatMap((answer) => {
  const g = groups.find((x) => x.first.id === answer?.rfqLineId);
  if (!g || g.lines.length === 1) return [answer];
  if (answer.available === false || typeof answer.quantity !== 'number') return g.lines.map((l) => ({ ...answer, rfqLineId: l.id }));
  const offered = answer.quantity;
  let left = offered;
  return g.lines.map((l, i) => {
    const share = i === g.lines.length - 1 ? roundTo(left, 3) : roundTo((offered * l.askedQuantity) / (g.askedQuantity || 1), 3);
    left = roundTo(left - share, 3);
    return { ...answer, rfqLineId: l.id, quantity: share };
  });
});
