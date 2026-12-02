/**
 * The stock audit's fixes (2026-11-28) to the shapes the current screens read:
 *   STOCK-12 every document that posts stock is named as the item page's movements know it (a link, not a raw code)
 *   STOCK-20 the usable place kinds are the platform's own list, never a copy
 */
import { describe, expect, test } from 'vitest';
import { REFERENCE_TYPE, USABLE_KINDS as OLD_USABLE_KINDS } from '../../src/compat/inventory/stock/old-stock';
import { USABLE_KINDS } from '../../src/modules/stock/reservation.service';

describe('stock shapes', () => {
  test('STOCK-12: a Material Issue, a Stock Transfer and manufacturing\'s postings have their screen names', () => {
    expect([REFERENCE_TYPE.MI, REFERENCE_TYPE.TRF, REFERENCE_TYPE.OPC, REFERENCE_TYPE.PRD, REFERENCE_TYPE.JWC]).toEqual(['MaterialIssue', 'StockTransfer', 'OperationCard', 'ProductionReceipt', 'JobWorkChallan']);
  });

  test('STOCK-20: one list of usable place kinds', () => {
    expect(OLD_USABLE_KINDS).toBe(USABLE_KINDS);
  });
});
