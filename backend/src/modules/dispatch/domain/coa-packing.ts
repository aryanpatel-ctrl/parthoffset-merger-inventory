/** What a shipping label says of its packing */
export interface LabelPacking { packing: string | null; nos: number | null; bundle: number | null; quantity: number | null }

/** "50 Nos x 10 Bundle" written into a label's packing: the shippers below say it in full */
const NOS_BUNDLE = /\d+\s*Nos\s*x\s*\d+\s*Bundle/gi;
const cleaned = (v: string | null) => { const s = (v ?? '').replace(NOS_BUNDLE, '').trim(); return s === '-' ? '' : s; };

/**
 * The certificate's Packing (domain: no database), as the old team's since 2026-12-21: the labels of one packing and one
 * shipper size together, their packing and under it how many full shippers of how many pieces, and the partial one:
 *   "Corrugated Box
 *    4 full Shipper(s) (500 pcs each) + 1 partial Shipper (120 pcs)"
 * A label's pieces a shipper: Nos x Bundle. Empty: no label says a packing
 */
export const packingTextOf = (labels: LabelPacking[]): string => {
  const groups = new Map<string, { packing: string; per: number; pieces: number }>();
  for (const l of labels) {
    const packing = cleaned(l.packing);
    const per = l.nos && l.bundle && l.nos > 0 && l.bundle > 0 ? l.nos * l.bundle : 0;
    if (!packing && !per) continue;
    const key = `${packing.toLowerCase()}|${per}`;
    const group = groups.get(key) ?? { packing, per, pieces: 0 };
    group.pieces += Number(l.quantity) || 0;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ packing, per, pieces }) => {
    if (!per || pieces <= 0) return packing;
    const full = Math.floor(pieces / per);
    const rest = pieces % per;
    const shippers = [full ? `${full} full Shipper(s) (${per} pcs each)` : '', rest ? `1 partial Shipper (${rest} pcs)` : ''].filter(Boolean).join(' + ');
    return [packing, shippers].filter(Boolean).join('\n');
  }).filter(Boolean).join('\n');
};
