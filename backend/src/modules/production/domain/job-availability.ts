/**
 * Material availability (final flow stage 11; no database): what a job still needs of each material against what is really
 * free. Free Stock = Eligible Stock − Firm Reservations: stock in QC, blocked, expired, scrap or kept for a job is never in
 * eligible. What is held for this job counts for it; what is held for another never does. Incoming supply is shown beside the
 * shortage and never reduces it: a PO is not stock.
 */
export interface StockPicture {
  /** Usable stock by place, the same stock the reservations count */
  eligible: { locationName: string; kind: string; quantity: number }[];
  /** Stock that is not free, by why */
  notEligible: { qc: number; blocked: number; expired: number; jobSpecific: number; otherPlaces: number };
}
export interface AvailabilityInput {
  required: number; stillNeeded: number; eligible: number; heldForThisJob: number; heldForOthers: number;
  incoming: { number: string; quantity: number; expectedOn: string | null }[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export interface Lot { plantId: string; locationName: string; kind: string; stockType: string; special: string; batchOk: boolean; quantity: number }

/**
 * What a material's stock is, for a job at this plant. The tests are the reservations' own, kept apart so each can be named:
 * kept for a job, in QC, blocked, in a place that isn't for use (WIP, scrap, a job worker's), a batch held or expired. What is
 * left at another plant is usable there and only a transfer brings it, so it is not this plant's
 */
export const pictureOf = (lots: Lot[], plantId: string, usableKinds: readonly string[]): StockPicture & { otherPlants: number } => {
  const notEligible = { qc: 0, blocked: 0, expired: 0, jobSpecific: 0, otherPlaces: 0 };
  const places = new Map<string, { locationName: string; kind: string; quantity: number }>();
  let otherPlants = 0;
  for (const l of lots) {
    if (l.special) notEligible.jobSpecific += l.quantity;
    else if (l.stockType === 'quality') notEligible.qc += l.quantity;
    else if (l.stockType === 'blocked') notEligible.blocked += l.quantity;
    else if (!usableKinds.includes(l.kind)) notEligible.otherPlaces += l.quantity;
    else if (!l.batchOk) notEligible.expired += l.quantity;
    else if (l.plantId !== plantId) otherPlants += l.quantity;
    else {
      const p = places.get(l.locationName) ?? { locationName: l.locationName, kind: l.kind, quantity: 0 };
      p.quantity = round3(p.quantity + l.quantity);
      places.set(l.locationName, p);
    }
  }
  return { eligible: [...places.values()], notEligible, otherPlants: round3(otherPlants) };
};

export const availabilityOf = (i: AvailabilityInput) => {
  const free = round3(Math.max(0, i.eligible - i.heldForThisJob - i.heldForOthers));
  const shortage = round3(Math.max(0, i.stillNeeded - i.heldForThisJob - free));
  const incoming = round3(i.incoming.reduce((t, x) => t + x.quantity, 0));
  return { free, shortage, incoming, state: shortage === 0 ? 'covered' : incoming >= shortage ? 'waiting_supply' : 'short' };
};
