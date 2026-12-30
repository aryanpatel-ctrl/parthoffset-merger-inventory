/** The job's details on the Job Plan and the steps after it (owner 2026-12-26: the good parts of the old Job Card) */
import { describe, expect, test } from 'vitest';
import { cmOf, colourWords, operationFacts, OperationSource, overallOf, percentOf, sideDetails } from '../../src/modules/manufacturing/domain/job-details-rules';
import { saysNone } from '../../src/modules/masters/domain/process-option-rules';

const options = new Map([['drip', { name: 'Drip Off', needsPlate: true }], ['gloss', { name: 'Gloss Varnish', needsPlate: false }], ['matt', { name: 'Matt', needsPlate: false }]]);
const inks = new Map([['p485', 'Pantone 485 C']]);
const colors = { c: true, m: true, y: true, k: true, pantone: true };

describe('one side of the job', () => {
  test('its colours with the Pantones counted, a plate each; only a coating that needs a plate counts one', () => {
    const s = sideDetails({ colors, pantoneInkIds: ['p485'], coatingIds: ['drip', 'gloss'], laminationIds: ['matt'], foils: true, foilsDetails: [] }, options, inks);
    expect(s).toMatchObject({ used: true, colourCount: 5, printingPlates: 5, coatings: ['Drip Off', 'Gloss Varnish'], coatingPlates: 1, laminations: ['Matt'], foils: ['Yes'], spotUv: false });
    expect(colourWords(s)).toBe('5 (C M Y K + Pantone 485 C)');
  });
  test('a coating the master calls "No" is no coating: not shown, no plate, the side not used for it', () => {
    const none = new Map([['no', { name: 'No', needsPlate: true }]]);
    expect(sideDetails({ coatingIds: ['no'] }, none, inks)).toMatchObject({ used: false, coatings: [], coatingPlates: 0 });
    expect(['No', ' none ', 'NA', 'n/a', 'Nil', '-'].every(saysNone)).toBe(true);
    expect(['Gloss', 'Nova Matt', 'No. 5 Varnish'].some(saysNone)).toBe(false);
  });
  test('a Pantone not named still prints; an option gone from the master says so; nothing asked is not used', () => {
    expect(sideDetails({ colors }, options, inks).pantones).toEqual(['Pantone (ink not named)']);
    expect(sideDetails({ coatingIds: ['gone'] }, options, inks).coatings).toEqual(['removed from the master']);
    expect(sideDetails(null, options, inks)).toMatchObject({ used: false, colourCount: 0 });
    expect(colourWords(sideDetails(null, options, inks))).toBe('');
  });
});

test('inches in centimetres', () => {
  expect([cmOf('18x23'), cmOf('20 X 30.5'), cmOf('A4'), cmOf(null)]).toEqual(['45.72 x 58.42', '50.8 x 77.47', null, null]);
});

describe('what one operation reads', () => {
  const source: OperationSource = {
    front: sideDetails({ colors, pantoneInkIds: ['p485'], coatingIds: ['drip'], laminationIds: ['matt'] }, options, inks), back: sideDetails(null, options, inks),
    processes: { dieCut: true, emboss: ['Blind'], dieCutEmboss: false, pasting: 'Side', backToBackPasting: false, windowPasting: true, cutting: false, folding: false, binding: [], other: [] },
    paper: 'SBS 300', sheetSize: '18x23', ups: 4, boxStyles: ['RTE'], sizesMm: ['10 x 20 x 30'], machine: null, paperSize: '36x23', paperCut: '2', trimWaste: '5 mm',
  };
  const labels = (op: string) => operationFacts(op, source).map((f) => f.label);
  test('only its own details, and nothing for a side that asks nothing', () => {
    expect(operationFacts('sheeting', source)).toEqual([
      { label: 'Paper', value: 'SBS 300' }, { label: 'Paper size (inch)', value: '36x23' }, { label: 'Paper cut', value: '2' }, { label: 'Job sheet size (inch)', value: '18x23' }, { label: 'Trim waste', value: '5 mm' }]);
    expect(labels('printing')).toEqual(['Front colours', 'Front plates', 'Paper', 'Sheet size (inch)']);
    expect(labels('coating')).toEqual(['Front coating', 'Front coating plates', 'Paper', 'Sheet size (inch)']);
    expect(labels('lamination')).toEqual(['Front lamination', 'Paper', 'Sheet size (inch)']);
    expect(labels('die_cut')).toEqual(['UPS', 'Paper', 'Sheet size (inch)', 'Box style', 'Size (mm)']);
    expect(labels('pasting')).toEqual(['Pasting', 'Window pasting', 'Box style', 'Size (mm)']);
    expect(labels('packing')).toEqual(['Box style', 'Size (mm)']);
  });
});

test('a share is never 100 before all of it, never 0 once some of it', () => {
  expect([percentOf(0, 10), percentOf(1, 100000), percentOf(99999, 100000), percentOf(10, 10), percentOf(12, 10), percentOf(5, 0)]).toEqual([0, 1, 99, 100, 100, 0]);
  const s = (percent: number) => ({ key: 'a', label: 'a', percent, says: '' });
  expect([overallOf([]), overallOf([s(100), s(0)]), overallOf([s(100), s(100)]), overallOf([...Array(200).fill(s(100)), s(99)])]).toEqual([0, 50, 100, 99]);
});
