import { BUILT_IN_CATALOGUE } from '../../src/modules/masters/domain/operations';
/** A Job Card's operations planned from its routing and its SOBs (no database; M1b) */
import { describe, expect, test } from 'vitest';
import { PlanInput, placedSteps, planOperations, PlanStep, PlanWorkCentre } from '../../src/modules/production/domain/operations-plan';

const side = (over: Record<string, unknown> = {}) => ({ colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkIds: [], coatingIds: [], laminationIds: [], foils: false, spotUv: false, ...over });
const cmyk = { c: true, m: true, y: true, k: true, pantone: true };
const wc = (id: string, over: Partial<PlanWorkCentre> = {}): PlanWorkCentre => ({
  id, name: id, outside: false, supplierId: null, operationKinds: [], maxColours: null, speedPerHour: null, makeReadyMinutes: null, makeReadyWasteSheets: null, runningWastePct: null, ...over,
});
const step = (seq: number, operation: PlanStep['operation'], over: Partial<PlanStep> = {}): PlanStep => ({ seq, operation, required: false, workCentreId: null, mayRunOutside: false, ...over });

const carton = (): PlanInput => {
  const steps = [
    step(1, 'sheeting', { workCentreId: 'cutter' }), step(2, 'printing', { workCentreId: 'press' }), step(3, 'lamination', { workCentreId: 'lam' }),
    step(4, 'die_cut', { workCentreId: 'bobst' }), step(5, 'stripping', { workCentreId: 'strip' }), step(6, 'pasting', { workCentreId: 'gluer' }), step(7, 'packing', { workCentreId: 'pack', required: true }),
  ];
  return {
    cardNumber: 'JC-1', paperCut: 2, paperSheets: 1300, printingSheets: 2600, kinds: BUILT_IN_CATALOGUE,
    process: {
      paperCut: 2,
      sobs: [
        // Front: C, M, Y, K and two Pantones (6 colours) on a 4-colour press: two passes; the back black, laminated
        { sobId: 's1', sobNumber: 'SOB-1', processSide: 'both', front: side({ colors: cmyk, pantoneInkIds: ['186c', '032c'] }), back: side({ colors: { k: true }, laminationIds: ['matt'] }), finishing: { dieCut: true, pestingId: 'side' } },
        { sobId: 's2', sobNumber: 'SOB-2', processSide: 'both', front: side({ colors: cmyk, pantoneInkIds: ['186c'] }), back: side({ colors: { k: true }, laminationIds: ['matt'] }), finishing: { dieCut: true } },
      ],
    },
    rows: [
      { sobId: 's1', sobNumber: 'SOB-1', ups: 4, productionQty: 10000, routing: { id: 'r', steps }, routingName: 'Box' },
      { sobId: 's2', sobNumber: 'SOB-2', ups: 2, productionQty: 5000, routing: { id: 'r', steps }, routingName: 'Box' },
    ],
    workCentres: new Map([
      ['cutter', wc('cutter', { makeReadyWasteSheets: 0 })],
      ['press', wc('press', { maxColours: 4, speedPerHour: 8000, makeReadyMinutes: 30, makeReadyWasteSheets: 20, runningWastePct: 1 })],
      ['lam', wc('lam', { makeReadyWasteSheets: 10, runningWastePct: 0.5 })],
      ['bobst', wc('bobst', { makeReadyWasteSheets: 30, runningWastePct: 0.5, speedPerHour: 5000, makeReadyMinutes: 45 })],
      ['strip', wc('strip')], ['gluer', wc('gluer', { makeReadyWasteSheets: 50, runningWastePct: 1, speedPerHour: 20000 })], ['pack', wc('pack')],
    ]),
  };
};

/**
 * The owner's Option B: Melaclean laminated, Eye Glow not, on one sheet. Shared printing once, then Gang separation, then a
 * stream each, on the separated sheets: 2 from a printed sheet, 4 UPS on a printed sheet, so 2 on a separated one
 */
const ganged = (): PlanInput => {
  const input = carton();
  const steps = [
    step(1, 'sheeting', { workCentreId: 'cutter' }), step(2, 'printing', { workCentreId: 'press' }), step(3, 'gang_separation', { workCentreId: 'guillotine' }), step(4, 'lamination', { workCentreId: 'lam' }),
    step(5, 'die_cut', { workCentreId: 'bobst' }), step(6, 'stripping', { workCentreId: 'strip' }), step(7, 'pasting', { workCentreId: 'gluer' }), step(8, 'packing', { workCentreId: 'pack', required: true }),
  ];
  const finishing = { dieCut: true, pestingId: 'side' };
  input.process = { paperCut: 2, sobs: [
    { sobId: 's1', sobNumber: 'SOB-1', processSide: 'front', front: side({ colors: { c: true, m: true, y: true, k: true }, laminationIds: ['matt'] }), back: side(), finishing },
    { sobId: 's2', sobNumber: 'SOB-2', processSide: 'front', front: side({ colors: { c: true, m: true, y: true, k: true } }), back: side(), finishing },
  ] };
  input.rows = [
    { sobId: 's1', sobNumber: 'SOB-1', ups: 4, productionQty: 5000, routing: { id: 'r', steps }, routingName: 'Melaclean', separatedPerParent: 2 },
    { sobId: 's2', sobNumber: 'SOB-2', ups: 4, productionQty: 5000, routing: { id: 'r', steps }, routingName: 'Eye Glow', separatedPerParent: 2 },
  ];
  input.printingMachineId = 'press';
  input.workCentres.set('guillotine', wc('guillotine'));
  input.workCentres.set('lam', wc('lam'));
  input.workCentres.set('bobst', wc('bobst'));
  input.workCentres.set('gluer', wc('gluer'));
  input.workCentres.set('press', wc('press', { maxColours: 4, operationKinds: ['printing'] }));
  input.paperSheets = 1300;
  input.printingSheets = 1250;
  return input;
};

describe('a ganged sheet, separated into its products', () => {
  test('shared steps once, Gang separation, then each product its own stream: only Melaclean is laminated', () => {
    const { operations, blocks } = planOperations(ganged());
    expect(blocks).toEqual([]);
    expect(operations.map((o) => [o.operation, o.sobId])).toEqual([
      ['sheeting', null], ['printing', null], ['gang_separation', null],
      ['lamination', 's1'], ['die_cut', 's1'], ['stripping', 's1'], ['pasting', 's1'], ['packing', 's1'],
      ['die_cut', 's2'], ['stripping', 's2'], ['pasting', 's2'], ['packing', 's2'],
    ]);
    expect(operations.filter((o) => o.operation === 'printing')).toHaveLength(1);
  });

  test('quantities follow the separated sheets: each stream starts on 2 × the printed sheets and gives UPS ÷ 2 a separated sheet', () => {
    const { operations } = planOperations(ganged());
    const of = (op: string, sob: string | null) => operations.find((o) => o.operation === op && o.sobId === sob);
    expect([of('printing', null)?.plannedOut, of('gang_separation', null)?.plannedIn, of('gang_separation', null)?.plannedOut]).toEqual([1250, 1250, 1250]);
    expect(of('lamination', 's1')?.plannedIn).toBe(2500);
    expect([of('die_cut', 's1')?.plannedIn, of('die_cut', 's1')?.plannedOut, of('die_cut', 's1')?.unitOut]).toEqual([2500, 5000, 'Pcs']);
    expect([of('die_cut', 's2')?.plannedIn, of('packing', 's2')?.plannedOut]).toEqual([2500, 5000]);
  });

  test('a routing with no Gang separation step says so; a row with no separated sheet stays one sheet, as before', () => {
    const input = ganged();
    input.rows = input.rows.map((r) => ({ ...r, routing: { id: 'r', steps: (r.routing as { steps: PlanStep[] }).steps.filter((x) => x.operation !== 'gang_separation') } }));
    expect(planOperations(input).blocks).toContain("Melaclean's routing has no step for Gang separation");
    const plain = ganged();
    plain.rows[1].separatedPerParent = null;
    expect(planOperations(plain).operations.filter((o) => o.operation === 'gang_separation')).toEqual([]);
    expect(planOperations(plain).operations.find((o) => o.operation === 'die_cut')?.sobId).toBeNull();
  });
});

describe('the operations of a Job Card', () => {
  test('a ganged carton: sheeting, printing per side in passes, the back laminated, die-cut into each SOB\'s pieces, pasting for the SOB that asks it, packing for each', () => {
    const { operations, blocks } = planOperations(carton());
    expect(blocks).toEqual([]);
    expect(operations.map((o) => [o.seq, o.operation, o.side, o.pass, o.sobId, o.colours])).toEqual([
      [1, 'sheeting', null, 1, null, null],
      // Front: 6 colours on a 4-colour press = 4 + 2; back: 1 colour
      [2, 'printing', 'front', 1, null, 4], [3, 'printing', 'front', 2, null, 2], [4, 'printing', 'back', 1, null, 1],
      [5, 'lamination', 'back', 1, null, null],
      [6, 'die_cut', null, 1, null, null],
      [7, 'stripping', null, 1, 's1', null], [8, 'pasting', null, 1, 's1', null], [9, 'packing', null, 1, 's1', null],
      [10, 'stripping', null, 1, 's2', null], [11, 'packing', null, 1, 's2', null],
    ]);
    // The quantities flow: 1,300 paper sheets × cut 2 = 2,600; each print pass 20 sheets per plate + 1 %; ...
    const q = operations.map((o) => [o.operation, o.plannedIn, o.allowance, o.plannedOut]);
    expect(q[0]).toEqual(['sheeting', 1300, 0, 2600]);
    expect(q[1]).toEqual(['printing', 2600, 106, 2494]); // 20 × 4 plates + 26
    expect(q[2]).toEqual(['printing', 2494, 65, 2429]); // 20 × 2 + 24.94 → 65
    expect(q[3]).toEqual(['printing', 2429, 44, 2385]); // 20 × 1 + 24.29 → 44
    expect(q[4]).toEqual(['lamination', 2385, 22, 2363]); // 10 + 11.925 → 22
    // The die-cut: 2,363 − (30 + 11.8 → 42) = 2,321 good sheets × 6 UPS = 13,926 pieces
    expect(q[5]).toEqual(['die_cut', 2363, 42, 13926]);
    // SOB-1's pieces: 2,321 × 4 = 9,284; SOB-2's: 2,321 × 2 = 4,642
    expect(operations[6].plannedIn).toBe(9284);
    expect(operations[7]).toMatchObject({ operation: 'pasting', plannedIn: 9284, allowance: 143, plannedOut: 9141 }); // 50 + 92.84
    expect(operations[9].plannedIn).toBe(4642);
    // Minutes from the machine: make-ready and run (2,600 sheets at 8,000 an hour = 19.5 minutes)
    expect([operations[1].setupMinutes, operations[1].runMinutes]).toEqual([30, 19.5]);
    // The tools each waits for
    expect([operations[1].toolSteps, operations[5].toolSteps, operations[4].toolSteps]).toEqual([['printing_plate'], ['die_drawing'], []]);
  });

  test('refused at release: an operation asked that the routing lacks, a row without a routing, a step without its machine', () => {
    const input = carton();
    // Foil on SOB-1's front; the routing has no foil step
    input.process.sobs[0].front = side({ colors: cmyk, foils: true });
    input.rows[1].routing = null;
    input.rows[1].routingName = 'Label';
    input.workCentres.delete('lam');
    const { blocks } = planOperations(input);
    expect(blocks).toEqual([
      'SOB-2: Label has no active routing at this plant',
      "Box's routing has no step for Foil stamping (asked by its SOB): add it to the routing first",
      'Lamination (back): no machine or job worker (set it on the Process Master)',
    ]);
  });

  test('a required step runs though the SOB does not ask it; a step listed twice runs twice; no machine colours: one pass', () => {
    const input = carton();
    const steps: PlanStep[] = [step(1, 'printing', { workCentreId: 'old' }), step(2, 'coating', { workCentreId: 'coater', required: true }), step(3, 'coating', { workCentreId: 'coater', required: true }), step(4, 'packing', { workCentreId: 'pack' })];
    input.rows = [{ ...input.rows[0], routing: { id: 'r', steps } }];
    input.process.sobs = [input.process.sobs[0]];
    input.workCentres.set('old', wc('old')).set('coater', wc('coater'));
    const { operations, blocks } = planOperations(input);
    // The SOB asks sheeting (its cut of 2), lamination, a die-cut, stripping and pasting the routing lacks: each said
    expect(blocks).toEqual([
      "Box's routing has no step for Sheeting (asked by its SOB): add it to the routing first",
      "Box's routing has no step for Lamination (asked by its SOB): add it to the routing first", "Box's routing has no step for Die-cut (asked by its SOB): add it to the routing first",
      "Box's routing has no step for Stripping (asked by SOB-1): add it to the routing first", "Box's routing has no step for Pasting (asked by SOB-1): add it to the routing first",
    ]);
    expect(operations.map((o) => [o.operation, o.side, o.pass])).toEqual([
      ['printing', 'front', 1], ['printing', 'back', 1], ['coating', 'front', 1], ['coating', 'front', 1], ['packing', null, 1],
    ]);
  });

  test('a machine without its own figures takes the standard values (its plant\'s, else every plant\'s); its own figure wins; the estimates are said', () => {
    const input = carton();
    // The press keeps its own colours and speed only; the laminator has no figures at all
    input.workCentres.set('press', wc('press', { maxColours: 4, speedPerHour: 8000 })).set('lam', wc('lam'));
    input.plantId = 'ahd';
    input.standards = [
      { operation: 'printing', plantId: null, source: 'estimate', speedPerHour: 7000, makeReadyMinutes: 30, makeReadyWaste: 25, runningWastePct: 1 },
      { operation: 'lamination', plantId: null, source: 'estimate', speedPerHour: 2500, makeReadyMinutes: 15, makeReadyWaste: 10, runningWastePct: 0.5 },
      // The factory's own figure for Ahmedabad's lamination waste
      { operation: 'lamination', plantId: 'ahd', source: 'factory', speedPerHour: null, makeReadyMinutes: null, makeReadyWaste: 12, runningWastePct: null },
    ];
    const { operations } = planOperations(input);
    const print = operations[1];
    // 25 sheets per plate × 4 plates + 1 % of 2,600 = 126; minutes from the press's own speed (8,000 an hour)
    expect([print.allowance, print.setupMinutes, print.runMinutes, print.estimates]).toEqual([126, 30, 19.5, ['make-ready time', 'make-ready waste', 'running waste']]);
    const lam = operations.find((o) => o.operation === 'lamination');
    // Ahmedabad's 12 (the factory's, not listed) + 0.5 % of what came in
    expect([lam?.allowance, lam?.estimates]).toEqual([12 + Math.round(((lam?.plannedIn ?? 0) * 0.5) / 100), ['speed', 'make-ready time', 'running waste']]);
    // The cutter's own figure (0 waste) and no standard for sheeting: nothing estimated
    expect(operations[0].estimates).toEqual([]);
  });
});

describe('where a step runs: found from what each place does (owner 2026-11-05)', () => {
  const places = [{ id: 'laminator', operationKinds: ['lamination'], outside: false }, { id: 'max-foil', operationKinds: ['lamination', 'foil'], outside: true }, { id: 'press', operationKinds: ['printing'], outside: false }];

  test('a step with no machine takes ours before a job worker\'s, may run outside when a job worker does it; nothing runs it: none; its own machine stays; the press is the job\'s', () => {
    const [lamination, foil, uv, own, press] = placedSteps([step(1, 'lamination'), step(2, 'foil'), step(3, 'spot_uv'), step(4, 'lamination', { workCentreId: 'other' }), step(5, 'printing')], places);
    expect(lamination).toMatchObject({ workCentreId: 'laminator', mayRunOutside: true });
    expect(foil).toMatchObject({ workCentreId: 'max-foil', mayRunOutside: true });
    expect(uv).toMatchObject({ workCentreId: null, mayRunOutside: false });
    expect(own).toMatchObject({ workCentreId: 'other', mayRunOutside: true });
    expect(press).toMatchObject({ workCentreId: null, mayRunOutside: false });
  });

  test('a category\'s or product\'s routing, saying no place, runs where the Process Master normally sends it; a place no longer running it is not taken', () => {
    const normally = [step(1, 'lamination', { workCentreId: 'max-foil' }), step(2, 'foil', { workCentreId: 'closed' })];
    const [lamination, foil, own] = placedSteps([step(1, 'lamination'), step(2, 'foil'), step(3, 'lamination', { workCentreId: 'laminator' })], places, normally);
    expect(lamination).toMatchObject({ workCentreId: 'max-foil', mayRunOutside: true });
    expect(foil).toMatchObject({ workCentreId: 'max-foil' });
    expect(own).toMatchObject({ workCentreId: 'laminator' });
  });
});
