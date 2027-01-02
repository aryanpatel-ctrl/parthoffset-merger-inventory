import { DomainError } from '../../../core/domain-error';

/** The customer's OK for faulty goods used as is (owner 2027-01-01): who at the customer agreed, and on which day */
export interface CustomerOk { customerBy: string | null; customerOn: string | null }

/** The OK as given: only for what is used as is; asked for when the setting says so; its day not after today */
export const customerOkOf = (input: { customerBy?: unknown; customerOn?: unknown }, useAsIs: number, required: boolean, today: string): CustomerOk => {
  if (useAsIs <= 0) return { customerBy: null, customerOn: null };
  const by = typeof input.customerBy === 'string' ? input.customerBy.trim() : '';
  if (!by) {
    if (required) throw new DomainError(`Who at the customer agreed that ${useAsIs} are used as is? Give their name`, 422);
    return { customerBy: null, customerOn: null };
  }
  if (by.length < 2 || by.length > 120) throw new DomainError('The name at the customer is 2 to 120 characters', 422);
  const on = typeof input.customerOn === 'string' && input.customerOn.trim() ? input.customerOn.trim().slice(0, 10) : today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(on))) throw new DomainError('The day the customer agreed is not a date', 422);
  if (on > today) throw new DomainError('The day the customer agreed is after today', 422);
  return { customerBy: by, customerOn: on };
};
