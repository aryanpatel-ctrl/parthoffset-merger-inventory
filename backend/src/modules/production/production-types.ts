import { JOB_CARD } from '../sales/order-flow-hooks';

/** The Job Sheet's document type */
export const JS = 'JS';
/** The Job Card's document type (the sales module refuses order / SOB edits while one is open) */
export const JC = JOB_CARD;
/**
 * A Job Card submitted to production (backend/docs/manufacturing-erp-flow.md F2; ERPNext: a Work Order's Not Started,
 * In Process, Stopped): what it holds is firm, it is not edited, and its steps are its Operation Cards
 */
export const JOB_CARD_SUBMITTED = ['not_started', 'in_process', 'stopped'] as const;
/** A Job Card's statuses before complete: the Job Card Scheduling report's pending (not complete) is every one of them */
export const JOB_CARD_RUNNING = ['open', ...JOB_CARD_SUBMITTED] as const;
/** The ArtWork's document type (the ArtWork module's): 'approved' is ready for production, 'cancelled' closed */
export const ARTWORK = 'AW';
export const ARTWORK_APPROVED = 'approved';
export const SOB_TYPE = 'SOB';
/** An order fully dispatched (sales closes it): never put on a Job Sheet until it is opened for dispatch again */
export const ORDER_CLOSED = 'closed';
/**
 * The dispatch's document type (the dispatch module's, which reads production: named here, not imported) and the
 * relation of the flow order → dispatch. A dispatch that is 'dispatched' has gone out (a draft has not, a cancelled
 * one no longer counts)
 */
export const DISPATCH = 'DSP';
export const DISPATCHED_AS = 'dispatched_as';
export const DISPATCH_GONE = 'dispatched';

/** A Job Sheet row's production may be this much above what is pending (the current form's + 5000) */
export const MAX_OVER_ORDER = 'production.max_over_order';
/** The ink item of each process colour, for MRs made from Job Cards: { c, m, y, k: itemId } */
export const PROCESS_INKS = 'production.process_inks';
/** The g/m² jobs lay down, by paper, and a Pantone's press minimum: { coatedGsm, uncoatedGsm, uncoatedQualities, spotMinimumKg } */
export const INK_RATES = 'production.ink_rates';
/** A printed side with no PDF read (owner 2026-12-12): each colour's coverage assumed to estimate its ink, % */
export const INK_COVERAGE_UNREAD = 'production.ink_coverage_unread';
/** Whether a side with no PDF takes the coverage measured on earlier PDFs (the product's, else the factory's) before the fixed % (owner 2026-12-13) */
export const INK_COVERAGE_FROM_PDFS = 'production.ink_coverage_from_pdfs';
