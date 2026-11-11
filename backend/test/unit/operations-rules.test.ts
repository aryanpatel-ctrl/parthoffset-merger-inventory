/** The operations a job runs through (no database): the fixed list, a machine type's usual ones, what a job's SOBs ask */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { OPERATION_CODES } from '../../src/db/schema/production-masters';
import { kindsForMachineType, OPERATION_KIND_LIST, OPERATION_KINDS, operationKindOf, operationsAsked, ProcessAsked, routingStepsOf } from '../../src/modules/masters/domain/operations';
import { STEP_KINDS } from '../../src/modules/process-steps/domain/process-step-rules';

const refusal = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : String(e);
  }
};

const side = (over: Record<string, unknown> = {}) => ({ colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkIds: [], coatingIds: [], laminationIds: [], foils: false, spotUv: false, ...over });
const cmyk = { c: true, m: true, y: true, k: true, pantone: false };
const sob = (n: number, over: Partial<ProcessAsked['sobs'][number]> = {}): ProcessAsked['sobs'][number] => ({
  sobId: `sob-${n}`, sobNumber: `SOB-${n}`, processSide: 'front', front: side({ colors: cmyk }), back: side(), finishing: {}, ...over,
});

describe('gang separation', () => {
  const on = (...operation: string[]) => operation.map((o) => ({ operation: o }));
  test('sits after printing and before the finishes it lets differ; no job asks it yet', () => {
    expect(routingStepsOf(on('printing', 'gang_separation', 'lamination', 'die_cut')).map((s) => s.operation)).toEqual(['printing', 'gang_separation', 'lamination', 'die_cut']);
    expect(OPERATION_KIND_LIST.indexOf('gang_separation')).toBe(OPERATION_KIND_LIST.indexOf('lamination') - 1);
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1), sob(2)] }).operations.map((o) => o.operation)).not.toContain('gang_separation');
  });
  test('runs once, after the printing, and no routing can require it of every job', () => {
    expect(() => routingStepsOf(on('gang_separation', 'printing'))).toThrow(/comes after printing/);
    expect(() => routingStepsOf(on('printing', 'gang_separation', 'gang_separation'))).toThrow(/runs once/);
    expect(() => routingStepsOf([{ operation: 'printing' }, { operation: 'gang_separation', required: true }])).toThrow(/can't be required/);
  });
  test('after the sheet is made into pieces it can\'t come: the stages hold', () => {
    expect(() => routingStepsOf(on('die_cut', 'gang_separation'))).toThrow(/can't come after/);
  });
});

describe('the fixed list', () => {
  test('the database knows the same codes; each tool is a process step\'s kind; the stages run in order', () => {
    expect([...OPERATION_CODES]).toEqual(OPERATION_KIND_LIST);
    for (const k of OPERATION_KIND_LIST) for (const tool of OPERATION_KINDS[k].tools) expect([k, tool in STEP_KINDS]).toEqual([k, true]);
    expect(OPERATION_KIND_LIST.filter((k) => OPERATION_KINDS[k].unitIn === 'Sheets' && OPERATION_KINDS[k].unitOut === 'Pcs')).toEqual(['die_cut', 'die_cut_emboss', 'guillotine']);
    expect([operationKindOf('Die-cut'), operationKindOf(' spot uv '), operationKindOf('die_cut_emboss')]).toEqual(['die_cut', 'spot_uv', 'die_cut_emboss']);
    expect(refusal(() => operationKindOf(''))).toMatch(/^An operation is one of: sheeting, printing/);
  });

  test('a machine type\'s usual operations (the current app\'s types), a first guess', () => {
    expect([
      'Printing Machine', 'Plate Making Machine', 'Die Cutting Machine', 'Lamination Machine', 'Pesting Machine', 'Coating Machine', 'Cutting', 'Folder Gluer', 'Foil stamping', null,
    ].map(kindsForMachineType)).toEqual([
      ['printing'], [], ['die_cut', 'die_cut_emboss'], ['lamination'], ['pasting'], ['coating'], ['sheeting', 'guillotine'], ['pasting', 'folding'], ['foil'], [],
    ]);
  });

  test('a routing\'s steps: numbered in order, flags true or false only', () => {
    expect(routingStepsOf([{ operation: 'printing', required: true }, { operation: 'die-cut', mayRunOutside: true, workCentreId: 'x' }, { operation: 'packing' }])).toEqual([
      { seq: 1, operation: 'printing', required: true, workCentreId: null, mayRunOutside: false },
      { seq: 2, operation: 'die_cut', required: false, workCentreId: 'x', mayRunOutside: true },
      { seq: 3, operation: 'packing', required: false, workCentreId: null, mayRunOutside: false },
    ]);
    expect(refusal(() => routingStepsOf('printing'))).toBe('A routing has at least one step');
    expect(refusal(() => routingStepsOf([{ operation: 'sheeting' }, { operation: 'coating' }, { operation: 'printing' }]))).toBeNull();
    expect(refusal(() => routingStepsOf([{ operation: 'printing' }, { operation: 'sheeting' }]))).toMatch(/^Sheeting can't come after Printing/);
  });
});

describe('what a job asks (its SOBs: the Job Card\'s process)', () => {
  test('one carton: sheeting (cut 2), printing and coating on the front, die-cut, stripping, pasting, packing', () => {
    const job = { paperCut: 2, sobs: [sob(1, { front: side({ colors: cmyk, coatingIds: ['drip-off'] }), finishing: { dieCut: true, pestingId: 'side' } })] };
    expect(operationsAsked(job)).toEqual({
      operations: [
        { operation: 'sheeting', sides: [], sobIds: [] }, { operation: 'printing', sides: ['front'], sobIds: ['sob-1'] }, { operation: 'coating', sides: ['front'], sobIds: ['sob-1'] },
        { operation: 'die_cut', sides: [], sobIds: ['sob-1'] }, { operation: 'stripping', sides: [], sobIds: ['sob-1'] }, { operation: 'pasting', sides: [], sobIds: ['sob-1'] },
        { operation: 'packing', sides: [], sobIds: ['sob-1'] },
      ],
      clashes: [],
    });
  });

  test('both sides printed, the back laminated; emboss with die-cut is one pass; cutting without a die is the guillotine; folding and binding', () => {
    const both = operationsAsked({ paperCut: 1, sobs: [sob(1, { processSide: 'both', back: side({ colors: { ...cmyk, c: false }, laminationIds: ['matt'] }), finishing: { dieCutEmboss: true, folding: true } })] });
    expect(both.operations.map((o) => [o.operation, o.sides])).toEqual([['printing', ['front', 'back']], ['lamination', ['back']], ['die_cut_emboss', []], ['stripping', []], ['folding', []], ['packing', []]]);
    const label = operationsAsked({ paperCut: 1, sobs: [sob(1, { front: side({ colors: cmyk, foils: true, spotUv: true }), finishing: { cutting: true, emboss: true, bindingId: 'pin' } })] });
    expect(label.operations.map((o) => o.operation)).toEqual(['printing', 'foil', 'spot_uv', 'emboss', 'guillotine', 'binding', 'packing']);
    // A side not printed (front only) asks nothing of the back
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, { back: side({ colors: cmyk, laminationIds: ['matt'] }) })] }).operations.map((o) => o.operation)).toEqual(['printing', 'packing']);
  });

  test('a ganged sheet: printing may differ; one sheet finish and one way of cutting (else a clash, said); piece operations run for the rows that ask them', () => {
    const ok = operationsAsked({ paperCut: 1, sobs: [
      sob(1, { front: side({ colors: cmyk, laminationIds: ['matt'] }), finishing: { dieCut: true, pestingId: 'side' } }),
      sob(2, { front: side({ colors: { ...cmyk, pantone: true }, pantoneInkIds: ['186c'], laminationIds: ['matt'] }), finishing: { dieCut: true } }),
    ] });
    expect(ok.clashes).toEqual([]);
    expect(ok.operations.find((o) => o.operation === 'pasting')?.sobIds).toEqual(['sob-1']);
    expect(ok.operations.find((o) => o.operation === 'lamination')?.sobIds).toEqual(['sob-1', 'sob-2']);
    const clash = operationsAsked({ paperCut: 1, sobs: [
      sob(1, { front: side({ colors: cmyk, laminationIds: ['matt'] }), finishing: { dieCut: true } }),
      sob(2, { front: side({ colors: cmyk, laminationIds: ['gloss'] }) }),
      sob(3, { front: side({ colors: cmyk }), finishing: { dieCut: true } }),
    ] });
    expect(clash.clashes).toEqual([
      'Lamination on the front: SOB-1, SOB-2 have it, SOB-3 not (one sheet takes one finish)',
      'Die-cut: asked by SOB-1, SOB-3, not by SOB-2 (one sheet is cut one way)',
    ]);
    const finishes = operationsAsked({ paperCut: 1, sobs: [sob(1, { front: side({ colors: cmyk, laminationIds: ['matt'] }) }), sob(2, { front: side({ colors: cmyk, laminationIds: ['gloss'] }) })] });
    expect(finishes.clashes).toEqual(['Lamination on the front: SOB-1, SOB-2 ask different ones (one sheet takes one finish)']);
  });
});
