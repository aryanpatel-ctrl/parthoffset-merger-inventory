import { checkDates } from '../../../common/versions';
import { DomainError } from '../../../core/domain-error';

export interface TermsInput { packSize?: unknown; moq?: unknown; purchaseMultiple?: unknown; purchaseUom?: unknown; leadTimeDays?: unknown; effectiveFrom?: unknown; effectiveTo?: unknown }

const figure = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new DomainError(`${what} must be a number`, 422);
  if (v < 0) throw new DomainError(`${what} can't be below 0`, 422);
  return v;
};
const positive = (v: unknown, what: string) => {
  const n = figure(v, what);
  if (n === 0) throw new DomainError(`${what} must be more than 0`, 422);
  return n;
};

/** What a supplier sells an item as, checked; `units`: the item's stock unit and purchase units; `today` in the company's time zone */
export const checkTerms = (input: TermsInput, units: string[], today: string) => {
  const purchaseUom = typeof input.purchaseUom === 'string' && input.purchaseUom ? input.purchaseUom : null;
  if (purchaseUom && !units.includes(purchaseUom)) throw new DomainError(`${purchaseUom} is not one of this item's units (${units.join(', ')})`, 422);
  const lead = figure(input.leadTimeDays, 'Lead time');
  if (lead !== null && (!Number.isInteger(lead) || lead > 365)) throw new DomainError('Lead time is a whole number of days from 0 to 365', 422);
  return { packSize: positive(input.packSize, 'The pack size'), moq: figure(input.moq, 'The minimum order quantity'), purchaseMultiple: positive(input.purchaseMultiple, 'The purchase multiple'), purchaseUom, leadTimeDays: lead, ...checkDates(input, today) };
};
