import { describe, expect, test } from 'vitest';
import { firstFit, freeMinutes, machineMinutes, modeOf, OPERATION_TOOLS, overlaps, machineFitWhy } from '../../src/modules/manufacturing/domain/schedule-rules';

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

describe('machine capability (the architecture flow, APS): what a machine can take against what the job asks', () => {
  const press = { name: 'Komori', floorStatus: null, maxColours: 4, minGsm: 200, maxGsm: 400, minSheetLengthIn: 12, minSheetWidthIn: 10, maxSheetLengthIn: 40, maxSheetWidthIn: 28 };
  const printing = { operation: 'printing', label: 'Printing', inUnit: 'Sheets' };
  const sheet = (w: number, l: number) => ({ size: { widthIn: w, lengthIn: l }, area: w * l, words: `the ${w} × ${l} sheet` });
  const job = { paperSheet: sheet(25, 36), sheet: sheet(20, 30), gsm: 300, colours: 4 };

  test('a job inside every limit goes on; a figure the master does not give checks nothing', () => {
    expect(machineFitWhy(press, printing, job, 'stop')).toBeNull();
    expect(machineFitWhy({ ...press, maxColours: null, minGsm: null, maxGsm: null, maxSheetLengthIn: null, maxSheetWidthIn: null, minSheetLengthIn: null, minSheetWidthIn: null }, printing, { ...job, colours: 8, gsm: 90, sheet: sheet(60, 80) }, 'stop')).toBeNull();
    expect(machineFitWhy(press, printing, null, 'stop')).toBeNull();
  });

  test('a 6-colour job is not placed on a 4-colour press, unless the setting lets it run in passes; only printing counts colours', () => {
    expect(machineFitWhy(press, printing, { ...job, colours: 6 }, 'stop')).toBe('Komori prints 4 colours in one pass and this job has 6 on a side: place it on a press with 6 or more');
    expect(machineFitWhy(press, printing, { ...job, colours: 6 }, 'allow')).toBeNull();
    expect(machineFitWhy(press, { operation: 'lamination', label: 'Lamination', inUnit: 'Sheets' }, { ...job, colours: 6 }, 'stop')).toBeNull();
  });

  test('paper lighter or heavier than the machine takes is refused', () => {
    expect(machineFitWhy(press, printing, { ...job, gsm: 150 }, 'stop')).toBe('Komori takes paper of 200 to 400 GSM and this job\'s paper is 150 GSM');
    expect(machineFitWhy({ ...press, minGsm: null }, printing, { ...job, gsm: 450 }, 'stop')).toBe('Komori takes paper of – to 400 GSM and this job\'s paper is 450 GSM');
  });

  test('a sheet bigger than its largest is refused while the job runs as sheets; pieces are not measured against the sheet', () => {
    expect(machineFitWhy(press, printing, { ...job, sheet: sheet(30, 42) }, 'stop')).toContain('is bigger than Komori\'s largest sheet');
    expect(machineFitWhy(press, { operation: 'pasting', label: 'Pasting', inUnit: 'Pcs' }, { ...job, sheet: sheet(30, 42) }, 'stop')).toBeNull();
    // Sheeting takes the paper as it comes from the store, before the cut
    const cutter = { ...press, maxSheetLengthIn: 34, maxSheetWidthIn: 24 };
    expect(machineFitWhy(cutter, { operation: 'sheeting', label: 'Sheeting', inUnit: 'paper sheets' }, job, 'stop')).toContain('the 25 × 36 sheet is bigger than Komori\'s largest sheet');
    expect(machineFitWhy(cutter, printing, job, 'stop')).toBeNull();
  });

  test('a machine set to Maintenance or Problem takes no card, whatever the job; Setup keeps it on the board', () => {
    expect(machineFitWhy({ ...press, floorStatus: 'Maintenance' }, printing, null, 'stop')).toBe('Komori is set to Maintenance (Master › Machines): place it on another machine or at a job worker');
    expect(machineFitWhy({ ...press, floorStatus: 'Problem' }, printing, job, 'stop')).toContain('is set to Problem');
    expect(machineFitWhy({ ...press, floorStatus: 'Setup' }, printing, job, 'stop')).toBeNull();
  });
});
