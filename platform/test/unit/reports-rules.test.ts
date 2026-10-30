/**
 * Report rules without a database: the Pending Qty report's running balance per order and batch (Set to 0 only on
 * the latest Job Sheet, the active view, the current app's display), Product-Wise Progress (stages from the document
 * flow, timing and status, the detail page's stages, the Job Card track's workflow steps), the aging buckets and
 * ledger differences, and the list filters the old report pages become (dates, statuses, ids).
 */
import { describe, expect, test } from 'vitest';
import { dateRangeOf, filterDateOf, idsOf, statusesOf } from '../../src/common/list-filters';
import { activeGroupsOf, matchesSearch, orderPendingOf, pendingDisplayOf, pendingGroupsOf, stillToPlanOf } from '../../src/modules/reports/domain/pending-rules';
import { daysCounted, paperSpecOf, stageOf, stageOfInput, stagesOf, stepTrackOf, timingOf, Trail } from '../../src/modules/reports/domain/progress-rules';
import { bucketOf, isBucket, ledgerDifferenceOf } from '../../src/modules/reports/domain/stock-report-rules';

const at = (s: string) => new Date(`${s}Z`);
const sheet = (n: number, when: string, productionQty: number, extra: Partial<{ batchId: string | null; completedQty: number; cards: string[] }> = {}) => ({
  sheetId: `s${n}`, sheetNumber: `JS-2026-000${n}`, sheetStatus: 'complete', sheetAt: at(when), jobCardNumbers: extra.cards ?? [], batchId: extra.batchId ?? null,
  productionQty, completedQty: extra.completedQty ?? 0,
});
const closure = (n: number, when: string, pendingQty: number, batchId: string | null = null) => ({
  id: `c${n}`, sheetId: 's2', sheetNumber: 'JS-2026-0002', jobCardNumbers: [], batchId, batchName: batchId ? 'B1' : null, orderQty: 10000, producedQty: 10000 - pendingQty,
  pendingQty, reason: 'Production Adjustment', closedBy: null, closedByName: null, closedAt: at(when),
});

describe('Pending Qty: the running balance', () => {
  test('an order not in batches: each Job Sheet takes the larger of produced and planned; Set to 0 only on the latest sheet, while something is left', () => {
    const order = { quantity: 10000, batchRequired: false, batches: [] };
    const [g] = pendingGroupsOf(order, [sheet(2, '2026-10-02T10:00:00', 3000, { completedQty: 3500 }), sheet(1, '2026-10-01T10:00:00', 4000)], []);
    expect(g.lines.map((l) => [l.jobSheetNumber, l.orderQty, l.productionQty, l.pendingQty, l.canClose])).toEqual([
      ['JS-2026-0001', 10000, 4000, 6000, false],
      ['JS-2026-0002', 6000, 3500, 2500, true],
    ]);
    expect(g).toMatchObject({ orderQty: 10000, productionQty: 7500, closedQty: 0, pendingQty: 2500, planned: true });
  });

  test('Set to 0 closes what was left (short or over); a later order increase shows its difference as pending again', () => {
    const order = { quantity: 10000, batchRequired: false, batches: [] };
    const planned = [sheet(1, '2026-10-01T10:00:00', 6000), sheet(2, '2026-10-02T10:00:00', 3500)];
    const [closed] = pendingGroupsOf(order, planned, [closure(1, '2026-10-03T10:00:00', 500)]);
    expect(closed.lines.map((l) => [l.kind, l.orderQty, l.closedQty, l.pendingQty])).toEqual([['sheet', 10000, 0, 4000], ['sheet', 4000, 0, 500], ['closed', 500, 500, 0]]);
    expect(closed.lines[2].closure).toMatchObject({ id: 'c1', reason: 'Production Adjustment' });
    expect(closed.pendingQty).toBe(0);
    expect(closed.lines.some((l) => l.canClose)).toBe(false);
    expect(activeGroupsOf([closed])).toEqual([]);
    // The order went up to 11,000 afterwards: 1,000 pending, closable again on the latest sheet
    const [after] = pendingGroupsOf({ ...order, quantity: 11000 }, planned, [closure(1, '2026-10-03T10:00:00', 500)]);
    expect(after.pendingQty).toBe(1000);
    expect(after.lines.find((l) => l.jobSheetNumber === 'JS-2026-0002' && l.kind === 'sheet')?.canClose).toBe(true);
    // Over: −500 written off
    const [over] = pendingGroupsOf(order, [sheet(1, '2026-10-01T10:00:00', 10500)], []);
    expect(over.pendingQty).toBe(-500);
    expect(pendingDisplayOf(over.pendingQty)).toBe('+500');
    expect(pendingDisplayOf(4000)).toBe('-4000');
    expect(pendingDisplayOf(0)).toBe('0');
  });

  test('an order in batches: one balance per batch it has now; the totals keep short and over apart', () => {
    const order = { quantity: 10000, batchRequired: true, batches: [{ id: 'b1', name: 'B1', quantity: 6000 }, { id: 'b2', name: 'B2', quantity: 4000 }] };
    const groups = pendingGroupsOf(order, [
      sheet(1, '2026-10-01T10:00:00', 6500, { batchId: 'b1' }), sheet(1, '2026-10-01T10:00:00', 1000, { batchId: 'b2' }), sheet(3, '2026-10-01T10:00:00', 999, { batchId: 'gone' }),
    ], []);
    expect(groups.map((g) => [g.batchName, g.pendingQty, g.planned])).toEqual([['B1', -500, true], ['B2', 3000, true]]);
    expect(orderPendingOf(groups)).toEqual({ orderQty: 10000, productionQty: 7500, closedQty: 0, pendingQty: 2500, pendingQtyTotal: 3000, exceedQtyTotal: 500 });
    expect(stillToPlanOf(groups)).toBe(3000);
    // Nothing planned: the whole quantity is pending, nothing to close on
    const [none] = pendingGroupsOf({ quantity: 5000, batchRequired: false, batches: [] }, [], []);
    expect(none).toMatchObject({ pendingQty: 5000, planned: false, lines: [] });
  });

  test('search: any of the texts, spaces and case aside; "-" never matches', () => {
    expect(matchesSearch(['OR-12', 'Sun Pharma Ltd'], '  sun pharma ')).toBe(true);
    expect(matchesSearch(['Sun Pharma', '-'], '-')).toBe(false);
    expect(matchesSearch([null, undefined], '')).toBe(true);
  });
});

describe('Product-Wise Progress', () => {
  const doc = (id: string, status: string, created: string, extra: Record<string, unknown> = {}) => ({ id, number: id.toUpperCase(), status, createdAt: at(created), updatedAt: at(created), ...extra });
  const trail = (over: Partial<Trail> = {}): Trail => ({
    orderStatus: 'complete', orderDate: '2026-10-01', orderCreatedAt: at('2026-10-01T05:00:00'),
    sob: { ...doc('sob', 'complete', '2026-10-01T06:00:00'), completedAt: at('2026-10-02T06:00:00') },
    artwork: { ...doc('aw', 'approved', '2026-10-02T06:00:00'), approvedAt: at('2026-10-04T06:00:00') },
    sheets: [{ ...doc('js', 'complete', '2026-10-05T06:00:00'), completedAt: at('2026-10-05T09:00:00') }],
    cards: [{ ...doc('jc', 'open', '2026-10-06T06:00:00'), completedAt: null, sheetId: 'js' }],
    stillToPlan: 0, dispatch: { built: false, doneAt: null, docs: [] }, ...over,
  });

  test('the stage is the first one not done, entered when the one before ended', () => {
    expect(stageOf(trail({ orderStatus: 'pending', sob: null, artwork: null, sheets: [], cards: [] }))).toEqual({ step: 1, since: null, sinceDate: '2026-10-01' });
    expect(stageOf(trail({ sob: { ...doc('sob', 'pending', '2026-10-01T06:00:00'), completedAt: null } })).step).toBe(2);
    expect(stageOf(trail({ artwork: { ...doc('aw', 'approval_pending', '2026-10-02T06:00:00'), approvedAt: null } })).step).toBe(3);
    // A cancelled ArtWork: still at ArtWork, since it was cancelled
    expect(stageOf(trail({ artwork: { ...doc('aw', 'cancelled', '2026-10-02T06:00:00'), approvedAt: null } })).step).toBe(3);
    // Something still to plan, no sheet, or a sheet not complete: Job Sheet, since the approval
    expect(stageOf(trail({ stillToPlan: 500 }))).toMatchObject({ step: 4, since: at('2026-10-04T06:00:00') });
    expect(stageOf(trail({ sheets: [], cards: [] })).step).toBe(4);
    // A complete sheet without a card, or a card open: Job Card, since the sheets were completed
    expect(stageOf(trail())).toMatchObject({ step: 5, since: at('2026-10-05T09:00:00') });
    expect(stageOf(trail({ cards: [] })).step).toBe(5);
    // Every card complete: waiting for Dispatch (not built yet)
    expect(stageOf(trail({ cards: [{ ...doc('jc', 'complete', '2026-10-06T06:00:00'), completedAt: at('2026-10-08T06:00:00'), sheetId: 'js' }] }))).toMatchObject({ step: 6, since: at('2026-10-08T06:00:00') });
  });

  test('timing: age counts the first day as 1; due = order date + ETC (15 when none); Overdue above the ETC, At Risk with 2 days or fewer left', () => {
    expect(daysCounted('2026-10-01', '2026-10-01')).toBe(1);
    expect(timingOf({ orderDate: '2026-10-01', etcDays: 10, today: '2026-10-05' })).toEqual({ etcDays: 10, ageDays: 5, dueDate: '2026-10-11', daysLeft: 6, status: 'On Track' });
    expect(timingOf({ orderDate: '2026-10-01', etcDays: 10, today: '2026-10-08' }).status).toBe('At Risk');
    expect(timingOf({ orderDate: '2026-10-01', etcDays: 10, today: '2026-10-11' }).status).toBe('Overdue');
    expect(timingOf({ orderDate: '2026-10-01', etcDays: null, today: '2026-10-02' })).toMatchObject({ etcDays: 15, dueDate: '2026-10-16' });
    expect(timingOf({ orderDate: '2026-10-01', etcDays: 10, today: '2026-10-30', doneOn: '2026-10-09' })).toMatchObject({ status: 'Done', ageDays: 9 });
  });

  test('the detail page: each stage with its status, dates, days and documents; Dispatch says it is not built', () => {
    const stages = stagesOf(trail(), '2026-10-07', (d) => d.toISOString().slice(0, 10));
    expect(stages.map((s) => [s.name, s.status, s.startedOn, s.endedOn, s.days])).toEqual([
      ['Order Received', 'Completed', '2026-10-01', '2026-10-01', 1],
      ['SOB', 'Completed', '2026-10-01', '2026-10-02', 2],
      ['ArtWork', 'Completed', '2026-10-02', '2026-10-04', 3],
      ['Job Sheet', 'Completed', '2026-10-04', '2026-10-05', 2],
      ['Job Card', 'In Progress', '2026-10-05', null, 3],
      ['Dispatch', 'Pending', null, null, null],
    ]);
    expect(stages[4].documents).toEqual([{ id: 'jc', number: 'JC', status: 'open' }]);
    expect(stages[5].note).toContain('Dispatch is not built yet');
    expect(stagesOf(trail({ sheets: [], cards: [] }), '2026-10-07', (d) => d.toISOString().slice(0, 10))[3].status).toBe('Not Generated');
  });

  test('a stage by its step, key or name; the Job Card track\'s steps per workflow; the paper spec', () => {
    expect([stageOfInput('Job Card'), stageOfInput('job_card'), stageOfInput(3), stageOfInput('artwork'), stageOfInput('nope')]).toEqual([5, 5, 3, 3, null]);
    expect(stepTrackOf('printing_plate', null)).toMatchObject({ step: 0, totalSteps: 4, label: 'Not Sent for Process Yet' });
    expect(stepTrackOf('printing_plate', 'viewed')).toMatchObject({ step: 3, totalSteps: 4, label: 'Seen by Vendor', decision: null });
    expect(stepTrackOf('die_drawing', 'correction_required')).toMatchObject({ workflow: 'die', step: 5, totalSteps: 5, label: 'Need Corrections', decision: 'Need Corrections' });
    expect(stepTrackOf('foils', 'done')).toMatchObject({ workflow: 'block', step: 3, totalSteps: 3, label: 'Complete' });
    expect(stepTrackOf('emboss', 'cancelled')).toMatchObject({ step: 0, label: 'Cancelled' });
    expect([paperSpecOf('Art Card', 300), paperSpecOf(null, 300), paperSpecOf(' Art Card ', 0), paperSpecOf(null, null)]).toEqual(['300 GSM Art Card', '300 GSM', 'Art Card', null]);
  });
});

describe('stock reports and list filters', () => {
  test('aging buckets at their edges; the ledger check\'s differences', () => {
    expect([0, 30, 31, 60, 61, 90, 91, 180, 181].map(bucketOf)).toEqual(['0_30', '0_30', '31_60', '31_60', '61_90', '61_90', '91_180', '91_180', 'over_180']);
    expect([isBucket('31_60'), isBucket('1_2')]).toEqual([true, false]);
    expect(ledgerDifferenceOf({ balanceQty: 100, ledgerQty: 90.5, balanceValue: 1000, ledgerValue: 905 })).toEqual({ quantityDifference: 9.5, valueDifference: 95, missingBalance: false });
    expect(ledgerDifferenceOf({ balanceQty: null, ledgerQty: 4, balanceValue: null, ledgerValue: 40 })).toEqual({ quantityDifference: -4, valueDifference: -40, missingBalance: true });
  });

  test('dates: YYYY-MM-DD that exist, from not after to; either alone', () => {
    expect(dateRangeOf({ fromDate: '2026-10-01', toDate: '2026-10-30' })).toEqual({ from: '2026-10-01', to: '2026-10-30' });
    expect(dateRangeOf({ toDate: '2026-10-30' })).toEqual({ from: null, to: '2026-10-30' });
    expect(dateRangeOf({ fromDate: ['2026-10-01', '2026-10-05'] })).toEqual({ from: '2026-10-01', to: null });
    expect(() => dateRangeOf({ fromDate: '2026-10-30', toDate: '2026-10-01' })).toThrow('To date can\'t be earlier than from date');
    expect(() => filterDateOf('2026-02-30', 'From date')).toThrow('From date is a date like 2026-10-30 ("2026-02-30")');
    expect(() => filterDateOf('30/10/2026', 'To date')).toThrow('To date is a date like');
  });

  test('statuses: one or several, the report tabs\' words, all for every status; ids one or several, checked', () => {
    expect(statusesOf(undefined)).toBeNull();
    expect(statusesOf('all')).toBeNull();
    expect(statusesOf('deleted')).toEqual(['cancelled']);
    expect(statusesOf('pending, Completed')).toEqual(['pending', 'complete']);
    expect(statusesOf(['pending', 'cancelled'])).toEqual(['pending', 'cancelled']);
    expect(statusesOf('complete', { complete: 'done' })).toEqual(['done']);
    const a = '0b7f6a52-3c2e-4b8e-9a51-6f0c1d2e3f40';
    const b = '1c8e7b63-4d3f-4c9f-8b62-7a1d2e3f4051';
    expect(idsOf(`${a}, ${b.toUpperCase()},`, 'client')).toEqual([a, b]);
    expect(idsOf(undefined, 'client')).toEqual([]);
    expect(() => idsOf('nope', 'client')).toThrow('Not a valid client id: nope');
  });
});
