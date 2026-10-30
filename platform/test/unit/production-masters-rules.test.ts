/** Production masters' rules (no database): supplier roles, machine measures, tool kinds and UPS */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { mmOf, plateSizeOf, rolesOf, toolKindOf, upsOf } from '../../src/modules/masters/domain/production-masters';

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
    expect(refusal(() => rolesOf([]))).toBe('A supplier needs at least one role: material, tooling');
    expect(refusal(() => rolesOf(['vendor']))).toBe('A supplier\'s role is one of: material, tooling (not vendor)');
    expect(refusal(() => rolesOf('tooling'))).toBe('A supplier\'s roles are a list of: material, tooling');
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
    expect(refusal(() => toolKindOf('plate'))).toBe('The tool kind is one of: offset_die, emboss_block, foils_block');
    expect([upsOf(4), upsOf('6'), upsOf(null), upsOf('')]).toEqual([4, 6, null, null]);
    expect(refusal(() => upsOf(0))).toBe('The UPS is a whole number, more than 0');
    expect(refusal(() => upsOf(2.5))).toBe('The UPS is a whole number, more than 0');
  });
});
