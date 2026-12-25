import { describe, expect, test } from 'vitest';
import { firstFit, freeMinutes, machineMinutes, modeOf, OPERATION_TOOLS, overlaps } from '../../src/modules/manufacturing/domain/schedule-rules';

const M = 60_000;
const H = 60 * M;

describe('scheduling rules (the 40-page PDF pages 6, 20, 22)', () => {
  test('minutes on a machine: setup + input / speed; missing speed or setup blocks the calculation', () => {
    // 1,200 sheets at 9,000 an hour = 8 minutes, + 15 make-ready = 23
    expect(machineMinutes({ name: 'Art Effect', speedPerHour: 9000, makeReadyMinutes: 15 }, 1200)).toBe(23);
    expect(machineMinutes({ name: 'KOMORI', speedPerHour: 14000, makeReadyMinutes: 30 }, 14000)).toBe(90);
    expect(() => machineMinutes({ name: 'Folder', speedPerHour: null, makeReadyMinutes: 10 }, 100)).toThrow('Folder has no speed: set it in Master › Machines, the run time is worked out from them');
    expect(() => machineMinutes({ name: 'Folder', speedPerHour: 0, makeReadyMinutes: null }, 100)).toThrow('Folder has no speed and no make-ready (setup) minutes: set them in Master › Machines');
  });

  test('a slot is exclusive: the first gap where it fits in the shift, after what must come first; none, null', () => {
    const shift = { start: 8 * H, end: 20 * H };
    expect(firstFit(shift, [], 23)).toBe(8 * H);
    // Busy 08:00-09:00 and 09:10-12:00: 23 minutes do not fit the 10-minute gap, start at 12:00
    const busy = [{ start: 8 * H, end: 9 * H }, { start: 9 * H + 10 * M, end: 12 * H }];
    expect(firstFit(shift, busy, 23)).toBe(12 * H);
    expect(firstFit(shift, busy, 10)).toBe(9 * H);
    // Not before the earlier operation's end
    expect(firstFit(shift, [], 23, 15 * H)).toBe(15 * H);
    // No room: null, and what is free is said
    expect(firstFit(shift, [{ start: 8 * H, end: 19 * H + 50 * M }], 23)).toBeNull();
    expect(freeMinutes(shift, [{ start: 8 * H, end: 19 * H + 50 * M }])).toBe(10);
    expect(overlaps({ start: 1, end: 5 }, { start: 5, end: 9 })).toBe(false);
    expect(overlaps({ start: 1, end: 6 }, { start: 5, end: 9 })).toBe(true);
  });

  test('modes, and the tools each operation uses', () => {
    expect(['machine', 'Manual', ' outside '].map(modeOf)).toEqual(['machine', 'manual', 'outside']);
    expect(() => modeOf('night')).toThrow(/^Place it on a machine, by hand, at a job worker/);
    expect(OPERATION_TOOLS.printing).toEqual(['printing_plate']);
    expect(OPERATION_TOOLS.die_cut_emboss).toEqual(['die_drawing', 'emboss']);
    expect(OPERATION_TOOLS.packing).toBeUndefined();
  });
});
