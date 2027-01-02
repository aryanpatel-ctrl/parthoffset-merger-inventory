import { roundTo } from '../../../common/numbers';
import { splitByUps } from './sheet-flow-rules';

/**
 * How many finished pieces a running job will give (owner 2027-01-01: "you will be 400 pcs short" while there is still
 * time), pure so it is tested alone. Each operation: what it gave on already, what of it waits for QC (taken as good),
 * and what it can still make of the input left, at the plan's own yield. The first operation's input is the plan's
 * sheets and the extra approved; a later one's, what the ones before it will give
 */
export interface ForecastOp {
  seq: number; label: string; after: number[]; orderId: string | null;
  inQty: number; outQty: number; inUnit: string; outUnit: string;
  /** Its run finished; the input its entries used (its setup's too) */
  done: boolean; used: number;
  /** The plan's input with the extra approved, less what was lost (a first operation) */
  supply: number;
  /** Given on already, and waiting for QC, held or in rework: to one sales order (null: together) */
  given: (orderId: string | null) => number;
  waiting: (orderId: string | null) => number;
}
export interface ForecastOrder { orderId: string; ups: number; quantity: number; sobNumber?: string | null; productName?: string | null }
export interface Forecast {
  orders: { orderId: string; sobNumber: string | null; productName: string | null; quantity: number; expected: number; short: number }[];
  short: number;
  /** The printing sheets more that would make up the order short by most */
  sheets: number;
  /** Where most was lost against the plan so far */
  at: { seq: number; label: string; lost: number; unit: string } | null;
}

export const forecastOf = (ops: ForecastOp[], orders: ForecastOrder[]): Forecast | null => {
  if (!orders.length || !ops.some((o) => o.used > 0 || o.done)) return null;
  const bySeq = new Map(ops.map((o) => [o.seq, o]));
  const ups = orders.map((o) => ({ ups: o.ups }));
  const totalUps = orders.reduce((t, o) => t + o.ups, 0);
  const share = (q: number, orderId: string) => (totalUps > 0 ? (q * (orders.find((o) => o.orderId === orderId)?.ups ?? 0)) / totalUps : 0);
  const input = (o: ForecastOp): number => (o.after.length ? Math.min(...o.after.map((b) => gives(bySeq.get(b) as ForecastOp, o.orderId))) : o.supply);
  // What an operation will have given in the end, to one sales order or together
  const gives = (o: ForecastOp, to: string | null): number => {
    const sofar = o.given(to) + o.waiting(to);
    if (o.done || !(o.inQty > 0)) return sofar;
    const more = (Math.max(0, input(o) - o.used) * o.outQty) / o.inQty;
    return sofar + (to && !o.orderId && orders.length > 1 ? share(more, to) : more);
  };
  const ends = ops.filter((o) => !ops.some((x) => x.after.includes(o.seq)));
  const several = ends.some((o) => o.orderId);
  const together = several ? 0 : Math.floor(roundTo(Math.min(...ends.map((o) => gives(o, null))), 3));
  const shares = several ? [] : splitByUps(ups, orders.map(() => 0), Math.max(0, together));
  const out = orders.map((o, i) => {
    const mine = ends.filter((e) => !e.orderId || e.orderId === o.orderId);
    const expected = several ? Math.max(0, Math.floor(roundTo(Math.min(...mine.map((e) => gives(e, o.orderId))), 3))) : shares[i];
    return { orderId: o.orderId, sobNumber: o.sobNumber ?? null, productName: o.productName ?? null, quantity: o.quantity, expected, short: Math.max(0, o.quantity - expected) };
  });
  // The operation that lost most beyond its plan, in the share of its output
  const losses = ops.filter((o) => o.used > 0 && o.inQty > 0 && o.outQty > 0).map((o) => {
    const planned = (o.used * o.outQty) / o.inQty;
    const lost = Math.max(0, Math.round(planned - o.given(null) - o.waiting(null)));
    return { seq: o.seq, label: o.label, unit: o.outUnit, lost, part: planned > 0 ? lost / planned : 0 };
  }).sort((a, b) => b.part - a.part);
  return {
    orders: out, short: out.reduce((t, o) => t + o.short, 0),
    sheets: Math.max(0, ...out.map((o, i) => (o.short > 0 && orders[i].ups > 0 ? Math.ceil(o.short / orders[i].ups) : 0))),
    at: losses[0] && losses[0].lost > 0 ? { seq: losses[0].seq, label: losses[0].label, lost: losses[0].lost, unit: losses[0].unit } : null,
  };
};
