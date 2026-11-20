/**
 * Which lots a job's hold sits in and which an issue for it takes (domain: no database; owner 2026-11-17, as ERPNext pins
 * a reservation's batches). Holds stay quantities (ReservationService): nothing is pinned or stored; the lots are read
 * from where the goods bought for each line came in (its PO lines' GRN batches, and the PRQ lines planning pegged to it).
 */
const q3 = (n: number) => Math.round(n * 1000) / 1000;

/** Lots in the order they came (receipt date, then GRN number), each batch once (its first receipt) */
export const inReceiptOrder = <L extends { batch: string; receivedOn: string; grnNumber: string; quantity: number }>(lots: L[]): L[] => {
  const sorted = [...lots].sort((a, b) => a.receivedOn.localeCompare(b.receivedOn) || a.grnNumber.localeCompare(b.grnNumber));
  const seen = new Map<string, L>();
  for (const l of sorted) {
    const had = seen.get(l.batch);
    if (had) had.quantity += l.quantity;
    else seen.set(l.batch, { ...l });
  }
  return [...seen.values()];
};

/** What an issue for one MR line knows of the lots' batches: its own (received for it, in receipt order), other lines' own */
export interface LotClaims {
  mine: string[];
  /** batch → the MR whose line has it as its own goods */
  others: Map<string, string>;
}

/**
 * The lots an issue for an MR line takes, in order (owner 2026-11-17): its own lots first, in the order they were
 * received; then the lots in the order given (the usual rule) that no other line bought; another line's own lots last
 * (a posting still takes them only within what is free: ReservationService.assertOutflow). Lots of one batch keep the
 * order given (the issue location first)
 */
export const claimOrderOf = <L extends { batch: string }>(lots: L[], claims: LotClaims): L[] => {
  const rank = new Map(claims.mine.map((b, i) => [b, i]));
  const own = lots.filter((l) => rank.has(l.batch)).sort((a, b) => (rank.get(a.batch) as number) - (rank.get(b.batch) as number));
  const free = lots.filter((l) => !rank.has(l.batch) && !claims.others.has(l.batch));
  const theirs = lots.filter((l) => !rank.has(l.batch) && claims.others.has(l.batch));
  return [...own, ...free, ...theirs];
};

export interface HoldLot { storageLocationId: string; locationName: string; batch: string; quantity: number }
export interface HoldLine {
  lineId: string; number: string; reserved: number; quantity: number; own: number; ownBatches: string[];
  /** The batches the reviewer chose for it (owner 2026-11-19), in order: its hold sits on them first, another line's last */
  chosen?: string[];
}
export interface HeldPick { storageLocationId: string; locationName: string; batch: string; quantity: number; boughtFor: string | null }
export interface HeldIn { lineId: string; reserved: number; own: HeldPick[]; ownQty: number; fromFree: { quantity: number; lots: HeldPick[] } }

/**
 * Where each line's hold sits as stock stands (the held-in view): lines in the queue's order with what each holds, lots
 * in the issue order. As allocate() gives it: each line's own part first (its own goods it still holds) from its own lots;
 * then each line's rest, in queue order, from the lots it would be issued (claimOrderOf). Own lots: those of its own
 * batches; the rest is "from free stock", with the lots it would most likely take (a lot another line bought named so)
 */
export const placeHolds = (lots: HoldLot[], lines: HoldLine[]): HeldIn[] => {
  const left = lots.map((l) => ({ ...l }));
  const owners = new Map<string, string>();
  for (const l of lines) if (l.own > 0) for (const b of l.ownBatches) if (!owners.has(b)) owners.set(b, l.number);
  // The lots chosen for a line on its review: its own claim, others take them last
  const chosenBy = new Map<string, string>();
  for (const l of lines) for (const b of l.chosen ?? []) if (!chosenBy.has(b)) chosenBy.set(b, l.number);
  const claimsOf = (l: HoldLine): LotClaims => {
    const mine = [...new Set([...(l.chosen ?? []), ...(l.own > 0 ? l.ownBatches : [])])];
    return { mine, others: new Map([...owners, ...chosenBy].filter(([b]) => !mine.includes(b))) };
  };
  const picks = new Map<string, HeldPick[]>(lines.map((l) => [l.lineId, []]));
  const take = (l: HoldLine, from: typeof left, quantity: number) => {
    let want = q3(quantity);
    for (const lot of from) {
      if (want <= 0) break;
      const t = q3(Math.min(want, lot.quantity));
      if (t <= 0) continue;
      lot.quantity = q3(lot.quantity - t);
      want = q3(want - t);
      const list = picks.get(l.lineId) as HeldPick[];
      const had = list.find((p) => p.storageLocationId === lot.storageLocationId && p.batch === lot.batch);
      if (had) had.quantity = q3(had.quantity + t);
      else list.push({ storageLocationId: lot.storageLocationId, locationName: lot.locationName, batch: lot.batch, quantity: t, boughtFor: null });
    }
    return q3(quantity - want);
  };
  // Allocate's first pass: each line's own goods, from its own lots
  let onHand = q3(lots.reduce((t, l) => t + l.quantity, 0));
  const got = new Map<string, number>();
  for (const l of lines) {
    const part = q3(Math.min(onHand, Math.max(0, Math.min(l.own, l.quantity)), l.reserved));
    onHand = q3(onHand - part);
    const mine = l.own > 0 ? l.ownBatches : [];
    got.set(l.lineId, part > 0 ? take(l, claimOrderOf(left, { mine, others: new Map() }).filter((x) => mine.includes(x.batch)), part) : 0);
  }
  // Then the rest of each hold, in the queue's order, from the lots it would be issued
  for (const l of lines) {
    const rest = q3(l.reserved - (got.get(l.lineId) ?? 0));
    if (rest > 0) take(l, claimOrderOf(left, claimsOf(l)), rest);
  }
  return lines.map((l) => {
    const mine = l.own > 0 ? l.ownBatches : [];
    const all = picks.get(l.lineId) as HeldPick[];
    const own = all.filter((p) => mine.includes(p.batch));
    const other = all.filter((p) => !mine.includes(p.batch)).map((p) => ({ ...p, boughtFor: owners.get(p.batch) ?? null }));
    const ownQty = q3(own.reduce((t, p) => t + p.quantity, 0));
    return { lineId: l.lineId, reserved: q3(l.reserved), own, ownQty, fromFree: { quantity: q3(l.reserved - ownQty), lots: other } };
  });
};
