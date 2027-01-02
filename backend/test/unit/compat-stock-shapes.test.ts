/**
 * The stock area's mappings (src/compat/inventory/stock/old-stock.ts, old-enums.ts, lot-id.ts): pure, no database.
 * A lot's 24-hex id, its state in the current app's words, the reservation spread over lots, the Stock Balance row,
 * the movement words, the reorder level and projection shapes, an adjustment's activity, and the enums offering only
 * values the platform accepts.
 */
import { describe, expect, test } from 'vitest';
import { lotIdOf } from '../../src/compat/inventory/stock/lot-id';
import { inventoryEnums, unitEnums } from '../../src/compat/inventory/stock/old-enums';
import {
  adjustmentActivity, Holder, holdersOfSection, itemStatusOf, lotStateOf, oldItemRow, oldMovementType, oldProjection, oldReorderRule, oldSectionRow, PlatformAdjustment, PlatformRule, shareReservations, ViewLot,
} from '../../src/compat/inventory/stock/old-stock';
import { ADJUSTMENT_TYPES } from '../../src/modules/stock/domain/adjustment-rules';
import { PURCHASED_ITEM_TYPES } from '../../src/modules/masters/domain/item-types';
import { STARTING_BOOK } from '../../src/modules/masters/domain/units';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

const lot = (over: Partial<ViewLot>): ViewLot => ({
  lotId: 'x', itemId: U(1), itemCode: 'OTH00001', itemName: 'Gum', itemType: 'other', stockSection: 'store', uom: 'Kg', minStock: 0, storageLocationId: U(2), locationName: 'Main Store',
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

describe('Store Inventory and Floor Inventory', () => {
  const floorLot = (over: Partial<ViewLot>) => lot({ lotId: 'f', locationName: 'Production Floor', locationKind: 'production', storageLocationId: U(7), ...over });
  const storeLot = (over: Partial<ViewLot>) => lot({ lotId: 's', ...over });
  const holder = (n: string, reserved: number): Holder => ({ mrId: U(5), requisitionNo: n, lineId: U(6), reserved });
  const key = `${U(1)}|${U(3)}`;

  test('a floor item is held on the floor first, then in the store; a store item the other way round, whatever is older', () => {
    const older = new Date('2026-01-01'); const newer = new Date('2026-06-01');
    const floor = shareReservations([storeLot({ stockSection: 'floor', firstIn: older }), floorLot({ stockSection: 'floor', quantity: 5, firstIn: newer })], new Map([[key, 8]]));
    expect(floor.map((l) => [l.lotId, l.reserved, l.available])).toEqual([['s', 3, 7], ['f', 5, 0]]);
    const store = shareReservations([floorLot({ firstIn: older }), storeLot({ quantity: 5, firstIn: newer })], new Map([[key, 8]]));
    expect(store.map((l) => [l.lotId, l.reserved, l.available])).toEqual([['f', 3, 7], ['s', 5, 0]]);
  });

  test("the holders' share: the first holders stand in the item's own inventory, one split over both shows in both", () => {
    const holders = [holder('MR-1', 4), holder('MR-2', 3), holder('MR-3', 2)];
    expect(holdersOfSection(holders, 5, true).map((h) => [h.requisitionNo, h.reserved])).toEqual([['MR-1', 4], ['MR-2', 1]]);
    expect(holdersOfSection(holders, 5, false).map((h) => [h.requisitionNo, h.reserved])).toEqual([['MR-2', 2], ['MR-3', 2]]);
    expect(holdersOfSection(holders, 0, true)).toEqual([]);
    expect(holdersOfSection(holders, 9, false)).toEqual([]);
  });

  const facts = (over: object = {}) => ({ itemId: U(1), itemType: 'ink', stockSection: 'floor', itemName: 'Cyan', itemCode: 'INK1', uom: 'Kg', minStock: 0, reserved: 8, free: 7, holders: [holder('MR-1', 8)], lastMovementAt: null, ...over });

  test('each section keeps its own quantity, value and hold; Item total and the reorder level stay the whole item', () => {
    const lots = shareReservations([storeLot({ stockSection: 'floor', value: 50 }), floorLot({ stockSection: 'floor', quantity: 5, value: 25 })], new Map([[key, 8]]));
    const row = (section: string, over: object = {}) => oldSectionRow(facts(over), lots, section, () => [holder('MR-1', 8)]);
    expect(row('floor')).toMatchObject({ quantity: 5, value: 25, reserved: 5, free: 0, sectionTotal: 5, itemTotal: 15, allQuantity: 15, inStore: 10, lots: 1, rate: 5, status: 'in_stock' });
    expect(row('floor').reservedFor.map((h) => [h.requisitionNo, h.reserved])).toEqual([['MR-1', 5]]);
    expect(row('store')).toMatchObject({ quantity: 10, value: 50, reserved: 3, free: 7, sectionTotal: 10, itemTotal: 15, allQuantity: 15 });
    expect(row('store').reservedFor.map((h) => [h.requisitionNo, h.reserved])).toEqual([['MR-1', 3]]);
    // 5 on the floor is under a level of 12, but the item has 15
    expect(row('floor', { minStock: 12 }).status).toBe('in_stock');
    expect(row('floor', { minStock: 15 }).status).toBe('low_stock');
  });

  test('an item with none in a section says where its stock is', () => {
    const lots = [storeLot({ stockSection: 'floor' })];
    expect(oldSectionRow(facts(), lots, 'floor', () => []).status).toBe('only_in_store');
    expect(oldSectionRow(facts(), [floorLot({ stockSection: 'floor' })], 'store', () => []).status).toBe('only_on_floor');
    expect(oldSectionRow(facts(), [storeLot({ stockSection: 'floor', state: 'quarantine' })], 'store', () => []).status).toBe('not_usable');
    expect(oldSectionRow(facts(), [], 'floor', () => []).status).toBe('out_of_stock');
  });
});

describe('Stock Balance and the item page', () => {
  test('one row per item: usable, quarantine and expired apart, value over all, the current status words', () => {
    const facts = { itemId: U(1), itemType: 'other', stockSection: 'store', itemName: 'Gum', itemCode: 'OTH00001', uom: 'Kg', minStock: 0, reserved: 0, free: 10, holders: [], lastMovementAt: null };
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
  const p = { onHand: 5, heldForMrs: 0, freeNow: 5, onOrder: 0, late: 0, inRfq: 0, requested: 50, wanted: 0, waiting: 0, projected: 55, docs: { held: [], onOrder: [], late: [], inRfq: [], requested: [{ docId: U(7), number: 'MR-1', qty: 50 }], wanted: [], waiting: [] } };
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
    // The units are Master › Units' (unitEnums), never a list here: today's lists from the starting units
    expect(['units', 'unitsByItemType', 'unitAliases'].filter((k) => k in e)).toEqual([]);
    const u = unitEnums(STARTING_BOOK);
    expect(u.units.map((x) => x.value)).toEqual(['Sheets', 'Ream', 'Kg', 'g', 'Ltr', 'ml', 'Nos', 'Pcs', 'Box', 'Pkt', 'Roll', 'Mtr', 'Sqm', 'Set']);
    expect(u.units.find((x) => x.value === 'Sqm')?.label).toBe('sq m');
    expect(Object.fromEntries(Object.entries(u.unitsByItemType).map(([t, list]) => [t, list.map((x) => x.value)]))).toEqual({
      paper: ['Sheets', 'Ream', 'Kg'], ink: ['Kg', 'g', 'Ltr', 'ml', 'Pcs'], films: ['Pcs', 'Roll', 'Mtr', 'Sqm'], packing: ['Kg', 'Pcs', 'Box', 'Roll', 'Mtr'],
      other: u.units.map((x) => x.value),
    });
    expect(u.unitAliases).toMatchObject({ kgs: 'Kg', sheets: 'Sheets', unit: 'Pcs', nos: 'Nos', m: 'Mtr', sqm: 'Sqm' });
    expect(e.adjustmentTypes.map((o) => o.value)).toEqual(Object.keys(ADJUSTMENT_TYPES));
    // The reasons are the Reasons master's (owner 2026-11-21): the settings controller adds them, never a list here
    expect(['adjustmentReasons', 'varianceReasons', 'supplementaryReasons'].filter((k) => k in e)).toEqual([]);
    expect(e.statuses.adjustment.map((o) => o.value)).toEqual(['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'cancelled']);
  });
});
