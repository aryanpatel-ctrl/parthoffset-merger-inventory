import { describe, expect, test } from 'vitest';
import { defaultUse, inputFor, inputReady, startWhy, StartFacts } from '../../src/modules/manufacturing/domain/shop-floor-rules';

const facts = (over: Partial<StartFacts> = {}): StartFacts => ({
  woNumber: 'WO-2026-0001', woStatus: 'released', label: 'Printing', started: false, released: true, outside: false, before: [], nextStarts: 'finished', storeLines: [{ itemName: 'FBB', issuedQty: 100 }], tools: [], floor: [], machineName: 'Press', machineBusyWith: null, ...over,
});

describe('the Shop Floor rules (manufacturing step 8, PDF pages 10-11)', () => {
  test('the input an output used: good and waste back in the in unit (a die cut of 2 up uses half a sheet a piece)', () => {
    expect(inputFor({ inQty: 1200, outQty: 1200 }, 600, 20)).toBe(620);
    expect(inputFor({ inQty: 1200, outQty: 2400 }, 3, 0)).toBe(1.5);
    expect(inputFor({ inQty: 0, outQty: 0 }, 5, 1)).toBe(6);
  });

  test('a material\'s default use: the plan\'s share of the input used, in its decimals, never more than is left', () => {
    expect(defaultUse(0.046, 1200, 620, 3, 0.046)).toBe(0.024);
    expect(defaultUse(1200, 1200, 620, 0, 1200)).toBe(620);
    expect(defaultUse(1200, 1200, 620, 0, 100)).toBe(100);
    expect(defaultUse(0, 1200, 620, 3, 5)).toBe(0);
  });

  test('the input ready: the first operation by what was issued (in proportion), a later one by the good output before it', () => {
    expect(inputReady({ inQty: 1200, outQty: 1200, before: [] }, { storeLines: [{ quantity: 1200, issuedQty: 600 }], beforeGood: [], used: 100 })).toBe(500);
    expect(inputReady({ inQty: 1200, outQty: 1200, before: [] }, { storeLines: [], beforeGood: [], used: 0 })).toBe(1200);
    expect(inputReady({ inQty: 1200, outQty: 2400, before: [1, 2] }, { storeLines: [], beforeGood: [800, 500], used: 200 })).toBe(300);
    expect(inputReady({ inQty: 1200, outQty: 1200, before: [1] }, { storeLines: [], beforeGood: [100], used: 150 })).toBe(0);
  });

  test('why it can\'t start: not released, started, waiting, not issued, a tool not ready, the machine busy; none when ready', () => {
    expect(startWhy(facts())).toEqual([]);
    expect(startWhy(facts({ woStatus: 'ready_to_schedule' }))).toEqual(['WO-2026-0001 is ready to schedule: an operation starts once its work order is released']);
    expect(startWhy(facts({ started: true }))).toEqual(['Printing is started already']);
    expect(startWhy(facts({ released: false }))).toEqual(['Printing is not released yet: release it on its card on the Shop Floor']);
    // In house or outside is decided on the board (owner 2026-12-25): one placed outside is not started here
    // It waits for the floor to have its inks (owner 2026-12-25, a setting): naming the transfer asking the store, or Floor supply
    const ink = (there: number, asked: string[] = []) => [{ itemName: 'Cyan (C)', uom: 'Kg', need: 0.046, there, asked }];
    expect(startWhy(facts({ floor: ink(1) }))).toEqual([]);
    expect(startWhy(facts({ floor: ink(0.046) }))).toEqual([]);
    expect(startWhy(facts({ floor: ink(0) }))).toEqual(['"Cyan (C)": 0 Kg on the floor, it needs 0.046 Kg: ask the store (Floor supply)']);
    expect(startWhy(facts({ floor: ink(0.01, ['TRF-2026-0001']) }))).toEqual(['"Cyan (C)": 0.01 Kg on the floor, it needs 0.046 Kg: TRF-2026-0001 asks the store for it, the store posts it (Stores › Stock Transfer)']);
    expect(startWhy(facts({ outside: true }))).toEqual(['Printing is placed at a job worker on its card: it runs there (Job Work), not on a machine here. To run it in house, take it back to scheduling and place it on a machine']);
    expect(startWhy(facts({ storeLines: [{ itemName: 'FBB', issuedQty: 0 }] }))).toEqual(['"FBB" is not issued yet: ask the store (Send for material issue, on its Shop Floor card)']);
    // A later operation waits for the one before it to be finished (owner 2026-12-24), or with the setting for its
    // good output; and for its own store material (the 50-order run 2026-12-25: a lamination's film never issued)
    const sheeting = (good: number, done: boolean) => [{ seq: 1, label: 'Sheeting', good, done }];
    expect(startWhy(facts({ before: sheeting(500, false), storeLines: [] }))).toEqual(['Waiting for 1 Sheeting: it starts once Sheeting is finished']);
    expect(startWhy(facts({ before: sheeting(500, true), storeLines: [{ itemName: 'BOPP Film', issuedQty: 0 }] }))).toEqual(['"BOPP Film" is not issued yet: ask the store (Send for material issue, on its Shop Floor card)']);
    expect(startWhy(facts({ before: sheeting(500, true) }))).toEqual([]);
    expect(startWhy(facts({ before: sheeting(0, false), nextStarts: 'output' }))).toEqual(['Waiting for 1 Sheeting: no good output from it yet']);
    expect(startWhy(facts({ before: sheeting(500, false), nextStarts: 'output' }))).toEqual([]);
    expect(startWhy(facts({ tools: [{ label: 'Die', ready: false, says: 'D-1: To inspect' }, { label: 'Plate', ready: true, says: 'P-1: Ready' }] }))).toEqual(['Die: D-1: To inspect']);
    expect(startWhy(facts({ machineBusyWith: 'WO-2026-0002 operation 1' }))).toEqual(['Press is running WO-2026-0002 operation 1: finish or pause that first']);
  });
});
