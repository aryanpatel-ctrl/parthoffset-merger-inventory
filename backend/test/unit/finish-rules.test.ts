import { describe, expect, test } from 'vitest';
import { checkCoatingFigures, checkFilmFigures, CoatingStandard, DEFAULT_FILM_ROLL, FilmStandard, FinishJob, FinishPass, finishOf, glossOf, rollFor, rollWidthsOf } from '../../src/modules/production/domain/finish-rules';

// The owner's coating and lamination document (2026-12-12, "everything from the PDF"): its master rows
const GLOSS_UV: CoatingStandard = { id: 'c1', name: 'Full Gloss UV Coating', covers: 'full', coatedGsm: 4.5, uncoatedGsm: 7.5, wastagePct: 5, deadLoadKg: 3, itemId: 'varnish' };
const PRIMER: CoatingStandard = { id: 'c5', name: 'UV Drip-Off - Matte Primer', covers: 'outside_gloss', coatedGsm: 1.6, uncoatedGsm: 2.5, wastagePct: 5, deadLoadKg: 1.25, itemId: 'primer' };
const TOPCOAT: CoatingStandard = { id: 'c6', name: 'UV Drip-Off - Gloss Topcoat', covers: 'full', coatedGsm: 4.8, uncoatedGsm: 7, wastagePct: 5, deadLoadKg: 3, itemId: 'varnish' };
const THERMAL: FilmStandard = { id: 'f3', name: '24 Mic Thermal Matte BOPP', microns: 24, density: 0.96, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 0, filmItemId: 'thermal', glueItemId: null };
const WET: FilmStandard = { id: 'f1', name: '12 Mic Gloss BOPP (Wet)', microns: 12, density: 0.91, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 13.5, filmItemId: 'bopp', glueItemId: 'glue' };

const items: Record<string, string> = { varnish: 'UV gloss varnish', primer: 'Drip-off primer', thermal: 'Thermal matte 24', bopp: 'Gloss BOPP 12', glue: 'Laminating glue' };
const pass = (p: Partial<FinishPass>): FinishPass => ({ side: 'front', kind: 'coating', option: 'Uv-GLOSS', coats: [], films: [], glossSqm: null, stacks: null, ...p });
const job = (p: Partial<FinishJob>): FinishJob => ({
  sheets: 1000, paper: { widthIn: 20, lengthIn: 30 }, cut: 1, uncoated: false, withFixed: true, passes: [],
  itemOf: (id) => (items[id] ? { id, name: items[id] } : 'gone'), ...p,
});

describe('the coating master (the document\'s formula)', () => {
  test('Net = sheet m² × g/m² × sheets ÷ 1000; × (1 + wastage %) + dead-load Kg; coated or uncoated board', () => {
    // 20 × 30 in = 0.387096 m²: 1,000 × 0.387096 × 4.5 = 1,741.932 g × 1.05 = 1,829.0286 g → 1.830 Kg, + 3
    const coated = finishOf(job({ passes: [pass({ coats: [GLOSS_UV] })] }));
    expect(coated.lines).toEqual([{ itemId: 'varnish', kind: 'coating', quantity: 4.83, for: ['Full Gloss UV Coating (Uv-GLOSS, front)'], specification: expect.stringContaining('1,000 sheets × 0.3871 m² × 4.5 g/m² (coated board) ÷ 1000 + 5% wastage = 1.83 Kg') }]);
    expect(coated.lines[0].specification).toContain('+ 3 Kg dead-load (pan or duct), once for the job');
    // 1,000 × 0.387096 × 7.5 × 1.05 = 3,048.381 g → 3.049, + 3
    expect(finishOf(job({ uncoated: true, passes: [pass({ coats: [GLOSS_UV] })] })).lines[0].quantity).toBe(6.049);
  });

  test('both sides of the same varnish: one line, the dead-load once; more sheets of a running job: no dead-load', () => {
    const both = finishOf(job({ passes: [pass({ coats: [GLOSS_UV] }), pass({ side: 'back', coats: [GLOSS_UV] })] }));
    // 2 × 1,829.0286 = 3,658.0572 g → 3.659, + 3
    expect(both.lines).toHaveLength(1);
    expect(both.lines[0]).toMatchObject({ quantity: 6.659, for: ['Full Gloss UV Coating (Uv-GLOSS, front)', 'Full Gloss UV Coating (Uv-GLOSS, back)'] });
    expect(finishOf(job({ withFixed: false, passes: [pass({ coats: [GLOSS_UV] })] })).lines[0].quantity).toBe(1.83);
  });

  test('a drip-off: the primer over the sheet less the gloss read from the PDF, the topcoat over the whole sheet', () => {
    const done = finishOf(job({ passes: [pass({ option: 'Dripoff', coats: [PRIMER, TOPCOAT], glossSqm: 0.1 })] }));
    // Primer: 1,000 × (0.387096 − 0.1) × 1.6 × 1.05 = 482.32128 g → 0.483, + 1.25
    expect(done.lines.find((l) => l.itemId === 'primer')).toMatchObject({ quantity: 1.733 });
    expect(done.lines.find((l) => l.itemId === 'primer')?.specification).toContain('0.2871 m² outside the gloss (0.3871 − 0.1)');
    // Topcoat: 1,000 × 0.387096 × 4.8 × 1.05 = 1,950.96384 g → 1.951, + 3
    expect(done.lines.find((l) => l.itemId === 'varnish')).toMatchObject({ quantity: 4.951 });
    // No gloss read: the primer covers the whole sheet, and says so. 1,000 × 0.387096 × 1.6 × 1.05 = 650.32128 g → 0.651, + 1.25
    const unread = finishOf(job({ passes: [pass({ option: 'Dripoff', coats: [PRIMER] })] }));
    expect(unread.lines[0].quantity).toBe(1.901);
    expect(unread.notes).toEqual(['Dripoff (front): no gloss plate was read from the front PDF, so UV Drip-Off - Matte Primer covers the whole sheet']);
  });
});

describe('the lamination film master (the document\'s formula)', () => {
  test('Film: sheet m² × µm × density × sheets ÷ 1000, × (1 + spoilage %) + setup Kg; a thermal film asks no glue', () => {
    // 1,000 × 0.387096 × 24 × 0.96 = 8,918.69184 g × 1.03 = 9,186.25 g → 9.187, + 1.5
    const done = finishOf(job({ passes: [pass({ kind: 'lamination', option: 'Matte Thermal', films: [THERMAL] })] }));
    expect(done.lines).toEqual([{ itemId: 'thermal', kind: 'lamination', quantity: 10.687, for: ['24 Mic Thermal Matte BOPP (Matte Thermal, front)'], specification: expect.stringContaining('1,000 sheets × 0.3871 m² × 24 µm × 0.96 g/cm³ ÷ 1000 + 3% spoilage = 9.187 Kg') }]);
    expect(done.lines[0].specification).toContain('+ 1.5 Kg setup (threading), once for the job');
  });

  test('a wet film: its glue over the whole sheet as well', () => {
    // Film: 1,000 × 0.387096 × 12 × 0.91 × 1.03 = 4,353.98 g → 4.354, + 1.5; glue: 1,000 × 0.387096 × 13.5 = 5,225.796 g → 5.226
    const done = finishOf(job({ passes: [pass({ kind: 'lamination', option: 'Gloss BOPP', films: [WET] })] }));
    expect(done.lines.map((l) => [l.itemId, l.quantity])).toEqual([['bopp', 5.854], ['glue', 5.226]]);
  });

  test('a printing sheet cut from the paper takes its share; separated stacks take their own area', () => {
    // Cut in 2: 1,000 × 0.193548 × 23.04 × 1.03 = 4,593.13 g → 4.594
    expect(finishOf(job({ cut: 2, withFixed: false, passes: [pass({ kind: 'lamination', option: 'Matte Thermal', films: [THERMAL] })] })).lines[0].quantity).toBe(4.594);
    // Two 10 × 15 in stacks a sheet = 0.193548 m²: the same
    const stacks = finishOf(job({ withFixed: false, passes: [pass({ kind: 'lamination', option: 'Matte Thermal', films: [THERMAL], stacks: [{ label: 'PO-1 Box', widthIn: 10, lengthIn: 15, perSheet: 2 }] })] }));
    expect(stacks.lines[0].quantity).toBe(4.594);
    expect(stacks.lines[0].specification).toContain('0.1935 m² of separated sheets');
  });
});

describe('what can\'t be worked out is said', () => {
  test('an option with no master row, a row with no item, a wet film with no glue item', () => {
    expect(finishOf(job({ passes: [pass({ option: 'Golden', kind: 'lamination' })] }))).toEqual({ rows: [], lines: [], notes: ['Golden (front): no row of Master › Coating & Lamination is for it, so nothing is worked out for it'] });
    const noItem = finishOf(job({ passes: [pass({ coats: [{ ...GLOSS_UV, itemId: null }] })] }));
    expect(noItem.lines).toEqual([]);
    expect(noItem.rows[0]).toMatchObject({ standard: 'Full Gloss UV Coating', itemId: null, kg: 1.83 });
    expect(noItem.notes).toEqual(['Full Gloss UV Coating has no stock item set (Master › Coating & Lamination)']);
    const wetNoGlue = finishOf(job({ passes: [pass({ kind: 'lamination', option: 'Gloss BOPP', films: [{ ...WET, glueItemId: null }] })] }));
    expect(wetNoGlue.lines.map((l) => l.itemId)).toEqual(['bopp']);
    expect(wetNoGlue.notes).toEqual(['12 Mic Gloss BOPP (Wet) has no glue item set (Master › Coating & Lamination)']);
  });
});

describe('the masters\' figures', () => {
  test('each column checked as sent', () => {
    expect(checkCoatingFigures({ coatedGsm: '4.5', uncoatedGsm: 7.5, wastagePct: '', deadLoadKg: 3 })).toEqual({ covers: 'full', coatedGsm: 4.5, uncoatedGsm: 7.5, wastagePct: 0, deadLoadKg: 3, drainRecoveryPct: 0 });
    expect(checkCoatingFigures({ coatedGsm: 4.5, uncoatedGsm: 7.5, drainRecoveryPct: '80' }).drainRecoveryPct).toBe(80);
    expect(() => checkCoatingFigures({ coatedGsm: 4.5, uncoatedGsm: 7.5, drainRecoveryPct: 120 })).toThrow('Drain recovery % is a number from 0 up to 100');
    expect(() => checkCoatingFigures({ coatedGsm: 0, uncoatedGsm: 7.5 })).toThrow('g/m² on coated board is a number above 0 up to 200');
    expect(() => checkCoatingFigures({ coatedGsm: 4, uncoatedGsm: 7, covers: 'half' })).toThrow('Covers is the whole sheet or the sheet less its gloss');
    expect(checkFilmFigures({ microns: 24, density: '0.96', setupKg: 1.5 })).toEqual({ microns: 24, density: 0.96, spoilagePct: 0, setupKg: 1.5, wetGlueGsm: 0, rollWidthsMm: [] });
    expect(() => checkFilmFigures({ microns: 24, density: 9 })).toThrow('Density (g/cm³) is a number above 0 up to 5');
  });

  test('the gloss of a PDF: its largest varnish, UV or gloss plate', () => {
    expect(glossOf([{ name: 'Cyan', kind: 'process', inkedSqm: 0.3 }, { name: 'Spot UV', kind: 'technical', inkedSqm: 0.05 }, { name: 'Gloss varnish', kind: 'technical', inkedSqm: 0.08 }])).toBe(0.08);
    expect(glossOf([{ name: 'Cyan', kind: 'process', inkedSqm: 0.3 }, { name: 'Die line', kind: 'technical', inkedSqm: 0.01 }])).toBeNull();
  });
});

describe('film by roll width (the PDF\'s roll-width rule)', () => {
  test('the roll: the narrowest stocked roll at least 10 mm wider than the feeding (shorter) side, best within 20 mm', () => {
    // The PDF's example: a 720 mm sheet side takes the 735 mm roll (+15)
    expect(rollFor({ widthIn: 720 / 25.4, lengthIn: 40 }, [700, 735, 760], DEFAULT_FILM_ROLL)).toMatchObject({ rollMm: 735, within: true });
    // A 23 × 18 in sheet: 457.2 mm across, rolls 530 / 635 / 740 → 530, more than 20 mm over (the nearest wider)
    const burger = rollFor({ widthIn: 23, lengthIn: 18 }, [740, 530, 635], DEFAULT_FILM_ROLL);
    expect(burger).toMatchObject({ rollMm: 530, within: false });
    expect(burger.acrossMm).toBeCloseTo(457.2, 6);
    expect(burger.alongMm).toBeCloseTo(584.2, 6);
    // 5 mm over is too tight: none wide enough
    expect(rollFor({ widthIn: 20, lengthIn: 30 }, [513], DEFAULT_FILM_ROLL).rollMm).toBeNull();
    // Fed by the longer side, when the setting says so
    expect(rollFor({ widthIn: 20, lengthIn: 30 }, [530, 780], { ...DEFAULT_FILM_ROLL, across: 'longer' })).toMatchObject({ rollMm: 780, within: true });
  });

  test('roll widths as typed: a list or "530, 635, 740", whole mm 50–3000, each once, sorted', () => {
    expect(rollWidthsOf('740, 530 635;530')).toEqual([530, 635, 740]);
    expect(rollWidthsOf([635, 530])).toEqual([530, 635]);
    expect(rollWidthsOf('')).toEqual([]);
    expect(() => rollWidthsOf('530, 63.5')).toThrow('A roll width is whole mm from 50 to 3000');
    expect(() => rollWidthsOf('20')).toThrow('A roll width is whole mm from 50 to 3000');
  });

  const rolled = (p: Partial<FinishJob>, film: FilmStandard = { ...THERMAL, rollWidthsMm: [520, 530, 635] }) =>
    finishOf(job({ roll: { rule: DEFAULT_FILM_ROLL, sheet: { widthIn: 20, lengthIn: 30 } }, passes: [pass({ kind: 'lamination', option: 'Thermal Matte', films: [film] })], ...p }));

  test('the film is the roll\'s width × the sheet\'s other side, and the row says which roll', () => {
    // 20 × 30 in: 508 mm across → 520 mm roll (+12) × 762 mm = 0.39624 m²; 1,000 × 0.39624 × 24 × 0.96 × 1.03 = 9,403.25 g → 9.404, + 1.5
    const done = rolled({});
    expect(done.lines[0]).toMatchObject({ itemId: 'thermal', quantity: 10.904 });
    expect(done.lines[0].specification).toContain('1,000 sheets × 520 mm roll × 762 mm × 24 µm');
    expect(done.rows[0]).toMatchObject({ why: null, note: '520 mm roll: the sheet\'s 508 mm side + 12 mm' });
    expect(done.notes).toEqual([]);
    // Only wider rolls than the window: the nearest wider, and the row says so
    expect(rolled({}, { ...THERMAL, rollWidthsMm: [635] }).rows[0].note).toBe('635 mm roll: the sheet\'s 508 mm side + 127 mm (none stocked within 10–20 mm wider: the nearest wider)');
  });

  test('no widths, no sheet size, no roll wide enough: worked out on the area, and said', () => {
    const none = rolled({}, THERMAL);
    expect(none.lines[0].quantity).toBe(finishOf(job({ passes: [pass({ kind: 'lamination', option: 'Thermal Matte', films: [THERMAL] })] })).lines[0].quantity);
    expect(none.rows[0].why).toBe('24 Mic Thermal Matte BOPP (Thermal Matte, front): no roll widths stocked (Master › Coating & Lamination), so its film is worked out on the sheet\'s area');
    const unknown = rolled({ cut: 2, roll: { rule: DEFAULT_FILM_ROLL, sheet: null } });
    expect(unknown.rows[0].why).toContain('the printing sheet\'s size isn\'t known (the paper cut in 2, no PDF read)');
    const narrow = rolled({}, { ...THERMAL, rollWidthsMm: [400, 510] });
    expect(narrow.rows[0].why).toContain('no stocked roll is 10 mm wider than the sheet\'s 508 mm side (rolls: 400, 510 mm)');
  });
});

describe('the drip-off coating: drain-back and its own plate', () => {
  test('the dead-load says how much is expected back; the coating plate is named', () => {
    const done = finishOf(job({ passes: [pass({ option: 'Dripoff', needsPlate: true, glossSqm: 0.1, coats: [{ ...PRIMER, drainRecoveryPct: 0 }, { ...TOPCOAT, drainRecoveryPct: 80 }] })] }));
    const top = done.lines.find((l) => l.itemId === 'varnish');
    expect(top?.specification).toContain('+ 3 Kg dead-load (pan or duct), once for the job (about 2.4 Kg expected back, 80% drain-back)');
    expect(done.lines.find((l) => l.itemId === 'primer')?.specification).not.toContain('expected back');
    expect(done.rows.find((r) => r.itemId === 'varnish')?.note).toBe('dead-load 3 Kg once, about 2.4 Kg expected back (80% drain-back); its own coating plate (Process Approval › Coating Plate)');
    expect(done.rows.find((r) => r.itemId === 'primer')?.note).toBe('dead-load 1.25 Kg once; its own coating plate (Process Approval › Coating Plate)');
    // A running job's more sheets: no dead-load, no drain-back
    const more = finishOf(job({ withFixed: false, passes: [pass({ coats: [{ ...GLOSS_UV, drainRecoveryPct: 80 }] })] }));
    expect(more.lines[0].specification).not.toContain('drain-back');
    expect(more.rows[0].note).toBeNull();
  });
});
