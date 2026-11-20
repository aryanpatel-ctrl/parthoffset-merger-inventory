/** Production masters' rules (no database): supplier roles, machine measures and work-centre figures, tool kinds and UPS */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import {
  costPerHourOf, minutesOf, mmOf, plateSizeOf, rolesOf, sheetInchesOf, sheetSizesOf, speedOf, speedUnitOf, toolKindOf, upsOf,
} from '../../src/modules/masters/domain/production-masters';

const refusal = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : String(e);
  }
};

describe('supplier roles', () => {
  test('material when none is given; each once, in order; at least one; only the known roles', () => {
    expect(rolesOf(undefined)).toEqual(['material']);
    expect(rolesOf(['tooling', 'Material', 'tooling'])).toEqual(['material', 'tooling']);
    expect(rolesOf([' TOOLING '])).toEqual(['tooling']);
    expect(refusal(() => rolesOf([]))).toBe('A supplier needs at least one role: material, tooling, job_work');
    expect(refusal(() => rolesOf(['vendor']))).toBe('A supplier\'s role is one of: material, tooling, job_work (not vendor)');
    expect(refusal(() => rolesOf('tooling'))).toBe('A supplier\'s roles are a list of: material, tooling, job_work');
  });
});

describe('machine measures', () => {
  test('mm: numbers or digits as text, more than 0 (the gripper may be 0), two decimals, at most 10 m', () => {
    expect([mmOf(790, 'x'), mmOf('1030', 'x'), mmOf('10.5', 'x'), mmOf(null, 'x'), mmOf('', 'x'), mmOf(0, 'The gripper', true)]).toEqual([790, 1030, 10.5, null, null, 0]);
    expect(refusal(() => mmOf(0, 'The plate length'))).toBe('The plate length is a number of mm, more than 0');
    expect(refusal(() => mmOf(-1, 'The gripper', true))).toBe('The gripper is a number of mm, 0 or more');
    expect(refusal(() => mmOf('31 inch', 'The plate width'))).toBe('The plate width is a number of mm, more than 0');
    expect(refusal(() => mmOf(10.555, 'x'))).toBe('x has at most two decimals');
    expect(refusal(() => mmOf(10001, 'x'))).toBe('x is at most 10000 mm');
  });

  test('a plate size is length and width together, or neither', () => {
    expect(plateSizeOf(790, 1030)).toEqual({ plateLengthMm: 790, plateWidthMm: 1030 });
    expect(plateSizeOf(null, undefined)).toEqual({ plateLengthMm: null, plateWidthMm: null });
    expect(refusal(() => plateSizeOf(790, null))).toBe('Give the plate size as length and width, both');
  });
});

describe('tools', () => {
  test('kinds in our words or the current app\'s; UPS a whole number from 1', () => {
    expect([toolKindOf('offset_die'), toolKindOf('offsetDie'), toolKindOf('emboss-block'), toolKindOf(' foils block ')]).toEqual(['offset_die', 'offset_die', 'emboss_block', 'foils_block']);
    expect(refusal(() => toolKindOf('plate'))).toBe('The tool kind is one of: printing_plate, coating_plate, offset_die, emboss_block, foils_block');
    expect([upsOf(4), upsOf('6'), upsOf(null), upsOf('')]).toEqual([4, 6, null, null]);
    expect(refusal(() => upsOf(0))).toBe('The UPS is a whole number, more than 0');
    expect(refusal(() => upsOf(2.5))).toBe('The UPS is a whole number, more than 0');
  });
});

describe('work-centre figures (owner 2026-11-02): per hour, minutes, rupees, inches; the current form\'s text with its unit', () => {
  test('speed: a whole number of sheets or pieces an hour, 1 to 1,00,000', () => {
    expect(['8000', '8,000', '8000 sheets/hr', '8,000 sheets per hour', '8000 sph', ' 12000 pcs/hr ', 20000].map(speedOf)).toEqual([8000, 8000, 8000, 8000, 8000, 12000, 20000]);
    expect([speedOf(null), speedOf(''), speedOf('  ')]).toEqual([null, null, null]);
    for (const bad of ['0', 0, '8000.5', 'fast', '8,,000', '-50', '8000 kg/hr']) expect([bad, refusal(() => speedOf(bad))]).toEqual([bad, 'The speed is a whole number of sheets (or pieces) an hour, more than 0']);
    expect(refusal(() => speedOf(100001))).toBe('The speed is at most 1,00,000 an hour');
  });
  test('minutes 0 to a day, rupees an hour 0 or more, both two decimals', () => {
    expect(['30', '30 min', '45 mins', '12.5 minutes', 0].map((v) => minutesOf(v, 'The make-ready time'))).toEqual([30, 30, 45, 12.5, 0]);
    expect(refusal(() => minutesOf(1441, 'The make-ready time'))).toBe('The make-ready time is at most 1,440 minutes (a day)');
    expect(refusal(() => minutesOf('12.345', 'The make-ready time'))).toBe('The make-ready time has at most two decimals');
    expect(refusal(() => minutesOf('half an hour', 'The change-over time'))).toBe('The change-over time is a number of minutes, 0 or more');
    expect(['1500', '₹1,500', 'Rs. 1500', 'INR 1500.50', '1500/hr', 0].map(costPerHourOf)).toEqual([1500, 1500, 1500, 1500.5, 1500, 0]);
    expect(refusal(() => costPerHourOf(-1))).toBe('The cost per hour is a number of rupees, 0 or more');
  });
  test('sheet sizes in inches above 0 to 200 (the mm the form shows beside them ignored); the smallest never above the largest', () => {
    expect(['28', '28 in', '28"', '28.00 (711.20 mm)', 40.5].map((v) => sheetInchesOf(v, 'The largest sheet width'))).toEqual([28, 28, 28, 28, 40.5]);
    expect(refusal(() => sheetInchesOf(0, 'The largest sheet width'))).toBe('The largest sheet width is a number of inches, more than 0');
    expect(refusal(() => sheetInchesOf('711 mm', 'The largest sheet width'))).toBe('The largest sheet width is a number of inches, more than 0');
    expect(sheetSizesOf({ minSheetLengthIn: '14', maxSheetLengthIn: 40, minSheetWidthIn: null, maxSheetWidthIn: '28' }))
      .toEqual({ minSheetLengthIn: 14, minSheetWidthIn: null, maxSheetLengthIn: 40, maxSheetWidthIn: 28 });
    expect(refusal(() => sheetSizesOf({ minSheetWidthIn: 30, maxSheetWidthIn: 20 }))).toBe('The smallest sheet width (30 in) is above the largest (20 in)');
  });
  test('speed unit: sheets, or pieces for a pasting / folder-gluer machine, unless said', () => {
    expect([speedUnitOf(undefined, 'Printing Machine'), speedUnitOf(null, 'Pasting'), speedUnitOf(null, 'Pesting Machine'), speedUnitOf('', 'Folder Gluer'), speedUnitOf('sheets', 'Pasting'), speedUnitOf('Pieces', null)])
      .toEqual(['sheets', 'pieces', 'pieces', 'pieces', 'sheets', 'pieces']);
    expect(refusal(() => speedUnitOf('boxes', 'Printing'))).toBe('The speed is counted in sheets or pieces');
  });
});
