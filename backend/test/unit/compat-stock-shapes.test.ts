/**
 * The stock area's mappings (src/compat/inventory/stock/old-stock.ts, old-enums.ts, lot-id.ts): pure, no database.
 * A lot's 24-hex id, its state in the current app's words, the reservation spread over lots, the Stock Balance row,
 * the movement words, the reorder level and projection shapes, an adjustment's activity, and the enums offering only
 * values the platform accepts.
 */
import { describe, expect, test } from 'vitest';
import { lotIdOf } from '../../src/compat/inventory/stock/lot-id';
import { inventoryEnums } from '../../src/compat/inventory/stock/old-enums';
import {
  adjustmentActivity, itemStatusOf, lotStateOf, oldItemRow, oldMovementType, oldProjection, oldReorderRule, PlatformAdjustment, PlatformRule, shareReservations, ViewLot,
} from '../../src/compat/inventory/stock/old-stock';
import { ADJUSTMENT_REASONS, ADJUSTMENT_TYPES } from '../../src/modules/stock/domain/adjustment-rules';
import { PURCHASED_ITEM_TYPES } from '../../src/modules/masters/domain/item-types';
import { UNITS } from '../../src/modules/masters/domain/units';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

const lot = (over: Partial<ViewLot>): ViewLot => ({
  lotId: 'x', itemId: U(1), itemCode: 'OTH00001', itemName: 'Gum', itemType: 'other', uom: 'Kg', minStock: 0, storageLocationId: U(2), locationName: 'Main Store',
  locationCode: 'STORE', locationKind: 'store', plantId: U(3), plantName: 'Main Plant', companyId: U(4), batch: 'G1', stockType: 'unrestricted', quantity: 10, value: 50,
  rate: 5, expiryDate: null, batchStatus: null, expired: false, state: 'usable', firstIn: null, lastIn: null, lastOut: null, lastAt: null, reserved: 0, available: 0, ...over,
});

describe('a lot', () => {
  test('its id: 24 hex, the same for the same lot, another for another stock type', () => {
    const k = { storageLocationId: U(2), itemId: U(1), batch: 'G1', stockType: 'unrestricted' };
    expect(lotIdOf(k)).toMatch(/^[0-9a-f]{24}$/);
    expect(lotIdOf({ ...k })).toBe(lotIdOf(k));
    expect(lotIdOf({ ...k, stockType: 'blocked' })).not.toBe(lotIdOf(k));
  });

  test('its state: quality inspection, held (blocked, a quarantine bin, a blocked batch), expired, usable', () => {
    const base = { stockType: 'unrestricted', locationKind: 'store', batchStatus: null, expired: false };
    expect(lotStateOf(base)).toBe('usable');
    expect(lotStateOf({ ...base, stockType: 'quality' })).toBe('in_qc');
    expect(lotStateOf({ ...base, stockType: 'blocked' })).toBe('quarantine');
    expect(lotStateOf({ ...base, locationKind: 'quarantine' })).toBe('quarantine');
    expect(lotStateOf({ ...base, batchStatus: 'blocked' })).toBe('quarantine');
    expect(lotStateOf({ ...base, expired: true })).toBe('expired');
  });

  test('an item\'s reservation spread over its usable lots, expiring first; held lots hold none', () => {
    const lots = [
      lot({ lotId: 'a', quantity: 10, expiryDate: '2027-01-01' }),
      lot({ lotId: 'b', quantity: 10, expiryDate: '2026-12-01' }),
      lot({ lotId: 'q', quantity: 4, state: 'quarantine' }),
    ];
    shareReservations(lots, new Map([[`${U(1)}|${U(3)}`, 12]]));
    expect(lots.map((l) => [l.lotId, l.reserved, l.available])).toEqual([['a', 2, 8], ['b', 10, 0], ['q', 0, 0]]);
  });
});

describe('Stock Balance and the item page', () => {
  test('one row per item: usable, quarantine and expired apart, value over all, the current status words', () => {
    const facts = { itemId: U(1), itemType: 'other', itemName: 'Gum', itemCode: 'OTH00001', uom: 'Kg', minStock: 0, reserved: 0, free: 10, holders: [], lastMovementAt: null };
    const row = oldItemRow(facts, [lot({ quantity: 10, value: 50 }), lot({ quantity: 5, value: 25, state: 'quarantine', storageLocationId: U(9) })]);
    expect(row).toMatchObject({ _id: `other/${U(1).replace(/-/g, '').slice(0, 24)}`, quantity: 10, quarantine: 5, itemTotal: 15, value: 75, rate: 5, lots: 2, bins: 2, status: 'in_stock' });
    expect(itemStatusOf({ quantity: 0, itemTotal: 5, minLevel: 0, maxLevel: 0 })).toBe('not_usable');
    expect(itemStatusOf({ quantity: 0, itemTotal: 0, minLevel: 0, maxLevel: 0 })).toBe('out_of_stock');
    expect(itemStatusOf({ quantity: 3, itemTotal: 3, minLevel: 5, maxLevel: 0 })).toBe('low_stock');
  });

  test('movement words: QC acceptance is the receipt into stock (put away on the inspection side), rejection to quarantine, a release back, the rest by type', () => {
    const m = (movementType: string, quantity: number, stockType: string, pairStockType: string | null = null, locationKind = 'store') => oldMovementType({ movementType, quantity, stockType, locationKind, pairStockType, pairLocationKind: 'store' });
    expect(m('receipt', 10, 'quality')).toBe('receipt');
    // S5b: the usable side of the QC posting is the receipt into stock (as the current app's posting), also when reversed
    expect(m('transfer', 8, 'unrestricted', 'quality')).toBe('receipt');
    expect(m('transfer', -8, 'unrestricted', 'quality')).toBe('receipt');
    expect(m('transfer', -8, 'quality', 'unrestricted')).toBe('putaway');
    expect(m('transfer', 2, 'blocked', 'quality')).toBe('to_quarantine');
    expect(m('transfer', -2, 'quality', 'blocked')).toBe('to_quarantine');
    expect(m('transfer', 2, 'unrestricted', 'blocked')).toBe('from_quarantine');
    expect(m('transfer', 2, 'unrestricted', 'unrestricted')).toBe('transfer');
    expect(m('adjustment_out', -2, 'unrestricted')).toBe('adjustment');
    expect(m('return_supplier', -2, 'blocked')).toBe('return_to_supplier');
  });
});

describe('reorder levels and projected stock', () => {
  const p = { onHand: 5, heldForMrs: 0, freeNow: 5, onOrder: 0, inRfq: 0, requested: 50, wanted: 0, waiting: 0, projected: 55, docs: { held: [], onOrder: [], inRfq: [], requested: [{ docId: U(7), number: 'MR-1', qty: 50 }], wanted: [], waiting: [] } };
  test('the current words (wantedByApproved, waitingApproval), documents as { _id, number, qty }', () => {
    expect(oldProjection(p, [{ docId: U(7), number: 'MR-1' }])).toMatchObject({
      wantedByApproved: 0, waitingApproval: 0, projected: 55, docs: { requested: [{ _id: U(7).replace(/-/g, '').slice(0, 24), number: 'MR-1', qty: 50 }], reorderMrs: [{ number: 'MR-1' }] },
    });
  });
  test('a rule with its unit, item and projection, ids as legacy ids', () => {
    const rule: PlatformRule = { id: U(5), companyId: U(4), itemId: U(1), itemCode: 'OTH1', itemName: 'Tape', itemType: 'other', uom: 'Pcs', reorderLevel: 20, reorderQty: 50, leadTimeDays: 4, projected: p, isLow: false, severity: null, suggestedQty: 0, openReorderMrs: [] };
    const out = oldReorderRule(rule);
    expect(out).toMatchObject({ unit: 'Pcs', itemModel: null, reorderLevel: 20, projected: { projected: 55, unit: 'Pcs', itemName: 'Tape' } });
    expect(JSON.stringify(out)).not.toMatch(/-1111-/);
  });
});

describe('an adjustment\'s activity', () => {
  test('created, submitted, approved, posted with its value, cancelled with the reason; newest first', () => {
    const adj = { postedValue: 15 } as PlatformAdjustment;
    const at = (n: number) => new Date(Date.UTC(2026, 9, 31, 10, n));
    const log = [
      { action: 'create', changes: [{ field: 'status', from: null, to: 'draft' }], reason: null, userId: U(1), at: at(0) },
      { action: 'update', changes: [{ field: 'remarks', from: null, to: 'tin' }], reason: null, userId: U(1), at: at(1) },
      { action: 'transition', changes: [{ field: 'status', from: 'draft', to: 'pending_approval' }], reason: null, userId: U(1), at: at(2) },
      { action: 'transition', changes: [{ field: 'status', from: 'pending_approval', to: 'approved' }], reason: null, userId: U(2), at: at(3) },
      { action: 'transition', changes: [{ field: 'status', from: 'approved', to: 'posted' }], reason: null, userId: U(1), at: at(4) },
      { action: 'cancel', changes: [{ field: 'status', from: 'posted', to: 'cancelled' }], reason: 'wrong tin', userId: U(1), at: at(5) },
    ];
    const out = adjustmentActivity(adj, log, (id) => (id ? { _id: id.slice(0, 8), id: id.slice(0, 8), name: id === U(2) ? 'Approver' : 'Admin', userName: null } : null), 'abc');
    expect(out.entries.map((e) => e.text)).toEqual(['Cancelled', 'posted this to stock · ₹15.00', 'Approved', 'submitted this for approval', 'changed the value of remarks', 'created this']);
    expect(out.entries[0]).toMatchObject({ id: 'adjustment-0', comment: 'wrong tin', actor: { name: 'Admin' } });
    expect(out.entries[2]).toMatchObject({ actor: { name: 'Approver' }, type: 'approved' });
  });
});

describe('the enums', () => {
  test('offer only values the platform accepts, in the current app\'s words', () => {
    const e = inventoryEnums();
    // The bought types: the current screens buy and ask for these (finished goods are made)
    expect(e.itemTypes.map((o) => o.value)).toEqual([...PURCHASED_ITEM_TYPES]);
    expect(e.units.every((u) => UNITS[u.value])).toBe(true);
    expect(Object.values(e.unitsByItemType).flat().every((u) => u && UNITS[u.value])).toBe(true);
    expect(Object.values(e.unitAliases).every((u) => UNITS[u])).toBe(true);
    expect(e.adjustmentTypes.map((o) => o.value)).toEqual(Object.keys(ADJUSTMENT_TYPES));
    expect(e.adjustmentReasons.map((o) => o.value)).toEqual(Object.keys(ADJUSTMENT_REASONS));
    expect(e.adjustmentReasons.find((o) => o.value === 'damaged')?.label).toBe('Damaged stock');
    expect(e.statuses.adjustment.map((o) => o.value)).toEqual(['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'cancelled']);
  });
});
