import { describe, expect, test } from 'vitest';
import { checkCoatingFigures, checkFilmFigures, CoatingStandard, FilmStandard, FinishJob, FinishPass, finishOf, glossOf } from '../../src/modules/production/domain/finish-rules';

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
    expect(checkCoatingFigures({ coatedGsm: '4.5', uncoatedGsm: 7.5, wastagePct: '', deadLoadKg: 3 })).toEqual({ covers: 'full', coatedGsm: 4.5, uncoatedGsm: 7.5, wastagePct: 0, deadLoadKg: 3 });
    expect(() => checkCoatingFigures({ coatedGsm: 0, uncoatedGsm: 7.5 })).toThrow('g/m² on coated board is a number above 0 up to 200');
    expect(() => checkCoatingFigures({ coatedGsm: 4, uncoatedGsm: 7, covers: 'half' })).toThrow('Covers is the whole sheet or the sheet less its gloss');
    expect(checkFilmFigures({ microns: 24, density: '0.96', setupKg: 1.5 })).toEqual({ microns: 24, density: 0.96, spoilagePct: 0, setupKg: 1.5, wetGlueGsm: 0 });
    expect(() => checkFilmFigures({ microns: 24, density: 9 })).toThrow('Density (g/cm³) is a number above 0 up to 5');
  });

  test('the gloss of a PDF: its largest varnish, UV or gloss plate', () => {
    expect(glossOf([{ name: 'Cyan', kind: 'process', inkedSqm: 0.3 }, { name: 'Spot UV', kind: 'technical', inkedSqm: 0.05 }, { name: 'Gloss varnish', kind: 'technical', inkedSqm: 0.08 }])).toBe(0.08);
    expect(glossOf([{ name: 'Cyan', kind: 'process', inkedSqm: 0.3 }, { name: 'Die line', kind: 'technical', inkedSqm: 0.01 }])).toBeNull();
  });
});
