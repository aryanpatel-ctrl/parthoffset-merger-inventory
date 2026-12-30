/** The operations a job runs through (no database): the fixed list, a machine type's usual ones, what a job's SOBs ask */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { ALWAYS_ON_CODES, OPERATION_CODES } from '../../src/db/schema/production-masters';
import { STEP_KINDS } from '../../src/modules/process-steps/domain/process-step-rules';
import { ALWAYS_ON, BACK_TO_BACK, BUILT_IN_CATALOGUE, calculatedMaterial, isKeptTool, kindsForMachineType, OperationCatalogue, OPERATION_KIND_LIST, OPERATION_KINDS, operationKindOf, operationsAsked, ProcessAsked, routingStepsOf } from '../../src/modules/masters/domain/operations';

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
    expect(routingStepsOf(on('printing', 'gang_separation', 'lamination', 'die_cut'), BUILT_IN_CATALOGUE).map((s) => s.operation)).toEqual(['printing', 'gang_separation', 'lamination', 'die_cut']);
    expect(OPERATION_KIND_LIST.indexOf('gang_separation')).toBe(OPERATION_KIND_LIST.indexOf('lamination') - 1);
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1), sob(2)] }, BUILT_IN_CATALOGUE).operations.map((o) => o.operation)).not.toContain('gang_separation');
  });
  test('runs once, after the printing, and no routing can require it of every job', () => {
    expect(() => routingStepsOf(on('gang_separation', 'printing'), BUILT_IN_CATALOGUE)).toThrow(/comes after printing/);
    expect(() => routingStepsOf(on('printing', 'gang_separation', 'gang_separation'), BUILT_IN_CATALOGUE)).toThrow(/runs once/);
    expect(() => routingStepsOf([{ operation: 'printing' }, { operation: 'gang_separation', required: true }], BUILT_IN_CATALOGUE)).toThrow(/can't be required/);
  });
  test('after the sheet is made into pieces it can\'t come: the stages hold', () => {
    expect(() => routingStepsOf(on('die_cut', 'gang_separation'), BUILT_IN_CATALOGUE)).toThrow(/can't come after/);
  });
});

describe('the fixed list', () => {
  test('the database knows the same codes; each tool is a process step\'s kind; the stages run in order', () => {
    expect([...OPERATION_CODES]).toEqual(OPERATION_KIND_LIST);
    // The Operation master's check keeps the ones the flow can't do without active (0214)
    expect([...ALWAYS_ON_CODES].sort()).toEqual(Object.keys(ALWAYS_ON).sort());
    for (const k of OPERATION_KIND_LIST) for (const tool of OPERATION_KINDS[k].tools) expect([k, tool in STEP_KINDS]).toEqual([k, true]);
    expect(OPERATION_KIND_LIST.filter((k) => OPERATION_KINDS[k].unitIn === 'Sheets' && OPERATION_KINDS[k].unitOut === 'Pcs')).toEqual(['die_cut', 'die_cut_emboss', 'guillotine', 'blanking']);
    expect([operationKindOf('Die-cut', BUILT_IN_CATALOGUE), operationKindOf(' spot uv ', BUILT_IN_CATALOGUE), operationKindOf('die_cut_emboss', BUILT_IN_CATALOGUE)]).toEqual(['die_cut', 'spot_uv', 'die_cut_emboss']);
    expect(refusal(() => operationKindOf('', BUILT_IN_CATALOGUE))).toMatch(/^An operation is one of: sheeting, printing/);
  });

  test('a machine type\'s usual operations (the current app\'s types), a first guess', () => {
    expect([
      'Printing Machine', 'Plate Making Machine', 'Die Cutting Machine', 'Lamination Machine', 'Pesting Machine', 'Coating Machine', 'Cutting', 'Folder Gluer', 'Foil stamping', null,
    ].map(kindsForMachineType)).toEqual([
      ['printing'], [], ['die_cut', 'die_cut_emboss'], ['lamination'], ['pasting'], ['coating'], ['sheeting', 'guillotine'], ['pasting', 'folding'], ['foil'], [],
    ]);
  });

  test('a routing\'s steps: numbered in order, flags true or false only', () => {
    expect(routingStepsOf([{ operation: 'printing', required: true }, { operation: 'die-cut', mayRunOutside: true, workCentreId: 'x' }, { operation: 'packing' }], BUILT_IN_CATALOGUE)).toEqual([
      { seq: 1, operation: 'printing', required: true, workCentreId: null, mayRunOutside: false },
      { seq: 2, operation: 'die_cut', required: false, workCentreId: 'x', mayRunOutside: true },
      { seq: 3, operation: 'packing', required: false, workCentreId: null, mayRunOutside: false },
    ]);
    expect(refusal(() => routingStepsOf('printing', BUILT_IN_CATALOGUE))).toBe('A routing has at least one step');
    expect(refusal(() => routingStepsOf([{ operation: 'sheeting' }, { operation: 'coating' }, { operation: 'printing' }], BUILT_IN_CATALOGUE))).toBeNull();
    expect(refusal(() => routingStepsOf([{ operation: 'printing' }, { operation: 'sheeting' }], BUILT_IN_CATALOGUE))).toMatch(/^Sheeting can't come after Printing/);
  });
});

describe('what a job asks (its SOBs: the Job Card\'s process)', () => {
  test('one carton: sheeting (cut 2), printing and coating on the front, die-cut, stripping, pasting, packing', () => {
    const job = { paperCut: 2, sobs: [sob(1, { front: side({ colors: cmyk, coatingIds: ['drip-off'] }), finishing: { dieCut: true, pestingId: 'side' } })] };
    expect(operationsAsked(job, BUILT_IN_CATALOGUE)).toEqual({
      operations: [
        { operation: 'sheeting', sides: [], sobIds: [] }, { operation: 'printing', sides: ['front'], sobIds: ['sob-1'] }, { operation: 'coating', sides: ['front'], sobIds: ['sob-1'] },
        { operation: 'die_cut', sides: [], sobIds: ['sob-1'] }, { operation: 'stripping', sides: [], sobIds: ['sob-1'] }, { operation: 'pasting', sides: [], sobIds: ['sob-1'] },
        { operation: 'packing', sides: [], sobIds: ['sob-1'] },
      ],
      clashes: [],
      off: [],
    });
  });

  test('both sides printed, the back laminated; emboss with die-cut is one pass; cutting without a die is the guillotine; folding and binding', () => {
    const both = operationsAsked({ paperCut: 1, sobs: [sob(1, { processSide: 'both', back: side({ colors: { ...cmyk, c: false }, laminationIds: ['matt'] }), finishing: { dieCutEmboss: true, folding: true } })] }, BUILT_IN_CATALOGUE);
    expect(both.operations.map((o) => [o.operation, o.sides])).toEqual([['printing', ['front', 'back']], ['lamination', ['back']], ['die_cut_emboss', []], ['stripping', []], ['folding', []], ['packing', []]]);
    const label = operationsAsked({ paperCut: 1, sobs: [sob(1, { front: side({ colors: cmyk, foils: true, spotUv: true }), finishing: { cutting: true, emboss: true, bindingId: 'pin' } })] }, BUILT_IN_CATALOGUE);
    expect(label.operations.map((o) => o.operation)).toEqual(['printing', 'foil', 'spot_uv', 'emboss', 'guillotine', 'binding', 'packing']);
    // A side not printed (front only) asks nothing of the back
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, { back: side({ colors: cmyk, laminationIds: ['matt'] }) })] }, BUILT_IN_CATALOGUE).operations.map((o) => o.operation)).toEqual(['printing', 'packing']);
  });

  test('a ganged sheet: printing may differ; one sheet finish and one way of cutting (else a clash, said); piece operations run for the rows that ask them', () => {
    const ok = operationsAsked({ paperCut: 1, sobs: [
      sob(1, { front: side({ colors: cmyk, laminationIds: ['matt'] }), finishing: { dieCut: true, pestingId: 'side' } }),
      sob(2, { front: side({ colors: { ...cmyk, pantone: true }, pantoneInkIds: ['186c'], laminationIds: ['matt'] }), finishing: { dieCut: true } }),
    ] }, BUILT_IN_CATALOGUE);
    expect(ok.clashes).toEqual([]);
    expect(ok.operations.find((o) => o.operation === 'pasting')?.sobIds).toEqual(['sob-1']);
    expect(ok.operations.find((o) => o.operation === 'lamination')?.sobIds).toEqual(['sob-1', 'sob-2']);
    const clash = operationsAsked({ paperCut: 1, sobs: [
      sob(1, { front: side({ colors: cmyk, laminationIds: ['matt'] }), finishing: { dieCut: true } }),
      sob(2, { front: side({ colors: cmyk, laminationIds: ['gloss'] }) }),
      sob(3, { front: side({ colors: cmyk }), finishing: { dieCut: true } }),
    ] }, BUILT_IN_CATALOGUE);
    expect(clash.clashes).toEqual([
      'Lamination on the front: SOB-1, SOB-2 have it, SOB-3 not (one sheet takes one finish)',
      'Die-cut: asked by SOB-1, SOB-3, not by SOB-2 (one sheet is cut one way)',
    ]);
    const finishes = operationsAsked({ paperCut: 1, sobs: [sob(1, { front: side({ colors: cmyk, laminationIds: ['matt'] }) }), sob(2, { front: side({ colors: cmyk, laminationIds: ['gloss'] }) })] }, BUILT_IN_CATALOGUE);
    expect(finishes.clashes).toEqual(['Lamination on the front: SOB-1, SOB-2 ask different ones (one sheet takes one finish)']);
  });
});

describe('the factory\'s own process types (owner 2026-11-17: a new process without a developer)', () => {
  const kinds = new OperationCatalogue([
    { code: 'window_patching', label: 'Window patching', stage: 'piece', perSide: false, usesMaterial: true, active: true },
    { code: 'hot_stamp_gold', label: 'Hot stamp gold', stage: 'sheet', perSide: true, usesMaterial: false, active: true },
    { code: 'braille', label: 'Braille', stage: 'piece', perSide: false, usesMaterial: false, active: false },
  ]);

  test('known like a built-in one, in the floor\'s order: a sheet\'s after the built-in sheet operations, the pieces\' after theirs; an inactive one kept for its label', () => {
    expect(kinds.codes({ activeOnly: true })).toEqual([...OPERATION_KIND_LIST.slice(0, 8), 'hot_stamp_gold', ...OPERATION_KIND_LIST.slice(8, -1), 'window_patching', 'packing']);
    expect(kinds.def('window_patching')).toMatchObject({ label: 'Window patching', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, tools: [], builtIn: false, usesMaterial: true });
    expect(kinds.def('hot_stamp_gold')).toMatchObject({ unitIn: 'Sheets', unitOut: 'Sheets', perSide: true });
    expect([kinds.label('braille'), kinds.label('gone_type'), kinds.def('pasting').usesMaterial]).toEqual(['Braille', 'gone_type', true]);
    expect(operationKindOf('Window patching', kinds)).toBe('window_patching');
    expect(refusal(() => operationKindOf('braille', kinds))).toBe('Braille is inactive (Setup › Process Types): it is not used for new work');
    expect(operationKindOf('braille', kinds, { forNew: false })).toBe('braille');
    expect(refusal(() => operationKindOf('window_patching', BUILT_IN_CATALOGUE))).toMatch(/^An operation is one of: /);
  });

  test('a routing takes it in its stage: a pieces\' operation after the die-cut, never before printing; it may run twice', () => {
    expect(routingStepsOf([{ operation: 'printing' }, { operation: 'die_cut' }, { operation: 'window_patching', required: true }, { operation: 'window_patching' }, { operation: 'packing' }], kinds).map((s) => s.operation))
      .toEqual(['printing', 'die_cut', 'window_patching', 'window_patching', 'packing']);
    expect(refusal(() => routingStepsOf([{ operation: 'window_patching' }, { operation: 'printing' }], kinds))).toMatch(/^Printing can't come after Window patching/);
  });

  test('a SOB asks it by ticking it: a pieces\' one for its rows, a sheet\'s one per printed side and for the whole sheet (a gang where one SOB lacks it clashes); a built-in or unknown code is not asked this way', () => {
    const one = operationsAsked({ paperCut: 1, sobs: [sob(1, { processSide: 'both', finishing: { dieCut: true, otherOperations: ['window_patching', 'hot_stamp_gold', 'pasting', 'no_such_type'] } })] }, kinds);
    expect(one.operations.map((o) => [o.operation, o.sides, o.sobIds])).toEqual([
      ['printing', ['front'], ['sob-1']], ['hot_stamp_gold', ['front', 'back'], ['sob-1']], ['die_cut', [], ['sob-1']], ['stripping', [], ['sob-1']], ['window_patching', [], ['sob-1']], ['packing', [], ['sob-1']],
    ]);
    const gang = operationsAsked({ paperCut: 1, sobs: [sob(1, { finishing: { dieCut: true, otherOperations: ['hot_stamp_gold', 'window_patching'] } }), sob(2, { finishing: { dieCut: true } })] }, kinds);
    expect(gang.clashes).toEqual(['Hot stamp gold: asked by SOB-1, not by SOB-2 (one sheet is cut one way)']);
    expect(gang.operations.find((o) => o.operation === 'window_patching')?.sobIds).toEqual(['sob-1']);
  });
});

describe('what a process needs before it can start (owner 2026-11-19: printing needs paper, ink and a plate)', () => {
  test('the defaults: sheeting paper; printing paper, ink and its plate; die-cut its die; the Job Card reminds only of what no figure gives', () => {
    const d = (k: string) => BUILT_IN_CATALOGUE.def(k);
    expect([d('sheeting').materials, d('sheeting').tools]).toEqual([['paper'], []]);
    expect([d('printing').materials, d('printing').tools]).toEqual([['paper', 'ink'], ['printing_plate']]);
    expect([d('die_cut').materials, d('die_cut').tools, d('die_cut_emboss').tools]).toEqual([[], ['die_drawing'], ['die_drawing', 'emboss']]);
    expect([d('lamination').materials, d('foil').materials, d('foil').tools]).toEqual([['films'], ['other'], ['foils']]);
    // The reminder of the Material for this job box: what the paper and ink figures don't give
    expect(BUILT_IN_CATALOGUE.list().filter((x) => x.usesMaterial).map((x) => x.code)).toEqual(['coating', 'lamination', 'foil', 'pasting']);
    expect([calculatedMaterial('printing', 'ink'), calculatedMaterial('coating', 'ink'), calculatedMaterial('pasting', 'paper')]).toEqual([true, false, true]);
  });

  test('the factory\'s choice replaces the defaults, in the lists\' own order; a custom type has what it was given; the reminder follows', () => {
    const kinds = new OperationCatalogue(
      [{ code: 'window_patching', label: 'Window patching', stage: 'piece', perSide: false, usesMaterial: false, active: true }],
      [
        { code: 'die_cut', materials: [], tools: ['emboss', 'die_drawing'] },
        { code: 'pasting', materials: [], tools: [] },
        { code: 'window_patching', materials: ['films', 'ink'], tools: [] },
        { code: 'printing', materials: ['ink'], tools: [] },
      ],
    );
    expect(kinds.def('die_cut').tools).toEqual(['die_drawing', 'emboss']);
    expect([kinds.def('pasting').usesMaterial, kinds.def('window_patching').materials, kinds.def('window_patching').usesMaterial]).toEqual([false, ['ink', 'films'], true]);
    expect([kinds.def('printing').tools, kinds.def('printing').usesMaterial, kinds.def('lamination').materials]).toEqual([[], false, ['films']]);
  });
});

describe('the factory\'s own process list (owner 2026-11-26: "use this one process list")', () => {
  const kinds = new OperationCatalogue([], [
    { code: 'sheeting', materials: ['paper'], tools: [], label: 'Cutting', active: false },
    { code: 'die_cut', materials: ['other'], tools: ['die_drawing'], label: 'Die cutting' },
    { code: 'die_cut_emboss', materials: [], tools: ['die_drawing', 'emboss'], active: false },
    { code: 'stripping', materials: [], tools: [], active: false },
    { code: 'folding', materials: [], tools: [], active: false },
  ]);

  test('a built-in one under the factory\'s name; one the flow needs stays on the list though it was taken off', () => {
    expect([kinds.label('sheeting'), kinds.def('sheeting').active, kinds.label('die_cut'), kinds.def('die_cut').materials]).toEqual(['Cutting', true, 'Die cutting', ['other']]);
    expect([kinds.def('folding').active, kinds.def('stripping').active, kinds.codes({ activeOnly: true })]).toEqual([false, false, expect.not.arrayContaining(['folding', 'stripping', 'die_cut_emboss'])]);
    expect(refusal(() => operationKindOf('folding', kinds))).toBe('Folding is inactive (Setup › Process Types): it is not used for new work');
  });

  test('off the list: die-cut with emboss runs as the die-cut and the emboss, stripping is left out, folding is named for the SOB to refuse', () => {
    const asked = operationsAsked({ paperCut: 2, sobs: [sob(1, { finishing: { dieCutEmboss: true, folding: true, pestingId: 'side' } })] }, kinds);
    expect(asked.operations.map((o) => o.operation)).toEqual(['sheeting', 'printing', 'emboss', 'die_cut', 'pasting', 'packing']);
    expect(asked.off).toEqual(['Folding']);
    // The built-in list as it was: nothing off
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, { finishing: { dieCutEmboss: true, folding: true } })] }, BUILT_IN_CATALOGUE).off).toEqual([]);
  });

  test('Die-cut and Emboss both ticked (owner 2026-12-02, JOB-021126): a die-cut and an emboss step, unless the die-cut takes the emboss block', () => {
    const both = { finishing: { dieCut: true, emboss: true } };
    // The factory's die-cut takes the die drawing only: the emboss is its own pass
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, both)] }, kinds).operations.map((o) => o.operation)).toEqual(['printing', 'emboss', 'die_cut', 'packing']);
    // A die-cut that takes the emboss block embosses as it cuts: one step
    const embossingDieCut = new OperationCatalogue([], [{ code: 'die_cut', materials: [], tools: ['die_drawing', 'emboss'] }]);
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, both)] }, embossingDieCut).operations.map((o) => o.operation)).not.toContain('emboss');
    // Emboss alone, and Die-cut with emboss (one pass), as before
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, { finishing: { emboss: true } })] }, BUILT_IN_CATALOGUE).operations.map((o) => o.operation)).toContain('emboss');
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, { finishing: { dieCutEmboss: true } })] }, BUILT_IN_CATALOGUE).operations.map((o) => o.operation)).toEqual(expect.arrayContaining(['die_cut_emboss']));
  });

  test('the SOB\'s back to back asks the factory\'s own Back to Back while it is on the list, else a pasting as before', () => {
    const job = { paperCut: 1, sobs: [sob(1, { finishing: { dieCut: true, backToBackPesting: true } })] };
    const withIt = new OperationCatalogue([{ code: BACK_TO_BACK, label: 'Back to Back', stage: 'sheet', perSide: false, usesMaterial: false, active: true }]);
    expect(operationsAsked(job, withIt).operations.map((o) => o.operation)).toEqual(['printing', 'back_to_back', 'die_cut', 'stripping', 'packing']);
    // A side pasting too: both
    expect(operationsAsked({ paperCut: 1, sobs: [sob(1, { finishing: { dieCut: true, backToBackPesting: true, pestingId: 'side' } })] }, withIt).operations.map((o) => o.operation)).toContain('pasting');
    expect(withIt.def(BACK_TO_BACK).askedWhen).toBe('the SOB ticks back to back pesting (or Other processes)');
    const inactive = new OperationCatalogue([{ code: BACK_TO_BACK, label: 'Back to Back', stage: 'sheet', perSide: false, usesMaterial: false, active: false }]);
    for (const kinds of [BUILT_IN_CATALOGUE, inactive]) expect(operationsAsked(job, kinds).operations.map((o) => o.operation)).toEqual(['printing', 'die_cut', 'stripping', 'pasting', 'packing']);
  });

  test('Spot UV\'s film is a kept tool (no pre-press step makes it); the plates, die and blocks are made by their steps', () => {
    expect([isKeptTool('spot_uv_film'), isKeptTool('die_drawing'), isKeptTool('printing_plate')]).toEqual([true, false, false]);
    const kinds = new OperationCatalogue([], [{ code: 'spot_uv', materials: [], tools: ['spot_uv_film'] }]);
    expect(kinds.def('spot_uv').tools).toEqual(['spot_uv_film']);
  });
});
