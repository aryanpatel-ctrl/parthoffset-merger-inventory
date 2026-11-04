import { describe, expect, it } from 'vitest';
import { purchaseIsInterState } from '../../src/core/tax/place-of-supply';

/** A purchase's GST heads (the UAT copy, 2026-11-04: its company had no GSTIN and a Maharashtra PO took CGST + SGST) */
describe('purchase place of supply', () => {
  const gujarat = { stateCode: '24' };
  it('another state: IGST; the same state: CGST + SGST; another country: IGST', () => {
    expect(purchaseIsInterState(gujarat, { country: 'India', stateCode: '27', chargesGst: true })).toBe(true);
    expect(purchaseIsInterState(gujarat, { country: 'India', stateCode: '24', chargesGst: true })).toBe(false);
    expect(purchaseIsInterState({ stateCode: null }, { country: 'Germany', stateCode: null, chargesGst: true })).toBe(true);
  });

  it('the company\'s GST state unknown is refused, never taken as the same state; a supplier that charges no GST needs none', () => {
    expect(() => purchaseIsInterState({ stateCode: null }, { country: 'India', stateCode: '27', chargesGst: true }))
      .toThrow('The company has no GST state (no GSTIN): set its GSTIN before buying, so CGST + SGST or IGST can be told');
    expect(purchaseIsInterState({ stateCode: null }, { country: 'India', stateCode: null, chargesGst: false })).toBe(false);
  });
});
