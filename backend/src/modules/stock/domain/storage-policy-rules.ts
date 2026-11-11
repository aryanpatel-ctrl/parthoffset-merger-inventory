import { DomainError } from '../../../core/domain-error';

/**
 * Where an item is kept at a plant (domain: no database; owner's blueprint 2026-11-07): its own row, or the default of its
 * type for whatever its own row leaves empty, the same way a planning policy reads. A row names places of one plant, so
 * it is never company-wide. Whether an item may sit on the floor is the item's own Store or Floor mark, read here and
 * never kept twice.
 */
const FIGURES = ['receivingLocationId', 'issueLocationId', 'storageConditions', 'floorMin', 'floorMax', 'replenishFromLocationId'] as const;
type Figure = (typeof FIGURES)[number];

export interface StorageFigures {
  receivingLocationId: string | null;
  issueLocationId: string | null;
  allowedLocationIds: string[];
  storageConditions: string | null;
  floorMin: number | null;
  floorMax: number | null;
  replenishFromLocationId: string | null;
}
export interface StorageRow extends StorageFigures { id: string; plantId: string; itemId: string | null; itemType: string | null }

/** What applies to an item at a plant: each figure from its own row if it has one, else from its type's */
export const storagePolicyFor = (rows: StorageRow[], at: { plantId: string; itemId: string; itemType: string }): StorageFigures => {
  const own = rows.find((r) => r.plantId === at.plantId && r.itemId === at.itemId);
  const type = rows.find((r) => r.plantId === at.plantId && r.itemType === at.itemType);
  const out: StorageFigures = { receivingLocationId: null, issueLocationId: null, allowedLocationIds: (own?.allowedLocationIds.length ? own : type)?.allowedLocationIds ?? [], storageConditions: null, floorMin: null, floorMax: null, replenishFromLocationId: null };
  for (const f of FIGURES) (out as unknown as Record<Figure, unknown>)[f] = own?.[f] ?? type?.[f] ?? null;
  return out;
};

const figure = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new DomainError(`${what} must be a number`, 422);
  if (v < 0) throw new DomainError(`${what} can't be below 0`, 422);
  return v;
};

export interface StorageInput {
  plantId: string; itemId?: string | null; itemType?: string | null; receivingLocationId?: string | null; issueLocationId?: string | null; allowedLocationIds?: string[]; storageConditions?: unknown;
  floorMin?: unknown; floorMax?: unknown; replenishFromLocationId?: string | null;
}

/** A row's values, checked: nothing that needs the database */
export const checkStoragePolicy = (input: StorageInput) => {
  if (!input.itemId === !input.itemType) throw new DomainError('A storage policy is for one item or one item type', 422);
  const floorMin = figure(input.floorMin, 'The floor Min');
  const floorMax = figure(input.floorMax, 'The floor Max');
  if (input.itemType && (floorMin !== null || floorMax !== null)) throw new DomainError('A floor Min and Max are for one item: on a whole type they would watch every item of it', 422);
  if (floorMax !== null && floorMax <= (floorMin ?? 0)) throw new DomainError(`The floor Max (${floorMax}) must be above the floor Min (${floorMin ?? 0})`, 422);
  if (floorMin !== null && floorMax === null) throw new DomainError('A floor Min needs its floor Max: how far the floor is filled', 422);
  const allowed = [...new Set(input.allowedLocationIds ?? [])];
  const receivingLocationId = input.receivingLocationId ?? null;
  const issueLocationId = input.issueLocationId ?? null;
  const replenishFromLocationId = input.replenishFromLocationId ?? null;
  if (allowed.length) {
    if (receivingLocationId && !allowed.includes(receivingLocationId)) throw new DomainError('The receiving location must be one of the allowed locations', 422);
    if (issueLocationId && !allowed.includes(issueLocationId)) throw new DomainError('The issue location must be one of the allowed locations', 422);
    if (replenishFromLocationId && !allowed.includes(replenishFromLocationId)) throw new DomainError('The store that fills the floor must be one of the allowed locations', 422);
  }
  if (floorMax !== null && !replenishFromLocationId) throw new DomainError('A floor Max needs the store that fills the floor', 422);
  const words = typeof input.storageConditions === 'string' ? input.storageConditions.trim() : '';
  return { plantId: input.plantId, itemId: input.itemId ?? null, itemType: input.itemType ?? null, receivingLocationId, issueLocationId, allowedLocationIds: allowed, storageConditions: words || null, floorMin, floorMax, replenishFromLocationId };
};

/** What each place of a policy may be, by what stock there can do: goods are received into a store (the GRN's own rule) */
export const PLACE_KINDS = {
  receiving: ['store'],
  issue: ['store', 'production'],
  allowed: ['store', 'production'],
  replenish: ['store'],
} as const;

/** A row with no figure says nothing: refused rather than kept as an empty row */
export const assertSaysSomething = (v: ReturnType<typeof checkStoragePolicy>) => {
  if (!v.allowedLocationIds.length && FIGURES.every((f) => v[f] === null)) throw new DomainError('Give at least one location, a storage condition or a floor figure', 422);
};

/**
 * The order an issue takes an item's usable lots in (SAP's production supply area, Dynamics 365's issue location). A
 * place (or batch) asked for on the slip line: only there. Else the item's issue location by its storage policy first,
 * then the plant's other usable places only for what it is short of; no issue location set: every usable place. Within
 * each, the order the lots come in is kept: the earliest expiry first, then the oldest receipt (FEFO, then FIFO).
 */
export const issueOrderOf = <L extends { storageLocationId: string; batch: string }>(lots: L[], at: { askedLocationId: string | null; askedBatch: string | null; issueLocationId: string | null }): L[] => {
  const wanted = lots.filter((l) => (!at.askedLocationId || l.storageLocationId === at.askedLocationId) && (at.askedBatch === null || l.batch === at.askedBatch));
  if (at.askedLocationId || !at.issueLocationId) return wanted;
  return [...wanted.filter((l) => l.storageLocationId === at.issueLocationId), ...wanted.filter((l) => l.storageLocationId !== at.issueLocationId)];
};

/** What each lot gives, in order, for a quantity, and what is left short (3 decimals, the stock figures') */
export const takenFrom = <L extends { quantity: number }>(lots: L[], quantity: number) => {
  const round = (n: number) => Math.round(n * 1000) / 1000;
  let left = quantity;
  const picks: (L & { take: number })[] = [];
  for (const lot of lots) {
    if (left <= 0) break;
    const take = round(Math.min(left, lot.quantity));
    if (take <= 0) continue;
    picks.push({ ...lot, take });
    left = round(left - take);
  }
  return { picks, short: Math.max(0, left) };
};
