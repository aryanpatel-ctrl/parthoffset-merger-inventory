/**
 * MRP (final flow stage 12; no database): what to do about a material, in the owner's order. It decides nothing about
 * suppliers and buys nothing: a proposal is advice, a requisition asks permission, a PO commits. Demand is what jobs still
 * need; stock is usable stock; what is coming is open POs, RFQs and requisitions, and none of it is stock.
 *   1. Stock is enough but in the wrong place: move it (from the plant's other place, or another plant).
 *   2. Short overall, and what is coming covers it: buy nothing more. If a PO lands after the job needs it: expedite it.
 *      A requisition waiting for approval is not supply: it is said apart, and nothing is asked again for it.
 *   3. Still short: buy, the shortage brought up to the policy's MOQ and pack, by the date the lead time allows.
 * Time-phased (ERPNext's Material Requirements Planning report, 2026-12-01): one row per need date, netted in date order
 * (stock first, then what comes in time, then what comes late, then what waits for approval, then a buy). Done right where
 * ERPNext is not: the safety stock is kept back once per material, not added on every row; several POs on one row are
 * summed, not overwritten; what a lot size (MOQ, pack) buys beyond a date's shortage covers the next dates; the release date
 * is the need date less the purchase time and the buffer time, and it is said when it has already passed.
 */
export type ProposalAction = 'covered' | 'transfer' | 'wait_supply' | 'wait_approval' | 'expedite' | 'buy';
export const ACTION_WORDS: Record<ProposalAction, string> = { covered: 'Covered', transfer: 'Transfer', wait_supply: 'Covered by supply coming', wait_approval: 'Requisition waiting for approval', expedite: 'Expedite', buy: 'Buy' };

export interface Supply { number: string; quantity: number; expectedOn: string | null }
/** One need date of a material: what approved job lines need by it, and what job MRs still in their Review ask (ERPNext's Ad-hoc Qty) */
export interface Need { date: string | null; quantity: number; adhoc: number }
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
  /** The earliest need date (a transfer's date; the one need when `needs` is not given) */
  requiredBy: string | null;
  /** Purchase Time and Buffer Time (ERPNext's Item Lead Time): the release date is the need date less both */
  leadTimeDays: number;
  bufferDays?: number;
  today: string;
  /** The needs by date; none: one need of `wanted` on `requiredBy` */
  needs?: Need[];
}
/** The figures of a row, in ERPNext's columns (stock unit) */
export interface RowFigures {
  demandQty: number;
  adhocQty: number;
  plannedQty: number;
  /** Stock taken for this date (ERPNext "On Hand") */
  inHandQty: number;
  /** POs, RFQs and approved requisitions taken for this date (ERPNext "Planned Purchase Order"), every one summed */
  poOrderedQty: number;
  /** Kept back once per material: on its first row only */
  safetyStock: number;
  /** The net shortage a Buy is for, before the MOQ and pack (0 on the other rows) */
  requiredQty: number;
  minOrderQty: number;
  leadTimeDays: number;
}
export interface Proposal { action: ProposalAction; quantity: number; shortage: number; fromPlace: string | null; requiredBy: string | null; orderBy: string | null; why: string; supply: Supply[]; figures: RowFigures }

const EPS = 1e-9;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

/** The quantity to buy: the shortage, at least the MOQ, in whole packs, up to the unit's decimals */
export const lotOf = (short: number, f: { moq: number | null; packMultiple: number | null; decimals: number }) => {
  const atLeast = Math.max(short, f.moq ?? 0);
  const packed = f.packMultiple ? Math.ceil(atLeast / f.packMultiple - EPS) * f.packMultiple : atLeast;
  const step = 10 ** f.decimals;
  return Math.ceil(packed * step - EPS) / step;
};

/** A need date first, no date last */
const byDate = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);

/** The needs, one per date, in date order */
const needsOf = (m: MrpInput): Need[] => {
  const given = m.needs ?? [{ date: m.requiredBy, quantity: m.wanted, adhoc: 0 }];
  const merged = new Map<string, Need>();
  for (const n of given) {
    const key = n.date ?? '';
    const had = merged.get(key);
    if (had) { had.quantity = round3(had.quantity + n.quantity); had.adhoc = round3(had.adhoc + n.adhoc); } else merged.set(key, { date: n.date, quantity: round3(n.quantity), adhoc: round3(n.adhoc) });
  }
  return [...merged.values()].filter((n) => n.quantity + n.adhoc > EPS).sort((a, b) => byDate(a.date, b.date));
};

export const planMaterial = (m: MrpInput): Proposal[] => {
  const out: Proposal[] = [];
  const lead = m.leadTimeDays + (m.bufferDays ?? 0);
  const blank: RowFigures = { demandQty: 0, adhocQty: 0, plannedQty: 0, inHandQty: 0, poOrderedQty: 0, safetyStock: 0, requiredQty: 0, minOrderQty: m.moq ?? 0, leadTimeDays: lead };
  const needs = needsOf(m);
  const total = round3(needs.reduce((t, n) => t + n.quantity + n.adhoc, 0));
  const first = needs[0]?.date ?? m.requiredBy;

  // The plant lacks it while another has it, or its issue place lacks it while the plant has it: a move, not a purchase
  const plantShort = round3(Math.max(0, m.plantWanted - m.plantOnHand));
  const fromPlants = round3(Math.min(plantShort, m.otherPlants));
  const transferFigures = { ...blank, demandQty: total, plannedQty: total };
  if (fromPlants > 0) out.push({ action: 'transfer', quantity: fromPlants, shortage: fromPlants, fromPlace: 'Another plant', requiredBy: first, orderBy: null, why: `${fromPlants} is usable at another plant`, supply: [], figures: transferFigures });
  if (m.issuePlace && plantShort === 0) {
    const gap = round3(Math.max(0, m.plantWanted - m.issuePlace.quantity));
    const from = [...m.issuePlace.otherPlaces].sort((a, b) => b.quantity - a.quantity)[0];
    if (gap > 0 && from?.quantity > 0) {
      const quantity = round3(Math.min(gap, from.quantity));
      out.push({ action: 'transfer', quantity, shortage: gap, fromPlace: from.name, requiredBy: first, orderBy: null, why: `${m.issuePlace.name} has ${m.issuePlace.quantity} of ${m.plantWanted} needed: move it from ${from.name}`, supply: [], figures: transferFigures });
    }
  }
  const moved = out.length > 0;

  // Safety stock kept back once (ERPNext adds it on every row): what stock lacks of it is short on the first date
  let stock = round3(m.onHand - m.safetyStock);
  const safetyGap = stock < 0 ? -stock : 0;
  stock = Math.max(0, stock);
  const coming = m.coming.map((c) => ({ ...c, left: c.quantity }));
  const awaiting = m.awaiting.map((c) => ({ ...c, left: c.quantity }));
  // What a lot size bought beyond a date's shortage: it covers the next dates
  let surplus = 0;
  let surplusFrom: string | null = null;

  needs.forEach((need, i) => {
    const planned = round3(need.quantity + need.adhoc);
    const inHand = round3(Math.min(stock, planned));
    stock = round3(stock - inHand);
    let short = round3(planned - inHand + (i === 0 ? safetyGap : 0));
    const figures: RowFigures = { ...blank, demandQty: need.quantity, adhocQty: need.adhoc, plannedQty: planned, inHandQty: inHand, safetyStock: i === 0 ? m.safetyStock : 0 };
    const row = (p: Omit<Proposal, 'requiredBy' | 'figures' | 'fromPlace'> & { figures?: Partial<RowFigures> }) => out.push({ ...p, fromPlace: null, requiredBy: need.date, figures: { ...figures, ...p.figures } });
    const said = out.length;

    // What comes: first what lands in time (dated, then undated), then what lands late (an expedite, never a second buy)
    const onTime = (c: Supply) => !need.date || !c.expectedOn || c.expectedOn <= need.date;
    const order = [...coming].sort((a, b) => Number(!onTime(a)) - Number(!onTime(b)) || Number(!a.expectedOn) - Number(!b.expectedOn) || byDate(a.expectedOn, b.expectedOn));
    const took: Supply[] = [];
    const before = short;
    for (const c of order) {
      if (short <= EPS) break;
      const q = round3(Math.min(c.left, short));
      if (q <= 0) continue;
      c.left = round3(c.left - q);
      short = round3(short - q);
      took.push({ number: c.number, quantity: q, expectedOn: c.expectedOn });
    }
    const ordered = round3(took.reduce((t, c) => t + c.quantity, 0));
    figures.poOrderedQty = ordered;
    if (ordered > 0) {
      const late = took.filter((c) => !onTime(c));
      row(late.length
        ? { action: 'expedite', quantity: ordered, shortage: before, orderBy: null, why: `${late.map((l) => `${l.number} lands on ${l.expectedOn}`).join(', ')}, after the job needs it on ${need.date}`, supply: took }
        : { action: 'wait_supply', quantity: ordered, shortage: before, orderBy: null, why: `${took.map((c) => c.number).join(', ')} already ${took.length > 1 ? 'bring' : 'brings'} it: buy nothing more`, supply: took });
    }
    // An earlier date's lot already brings it
    const fromLot = round3(Math.min(surplus, short));
    if (fromLot > 0) {
      surplus = round3(surplus - fromLot);
      short = round3(short - fromLot);
      row({ action: 'covered', quantity: fromLot, shortage: fromLot, orderBy: null, why: `What is bought for ${surplusFrom ?? 'an earlier date'} beyond its need (MOQ and pack) covers ${fromLot}`, supply: [] });
    }
    const asked = awaiting.filter((c) => c.left > 0);
    const askedTotal = round3(asked.reduce((t, c) => t + c.left, 0));
    if (short > 0 && askedTotal > 0) {
      const q = round3(Math.min(short, askedTotal));
      let rest = q;
      const used: Supply[] = [];
      for (const c of asked) {
        if (rest <= EPS) break;
        const take = round3(Math.min(c.left, rest));
        c.left = round3(c.left - take);
        rest = round3(rest - take);
        used.push({ number: c.number, quantity: take, expectedOn: null });
      }
      row({ action: 'wait_approval', quantity: q, shortage: short, orderBy: null, why: `${used.map((c) => c.number).join(', ')} asks it and is waiting for approval: it is not supply until approved`, supply: used });
      short = round3(short - q);
    }
    if (short > 0) {
      const quantity = lotOf(short, m);
      surplus = round3(surplus + quantity - short);
      surplusFrom = need.date;
      const orderBy = need.date ? addDays(need.date, -lead) : null;
      const packed = quantity > short ? `, brought up to ${quantity} by the MOQ and pack` : '';
      const lateNow = orderBy && orderBy < m.today ? `. The lead time of ${lead} days has already passed` : '';
      row({ action: 'buy', quantity, shortage: short, orderBy, why: `Short by ${short}${packed}${lateNow}`, supply: [], figures: { requiredQty: short } });
    }
    if (out.length === said && !moved) row({ action: 'covered', quantity: 0, shortage: 0, orderBy: null, why: 'Usable stock covers what jobs need', supply: [] });
  });
  if (!needs.length && !moved) {
    // Nothing a job needs: only the safety stock can be short
    if (safetyGap > 0) {
      const quantity = lotOf(safetyGap, m);
      out.push({ action: 'buy', quantity, shortage: safetyGap, fromPlace: null, requiredBy: m.requiredBy, orderBy: m.requiredBy ? addDays(m.requiredBy, -lead) : null, why: `Below its safety stock by ${safetyGap}`, supply: [], figures: { ...blank, safetyStock: m.safetyStock, requiredQty: safetyGap } });
    } else out.push({ action: 'covered', quantity: 0, shortage: 0, fromPlace: null, requiredBy: m.requiredBy, orderBy: null, why: 'Usable stock covers what jobs need', supply: [], figures: { ...blank, safetyStock: m.safetyStock } });
  }
  return out;
};

/** ERPNext's bucket view: Daily, Weekly (from the Monday of the From Date's week) or Monthly (from the 1st) */
export type BucketSize = 'daily' | 'weekly' | 'monthly';
export const BUCKET_SIZES: BucketSize[] = ['daily', 'weekly', 'monthly'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ddMmm = (d: string) => `${d.slice(8, 10)} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

export interface Bucket { start: string; end: string; label: string }

/** The buckets from the From Date to the To Date (both included) */
export const bucketsBetween = (from: string, to: string, size: BucketSize): Bucket[] => {
  if (!from || !to || from > to) return [];
  let start = from;
  if (size === 'weekly') start = addDays(from, -((new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7));
  if (size === 'monthly') start = `${from.slice(0, 8)}01`;
  const out: Bucket[] = [];
  while (start <= to && out.length < 400) {
    let next: string;
    if (size === 'daily') next = addDays(start, 1);
    else if (size === 'weekly') next = addDays(start, 7);
    else {
      const y = Number(start.slice(0, 4));
      const mo = Number(start.slice(5, 7));
      next = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
    }
    const end = addDays(next, -1);
    const label = size === 'daily' ? ddMmm(start) : size === 'weekly' ? `${ddMmm(start)} - ${ddMmm(end)}` : `${MONTHS[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`;
    out.push({ start, end, label });
    start = next;
  }
  return out;
};

export interface BucketRow { itemId: string; itemCode: string; itemName: string; uom: string; date: string | null; requiredQty: number }

/**
 * The Required Qty of each material summed into the bucket that holds its date (the Delivery Date or the Release Date):
 * one row per material with something required in the window, never an empty spacer row (ERPNext adds one)
 */
export const bucketView = (rows: BucketRow[], from: string, to: string, size: BucketSize) => {
  const buckets = bucketsBetween(from, to, size);
  const items = new Map<string, { itemId: string; itemCode: string; itemName: string; uom: string; values: number[] }>();
  for (const r of rows) {
    if (!r.date || !(r.requiredQty > 0)) continue;
    const at = buckets.findIndex((b) => r.date as string >= b.start && r.date as string <= b.end);
    if (at < 0 || r.date < from || r.date > to) continue;
    const it = items.get(r.itemId) ?? { itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, uom: r.uom, values: buckets.map(() => 0) };
    it.values[at] = round3(it.values[at] + r.requiredQty);
    items.set(r.itemId, it);
  }
  return { buckets, items: [...items.values()].sort((a, b) => a.itemName.localeCompare(b.itemName)) };
};
