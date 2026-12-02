import { describe, expect, it } from 'vitest';
import { machines, machineTypes, reasons, tools } from '../../src/db/schema';
import { Move } from '../../src/data-move/context';
import { Doc, Plan, Source } from '../../src/data-move/core';
import { productionMastersStep } from '../../src/data-move/steps/order-masters';
import { TEST_CONFIG } from './config';

/**
 * The data move writes a machine's typed type, plate type and an offset die's type as master rows (0215: Master ›
 * Machine Types, Master › Reasons › Plate type and Die type), before the machines and tools that link them
 */
const TARGET = { tenantId: '11111111-1111-1111-1111-111111111111', companyId: null, plantId: '44444444-4444-4444-8444-444444444444' };
const moveOf = (collections: Record<string, Doc[]>) => new Move(new Source('x', new Map(Object.entries(collections))), TEST_CONFIG, TARGET);
const rowsOf = (plan: Plan | null, table: unknown) => (plan?.ops ?? []).flatMap((op) => (op.kind === 'insert' && op.table === table ? op.rows : []));
const order = (plan: Plan, table: unknown) => plan.ops.findIndex((op) => op.kind === 'insert' && op.table === table);

describe('data move: machine types, plate types and die types from the typed words (0215)', () => {
  it('one row per name however cased; the machines link them; a stray record id is no plate type', () => {
    const machine = (id: string, code: string, type: string, plate?: string) => ({ _id: id, machineIdentifier: code, machineName: `Machine ${code}`, machineType: type, plateType: plate, status: 1 });
    const m = moveOf({
      machines: [
        machine('6ae33a168421af3055df5c01', 'M1', 'Printing Machine', 'CTP'),
        machine('6ae33a168421af3055df5c02', 'M2', 'printing  machine', 'ctp'),
        machine('6ae33a168421af3055df5c03', 'M3', 'Coating Machine', '685e3adef8e574f189d4669c'),
      ],
    });
    const plan = productionMastersStep.plan(m) as Plan;
    expect(m.problems.stops).toEqual([]);
    const types = rowsOf(plan, machineTypes);
    expect(types.map((t) => [t.code, t.name])).toEqual([['PRINTING_MACHINE', 'Printing Machine'], ['COATING_MACHINE', 'Coating Machine']]);
    const plates = rowsOf(plan, reasons);
    expect(plates.map((r) => [r.kind, r.code, r.label])).toEqual([['plate_type', 'CTP', 'CTP']]);
    const moved = rowsOf(plan, machines);
    expect(moved.map((x) => [x.code, types.find((t) => t.id === x.machineTypeId)?.name, plates.find((r) => r.id === x.plateTypeId)?.label ?? null])).toEqual([
      ['M1', 'Printing Machine', 'CTP'], ['M2', 'Printing Machine', 'CTP'], ['M3', 'Coating Machine', null],
    ]);
    expect(moved.find((x) => x.code === 'M3')?.extraDetails).toMatchObject({ 'plate type': '685e3adef8e574f189d4669c' });
    // The masters first, then what links them
    expect(order(plan, machineTypes)).toBeLessThan(order(plan, machines));
    expect(order(plan, reasons)).toBeLessThan(order(plan, machines));
    expect(order(plan, tools)).toBe(-1);
  });
});
