/**
 * Production rules without a database: the Job Sheet's printing sheets, the paper sheets (the owner's one formula),
 * what is pending (less what was closed by hand), the production limit, Set to 0's reason and figures, production following an order's new quantity, the paper an MR asks, the
 * ink lines of an MR from a Job Card, and the order increase.
 */
import { describe, expect, test } from 'vitest';
import {
  askedOf, checkPaperLimit, checkProduction, closeReasonOf, closingOf, coloursOf, followedProduction, grownRowOf, increaseOf, inkLinesOf, paperSheetsOf, pendingOf, positionsOf, producedOf,
  remainingOf, sheetQuantityOf,
} from '../../src/modules/production/domain/production-rules';

describe('sheets', () => {
  test('printing sheets = the most any position needs, ceil(production ÷ UPS), per batch when the row is in batches', () => {
    // Two artworks ganged: 10,000 at 4 UPS needs 2,500 sheets, 6,000 at 2 UPS needs 3,000: the sheet runs 3,000
    expect(sheetQuantityOf([{ ups: 4, productionQty: 10000 }, { ups: 2, productionQty: 6000 }])).toBe(3000);
    // The owner's example: 10,000 at 4 UPS with 6,000 at 1 UPS needs 6,000 (the current form's Σ ÷ Σ said 3,200)
    expect(sheetQuantityOf([{ ups: 4, productionQty: 10000 }, { ups: 1, productionQty: 6000 }])).toBe(6000);
    const rows = [
      { ups: 4, productionQty: 10000, batches: [] },
      { ups: 3, productionQty: 5000, batches: [{ ups: 1, productionQty: 2000 }, { ups: 2, productionQty: 3000 }] },
    ];
    expect(positionsOf(rows)).toEqual([{ ups: 4, productionQty: 10000, batches: [] }, { ups: 1, productionQty: 2000 }, { ups: 2, productionQty: 3000 }]);
    // 2,500 / 2,000 / 1,500 sheets: 2,500
    expect(sheetQuantityOf(positionsOf(rows))).toBe(2500);
    expect(sheetQuantityOf([])).toBe(0);
  });

  test('paper sheets = ceil((printing sheets + wastage) ÷ paper cut), not ceil(sheets ÷ cut) + wastage', () => {
    expect(paperSheetsOf({ sheetQuantity: 2667, wastage: 100, paperCut: 2 })).toBe(1384);
    // The Job Sheet service's formula would give ceil(2667 / 2) + 100 = 1434
    expect(paperSheetsOf({ sheetQuantity: 2667, wastage: 100, paperCut: 2 })).not.toBe(Math.ceil(2667 / 2) + 100);
    expect(paperSheetsOf({ sheetQuantity: 1000, wastage: 0, paperCut: 1 })).toBe(1000);
    expect(() => paperSheetsOf({ sheetQuantity: 1, wastage: 0, paperCut: 0 })).toThrow('The paper cut is a whole number, more than 0');
  });
});

describe('pending and the production limit', () => {
  test('pending = quantity − Σ max(completed, production) of the other sheets, never below 0', () => {
    expect(pendingOf(10000, [])).toBe(10000);
    expect(pendingOf(10000, [{ productionQty: 4000, completedQty: 0 }, { productionQty: 3000, completedQty: 3500 }])).toBe(2500);
    expect(pendingOf(10000, [{ productionQty: 12000, completedQty: 0 }])).toBe(0);
  });

  test('what is left is signed and counts what was closed by hand: a shortfall closed short, an excess written off', () => {
    const planned = [{ productionQty: 6000, completedQty: 0 }, { productionQty: 3000, completedQty: 3500 }];
    expect(producedOf(planned)).toBe(9500);
    expect(remainingOf(10000, planned)).toBe(500);
    expect(remainingOf(10000, [{ productionQty: 10500, completedQty: 0 }])).toBe(-500);
    // 500 closed short: nothing more to plan; an increase to 11,000 later is pending again (1,000)
    expect(pendingOf(10000, planned, 500)).toBe(0);
    expect(pendingOf(11000, planned, 500)).toBe(1000);
    // 500 over written off (closed at −500): the order counts as 10,000 made, an increase to 11,000 leaves 1,000
    expect(remainingOf(10000, [{ productionQty: 10500, completedQty: 0 }], -500)).toBe(0);
    expect(pendingOf(11000, [{ productionQty: 10500, completedQty: 0 }], -500)).toBe(1000);
    expect(() => checkProduction(10, 0, 5000, 'Row 1', true)).toThrow('Row 1: nothing is pending (planned on other Job Sheets, the rest closed by hand)');
  });

  test('Set to 0: a reason of at least 5 characters; something left to close; the pending the person saw is still it', () => {
    expect(closeReasonOf('  Production Adjustment ')).toBe('Production Adjustment');
    expect(() => closeReasonOf('ok')).toThrow('Why is the pending quantity set to 0? The reason needs at least 5 characters');
    expect(() => closeReasonOf(undefined)).toThrow('at least 5 characters');
    expect(() => closeReasonOf('x'.repeat(501))).toThrow('The reason is at most 500 characters');
    expect(closingOf(4000, 'OR-12')).toBe(4000);
    expect(closingOf(-500, 'OR-12', -500)).toBe(-500);
    expect(() => closingOf(0, 'OR-12, batch B1')).toThrow('Nothing is pending on OR-12, batch B1: it is already 0');
    expect(() => closingOf(3000, 'OR-12', 4000)).toThrow('The pending quantity of OR-12 is now 3000 (not 4000): look at it again before setting it to 0');
  });

  test('production: a whole number, something pending, at most pending + the allowed extra', () => {
    expect(checkProduction(7000, 2000, 5000, 'Row 1')).toBe(7000);
    expect(() => checkProduction(7001, 2000, 5000, 'Row 1')).toThrow('Row 1: at most 7000 (2000 pending + 5000)');
    expect(() => checkProduction(10, 0, 5000, 'Row 1')).toThrow('Row 1: nothing is pending (all of it is planned on other Job Sheets)');
    expect(() => checkProduction(0, 100, 5000, 'Row 1')).toThrow('Row 1: the production quantity is a whole number, more than 0');
    expect(() => checkProduction(1.5, 100, 5000, 'Row 1')).toThrow('a whole number');
  });

  test('after an order changes, production follows only where it was the old quantity (not planned by hand)', () => {
    expect(followedProduction(10000, 10000, 16000)).toBe(16000);
    expect(followedProduction(8000, 10000, 16000)).toBe(8000);
    expect(followedProduction(500, null, 900)).toBe(500);
  });
});

describe('MRs from a Job Card', () => {
  test('what a line asks: rejected nothing, approved what was approved, undecided what it asks; a closed MR what was issued', () => {
    const line = { quantity: 1000, decision: 'pending', approvedQty: null, issuedQty: 300 };
    expect(askedOf(line, false)).toBe(1000);
    expect(askedOf({ ...line, decision: 'approved', approvedQty: 800 }, false)).toBe(800);
    expect(askedOf({ ...line, decision: 'rejected' }, false)).toBe(0);
    expect(askedOf({ ...line, decision: 'approved', approvedQty: 800 }, true)).toBe(300);
  });

  test('the paper limit: together never more than the card\'s paper sheets, the refusal says how much is left', () => {
    expect(() => checkPaperLimit({ card: 'JC-1', paperSheets: 1000, others: [], mine: 1000 })).not.toThrow();
    expect(() => checkPaperLimit({ card: 'JC-1', paperSheets: 1000, others: [{ number: 'MR-1', sheets: 700 }], mine: 400 }))
      .toThrow('JC-1 needs 1000 paper sheets. MR-1 already asks 700; this MR asks 400. Reduce it to 300 sheets, or raise a supplementary MR for wastage.');
    expect(() => checkPaperLimit({ card: 'JC-1', paperSheets: 1000, others: [{ number: 'MR-1', sheets: 1000 }], mine: 1 }))
      .toThrow('Raise a supplementary MR for wastage if more sheets are really needed.');
    expect(() => checkPaperLimit({ card: 'JC-1', paperSheets: 1000, others: [{ number: 'MR-1', sheets: 5000 }], mine: 0 })).not.toThrow();
  });

  test('inks with no PDF: the estimated Kg per process colour printed (its ink from the setting, skipped and said when none) and per Pantone ink', () => {
    const colours = coloursOf([
      { colors: { c: true, m: true, y: false, k: false }, pantoneInkIds: ['p186'] },
      { colors: { c: false, m: false, y: false, k: true }, pantoneInkIds: ['p186', 'p032'] },
    ]);
    expect(colours).toEqual({ c: true, m: true, y: false, k: true, pantoneInkIds: ['p186', 'p032'] });
    const plan = inkLinesOf(colours, { c: 'cyan', m: 'magenta', y: 'yellow' }, 1);
    expect(plan.lines).toEqual([
      { itemId: 'cyan', quantity: 1, for: ['Cyan (C)'] }, { itemId: 'magenta', quantity: 1, for: ['Magenta (M)'] },
      { itemId: 'p186', quantity: 1, for: ['Pantone'] }, { itemId: 'p032', quantity: 1, for: ['Pantone'] },
    ]);
    expect(plan.skipped).toEqual(['Black (K): no ink is set for it (Settings, Process Inks)']);
    // The same ink set for two colours: one line, both quantities
    expect(inkLinesOf({ c: true, m: true, y: false, k: false, pantoneInkIds: [] }, { c: 'x', m: 'x' }, 1).lines).toEqual([{ itemId: 'x', quantity: 2, for: ['Cyan (C)', 'Magenta (M)'] }]);
    // The Kg a colour: estimated from the job's sheets (InkCalculatorService.estimate; owner 2026-12-12: no fixed Kg)
    expect(inkLinesOf({ c: true, m: true, y: false, k: false, pantoneInkIds: ['p186'] }, { c: 'x', m: 'x' }, 0.35).lines).toEqual([{ itemId: 'x', quantity: 0.7, for: ['Cyan (C)', 'Magenta (M)'] }, { itemId: 'p186', quantity: 0.35, for: ['Pantone'] }]);
  });

  test('order increase: the card grows only as far as a grown position needs more sheets than it prints; the wastage stays, the paper sheets follow', () => {
    const card = { sheetQuantity: 2500, wastage: 100, paperCut: 2 };
    // 10,000 at 4 UPS → 2,500 sheets + 100 wastage, cut 2 → 1,300 paper sheets; 16,000 → 4,000 sheets → 2,050
    expect(increaseOf({ ...card, positions: [{ ups: 4, productionQty: 16000 }] })).toEqual({ extraSheets: 1500, sheetQuantity: 4000, paperSheets: 2050, extraPaper: 750 });
    // 10,001: 2,501 sheets, one paper sheet more
    expect(increaseOf({ ...card, positions: [{ ups: 4, productionQty: 10001 }] })).toEqual({ extraSheets: 1, sheetQuantity: 2501, paperSheets: 1301, extraPaper: 1 });
    // A rounding: 10 at 4 UPS prints 3 sheets (12 copies); 11 still fits (the current app's ceil(1 ÷ 4) asked a sheet more)
    expect(increaseOf({ sheetQuantity: 3, wastage: 0, paperCut: 1, positions: [{ ups: 4, productionQty: 11 }] })).toEqual({ extraSheets: 0, sheetQuantity: 3, paperSheets: 3, extraPaper: 0 });
    // Ganged: A 10,000 at 4 UPS runs the sheet (2,500); B 2,000 at 4 UPS grows to 3,000 (750 sheets): already printed
    const ganged = (b: number) => [{ ups: 4, productionQty: 10000 }, { ups: 4, productionQty: b }];
    expect(increaseOf({ ...card, positions: ganged(3000) })).toEqual({ extraSheets: 0, sheetQuantity: 2500, paperSheets: 1300, extraPaper: 0 });
    // B grows past A: 12,000 needs 3,000 sheets, 500 more (the current app's ceil(10,000 ÷ 4) asked 2,500 more)
    expect(increaseOf({ ...card, positions: ganged(12000) })).toEqual({ extraSheets: 500, sheetQuantity: 3000, paperSheets: 1550, extraPaper: 250 });
    // A card printing more than its rows need (an imported number) keeps it
    expect(increaseOf({ ...card, sheetQuantity: 2600, positions: ganged(3000) })).toMatchObject({ extraSheets: 0, sheetQuantity: 2600 });
  });

  test('order increase: the row takes the order\'s new quantity, its production grows by the extra, in batches per batch', () => {
    const row = { artworkId: 'a', artworkNumber: 'A-1', sobId: 's', sobNumber: 'SOB-1', orderId: 'o', orderNumber: 'OR-1', clientName: 'C', productName: 'P', ups: 4, orderQuantity: 10000, productionQty: 10200, batches: [] };
    // Production planned above the order (10,200) keeps its margin: +2,000
    expect(grownRowOf(row, { quantity: 12000, batches: [] })).toMatchObject({ orderQuantity: 12000, productionQty: 12200 });
    const batched = { ...row, batches: [{ batchId: 'b1', name: 'B1', orderQuantity: 6000, ups: 2, productionQty: 6000 }, { batchId: 'b2', name: 'B2', orderQuantity: 4000, ups: 2, productionQty: 4000 }] };
    const grown = grownRowOf(batched, { quantity: 11000, batches: [{ id: 'b1', quantity: 6000 }, { id: 'b2', quantity: 5000 }] });
    expect([grown.orderQuantity, grown.productionQty, grown.batches.map((b) => [b.orderQuantity, b.productionQty])]).toEqual([11000, 11000, [[6000, 6000], [5000, 5000]]]);
    // 5,000 at 2 UPS: 2,500 sheets, the card's 3,000 already print them
    expect(increaseOf({ sheetQuantity: 3000, wastage: 0, paperCut: 1, positions: positionsOf([grown]) })).toMatchObject({ extraSheets: 0, extraPaper: 0 });
  });
});
