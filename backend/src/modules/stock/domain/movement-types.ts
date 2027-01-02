import { DomainError } from '../../../core/domain-error';
import type { LocationKind } from '../../../core/org/location-kinds';

/**
 * Movement types (domain; SAP: movement types, Dynamics 365: inventory transaction types). What each kind of stock
 * change does, what it needs, and whether a person may post it directly (the others come from their documents:
 * a receipt from its GRN, a return from its purchase return, a count difference from its approved stock adjustment).
 */
export const STOCK_TYPES = ['unrestricted', 'quality', 'blocked'] as const;
export type StockType = (typeof STOCK_TYPES)[number];
/** Where material returned from an issue goes: usable stock, or the plant's quarantine (words and offered: Master › Reasons, issue_return_target) */
export const ISSUE_RETURN_TARGETS = ['stock', 'quarantine'] as const;

export interface MovementType {
  label: string;
  /**
   * in: adds to the lot; out: takes from it; transfer: from one lot to another (location, stock type or batch); value:
   * changes the lot's value only (quantity 0; ERPNext: a Stock Reconciliation row with the same qty and a new rate)
   */
  direction: 'in' | 'out' | 'transfer' | 'value';
  /** An in movement valued at the rate it brings (receipt, opening); otherwise at the lot's own rate */
  needsRate: boolean;
  /** An in movement valued at the rate given when one is (ERPNext: a Material Receipt's basic rate), else at the lot's own */
  rateOptional?: true;
  /** A Repack's finished item (ERPNext: is_finished_item): valued at what its source rows took out, less the other targets */
  repackFinished?: true;
  /** Posted from a document (GRN, purchase return …), never typed directly */
  fromDocument: boolean;
  /**
   * It may be posted directly (POST admin/stock/postings, the right stock_post) because no document posts it: only a
   * transfer (moving or blocking stock in place, SAP 311 / 344). The rest need their document and its approval
   */
  direct?: true;
  /** Where a movement that is not posted directly is posted (said in the refusal) */
  postedBy?: string;
  /** The nearest SAP movement type, for whoever knows SAP */
  sap: string;
  /** It gives stock out to be used (an issue; an issue to a job's work in process): an expired or blocked batch never goes */
  issues?: true;
  /**
   * A manufacturing document's movement (review M8): the only movements that post in work in process, finished goods
   * and a job worker's place (and a sent transfer's, the only ones in transit: 0375). The places it posts from (an in movement: where it lands) and a transfer's to, and the
   * special stock each side is: free (''), a Job Card's (job), an order's (order)
   */
  manufacturing?: { from: readonly LocationKind[]; fromSpecial: SpecialStock; to?: readonly LocationKind[]; toSpecial?: SpecialStock };
  /** It changes the quantity only, never the value: the lot's value is spread over its new quantity (a count at receipt) */
  quantityOnly?: true;
}

export const MOVEMENT_TYPES: Record<string, MovementType> = {
  // Opening stock, an issue and scrap were once posted directly with stock_post alone, skipping approval (ERPNext
  // comparison 2026-12-01): now only their documents post them; the service still posts them for those documents
  opening: { label: 'Opening stock', direction: 'in', needsRate: true, fromDocument: false, sap: '561', postedBy: 'enter it as a Stock Reconciliation of purpose Opening Stock (with its valuation rate), which is approved before it posts' },
  receipt: { label: 'Goods receipt', direction: 'in', needsRate: true, fromDocument: true, sap: '101' },
  issue: { label: 'Issue to production', direction: 'out', needsRate: false, fromDocument: false, sap: '261', issues: true, postedBy: 'issue it against its MR (Material Issue)' },
  // Posted only by its issue slip's return, so the job's MR counts it back (SAP: 262 against its order)
  issue_return: { label: 'Return from production', direction: 'in', needsRate: false, fromDocument: true, sap: '262' },
  return_supplier: { label: 'Return to supplier', direction: 'out', needsRate: false, fromDocument: true, sap: '122' },
  scrap: { label: 'Scrap', direction: 'out', needsRate: false, fromDocument: false, sap: '551', postedBy: 'take it out with a Stock Entry of type Material Issue, which is approved before it posts' },
  // Posted only by an approved Stock Reconciliation (a count's or one by hand; it was the stock adjustment)
  adjustment_in: { label: 'Stock Reconciliation (more)', direction: 'in', needsRate: false, fromDocument: true, sap: '701' },
  adjustment_out: { label: 'Stock Reconciliation (less)', direction: 'out', needsRate: false, fromDocument: true, sap: '702' },
  // A Stock Reconciliation's new valuation rate (ERPNext: the same qty with a new rate): the lot's value only
  revaluation: { label: 'Stock Reconciliation (value)', direction: 'value', needsRate: false, fromDocument: true, sap: 'MR22' },
  // Stock Entries (ERPNext: Stock Entry, purposes Material Receipt, Material Issue and Repack), each posted by its entry
  material_receipt: { label: 'Material Receipt', direction: 'in', needsRate: false, rateOptional: true, fromDocument: true, sap: '501' },
  material_issue: { label: 'Material Issue', direction: 'out', needsRate: false, fromDocument: true, sap: '201' },
  repack_out: { label: 'Repack (consumed)', direction: 'out', needsRate: false, fromDocument: true, sap: '309 (out)' },
  repack_in: { label: 'Repack (other item made)', direction: 'in', needsRate: false, rateOptional: true, fromDocument: true, sap: '309 (in)' },
  repack_finished: { label: 'Repack (finished item)', direction: 'in', needsRate: false, repackFinished: true, fromDocument: true, sap: '309 (in)' },
  // A delivery bought by weight and counted at receipt (owner 2026-11-03; SAP / D365: catch weight): the accepted goods
  // take the count, their value stays what the weight cost (posted by the GRN's QC, with it)
  receipt_count_more: { label: 'Counted at receipt (more)', direction: 'in', needsRate: false, fromDocument: true, sap: 'catch weight', quantityOnly: true },
  receipt_count_less: { label: 'Counted at receipt (less)', direction: 'out', needsRate: false, fromDocument: true, sap: 'catch weight', quantityOnly: true },
  transfer: { label: 'Transfer', direction: 'transfer', needsRate: false, fromDocument: false, sap: '311 / 321 / 344', direct: true },
  // A transfer sent to another place (0375; SAP 303 / 305): in transit until that place has it; what never arrives goes
  // back to the sender (from_transit) or is lost
  to_transit: {
    label: 'Sent, in transit', direction: 'transfer', needsRate: false, fromDocument: true, sap: '303',
    manufacturing: { from: ['store', 'production'], fromSpecial: '', to: ['transit'], toSpecial: '' },
  },
  from_transit: {
    label: 'Out of transit', direction: 'transfer', needsRate: false, fromDocument: true, sap: '305',
    manufacturing: { from: ['transit'], fromSpecial: '', to: ['store', 'production'], toSpecial: '' },
  },
  transit_lost: { label: 'Lost in transit', direction: 'out', needsRate: false, fromDocument: true, sap: '551 (transit)', manufacturing: { from: ['transit'], fromSpecial: '' } },
  // Our blanks to a tooling vendor (owner 2026-12-26): out of our stock into the count kept at the vendor (VendorStockHooks)
  to_tool_vendor: { label: 'Sent to a tooling vendor', direction: 'out', needsRate: false, fromDocument: true, sap: '541 (tooling)' },
  // Our blanks lying at a tooling vendor (0375): each change of the count kept there, in the vendor's own place
  blank_in: { label: 'Blanks at a tooling vendor', direction: 'in', needsRate: false, rateOptional: true, fromDocument: true, sap: '541 (tooling, in)', manufacturing: { from: ['vendor'], fromSpecial: '' } },
  blank_out: { label: 'Blanks used at a tooling vendor', direction: 'out', needsRate: false, fromDocument: true, sap: '543 (tooling)', manufacturing: { from: ['vendor'], fromSpecial: '' } },
  // Reusable waste (0375): a process's scrap still good for a machine's setting, worth nothing, in work in process (its
  // batch: the work order / operation) or with a job work order at the job worker
  reuse_in: { label: 'Reusable waste kept', direction: 'in', needsRate: false, rateOptional: true, fromDocument: true, sap: '531 (reusable)', manufacturing: { from: ['wip', 'vendor'], fromSpecial: '' } },
  reuse_out: { label: 'Reusable waste used', direction: 'out', needsRate: false, fromDocument: true, sap: '261 (reusable)', manufacturing: { from: ['wip', 'vendor'], fromSpecial: '' } },
  reuse_move: {
    label: 'Reusable waste to or from a job worker', direction: 'transfer', needsRate: false, fromDocument: true, sap: '541 (reusable)',
    manufacturing: { from: ['wip', 'vendor'], fromSpecial: '', to: ['wip', 'vendor'], toSpecial: '' },
  },
  // Manufacturing (M0g; their documents from M2: material issue and return, production entries, job work, final QC,
  // dispatch), each posted only by its document
  issue_to_job: {
    label: 'Issue to a job', direction: 'transfer', needsRate: false, fromDocument: true, sap: '311 (to the order)', issues: true,
    manufacturing: { from: ['store', 'production'], fromSpecial: '', to: ['wip'], toSpecial: 'job' },
  },
  return_from_job: {
    label: 'Return from a job', direction: 'transfer', needsRate: false, fromDocument: true, sap: '312',
    manufacturing: { from: ['wip'], fromSpecial: 'job', to: ['store', 'production', 'quarantine'], toSpecial: '' },
  },
  used_by_job: { label: 'Job consumption', direction: 'out', needsRate: false, fromDocument: true, sap: '261', manufacturing: { from: ['wip'], fromSpecial: 'job' } },
  to_job_worker: {
    label: 'Sent to a job worker', direction: 'transfer', needsRate: false, fromDocument: true, sap: '541',
    manufacturing: { from: ['wip'], fromSpecial: 'job', to: ['vendor'], toSpecial: 'job' },
  },
  back_from_job_worker: {
    label: 'Back from a job worker', direction: 'transfer', needsRate: false, fromDocument: true, sap: '542',
    manufacturing: { from: ['vendor'], fromSpecial: 'job', to: ['wip'], toSpecial: 'job' },
  },
  // Store material the job worker works with (ERPNext: a Subcontracting Order's supplied items, Send to Subcontractor):
  // out of the store as the job's; what is used goes into the job's work (back_from_job_worker), the rest back
  supply_to_job_worker: {
    label: 'Supplied to a job worker', direction: 'transfer', needsRate: false, fromDocument: true, sap: '541 (supplied)',
    manufacturing: { from: ['store', 'production'], fromSpecial: '', to: ['vendor'], toSpecial: 'job' },
  },
  supplied_back_to_store: {
    label: 'Supplied material back to the store', direction: 'transfer', needsRate: false, fromDocument: true, sap: '542 (supplied)',
    manufacturing: { from: ['vendor'], fromSpecial: 'job', to: ['store', 'production'], toSpecial: '' },
  },
  used_at_job_worker: { label: 'Consumption at a job worker', direction: 'out', needsRate: false, fromDocument: true, sap: '543', manufacturing: { from: ['vendor'], fromSpecial: 'job' } },
  // Finished goods: made for their order (its own lots: sales order stock), received at the job's cost
  production_receipt: { label: 'Production receipt', direction: 'in', needsRate: true, fromDocument: true, sap: '101 (order)', manufacturing: { from: ['fg'], fromSpecial: 'order' } },
  fg_qc: {
    label: 'Final QC', direction: 'transfer', needsRate: false, fromDocument: true, sap: '321 / 350',
    manufacturing: { from: ['fg'], fromSpecial: 'order', to: ['fg', 'quarantine', 'scrap'], toSpecial: 'order' },
  },
  delivery: { label: 'Delivery', direction: 'out', needsRate: false, fromDocument: true, sap: '601', manufacturing: { from: ['fg'], fromSpecial: 'order' } },
  // A job's waste, by weight, into the plant's scrap yard at the scrap's rate (ERPNext: the Manufacture entry's scrap items)
  scrap_receipt: { label: 'Scrap from production', direction: 'in', needsRate: true, fromDocument: true, sap: '531', manufacturing: { from: ['scrap'], fromSpecial: '' } },
  // Scrap sold out of the scrap yard (a Scrap Sale)
  scrap_sale: { label: 'Scrap sale', direction: 'out', needsRate: false, fromDocument: true, sap: '601 (scrap)', manufacturing: { from: ['scrap'], fromSpecial: '' } },
  // Finished goods written off with a reason (owner 2026-11-22; SAP 551, scrapping from sales order stock): rejected
  // cartons that will not be reworked, damaged or obsolete ones, a count short: out of the order's stock
  fg_write_off: { label: 'Finished goods written off', direction: 'out', needsRate: false, fromDocument: true, sap: '551 (order)', manufacturing: { from: ['fg', 'quarantine', 'scrap'], fromSpecial: 'order' } },
  // Finished goods moved from one order to another of the same product (SAP 413, sales order to sales order): overs
  // kept for a repeat order
  fg_to_order: {
    label: 'Finished goods to another order', direction: 'transfer', needsRate: false, fromDocument: true, sap: '413 (order to order)',
    manufacturing: { from: ['fg', 'quarantine'], fromSpecial: 'order', to: ['fg', 'quarantine'], toSpecial: 'order' },
  },
  // A customer's return (owner 2026-11-22; SAP 651, returns from the customer to blocked stock): the pieces back into
  // quarantine as their order's, at the value they left with
  customer_return: { label: 'Customer return', direction: 'in', needsRate: true, fromDocument: true, sap: '651 (order)', manufacturing: { from: ['quarantine'], fromSpecial: 'order' } },
  // Finished goods in quarantine (a return found fine) released to usable stock of their order (SAP 343 / 321)
  fg_release: {
    label: 'Finished goods released to usable', direction: 'transfer', needsRate: false, fromDocument: true, sap: '343 (order)',
    manufacturing: { from: ['quarantine'], fromSpecial: 'order', to: ['fg'], toSpecial: 'order' },
  },
  // Rejected finished goods taken back into a job's work in process to be reworked (manufacturing F11)
  to_rework: {
    label: 'To rework', direction: 'transfer', needsRate: false, fromDocument: true, sap: '311 (rework)',
    manufacturing: { from: ['quarantine'], fromSpecial: 'order', to: ['wip'], toSpecial: 'job' },
  },
  // What a rework did not save, back from the job's work in process to quarantine, blocked, the order's again (F11)
  from_rework: {
    label: 'Back from rework', direction: 'transfer', needsRate: false, fromDocument: true, sap: '311 (rework)',
    manufacturing: { from: ['wip'], fromSpecial: 'job', to: ['quarantine'], toSpecial: 'order' },
  },
};

/** Movements that bring new stock in at their own rate (opening, receipt, production receipt): a batch's age starts with them */
// (a customer's return brings back pieces already made: their batch keeps its age)
export const AGE_STARTERS = Object.entries(MOVEMENT_TYPES).filter(([code, t]) => t.direction === 'in' && (t.needsRate || t.rateOptional || t.repackFinished) && code !== 'customer_return').map(([code]) => code);
/** Movements that move stock from one lot to another (a transfer, an issue to a job, sent to a job worker …) */
export const TRANSFERS = Object.entries(MOVEMENT_TYPES).filter(([, t]) => t.direction === 'transfer').map(([code]) => code);

export const movementTypeOf = (code: string): MovementType => {
  const type = MOVEMENT_TYPES[code];
  if (!type) throw new DomainError(`Unknown movement type "${code}" (use one of: ${Object.keys(MOVEMENT_TYPES).join(', ')})`, 422);
  return type;
};

/**
 * Special stock (SAP: special stock indicator): stock kept for someone, in its own lots, never free for others.
 *   ''      free stock (the company's own, usable by any MR)
 *   job     work in process of a Job Card (its ref): issued to the job, used up by it (SAP: stock of a production order)
 *   vendor  the company's stock lying at a supplier for job work (its ref: the supplier; SAP O)
 *   order   finished goods made for a customer's order (its ref: the order; SAP E, sales order stock)
 * Free stock has the nil ref; special stock always names its owner. Nothing posts special stock yet: manufacturing will
 */
export const SPECIAL_STOCKS = ['', 'job', 'vendor', 'order'] as const;
export type SpecialStock = (typeof SPECIAL_STOCKS)[number];
export const NIL_REF = '00000000-0000-0000-0000-000000000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A lot's special stock and its owner, checked: free with the nil ref, or a kind with its owner's id */
export const specialOf = (kind: string | undefined, ref: string | undefined | null): { specialStock: SpecialStock; specialRef: string } => {
  const k = (kind ?? '') as SpecialStock;
  if (!SPECIAL_STOCKS.includes(k)) throw new DomainError(`Special stock is one of: job, vendor, order (or none: free stock), not "${kind}"`, 422);
  if (!k) {
    if (ref && ref !== NIL_REF) throw new DomainError('Free stock names no owner', 422);
    return { specialStock: '', specialRef: NIL_REF };
  }
  if (!ref || !UUID.test(ref) || ref === NIL_REF) throw new DomainError(`${k} stock names its owner (the ${k === 'job' ? 'job' : k === 'vendor' ? 'supplier' : 'order'})`, 422);
  return { specialStock: k, specialRef: ref.toLowerCase() };
};

export const stockTypeOf = (value: string | undefined): StockType => {
  const type = (value || 'unrestricted') as StockType;
  if (!STOCK_TYPES.includes(type)) throw new DomainError(`Stock type is one of: ${STOCK_TYPES.join(', ')}`, 422);
  return type;
};

