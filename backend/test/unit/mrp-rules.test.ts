/**
 * MRP's decisions, in the owner's order: a move before a purchase; what is coming before buying more; a PO that lands late is
 * expedited, never bought twice; demand is never changed to fit a supplier's pack.
 */
import { describe, expect, test } from 'vitest';
import { bucketsBetween, bucketView, lotOf, MrpInput, planMaterial } from '../../src/modules/planning/domain/mrp-rules';

const base = (over: Partial<MrpInput> = {}): MrpInput => ({
  onHand: 0, wanted: 0, plantWanted: 0, plantOnHand: 0, otherPlants: 0, issuePlace: null, coming: [], awaiting: [], safetyStock: 0, moq: null, packMultiple: null, decimals: 3, requiredBy: '2026-11-21', leadTimeDays: 7, today: '2026-11-07', ...over,
});
const acts = (m: MrpInput) => planMaterial(m).map((p) => [p.action, p.quantity]);

describe('what to do about a material', () => {
  test('stock covers it: nothing to do', () => {
    expect(acts(base({ wanted: 100, plantWanted: 100, onHand: 150, plantOnHand: 150 }))).toEqual([['covered', 0]]);
  });

  test('short with nothing coming: buy the shortage, by the date the lead time allows', () => {
    const [p] = planMaterial(base({ wanted: 300, plantWanted: 300, onHand: 200, plantOnHand: 200 }));
    expect([p.action, p.quantity, p.shortage, p.orderBy]).toEqual(['buy', 100, 100, '2026-11-14']);
  });

  test('step 1: enough in the company but at another plant is a transfer, not a purchase', () => {
    const [p, ...rest] = planMaterial(base({ wanted: 100, plantWanted: 100, onHand: 100, plantOnHand: 0, otherPlants: 100 }));
    expect([p.action, p.quantity, p.fromPlace, rest]).toEqual(['transfer', 100, 'Another plant', []]);
  });

  test('step 1: the floor short while Main Store has it is a transfer from Main Store', () => {
    const [p] = planMaterial(base({ wanted: 100, plantWanted: 100, onHand: 100, plantOnHand: 100, issuePlace: { name: 'Press Floor', quantity: 30, otherPlaces: [{ name: 'Main Store', quantity: 70 }] } }));
    expect([p.action, p.quantity, p.fromPlace]).toEqual(['transfer', 70, 'Main Store']);
  });

  test('step 4: an existing PO that covers it in time: buy nothing more', () => {
    const coming = [{ number: 'PO-1', quantity: 100, expectedOn: '2026-11-15' }];
    expect(acts(base({ wanted: 100, plantWanted: 100, coming }))).toEqual([['wait_supply', 100]]);
  });

  test('a PO landing after the job needs it: expedite it, never buy again', () => {
    const coming = [{ number: 'PO-1', quantity: 100, expectedOn: '2026-11-25' }];
    const [p, ...rest] = planMaterial(base({ wanted: 100, plantWanted: 100, coming }));
    expect([p.action, p.why, rest]).toEqual(['expedite', 'PO-1 lands on 2026-11-25, after the job needs it on 2026-11-21', []]);
  });

  test('a PO covering part: wait for that and buy only the rest', () => {
    expect(acts(base({ wanted: 100, plantWanted: 100, coming: [{ number: 'PO-1', quantity: 60, expectedOn: null }] }))).toEqual([['wait_supply', 60], ['buy', 40]]);
  });

  test('an approved requisition or an RFQ with no date counts as coming, and is never late', () => {
    expect(acts(base({ wanted: 100, plantWanted: 100, coming: [{ number: 'PRQ-1', quantity: 100, expectedOn: null }] }))).toEqual([['wait_supply', 100]]);
  });

  test('a requisition waiting for approval is not supply: said apart, and nothing is asked twice (MRP-04)', () => {
    const [p, ...rest] = planMaterial(base({ wanted: 100, plantWanted: 100, awaiting: [{ number: 'PRQ-2', quantity: 100, expectedOn: null }] }));
    expect([p.action, p.quantity, p.why, rest]).toEqual(['wait_approval', 100, 'PRQ-2 asks it and is waiting for approval: it is not supply until approved', []]);
    expect(acts(base({ wanted: 100, plantWanted: 100, awaiting: [{ number: 'PRQ-2', quantity: 60, expectedOn: null }] }))).toEqual([['wait_approval', 60], ['buy', 40]]);
  });

  test('safety stock is kept back', () => {
    expect(acts(base({ wanted: 100, plantWanted: 100, onHand: 100, plantOnHand: 100, safetyStock: 20 }))).toEqual([['buy', 20]]);
  });

  test('a stock that lands too late to order on time says so', () => {
    expect(planMaterial(base({ wanted: 10, plantWanted: 10, requiredBy: '2026-11-10' }))[0].why).toContain('The lead time of 7 days has already passed');
  });

  test('no date needed: still bought, with no order-by date', () => {
    expect(planMaterial(base({ wanted: 10, plantWanted: 10, requiredBy: null }))[0].orderBy).toBeNull();
  });
});

describe('the quantity to buy', () => {
  test('the owner\'s example: 0.148 Kg needed, a 20 Kg pack: buy 20, and the demand stays 0.148', () => {
    const [p] = planMaterial(base({ wanted: 0.148, plantWanted: 0.148, packMultiple: 20 }));
    expect([p.quantity, p.shortage]).toEqual([20, 0.148]);
    expect(p.why).toContain('brought up to 20 by the MOQ and pack');
  });

  test('MOQ, then whole packs, then the unit\'s decimals', () => {
    expect(lotOf(3, { moq: 10, packMultiple: null, decimals: 0 })).toBe(10);
    expect(lotOf(30, { moq: null, packMultiple: 25, decimals: 0 })).toBe(50);
    expect(lotOf(30, { moq: 60, packMultiple: 25, decimals: 0 })).toBe(75);
    expect(lotOf(0.0012, { moq: null, packMultiple: null, decimals: 3 })).toBe(0.002);
  });
});

describe('time-phased (ERPNext Material Requirements Planning, 2026-12-01)', () => {
  const needs = [{ date: '2026-11-21', quantity: 100, adhoc: 0 }, { date: '2026-11-28', quantity: 50, adhoc: 30 }, { date: '2026-11-21', quantity: 20, adhoc: 0 }];
  const phased = (over: Partial<MrpInput> = {}) => planMaterial(base({ wanted: 200, plantWanted: 200, needs, ...over }));

  test('one row per need date, in date order, the same date merged; stock netted first', () => {
    const rows = phased({ onHand: 150, plantOnHand: 150 });
    expect(rows.map((p) => [p.action, p.requiredBy, p.quantity, p.figures.demandQty, p.figures.adhocQty, p.figures.plannedQty, p.figures.inHandQty])).toEqual([
      ['covered', '2026-11-21', 0, 120, 0, 120, 120],
      ['buy', '2026-11-28', 50, 50, 30, 80, 30],
    ]);
  });

  test('safety stock is counted once per material (ERPNext adds it on every row), on the first row', () => {
    const rows = phased({ onHand: 0, safetyStock: 25 });
    expect(rows.map((p) => [p.requiredBy, p.quantity, p.figures.safetyStock, p.figures.requiredQty])).toEqual([['2026-11-21', 145, 25, 145], ['2026-11-28', 80, 0, 80]]);
    expect(rows.reduce((t, p) => t + p.quantity, 0)).toBe(225);
    // Stock above the safety stock covers; only what is under it is short
    expect(phased({ onHand: 220, safetyStock: 25 }).map((p) => [p.action, p.quantity])).toEqual([['covered', 0], ['buy', 5]]);
  });

  test('MOQ and pack: the lot is raised to them, and what it brings beyond the date covers the next dates (not bought twice)', () => {
    const rows = phased({ onHand: 0, moq: 150, packMultiple: 100, decimals: 0 });
    expect(rows.map((p) => [p.action, p.requiredBy, p.quantity, p.shortage, p.figures.minOrderQty])).toEqual([
      ['buy', '2026-11-21', 200, 120, 150],
      ['covered', '2026-11-28', 80, 80, 150],
    ]);
    expect(rows[0].why).toBe('Short by 120, brought up to 200 by the MOQ and pack');
  });

  test('lead time with buffer: the release date is the need date less the purchase time and the buffer time; a past one is said', () => {
    const [first, second] = phased({ leadTimeDays: 7, bufferDays: 3 });
    expect([first.orderBy, second.orderBy, first.figures.leadTimeDays]).toEqual(['2026-11-11', '2026-11-18', 10]);
    expect(phased({ leadTimeDays: 7, bufferDays: 10 })[0].why).toContain('The lead time of 17 days has already passed');
  });

  test('POs are taken in date order; on time before late; several on one row are summed (ERPNext overwrites)', () => {
    const coming = [{ number: 'PO-LATE', quantity: 50, expectedOn: '2026-11-25' }, { number: 'PO-1', quantity: 70, expectedOn: '2026-11-15' }, { number: 'PO-2', quantity: 40, expectedOn: '2026-11-18' }];
    const rows = phased({ coming });
    expect(rows.map((p) => [p.action, p.requiredBy, p.quantity, p.figures.poOrderedQty, p.supply.map((s) => `${s.number} ${s.quantity}`)])).toEqual([
      ['expedite', '2026-11-21', 120, 120, ['PO-1 70', 'PO-2 40', 'PO-LATE 10']],
      ['wait_supply', '2026-11-28', 40, 40, ['PO-LATE 40']],
      ['buy', '2026-11-28', 40, 40, []],
    ]);
    expect(rows[0].why).toBe('PO-LATE lands on 2026-11-25, after the job needs it on 2026-11-21');
  });
});

describe('the bucket view', () => {
  const row = (date: string | null, requiredQty: number, itemId = 'a') => ({ itemId, itemCode: itemId.toUpperCase(), itemName: `Item ${itemId}`, uom: 'Kg', date, requiredQty });

  test('weekly buckets start on the Monday of the From Date\'s week; monthly on the 1st; daily on the day', () => {
    expect(bucketsBetween('2026-12-03', '2026-12-15', 'weekly').map((b) => [b.start, b.label])).toEqual([['2026-11-30', '30 Nov - 06 Dec'], ['2026-12-07', '07 Dec - 13 Dec'], ['2026-12-14', '14 Dec - 20 Dec']]);
    expect(bucketsBetween('2026-11-20', '2027-01-05', 'monthly').map((b) => b.label)).toEqual(['Nov 2026', 'Dec 2026', 'Jan 2027']);
    expect(bucketsBetween('2026-12-01', '2026-12-02', 'daily').map((b) => b.label)).toEqual(['01 Dec', '02 Dec']);
  });

  test('Required Qty summed per material into its bucket; no spacer or empty rows; dates outside the window left out', () => {
    const view = bucketView([row('2026-12-01', 10), row('2026-12-03', 5), row('2026-12-09', 7), row('2026-12-30', 99), row(null, 4), row('2026-12-02', 0, 'b')], '2026-12-01', '2026-12-13', 'weekly');
    expect(view.items).toEqual([{ itemId: 'a', itemCode: 'A', itemName: 'Item a', uom: 'Kg', values: [15, 7] }]);
  });
});
