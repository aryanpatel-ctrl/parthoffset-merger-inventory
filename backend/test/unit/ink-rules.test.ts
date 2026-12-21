/**
 * The ink calculator's rules, no database: a plate's name (Pantone, process, a cutting shape), the Kg of a job, the same
 * ink on both sides, a press minimum, printers' marks left out, and where the PDF and the Job Card differ.
 */
import { describe, expect, test } from 'vitest';
import { inWholePacks, packSizeOf } from '../../src/modules/masters/domain/item-types';
import { gsmOfPaper, InkPlate, inkOfPlates, inPrintOrder, kgOfGrams, pantoneNameOf, pantoneNamesOf, plateOf, platesAgainstCard, DEFAULT_INK_RATES, unreadSides, unreadWords } from '../../src/modules/production/domain/ink-rules';
import { plateOfTiff } from '../../src/modules/production/domain/plate-tiff';
import { issueOrderOf, takenFrom } from '../../src/modules/stock/domain/storage-policy-rules';

const ink = (p: InkPlate) => ({ id: `ink-${p.name}`, name: p.name });

describe('plates', () => {
  test('a Pantone by any of its spellings is the ink master\'s name', () => {
    expect(pantoneNameOf('PANTONE 289 C')).toBe('P 289 C');
    expect(pantoneNameOf('Pantone 289 CVC')).toBe('P 289 C');
    expect(pantoneNameOf('PMS 289')).toBe('P 289 C');
    expect(pantoneNameOf('P 289 C')).toBe('P 289 C');
    expect(pantoneNameOf('PANTONE 7527 U')).toBe('P 7527 U');
    expect(pantoneNameOf('PANTONE Cool Gray 4 C')).toBe('P Cool Gray 4 C');
    expect(pantoneNameOf('Dieline')).toBeNull();
    expect(pantoneNameOf('Peach')).toBeNull();
    // Owner 2026-12-12: the letters stuck to the number, and an uncoated reference is the same ink as its C
    expect(pantoneNameOf('Pantone 485C')).toBe('P 485 C');
    expect(pantoneNameOf('PANTONE 877C')).toBe('P 877 C');
    expect(pantoneNameOf('Pantone Black C')).toBe('P Black C');
    expect(pantoneNameOf('PANTONE Reflex Blue C')).toBe('P Reflex Blue C');
    expect(pantoneNamesOf('PANTONE 485 U')).toEqual(['P 485 U', 'P 485 C']);
    expect(pantoneNamesOf('Pantone 485 C')).toEqual(['P 485 C']);
    expect(pantoneNamesOf('Cyan')).toEqual([]);
  });

  test('process, spot, or no ink at all; a Pantone is never taken for a cutting shape', () => {
    expect(plateOf('Cyan', 10, 0.25)).toEqual({ name: 'Cyan', kind: 'process', colour: 'c', coveragePct: 10, inkedSqm: 0.025 });
    expect(plateOf('PANTONE 289 C', 40, 0.25).kind).toBe('spot');
    expect(plateOf('Client Gold', 5, 0.25).kind).toBe('spot');
    for (const n of ['Dieline', 'Die Cut', 'CutContour', 'Crease', 'Spot Varnish', 'UV', 'Foil', 'Registration Marks']) expect([n, plateOf(n, 1, 0.25).kind]).toEqual([n, 'technical']);
    expect(plateOf('PANTONE Cut Blue C', 1, 0.25).kind).toBe('spot');
    // Owner 2026-12-12: whole words only, so a colour named with "die", "cut" or "perf" inside a word stays an ink
    for (const n of ['Diesel Grey', 'Gradient Blue', 'Perfect Red', 'Cutie Pink', 'White', 'Opaque White', 'Silver', 'Metallic Gold']) expect([n, plateOf(n, 1, 0.25).kind]).toEqual([n, 'spot']);
    // and a finishing shape is not taken as an ink
    for (const n of ['Gloss', 'Spot Gloss', 'Coating', 'Lamination', 'Glue', 'Braille', 'Window', 'Info', 'Score', 'Thru-cut', 'Kiss cut', 'Emboss']) expect([n, plateOf(n, 1, 0.25).kind]).toEqual([n, 'technical']);
  });

  test('printed in the order of the press, spots after', () => {
    const order = inPrintOrder(['PANTONE 289 C', 'Black', 'Yellow', 'Cyan', 'Magenta'].map((n) => plateOf(n, 1, 1)));
    expect(order.map((p) => p.name)).toEqual(['Cyan', 'Magenta', 'Yellow', 'Black', 'PANTONE 289 C']);
  });

  test('a plate image: its ink share, either way round', () => {
    // An 8-bit TIFF of 4 pixels, one strip: 4 tags are enough
    const tiff = (photometric: number, pixels: number[]) => {
      const b = Buffer.alloc(8 + 2 + 7 * 12 + 4 + 4);
      b.write('II', 0, 'latin1'); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4); b.writeUInt16LE(7, 8);
      const tags = [[256, 3, 2], [257, 3, 2], [258, 3, 8], [259, 3, 1], [262, 3, photometric], [273, 4, 8 + 2 + 7 * 12 + 4], [279, 4, 4]];
      tags.forEach(([tag, type, value], i) => { const at = 10 + i * 12; b.writeUInt16LE(tag, at); b.writeUInt16LE(type, at + 2); b.writeUInt32LE(1, at + 4); if (type === 3) b.writeUInt16LE(value, at + 8); else b.writeUInt32LE(value, at + 8); });
      pixels.forEach((p, i) => { b[8 + 2 + 7 * 12 + 4 + i] = p; });
      return b;
    };
    expect(plateOfTiff(tiff(1, [255, 255, 255, 0]))).toEqual({ width: 2, height: 2, inkPct: 25 });
    expect(plateOfTiff(tiff(0, [255, 0, 0, 0]))).toEqual({ width: 2, height: 2, inkPct: 25 });
  });
});

describe('the Kg of a job', () => {
  test('sheets × inked m² × g/m² ÷ 1000, up to the whole gram', () => {
    expect(kgOfGrams(1500 * 0.1003 * 1.2)).toBe(0.181);
    expect(kgOfGrams(0.0001)).toBe(0.001);
    expect(kgOfGrams(1000)).toBe(1);
    const job = { sheets: 1500, gsm: 1.2, spotMinimumKg: 0, inkOf: ink, sides: [{ side: 'front' as const, plates: [plateOf('Cyan', 4.53, 0.2656), plateOf('PANTONE 289 C', 37.78, 0.2656)] }] };
    const { rows, lines } = inkOfPlates(job);
    expect(rows.map((r) => [r.plate, r.kg])).toEqual([['Cyan', 0.022], ['PANTONE 289 C', 0.181]]);
    expect(lines.map((l) => l.quantity)).toEqual([0.022, 0.181]);
    expect(lines[1].specification).toBe('1,500 sheets × 0.10034 m² × 1.2 g/m²');
  });

  test('coated, uncoated: the paper sets the g/m²', () => {
    expect(gsmOfPaper('FBB', DEFAULT_INK_RATES)).toBe(1.2);
    expect(gsmOfPaper('maplitho', DEFAULT_INK_RATES)).toBe(2.2);
    expect(gsmOfPaper(null, DEFAULT_INK_RATES)).toBe(1.2);
  });

  test('the same ink on both sides is one line, added before rounding', () => {
    const plates = [plateOf('Black', 2, 0.25)];
    const { lines, rows } = inkOfPlates({ sheets: 1000, gsm: 1.2, spotMinimumKg: 0, inkOf: ink, sides: [{ side: 'front', plates }, { side: 'back', plates }] });
    expect(rows).toHaveLength(2);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ quantity: 0.012, for: ['Black (front)', 'Black (back)'] });
  });

  test('a Pantone asks at least the press minimum, process inks do not', () => {
    const { lines } = inkOfPlates({ sheets: 100, gsm: 1.2, spotMinimumKg: 1, inkOf: ink, sides: [{ side: 'front', plates: [plateOf('Cyan', 50, 0.25), plateOf('PANTONE 289 C', 50, 0.25)] }] });
    expect(lines.map((l) => l.quantity)).toEqual([0.015, 1]);
    expect(lines[1].specification).toContain('press minimum 1 Kg');
  });

  test('printers\' marks are no colour of the job, a cutting shape is said, an ink not found stays on show', () => {
    const plates = [plateOf('Cyan', 0.02, 0.25), plateOf('Black', 10, 0.25), plateOf('Dieline', 1.5, 0.25), plateOf('PANTONE 1 C', 5, 0.25)];
    const { rows, lines, skipped } = inkOfPlates({ sheets: 1000, gsm: 1.2, spotMinimumKg: 0, sides: [{ side: 'front', plates }], inkOf: (p) => (p.kind === 'spot' ? `${p.name} is not in the ink master` : ink(p)) });
    expect(rows.map((r) => [r.plate, r.itemId])).toEqual([['Black', 'ink-Black'], ['PANTONE 1 C', null]]);
    expect(lines.map((l) => l.itemId)).toEqual(['ink-Black']);
    expect(skipped).toEqual(['Dieline (front) is left out: it reads as a cutting or finishing shape, not an ink', 'PANTONE 1 C is not in the ink master']);
  });

  test('no sheets yet: nothing asked, nothing thrown', () => {
    expect(inkOfPlates({ sheets: 0, gsm: 1.2, spotMinimumKg: 0, inkOf: ink, sides: [{ side: 'front', plates: [plateOf('Cyan', 5, 0.25)] }] }).lines[0].quantity).toBe(0);
  });
});

describe('whole packs', () => {
  test('up to the next whole pack, never below the need', () => {
    expect(inWholePacks(0.182, 1)).toBe(1);
    expect(inWholePacks(1, 1)).toBe(1);
    expect(inWholePacks(1.001, 1)).toBe(2);
    expect(inWholePacks(2.1, 1.5)).toBe(3);
    expect(inWholePacks(0.3, 0.1)).toBe(0.3);
  });

  test('only an ink has a pack it is bought in, and only a number is a pack', () => {
    expect(packSizeOf({ itemType: 'ink', attributes: { packing: '1.5' } })).toBe(1.5);
    expect(packSizeOf({ itemType: 'ink', attributes: { packing: '' } })).toBeNull();
    expect(packSizeOf({ itemType: 'ink', attributes: { packing: '1 Kg' } })).toBeNull();
    expect(packSizeOf({ itemType: 'ink', attributes: {} })).toBeNull();
    expect(packSizeOf({ itemType: 'paper', attributes: { packing: '100' } })).toBeNull();
  });
});

describe('the PDF against the Job Card', () => {
  test('each difference is said; marks do not count as a colour', () => {
    const plates = [plateOf('Cyan', 5, 0.25), plateOf('Magenta', 0.01, 0.25)];
    expect(platesAgainstCard('front', plates, { c: true, m: false })).toEqual([]);
    expect(platesAgainstCard('front', plates, { m: true })).toEqual(['The front PDF prints Cyan, which the Job Card doesn\'t ask', 'The Job Card prints Magenta on the front, which its PDF doesn\'t have']);
    // One line a side (owner 2026-12-04), not one a colour
    const cmyk = ['Cyan', 'Magenta', 'Yellow', 'Black'].map((name) => plateOf(name, 40, 0.25));
    expect(platesAgainstCard('back', cmyk, {})).toEqual(['The back PDF prints Cyan, Magenta, Yellow and Black, but the Job Card prints nothing on the back']);
  });
});

describe('a printed side with no PDF read (its ink is estimated, not measured)', () => {
  test('each side its SOBs print with no PDF read, with what prints there; a side read or printing nothing is none', () => {
    const sobs = [{ number: 'SOB-5', front: { colors: { c: true, k: true } }, back: { colors: { k: true } } }, { number: 'SOB-6', front: { colors: {}, pantoneInkIds: ['p1', 'p2'] }, back: null }];
    expect(unreadSides(sobs, { front: true, back: false })).toEqual([{ side: 'back', printed: ['SOB-5: K'] }]);
    expect(unreadWords(unreadSides(sobs, { front: false, back: false }))).toBe('the front has no PDF read (SOB-5: C K, SOB-6: 2 Pantone); the back has no PDF read (SOB-5: K)');
    expect(unreadSides([{ number: 'SOB-7', front: { colors: { m: true } }, back: { colors: {} } }], { front: true, back: false })).toEqual([]);
  });
});

describe('where an issue takes stock from', () => {
  const lots = [{ storageLocationId: 'store', batch: 'OLD', quantity: 5 }, { storageLocationId: 'floor', batch: 'NEW', quantity: 2 }, { storageLocationId: 'store', batch: 'NEWER', quantity: 4 }];
  test('the issue location first, then the rest in their order; a place or batch asked is only that; no issue location is the order as it is', () => {
    expect(issueOrderOf(lots, { askedLocationId: null, askedBatch: null, issueLocationId: 'floor' }).map((l) => l.batch)).toEqual(['NEW', 'OLD', 'NEWER']);
    expect(issueOrderOf(lots, { askedLocationId: 'store', askedBatch: null, issueLocationId: 'floor' }).map((l) => l.batch)).toEqual(['OLD', 'NEWER']);
    expect(issueOrderOf(lots, { askedLocationId: null, askedBatch: 'NEWER', issueLocationId: 'floor' }).map((l) => l.batch)).toEqual(['NEWER']);
    expect(issueOrderOf(lots, { askedLocationId: null, askedBatch: null, issueLocationId: null }).map((l) => l.batch)).toEqual(['OLD', 'NEW', 'NEWER']);
  });
  test('what each lot gives and what is short', () => {
    const { picks, short } = takenFrom(issueOrderOf(lots, { askedLocationId: null, askedBatch: null, issueLocationId: 'floor' }), 3.038);
    expect([picks.map((p) => [p.batch, p.take]), short]).toEqual([[['NEW', 2], ['OLD', 1.038]], 0]);
    expect(takenFrom(lots.slice(1, 2), 3).short).toBe(1);
  });
});
