/** Authorised operator (owner 2026-12-21, plan.txt step 15): the machine is theirs, the process skill held and not run out */
import { describe, expect, test } from 'vitest';
import { operatorRefusal } from '../../src/modules/masters/domain/operator-check';

const at = { machineId: 'm1', machineName: 'Heidelberg CD 102', operation: 'printing', operationLabel: 'Printing', today: '2026-12-21' };
const ramesh = (over: Partial<Parameters<typeof operatorRefusal>[0]> = {}) => ({ name: 'Ramesh', machineIds: ['m1'], skills: [{ operation: 'printing', validUntil: null }], ...over });

describe('operatorRefusal', () => {
  test('their machine and a skill with no end: they may', () => expect(operatorRefusal(ramesh(), at)).toBeNull());
  test('a skill valid through today: they may (the day itself counts)', () => expect(operatorRefusal(ramesh({ skills: [{ operation: 'printing', validUntil: '2026-12-21' }] }), at)).toBeNull());
  test('not their machine: the machine is said first', () =>
    expect(operatorRefusal(ramesh({ machineIds: ['m2'], skills: [] }), at)).toBe("Ramesh doesn't run Heidelberg CD 102 (the machines they run, on Employees)"));
  test('no skill for the process', () =>
    expect(operatorRefusal(ramesh({ skills: [{ operation: 'die_cutting', validUntil: null }] }), at)).toBe('Ramesh has no Printing skill (their skills, on Employees)'));
  test('a skill that ran out yesterday', () =>
    expect(operatorRefusal(ramesh({ skills: [{ operation: 'printing', validUntil: '2026-12-20' }] }), at)).toBe("Ramesh's Printing skill ran out on 2026-12-20 (renew it on Employees)"));
  test('no machine on the step (an outside or hand step): only the skill is asked', () => {
    expect(operatorRefusal(ramesh({ machineIds: [] }), { ...at, machineId: null, machineName: null })).toBeNull();
    expect(operatorRefusal(ramesh({ machineIds: [], skills: [] }), { ...at, machineId: null, machineName: null })).toBe('Ramesh has no Printing skill (their skills, on Employees)');
  });
});
