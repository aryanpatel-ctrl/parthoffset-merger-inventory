/**
 * MRP's decisions, in the owner's order: a move before a purchase; what is coming before buying more; a PO that lands late is
 * expedited, never bought twice; demand is never changed to fit a supplier's pack.
 */
import { describe, expect, test } from 'vitest';
import { lotOf, MrpInput, planMaterial } from '../../src/modules/planning/domain/mrp-rules';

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
