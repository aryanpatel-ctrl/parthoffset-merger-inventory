import { describe, expect, it } from 'vitest';
import { splitByUps } from '../../src/modules/manufacturing/domain/sheet-flow-rules';

describe('finished goods split over a Job Sheet\'s rows by UPS (step 13)', () => {
  it('one row takes everything', () => {
    expect(splitByUps([{ ups: 4 }], [0], 1000)).toEqual([1000]);
  });
  it('rows share by UPS; the remainder goes to the first rows', () => {
    expect(splitByUps([{ ups: 2 }, { ups: 1 }], [0, 0], 10)).toEqual([7, 3]);
    expect(splitByUps([{ ups: 1 }, { ups: 1 }, { ups: 1 }], [0, 0, 0], 10)).toEqual([4, 3, 3]);
  });
  it('over several receipts the shares never drift and always add up to the receipt', () => {
    const rows = [{ ups: 3 }, { ups: 2 }, { ups: 2 }];
    const got = [0, 0, 0];
    for (const q of [1, 5, 7, 13, 1, 2]) {
      const now = splitByUps(rows, got, q);
      expect(now.reduce((t, x) => t + x, 0)).toBe(q);
      now.forEach((x, i) => { got[i] += x; });
    }
    // 29 pieces by 3:2:2 → 12.43 / 8.29 / 8.29 → 13, 8, 8
    expect(got).toEqual([13, 8, 8]);
  });
  it('no rows: nothing', () => {
    expect(splitByUps([], [], 5)).toEqual([]);
  });
});
