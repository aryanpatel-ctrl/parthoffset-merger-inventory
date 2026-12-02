/** Which planning policy applies, its checks and its versions (no database; phase 1) */
import { describe, expect, test } from 'vitest';
import { checkPolicy, PolicyRow, policyFor, versionChange } from '../../src/modules/stock/domain/planning-policy-rules';

const row = (o: Partial<PolicyRow>): PolicyRow => ({
  id: 'r', plantId: null, itemId: null, itemType: null, effectiveFrom: '2026-01-01', effectiveTo: null, buyingType: null, reorderPoint: null, reorderQty: null, maxStock: null, lotSizing: null, reviewMethod: null, reviewDays: null, safetyStock: null,
  leadTimeDays: null, bufferDays: null, moq: null, packMultiple: null, preferredSupplierId: null, autoRequisition: false, ...o,
});
const at = { plantId: 'ahd', itemId: 'cyan', itemType: 'ink', on: '2026-11-06' };

describe('which policy applies', () => {
  test('none: every figure empty, so today\'s behaviour stands', () => {
    expect(policyFor([], at)).toMatchObject({ buyingType: null, moq: null, packMultiple: null, autoRequisition: false, sources: {} });
  });

  test('the most specific row wins: item at the plant, item, type at the plant, type', () => {
    const rows = [
      row({ id: 'type', itemType: 'ink', moq: 1 }),
      row({ id: 'type-plant', itemType: 'ink', plantId: 'ahd', moq: 2 }),
      row({ id: 'item', itemId: 'cyan', moq: 3 }),
      row({ id: 'item-plant', itemId: 'cyan', plantId: 'ahd', moq: 4 }),
    ];
    expect(policyFor(rows, at)).toMatchObject({ moq: 4, sources: { moq: 'item-plant' } });
    expect(policyFor(rows.slice(0, 3), at)).toMatchObject({ moq: 3, sources: { moq: 'item' } });
    expect(policyFor(rows.slice(0, 2), at)).toMatchObject({ moq: 2, sources: { moq: 'type-plant' } });
    expect(policyFor(rows.slice(0, 1), at)).toMatchObject({ moq: 1, sources: { moq: 'type' } });
  });

  test('a figure the specific row leaves empty comes from the next: a shade\'s reorder point keeps the ink default\'s pack', () => {
    const rows = [row({ id: 'type', itemType: 'ink', packMultiple: 200, buyingType: 'common_stock' }), row({ id: 'item', itemId: 'cyan', reorderPoint: 5 })];
    expect(policyFor(rows, at)).toMatchObject({ reorderPoint: 5, packMultiple: 200, buyingType: 'common_stock', sources: { reorderPoint: 'item', packMultiple: 'type', buyingType: 'type' } });
  });

  test('another plant\'s, item\'s or type\'s row is not read', () => {
    expect(policyFor([row({ itemId: 'cyan', plantId: 'vapi', moq: 9 }), row({ itemId: 'magenta', moq: 9 }), row({ itemType: 'paper', moq: 9 })], at).moq).toBeNull();
  });

  test('a row counts only on its dates, both ends included', () => {
    const r = [row({ itemId: 'cyan', moq: 7, effectiveFrom: '2026-11-06', effectiveTo: '2026-11-10' })];
    expect(policyFor(r, { ...at, on: '2026-11-05' }).moq).toBeNull();
    expect(policyFor(r, { ...at, on: '2026-11-06' }).moq).toBe(7);
    expect(policyFor(r, { ...at, on: '2026-11-10' }).moq).toBe(7);
    expect(policyFor(r, { ...at, on: '2026-11-11' }).moq).toBeNull();
  });

  test('of two versions of one row, the one in force on the date', () => {
    const rows = [row({ id: 'old', itemId: 'cyan', moq: 1, effectiveTo: '2026-10-31' }), row({ id: 'new', itemId: 'cyan', moq: 2, effectiveFrom: '2026-11-01' })];
    expect(policyFor(rows, { ...at, on: '2026-10-15' }).moq).toBe(1);
    expect(policyFor(rows, at).moq).toBe(2);
  });

  test('no automatic requisition unless a row says so', () => {
    expect(policyFor([row({ itemId: 'cyan', autoRequisition: true })], at).autoRequisition).toBe(true);
  });
});

describe('a policy\'s checks', () => {
  const good = { itemId: 'cyan', effectiveFrom: '2026-11-06' };
  const ok = (o: object) => checkPolicy({ ...good, ...o }, '2026-11-06');
  test('for one item or one item type, never both or neither', () => {
    expect(() => ok({ itemType: 'ink' })).toThrow(/one item or one item type/);
    expect(() => checkPolicy({ effectiveFrom: '2026-11-06' }, '2026-11-06')).toThrow(/one item or one item type/);
  });
  test('a reorder point is for one item: on a type it would watch every shade', () => {
    expect(() => checkPolicy({ itemType: 'ink', reorderPoint: 5, effectiveFrom: '2026-11-06' }, '2026-11-06')).toThrow(/one item/);
    expect(() => checkPolicy({ itemType: 'ink', reorderQty: 5, effectiveFrom: '2026-11-06' }, '2026-11-06')).toThrow(/one item/);
  });
  test('figures: none below 0, a pack above 0, whole lead days, a known buying type', () => {
    expect(() => ok({ moq: -1 })).toThrow(/below 0/);
    expect(() => ok({ safetyStock: -1 })).toThrow(/below 0/);
    expect(() => ok({ packMultiple: 0 })).toThrow(/more than 0/);
    expect(() => ok({ leadTimeDays: 1.5 })).toThrow(/whole number/);
    expect(() => ok({ buyingType: 'whenever' })).toThrow(/job_specific/);
    expect(ok({ moq: 0, packMultiple: 200, buyingType: 'common_stock', leadTimeDays: 14 })).toMatchObject({ moq: 0, packMultiple: 200, leadTimeDays: 14 });
  });
  test('dates: a real start, not in the past, an end not before it', () => {
    expect(() => ok({ effectiveFrom: '06/11/2026' })).toThrow(/date/);
    expect(() => ok({ effectiveFrom: '2026-11-05' })).toThrow(/past/);
    expect(() => ok({ effectiveTo: '2026-11-05' })).toThrow(/before/);
    expect(ok({ effectiveFrom: '2026-12-01' }).effectiveFrom).toBe('2026-12-01');
  });
});

describe('Min, Max, lot sizing and review', () => {
  const item = { itemId: 'cyan', effectiveFrom: '2026-11-06' };
  const ok = (o: object) => checkPolicy({ ...item, ...o }, '2026-11-06');

  test('the Max sits above the reorder point, the Min: the same figure is one meaning, not two', () => {
    expect(ok({ reorderPoint: 5, maxStock: 40, lotSizing: 'min_max' })).toMatchObject({ reorderPoint: 5, maxStock: 40, lotSizing: 'min_max' });
    expect(() => ok({ reorderPoint: 40, maxStock: 40 })).toThrow(/must be above the reorder point/);
    expect(() => ok({ reorderPoint: 50, maxStock: 40 })).toThrow(/must be above the reorder point/);
    expect(() => ok({ maxStock: 0 })).toThrow(/more than 0/);
  });
  test('a whole type takes a lot sizing and a review, never a Max: one figure can\'t fit every item', () => {
    const type = { itemType: 'ink', effectiveFrom: '2026-11-06' };
    expect(checkPolicy({ ...type, lotSizing: 'min_max', reviewMethod: 'periodic', reviewDays: 7 }, '2026-11-06')).toMatchObject({ lotSizing: 'min_max', reviewDays: 7 });
    expect(() => checkPolicy({ ...type, maxStock: 40 }, '2026-11-06')).toThrow(/A Max is for one item/);
  });
  test('each lot sizing has what it needs on an item, and a Max is refused where nothing reads it', () => {
    expect(() => ok({ lotSizing: 'min_max' })).toThrow(/needs the Max/);
    expect(() => ok({ lotSizing: 'fixed_quantity' })).toThrow(/needs the reorder quantity/);
    expect(() => ok({ lotSizing: 'fixed_quantity', reorderQty: 20, maxStock: 40 })).toThrow(/used only by Min-Max/);
    expect(() => ok({ lotSizing: 'lot_for_lot', maxStock: 40 })).toThrow(/used only by Min-Max/);
    expect(() => ok({ lotSizing: 'weekly' })).toThrow(/lot sizing is one of/);
    expect(ok({ maxStock: 40 }).maxStock).toBe(40); // Its lot sizing may come from the type's row
  });
  test('a periodic review has its days, and only it does', () => {
    expect(ok({ reviewMethod: 'periodic', reviewDays: 7 }).reviewDays).toBe(7);
    expect(() => ok({ reviewMethod: 'periodic' })).toThrow(/needs its period/);
    expect(() => ok({ reviewMethod: 'continuous', reviewDays: 7 })).toThrow(/only for a periodic/);
    expect(() => ok({ reviewMethod: 'periodic', reviewDays: 0 })).toThrow(/from 1 to 365/);
    expect(() => ok({ reviewMethod: 'periodic', reviewDays: 2.5 })).toThrow(/from 1 to 365/);
    expect(() => ok({ reviewMethod: 'sometimes' })).toThrow(/review method is one of/);
  });
  test('an item takes the type\'s lot sizing and keeps its own Max', () => {
    const got = policyFor([row({ id: 't', itemType: 'ink', lotSizing: 'min_max', reviewMethod: 'periodic', reviewDays: 7 }), row({ id: 'i', itemId: 'cyan', reorderPoint: 5, maxStock: 40 })], at);
    expect(got).toMatchObject({ lotSizing: 'min_max', reviewMethod: 'periodic', reviewDays: 7, reorderPoint: 5, maxStock: 40, sources: { lotSizing: 't', maxStock: 'i' } });
  });
});

describe('a new version', () => {
  const live = [row({ id: 'a', itemId: 'cyan', effectiveFrom: '2026-01-01' })];
  test('a later start closes the row in force the day before', () => {
    expect(versionChange(live, '2026-12-01')).toEqual({ kind: 'close', id: 'a', closeOn: '2026-11-30' });
  });
  test('on the row\'s own start day it is a correction of that row', () => {
    expect(versionChange(live, '2026-01-01')).toEqual({ kind: 'correct', id: 'a' });
  });
  test('the first row of its kind closes nothing', () => {
    expect(versionChange([], '2026-12-01')).toEqual({ kind: 'first' });
  });
  test('a start inside or before a row already closed or waiting is refused: dates never overlap', () => {
    const two = [row({ id: 'a', itemId: 'cyan', effectiveTo: '2026-11-30' }), row({ id: 'b', itemId: 'cyan', effectiveFrom: '2026-12-01' })];
    expect(() => versionChange(two, '2026-11-15')).toThrow(/overlap/);
  });
});
