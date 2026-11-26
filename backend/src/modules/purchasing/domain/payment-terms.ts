import { DomainError } from '../../../core/domain-error';

/** Payment terms: the current app's codes and labels (one list for screens, PDFs, emails and the supplier page) */
export const PAYMENT_TERMS = [
  ['advance', 'Advance'], ['cod', 'Cash on delivery'], ['immediate', 'Immediate'], ['net_7', 'Net 7 days'], ['net_15', 'Net 15 days'],
  ['net_30', 'Net 30 days'], ['net_45', 'Net 45 days'], ['net_60', 'Net 60 days'], ['net_90', 'Net 90 days'],
].map(([value, label]) => ({ value, label }));

/**
 * Settings (owner 2026-11-22: typed 'net_30' and 30 days in the RFQ, the PO and the draft from an MR): the payment terms
 * a new RFQ or PO starts with when the supplier has none of its own, and the days a new RFQ asks a quotation to stay valid
 */
export const DEFAULT_PAYMENT_TERMS = 'purchasing.default_payment_terms';
export const DEFAULT_PAYMENT_TERMS_VALUE = 'net_30';
export const QUOTE_VALIDITY_DAYS = 'purchasing.quote_validity_days';
export const QUOTE_VALIDITY_DAYS_VALUE = 30;

export const paymentTermsOf = (value: string): string => {
  if (!PAYMENT_TERMS.some((t) => t.value === value)) throw new DomainError(`Choose payment terms from the list (${PAYMENT_TERMS.map((t) => t.value).join(', ')})`, 422);
  return value;
};
