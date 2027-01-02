/**
 * What a storage location is for (SAP: storage location / special stock places). The first five as before; the
 * manufacturing places (M0d, manufacturing spec "location kinds"):
 *   wip     a plant's work in process, one per plant: what is issued to a Job Card, in that card's own lots (special
 *           stock job) until the job uses it up or gives it back
 *   fg      a finished goods store: what production receives, quality first, then dispatched
 *   vendor  a job worker's works, one per job worker and plant: what we sent for job work, still ours, in the Job
 *           Card's lots until it comes back
 *   dispatch  goods packed and waiting to go out to customers
 *   tooling   the tool room: plates, dies and blocks are kept here, tools are not stock
 * Only manufacturing documents post in those five (the stock ledger refuses every other movement there), so a plain
 * receipt or transfer never leaves bought material where nothing can use it
 */
export const LOCATION_KINDS = {
  store: 'Store',
  quarantine: 'Quarantine',
  production: 'Production',
  scrap: 'Scrap',
  transit: 'In transit',
  wip: 'Work in process',
  fg: 'Finished goods',
  vendor: 'At a job worker',
  dispatch: 'Dispatch',
  tooling: 'Tooling store',
} as const;
export type LocationKind = keyof typeof LOCATION_KINDS;
export const LOCATION_KIND_LIST = Object.keys(LOCATION_KINDS) as LocationKind[];

/** The manufacturing places: only manufacturing documents post there */
export const MANUFACTURING_KINDS: readonly LocationKind[] = ['wip', 'fg', 'vendor', 'dispatch', 'tooling'];
/** In transit: only a transfer that was sent posts there (0375), so what is on its way is always one transfer's */
export const TRANSIT: LocationKind = 'transit';
export const isManufacturingPlace = (kind: string) => (MANUFACTURING_KINDS as readonly string[]).includes(kind);
