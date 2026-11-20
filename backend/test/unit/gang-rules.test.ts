import { BUILT_IN_CATALOGUE } from '../../src/modules/masters/domain/operations';
/**
 * A Gang Job's seven checks. A good job passes all of them; each physical wrong fails its own check and stops it; what
 * needs an eye warns and lets it go on. The owner's Melaclean / Eye Glow example gives each product its own stream.
 */
import { describe, expect, test } from 'vitest';
import { GangCheckKey, gangChecks, GangFacts, gangFailures, GangRow, outputOf, streamOf } from '../../src/modules/production/domain/gang-rules';

const row = (orderNumber: string, over: Partial<GangRow> = {}): GangRow => ({
  orderNumber, productName: orderNumber, artworkNumber: `A-${orderNumber}`, artworkApproved: true, revisionMoved: false, gsm: 350, paperType: 'FBB', ups: 4, productionQty: 1000,
  sides: ['front'], colours: { front: { c: true, m: true, y: true, k: true } }, spots: 0, separatedWidthIn: 11, separatedLengthIn: 9, separatedSheetsPerParent: 1, ...over,
});
const plate = (name: string, colour: 'c' | 'm' | 'y' | 'k') => ({ name, kind: 'process' as const, colour, coveragePct: 12, inkedSqm: 0.1 });
const facts = (over: Partial<GangFacts> = {}): GangFacts => ({
  paperName: 'FBB 350', size: { widthIn: 23, lengthIn: 18 }, gsm: 350, paperCut: 1, sheetQuantity: 250,
  machine: { name: 'Komori', maxColours: 6, maxLengthIn: 28, maxWidthIn: 20, minLengthIn: 10, minWidthIn: 8 },
  sides: [{ side: 'front', plates: [plate('Cyan', 'c'), plate('Magenta', 'm'), plate('Yellow', 'y'), plate('Black', 'k')], page: { widthIn: 23, lengthIn: 18 }, warnings: [] }],
  rows: [row('OR-6'), row('OR-7')], clashes: [], ...over,
});
const of = (f: GangFacts, key: GangCheckKey) => gangChecks(f).find((c) => c.key === key) as ReturnType<typeof gangChecks>[number];

describe('the seven checks', () => {
  test('a good job passes all seven, in the document\'s order', () => {
    expect(gangChecks(facts()).map((c) => [c.label, c.state])).toEqual([
      ['Substrate compatibility', 'ok'], ['Parent-sheet dimensions', 'ok'], ['Press compatibility', 'ok'], ['Colour configuration', 'ok'], ['Artwork and imposition', 'ok'], ['Sheet layout', 'ok'], ['Product separation feasibility', 'ok'],
    ]);
    expect(gangFailures(gangChecks(facts()))).toEqual([]);
  });

  test('substrate: two paper types or a GSM that isn\'t the sheet\'s fail', () => {
    expect(of(facts({ rows: [row('OR-6'), row('OR-7', { paperType: 'Art Card' })] }), 'substrate').state).toBe('fail');
    expect(of(facts({ rows: [row('OR-6'), row('OR-7', { gsm: 300 })] }), 'substrate').notes[0]).toBe('OR-7 asks 300 GSM, and FBB 350 is 350 GSM');
  });

  test('sheet: no size fails; a PDF bigger than the sheet warns, as on the Job Sheet', () => {
    expect(of(facts({ size: null }), 'sheet').state).toBe('fail');
    const big = facts();
    big.sides[0].page = { widthIn: 23.3, lengthIn: 18.7 };
    expect(of(big, 'sheet').state).toBe('warn');
  });

  test('press: none chosen, or a sheet it can\'t take, fails; more colours than one pass warns; a Cut can\'t be checked and says so', () => {
    expect(of(facts({ machine: null }), 'press').notes).toEqual(['No press is chosen on the Job Sheet']);
    expect(of(facts({ size: { widthIn: 30, lengthIn: 18 } }), 'press').notes[0]).toBe('Komori takes at most 28 × 20, and the sheet is 30 × 18');
    expect(of(facts({ size: { widthIn: 9, lengthIn: 7 } }), 'press').notes[0]).toContain('takes at least 10 × 8');
    expect(of(facts({ rows: [row('OR-6', { spots: 3 }), row('OR-7')] }), 'press').notes[0]).toBe('The job prints 7 colours on a side and Komori takes 6 in one pass: it needs a second pass');
    expect(of(facts({ paperCut: 2 }), 'press').state).toBe('warn');
    // As the master keeps them: Art Effect 20 by 28 and Komori 28.5 by 40.5 both take a 23 × 18 sheet, whichever side is called the length
    const press = (maxLengthIn: number, maxWidthIn: number, minLengthIn: number, minWidthIn: number) => ({ name: 'Press', maxColours: 6, maxLengthIn, maxWidthIn, minLengthIn, minWidthIn });
    expect(of(facts({ machine: press(20, 28, 10.5, 16) }), 'press').state).toBe('ok');
    expect(of(facts({ machine: press(28.5, 40.5, 15.5, 20.5) }), 'press').state).toBe('ok');
    expect(of(facts({ machine: press(17, 22, 10, 10) }), 'press').state).toBe('fail');
  });

  test('colours: a colour the products ask that the PDF lacks fails; one nobody asks warns', () => {
    const f = facts({ rows: [row('OR-6', { colours: { front: { c: true, m: true, y: true } } }), row('OR-7', { colours: { front: { c: true, m: true, y: true } } })] });
    expect(of(f, 'colours')).toMatchObject({ state: 'warn', notes: ["The front PDF prints Black, which the job doesn't ask"] });
    const short = facts();
    short.sides[0].plates = short.sides[0].plates.filter((p) => p.colour !== 'k');
    expect(of(short, 'colours')).toMatchObject({ state: 'fail', notes: ["The job prints Black on the front, which its PDF doesn't have"] });
  });

  test('artwork: not approved, moved on, or a printed side with no PDF fails', () => {
    expect(of(facts({ rows: [row('OR-6', { artworkApproved: false }), row('OR-7')] }), 'artwork').state).toBe('fail');
    expect(of(facts({ rows: [row('OR-6', { revisionMoved: true }), row('OR-7')] }), 'artwork').notes[0]).toContain('moved to another revision');
    expect(of(facts({ rows: [row('OR-6', { sides: ['front', 'back'] }), row('OR-7')] }), 'artwork').notes).toEqual(['There is no imposed PDF for the back: the shared ink is worked out from it']);
  });

  test('layout: a product that runs over what it needs is said, with its figures', () => {
    expect(of(facts(), 'layout').state).toBe('ok');
    expect(of(facts({ sheetQuantity: 300 }), 'layout').notes[0]).toBe('OR-6 comes off at 1,200 for 1,000 planned: another product sets the sheets');
    expect(outputOf(250, 4)).toBe(1000);
  });

  test('separation: every row needs its size; the stacks must fit together; a finish clash is the streams\' to handle, but coating runs on the press', () => {
    expect(of(facts({ rows: [row('OR-6', { separatedWidthIn: null, separatedLengthIn: null, separatedSheetsPerParent: null }), row('OR-7')] }), 'separation').notes).toEqual(['OR-6 has no separated sheet size on the Job Sheet']);
    expect(of(facts({ rows: [row('OR-6', { separatedWidthIn: 12, separatedLengthIn: 18 }), row('OR-7', { separatedWidthIn: 12, separatedLengthIn: 18 })] }), 'separation').notes[0]).toContain('more than the printed sheet holds');
    expect(of(facts({ clashes: ['Lamination on the front: SOB-1 has it, SOB-2 not (one sheet takes one finish)'] }), 'separation')).toMatchObject({ state: 'warn', notes: ['Lamination on the front: SOB-1 has it, SOB-2 not'] });
    expect(of(facts({ clashes: ['Coating on the front: SOB-1 has it, SOB-2 not (one sheet takes one finish)'] }), 'separation').state).toBe('fail');
  });
});

test('each product has its own stream after shared printing, as the owner\'s example', () => {
  expect(streamOf(['printing', 'lamination', 'die_cut', 'pasting', 'packing'], BUILT_IN_CATALOGUE)).toEqual(['Printing', 'Gang separation', 'Lamination', 'Die-cut', 'Pasting', 'Packing']);
  expect(streamOf(['printing', 'die_cut', 'pasting', 'packing'], BUILT_IN_CATALOGUE)).toEqual(['Printing', 'Gang separation', 'Die-cut', 'Pasting', 'Packing']);
});
