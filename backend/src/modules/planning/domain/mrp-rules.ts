/**
 * MRP (final flow stage 12; no database): what to do about a material, in the owner's order. It decides nothing about
 * suppliers and buys nothing: a proposal is advice, a requisition asks permission, a PO commits. Demand is what jobs still
 * need; stock is usable stock; what is coming is open POs, RFQs and requisitions, and none of it is stock.
 *   1. Stock is enough but in the wrong place: move it (from the plant's other place, or another plant).
 *   2. Short overall, and what is coming covers it: buy nothing more. If a PO lands after the job needs it: expedite it.
 *      A requisition waiting for approval is not supply: it is said apart, and nothing is asked again for it.
 *   3. Still short: buy, the shortage brought up to the policy's MOQ and pack, by the date the lead time allows.
 */
export type ProposalAction = 'covered' | 'transfer' | 'wait_supply' | 'wait_approval' | 'expedite' | 'buy';
export const ACTION_WORDS: Record<ProposalAction, string> = { covered: 'Covered', transfer: 'Transfer', wait_supply: 'Covered by supply coming', wait_approval: 'Requisition waiting for approval', expedite: 'Expedite', buy: 'Buy' };

export interface Supply { number: string; quantity: number; expectedOn: string | null }
export interface MrpInput {
  /** All usable stock of the company, and what jobs still need of it */
  onHand: number;
  wanted: number;
  /** Of that, at the plant the need is at, and usable stock at its other plants */
  plantWanted: number;
  plantOnHand: number;
  otherPlants: number;
  /** Where the policy issues it from, if it says, and what is there and elsewhere at the plant */
  issuePlace: { name: string; quantity: number; otherPlaces: { name: string; quantity: number }[] } | null;
  /** Approved requisitions, RFQs and POs: supply that will come */
  coming: Supply[];
  /** Requisitions not approved yet: not supply (MRP-04), but asked, so nothing is asked twice */
  awaiting: Supply[];
  safetyStock: number;
  moq: number | null;
  packMultiple: number | null;
  decimals: number;
  requiredBy: string | null;
  leadTimeDays: number;
  today: string;
}
export interface Proposal { action: ProposalAction; quantity: number; shortage: number; fromPlace: string | null; requiredBy: string | null; orderBy: string | null; why: string; supply: Supply[] }

const EPS = 1e-9;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

/** The quantity to buy: the shortage, at least the MOQ, in whole packs, up to the unit's decimals */
export const lotOf = (short: number, f: { moq: number | null; packMultiple: number | null; decimals: number }) => {
  const atLeast = Math.max(short, f.moq ?? 0);
  const packed = f.packMultiple ? Math.ceil(atLeast / f.packMultiple - EPS) * f.packMultiple : atLeast;
  const step = 10 ** f.decimals;
  return Math.ceil(packed * step - EPS) / step;
};

export const planMaterial = (m: MrpInput): Proposal[] => {
  const out: Proposal[] = [];
  const dates = { requiredBy: m.requiredBy };
  const required = round3(m.wanted + m.safetyStock);
  const short = round3(Math.max(0, required - m.onHand));

  // The plant lacks it while another has it, or its issue place lacks it while the plant has it: a move, not a purchase
  const plantShort = round3(Math.max(0, m.plantWanted - m.plantOnHand));
  const fromPlants = round3(Math.min(plantShort, m.otherPlants));
  if (fromPlants > 0) out.push({ action: 'transfer', quantity: fromPlants, shortage: fromPlants, fromPlace: 'Another plant', ...dates, orderBy: null, why: `${fromPlants} is usable at another plant`, supply: [] });
  if (m.issuePlace && plantShort === 0) {
    const gap = round3(Math.max(0, m.plantWanted - m.issuePlace.quantity));
    const from = [...m.issuePlace.otherPlaces].sort((a, b) => b.quantity - a.quantity)[0];
    if (gap > 0 && from?.quantity > 0) {
      const quantity = round3(Math.min(gap, from.quantity));
      out.push({ action: 'transfer', quantity, shortage: gap, fromPlace: from.name, ...dates, orderBy: null, why: `${m.issuePlace.name} has ${m.issuePlace.quantity} of ${m.plantWanted} needed: move it from ${from.name}`, supply: [] });
    }
  }
  if (short <= 0) return out.length ? out : [{ action: 'covered', quantity: 0, shortage: 0, fromPlace: null, ...dates, orderBy: null, why: 'Usable stock covers what jobs need', supply: [] }];

  const comingTotal = round3(m.coming.reduce((t, c) => t + c.quantity, 0));
  const rest = round3(Math.max(0, short - comingTotal));
  if (comingTotal > 0) {
    const covered = round3(Math.min(short, comingTotal));
    const late = m.requiredBy ? m.coming.filter((c) => c.expectedOn && c.expectedOn > (m.requiredBy as string)) : [];
    out.push(late.length
      ? { action: 'expedite', quantity: covered, shortage: short, fromPlace: null, ...dates, orderBy: null, why: `${late.map((l) => `${l.number} lands on ${l.expectedOn}`).join(', ')}, after the job needs it on ${m.requiredBy}`, supply: m.coming }
      : { action: 'wait_supply', quantity: covered, shortage: short, fromPlace: null, ...dates, orderBy: null, why: `${m.coming.map((c) => c.number).join(', ')} already ${m.coming.length > 1 ? 'bring' : 'brings'} it: buy nothing more`, supply: m.coming });
  }
  const awaitingTotal = round3(m.awaiting.reduce((t, c) => t + c.quantity, 0));
  if (rest > 0 && awaitingTotal > 0) {
    out.push({ action: 'wait_approval', quantity: round3(Math.min(rest, awaitingTotal)), shortage: rest, fromPlace: null, ...dates, orderBy: null, why: `${m.awaiting.map((c) => c.number).join(', ')} asks it and is waiting for approval: it is not supply until approved`, supply: m.awaiting });
  }
  const toBuy = round3(Math.max(0, rest - awaitingTotal));
  if (toBuy > 0) {
    const rest_ = toBuy;
    const quantity = lotOf(rest_, m);
    const orderBy = m.requiredBy ? addDays(m.requiredBy, -m.leadTimeDays) : null;
    const packed = quantity > rest_ ? `, brought up to ${quantity} by the MOQ and pack` : '';
    const lateNow = orderBy && orderBy < m.today ? `. The lead time of ${m.leadTimeDays} days has already passed` : '';
    out.push({ action: 'buy', quantity, shortage: rest_, fromPlace: null, ...dates, orderBy, why: `Short by ${rest_}${packed}${lateNow}`, supply: [] });
  }
  return out;
};
