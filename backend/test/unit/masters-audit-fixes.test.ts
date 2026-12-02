/** The masters' audit fixes, pure rules: a supplier's typed payment terms read as the list's codes (MASTERS-04) */
import { describe, expect, test } from 'vitest';
import { paymentTermsFromText as fromText, STARTING_PAYMENT_TERMS } from '../../src/modules/purchasing/domain/payment-terms';

// Master › Payment Terms' starting list, as terms-views gives it
const TERMS = STARTING_PAYMENT_TERMS.map((t) => ({ value: t.code, label: t.name }));
const paymentTermsFromText = (value: unknown) => fromText(value, TERMS);

describe('paymentTermsFromText', () => {
  test('the codes, their labels and the ways suppliers were typed before the list', () => {
    expect(paymentTermsFromText('net_30')).toBe('net_30');
    expect(paymentTermsFromText('Net 90 days')).toBe('net_90');
    expect(paymentTermsFromText('90')).toBe('net_90');
    expect(paymentTermsFromText(' Net 30 ')).toBe('net_30');
    expect(paymentTermsFromText('net-45')).toBe('net_45');
    expect(paymentTermsFromText('15 days')).toBe('net_15');
    expect(paymentTermsFromText('0')).toBe('immediate');
    expect(paymentTermsFromText('Advance')).toBe('advance');
    expect(paymentTermsFromText('COD')).toBe('cod');
    expect(paymentTermsFromText('Cash on delivery')).toBe('cod');
  });

  test('anything else is none: the default terms apply', () => {
    expect(paymentTermsFromText('2% 10 net 30')).toBeNull();
    expect(paymentTermsFromText('40')).toBeNull();
    expect(paymentTermsFromText('')).toBeNull();
    expect(paymentTermsFromText(null)).toBeNull();
    expect(paymentTermsFromText(30)).toBeNull();
  });

  test('the factory\'s own list (BUYING-07): its own terms read, ones it took off do not', () => {
    const own = [...TERMS.filter((t) => t.value !== 'cod'), { value: 'net_120', label: 'Net 120 days' }];
    expect(fromText('120', own)).toBe('net_120');
    expect(fromText('Net 120 days', own)).toBe('net_120');
    expect(fromText('COD', own)).toBeNull();
    expect(fromText('Cash on delivery', own)).toBeNull();
  });
});
