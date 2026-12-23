/**
 * Job Material Demand (final flow stage 10; no database): what a job officially asks, one line a material, made from its
 * frozen calculation. Shared lines belong to the print run and are never repeated per product; product lines to that
 * product's row. Required comes from the calculation and is never typed. What was reserved, issued and returned is read
 * live from the MRs and stock, per item, and laid over the item's lines in order, so nothing here can drift from them.
 */
export const JMD = 'JMD';
/** The link Job Card → its demand: in the job's flow, passive (the job's buying never holds the card back) */
export const JMD_LINK = 'material_demand';
/** The setting: a Job Card's MR waits for its review before stock is held for it (owner 2026-11-11) */
export const JOB_DEMAND_REVIEW = 'production.demand_review';
/**
 * The setting: a Job Card's MR is made by its Create MR button (owner 2026-11-11). Its demand is worked out with the Job
 * Card and asks nothing until then; made, the MR waits on Review. Off: the MR is made with the Job Card
 */
export const JOB_DEMAND_BUTTON = 'production.demand_on_button';
/** A demand not asking yet: its Job Card's MR not made (in_planning: sent to the Material Planning of 2026-11-11, gone) */
export const NOT_ASKED = ['draft', 'in_planning'];
export type DemandState = 'complete' | 'incomplete';

export interface DemandLine { itemId: string; requiredStock: number }
export interface ItemFigures { reserved: number; issued: number; returned: number }
export interface DemandFigures extends ItemFigures { remaining: number }

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * An item's figures laid over its lines in order, each taking what it needs. Issued is all that went out, returned what came
 * back; what stays out is issued − returned, and remaining is what the line still needs out. More than the job asks stays on
 * the last line, so it is seen and never lost
 */
export const spreadOver = <T extends DemandLine>(lines: T[], figures: Map<string, ItemFigures>): (T & DemandFigures)[] => {
  const left = new Map([...figures].map(([k, v]) => [k, { ...v }]));
  return lines.map((l, i) => {
    const pool = left.get(l.itemId) ?? { reserved: 0, issued: 0, returned: 0 };
    const last = !lines.slice(i + 1).some((x) => x.itemId === l.itemId);
    const take = (have: number, room: number) => (last ? have : Math.min(have, Math.max(0, room)));
    const issued = round3(take(pool.issued, l.requiredStock));
    const returned = round3(take(pool.returned, issued));
    const out = round3(issued - returned);
    const reserved = round3(take(pool.reserved, l.requiredStock - out));
    pool.issued = round3(pool.issued - issued);
    pool.returned = round3(pool.returned - returned);
    pool.reserved = round3(pool.reserved - reserved);
    left.set(l.itemId, pool);
    return { ...l, reserved, issued, returned, remaining: round3(Math.max(0, l.requiredStock - out)) };
  });
};

/** An MR asks each material once: the lines of one item and unit added up, shared and product alike, each saying what it is for */
export const mrLinesOf = (lines: { itemId: string; quantity: number; uom: string; how: string; orderNumber: string | null; itemStatusActive?: boolean }[]) => {
  const out = new Map<string, { itemId: string; quantity: number; uom: string; for: string[] }>();
  for (const l of lines) {
    const key = `${l.itemId}/${l.uom}`;
    const seen = out.get(key) ?? { itemId: l.itemId, quantity: 0, uom: l.uom, for: [] };
    seen.quantity = round3(seen.quantity + l.quantity);
    seen.for.push(l.orderNumber ? `${l.orderNumber}: ${l.how}` : l.how);
    out.set(key, seen);
  }
  return [...out.values()];
};
