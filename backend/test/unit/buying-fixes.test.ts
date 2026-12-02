/**
 * Buying audit fixes (no database): a QC's quantities from the screen with float noise (BUYING-02), the one list of
 * GRN statuses not yet posted (BUYING-12), a PO line's status after a revision lowers it (BUYING-05).
 */
import { describe, expect, test } from 'vitest';
import { checkQc, NOT_POSTED } from '../../src/modules/receiving/domain/receiving-rules';
import { poLineStatus, poReceiptAction } from '../../src/modules/purchasing/domain/po-receipt-rules';

describe('QC quantities from the screen', () => {
  // 300.3 Kg received, in the PO's unit (Kg) and in stock units (Kg, 3 decimals)
  const lines = [{ id: 'a', lineNo: 1, receivedStock: 300.3, uom: 'Kg', decimals: 3, quantity: 300.3, entryUom: 'Kg', entryDecimals: 3 }];

  test('300.3 - 100.1 sent as 200.20000000000002 is 200.2, not refused', () => {
    const accepted = 300.3 - 100.1;
    expect(accepted).not.toBe(200.2);
    const r = checkQc(lines, [{ lineId: 'a', acceptedQuantity: accepted, rejectedQuantity: 100.1, reason: 'moisture_high' }]);
    expect(r.get('a')).toMatchObject({ acceptedQty: 200.2, rejectedQty: 100.1, accepted: 200.2, rejected: 100.1 });
  });

  test('the same noise in stock units is taken off too', () => {
    const r = checkQc(lines, [{ lineId: 'a', accepted: 300.3 - 100.1, rejected: 100.1, reason: 'moisture_high' }]);
    expect(r.get('a')).toMatchObject({ accepted: 200.2, rejected: 100.1 });
  });

  test('a real extra decimal is still refused', () => {
    expect(() => checkQc(lines, [{ lineId: 'a', acceptedQuantity: 200.2004, rejectedQuantity: 100.0996, reason: 'moisture_high' }])).toThrow('Line 1: 200.2004 is not a quantity of Kg (at most 3 decimals)');
  });
});

describe('GRNs not yet posted', () => {
  test('one list: a draft or at QC', () => {
    expect(NOT_POSTED).toEqual(['draft', 'sent_to_qc', 'qc_passed', 'qc_failed']);
  });
});

describe('a PO revision lowers a line to what it received', () => {
  test('the line is received and the PO follows', () => {
    const line = { status: 'partially_received', quantityStock: 600, receivedStock: 600, closedShortStock: 0, quantity: 600, receivedQty: 600, closedShortQty: 0 };
    expect(poLineStatus(line)).toBe('received');
    expect(poReceiptAction('partially_received', ['received', 'received'])).toBe('receive_all');
  });
});
