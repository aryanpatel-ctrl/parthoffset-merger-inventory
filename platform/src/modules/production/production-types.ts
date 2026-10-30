import { JOB_CARD } from '../sales/order-flow-hooks';

/** The Job Sheet's document type */
export const JS = 'JS';
/** The Job Card's document type (the sales module refuses order / SOB edits while one is open) */
export const JC = JOB_CARD;
/** The ArtWork's document type (the ArtWork module's): 'approved' is ready for production, 'cancelled' closed */
export const ARTWORK = 'AW';
export const ARTWORK_APPROVED = 'approved';
export const SOB_TYPE = 'SOB';

/** A Job Sheet row's production may be this much above what is pending (the current form's + 5000) */
export const MAX_OVER_ORDER = 'production.max_over_order';
/** The ink item of each process colour, for MRs made from Job Cards: { c, m, y, k: itemId } */
export const PROCESS_INKS = 'production.process_inks';
