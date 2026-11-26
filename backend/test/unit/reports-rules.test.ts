/**
 * Report rules without a database: the Pending Qty report's running balance per order and batch (Set to 0 only on
 * the latest Job Sheet, the active view, the current app's display), Product-Wise Progress (stages from the document
 * flow, timing and status, the detail page's stages, the Job Card track's workflow steps), the aging buckets and
 * ledger differences, the list filters the old report pages become (dates, statuses, ids) and every list's export.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { describe, expect, test } from 'vitest';
import { statusCountsOf, tabCountColumns, tabCountsOf } from '../../src/common/list-counts';
import { codesOf, dateRangeOf, filterDateOf, flagOf, idsOf, searchOf, statusesOf, statusWhere } from '../../src/common/list-filters';
import { EXPORT_PAGING, pagingOf } from '../../src/common/paging';
import { exportColumnsOf } from '../../src/integration/excel/list-export';
import { XLSX_MAX_ROWS } from '../../src/integration/excel/xlsx';
import { COUNT_STATUS_WORDS, MR_STATUS_WORDS } from '../../src/modules/stock/stock-lists.service';
import { PO_STATUS_WORDS } from '../../src/modules/purchasing/purchasing-lists.service';
import { RETURN_STATUS_WORDS } from '../../src/modules/receiving/receiving-lists.service';
import { EXPORT_SHEETS } from '../../src/modules/reports/domain/export-columns';
import { activeGroupsOf, matchesSearch, orderPendingOf, pendingDisplayOf, pendingGroupsOf, stillToPlanOf } from '../../src/modules/reports/domain/pending-rules';
import { daysCounted, paperSpecOf, stageOf, stageOfInput, stagesOf, stepTrackOf, timingOf, Trail } from '../../src/modules/reports/domain/progress-rules';
import { LEDGER_CHECK_SHEET, pendingExportRows, pendingSheet, progressSheet, STOCK_AGING_SHEET, stockBalanceSheet } from '../../src/modules/reports/domain/report-exports';
import { agingBucketLabel, agingBucketsOf, bucketOf, isBucket, ledgerDifferenceOf } from '../../src/modules/reports/domain/stock-report-rules';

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
    expect(stageOf(trail({ cards: [{ ...doc('jc', 'completed', '2026-10-06T06:00:00'), completedAt: at('2026-10-08T06:00:00'), sheetId: 'js' }] }))).toMatchObject({ step: 6, since: at('2026-10-08T06:00:00') });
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
    // A foils or emboss step its team saved as a draft: still at its first step (not sent)
    expect(stepTrackOf('emboss', 'draft')).toMatchObject({ workflow: 'block', step: 1, totalSteps: 3, label: 'Draft' });
    expect(stepTrackOf('emboss', 'cancelled')).toMatchObject({ step: 0, label: 'Cancelled' });
    expect([paperSpecOf('Art Card', 300), paperSpecOf(null, 300), paperSpecOf(' Art Card ', 0), paperSpecOf(null, null)]).toEqual(['300 GSM Art Card', '300 GSM', 'Art Card', null]);
  });
});

describe('stock reports and list filters', () => {
  test('aging buckets at their edges; the ledger check\'s differences', () => {
    expect([0, 30, 31, 60, 61, 90, 91, 180, 181].map((d) => bucketOf(d))).toEqual(['0_30', '0_30', '31_60', '31_60', '61_90', '61_90', '91_180', '91_180', 'over_180']);
    expect([isBucket('31_60'), isBucket('1_2')]).toEqual([true, false]);
    // The tenant's own limits (setting reports.stock_aging_limits, owner 2026-11-22): sorted, each once; none: the starting ones
    expect(agingBucketsOf([90, 45, 45])).toEqual([{ key: '0_45', label: '0–45 days', maxDays: 45 }, { key: '46_90', label: '46–90 days', maxDays: 90 }, { key: 'over_90', label: 'Over 90 days', maxDays: null }]);
    expect([bucketOf(46, [45, 90]), bucketOf(91, [45, 90]), isBucket('31_60', [45, 90]), agingBucketsOf([]).length]).toEqual(['46_90', 'over_90', false, 5]);
    expect([agingBucketLabel('31_60'), agingBucketLabel('over_180')]).toEqual(['31–60 days', 'Over 180 days']);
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

describe('the list buttons\' words and the exports', () => {
  const dialect = new PgDialect();
  const text = (q: ReturnType<typeof statusWhere>) => (q ? (({ sql: t, params }) => ({ sql: t, params }))(dialect.sqlToQuery(q)) : null);

  test('a word for several statuses; a view that is a condition of its own; codes, flags and search words checked', () => {
    expect(statusesOf('received, partly_received', { received: ['received', 'closed'], partly_received: 'partially_received' })).toEqual(['received', 'closed', 'partially_received']);
    // The inventory lists' words: a count is completed, the PO list's Received, the return's Not sent, the MR's Partly fulfilled
    expect(statusesOf('completed,deleted', COUNT_STATUS_WORDS)).toEqual(['completed', 'cancelled']);
    expect(statusesOf('sent_to_vendor,received', PO_STATUS_WORDS)).toEqual(['sent', 'received']);
    expect(statusesOf('not_sent,submitted,credit_received', RETURN_STATUS_WORDS)).toEqual(['draft', 'closed']);
    expect(statusesOf('partially_fulfilled', MR_STATUS_WORDS)).toEqual(['approved']);
    const status = sql.raw('d.status');
    expect(statusWhere(status, null)).toBeUndefined();
    expect(text(statusWhere(status, ['draft']))).toEqual({ sql: 'd.status = $1', params: ['draft'] });
    expect(text(statusWhere(status, ['draft', 'on_hold'], { on_hold: sql`held` }))).toEqual({ sql: '(d.status = $1 or held)', params: ['draft'] });
    expect(text(statusWhere(status, ['ready'], { ready: undefined }))).toEqual({ sql: 'false', params: [] });
    expect(codesOf('job, Advance', ['job', 'advance', 'reorder'], 'The MR type')).toEqual(['job', 'advance']);
    expect(codesOf(undefined, ['job'], 'The MR type')).toEqual([]);
    expect(() => codesOf('job,urgent', ['job'], 'The MR type')).toThrow('The MR type is job ("urgent")');
    expect([flagOf('true', 'Overdue'), flagOf('0', 'Overdue'), flagOf(undefined, 'Overdue'), flagOf(['yes'], 'Overdue')]).toEqual([true, false, undefined, true]);
    expect(() => flagOf('maybe', 'Overdue')).toThrow('Overdue is true or false ("maybe")');
    expect([searchOf('  PO-7 '), searchOf(['x']), searchOf(undefined)]).toEqual(['PO-7', '', '']);
  });

  test('an export reads every row of its list in one page, one more than a file takes (a longer list is refused, not cut)', () => {
    expect(EXPORT_PAGING).toEqual({ page: 1, limit: XLSX_MAX_ROWS + 1, offset: 0 });
    expect(pagingOf({ page: '3', limit: '20' })).toEqual({ page: 3, limit: 20, offset: 40 });
    expect(pagingOf({ page: '3', limit: '20' }, true)).toBe(EXPORT_PAGING);
  });

  test('every list has its sheet: the current app\'s downloads kept as they were, file names .xlsx, each heading once', () => {
    expect(Object.keys(EXPORT_SHEETS).sort()).toEqual(['artWork', 'coatingPlate', 'debitNote', 'dieDrawing', 'emboss', 'foils', 'grn', 'jobCard', 'jobSheet', 'materialRequisition', 'orderReceived',
      'printingPlate', 'processSteps', 'purchaseOrder', 'purchaseReturn', 'quotationReview', 'rfq', 'salesOrderBooking', 'stockAdjustment', 'stockCount', 'waitingToBuy']);
    for (const [key, sheet] of Object.entries(EXPORT_SHEETS)) {
      expect(sheet.fileName, key).toMatch(/^[A-Za-z]+\.xlsx$/);
      expect(sheet.sheetName.length, key).toBeLessThanOrEqual(31);
      expect(new Set(sheet.columns.map((c) => c.header)).size, key).toBe(sheet.columns.length);
    }
    // The current downloads' headings and file names, unchanged; every column filled (the die drawing's Type is kept
    // since 2026-10-31: auto or manual)
    expect(EXPORT_SHEETS.orderReceived.columns.map((c) => c.header)).toEqual(['Order No', 'Date', 'Client', 'Product', 'PO', 'Category', 'Qty', 'Order Received Status']);
    expect(EXPORT_SHEETS.jobCard.columns.map((c) => c.header)).toEqual(['Job Card No', 'Created Date', 'Sob No', 'Reference ID', 'Category', 'Paper Type', 'GSM', 'Status']);
    expect(Object.values(EXPORT_SHEETS).filter((x) => x.currentRoute).map((x) => x.fileName).sort()).toEqual(['ArtWorkReport.xlsx', 'CoatingPlateReport.xlsx', 'DieDrawingReport.xlsx',
      'EmbossReport.xlsx', 'FoilsReport.xlsx', 'JobCardReport.xlsx', 'JobSheetReport.xlsx', 'OrderReceivedReport.xlsx', 'PrintingPlateReport.xlsx', 'SalesOrderBookingReport.xlsx']);
    expect(Object.entries(EXPORT_SHEETS).flatMap(([k, x]) => x.columns.filter((c) => c.field === null).map((c) => `${k}: ${c.header}`))).toEqual([]);
  });

  test('a status in the current app\'s words (the one display-words map); the columns read the row\'s fields', () => {
    // Every status column names its words
    expect(Object.entries(EXPORT_SHEETS).flatMap(([k, x]) => x.columns.filter((c) => c.type === 'status' && !('words' in c && c.words)).map((c) => `${k}: ${c.header}`))).toEqual([]);
    expect(Object.fromEntries(Object.entries(EXPORT_SHEETS).map(([k, x]) => [k, x.columns.filter((c) => c.type === 'status').map((c) => ('words' in c ? c.words : null))]))).toEqual({
      orderReceived: ['order'], salesOrderBooking: ['sob'], artWork: ['artwork'], foils: ['processStepReport'], emboss: ['processStepReport'], dieDrawing: ['dieDrawingType', 'processStepReport'],
      printingPlate: ['processStepReport'], coatingPlate: ['processStepReport'], processSteps: ['processStep'], jobSheet: ['jobSheet'], jobCard: ['jobCard'], materialRequisition: ['mr'],
      rfq: ['itemType', 'rfqProgress'], waitingToBuy: [], quotationReview: ['quotationReview'], purchaseOrder: ['po'], grn: ['grn'], purchaseReturn: ['returnDecision', 'purchaseReturn'], debitNote: ['debitNote'],
      stockAdjustment: ['adjustmentType', 'stockAdjustment'], stockCount: ['stockCount'],
    });
    const cols = exportColumnsOf(EXPORT_SHEETS.debitNote);
    const row = { number: 'DN-2026-0001', returnNumber: 'PR-2026-0001', supplierName: 'Shree Paper Mart', createdOn: '2026-10-31', totalAmount: 2860.8, settledAmount: 0, status: 'raised' };
    expect(cols.map((c) => [c.header, c.type ?? 'text', typeof c.value === 'function' ? c.value(row) : c.value])).toEqual([
      ['Debit Note #', 'text', 'DN-2026-0001'], ['Purchase Return', 'text', 'PR-2026-0001'], ['Supplier', 'text', 'Shree Paper Mart'], ['Date', 'date', '2026-10-31'],
      ['Total Amount', 'money', 2860.8], ['Settled', 'money', 0], ['Status', 'text', 'Unsettled'],
    ]);
    // The die drawing's type, in the download's words
    const type = exportColumnsOf(EXPORT_SHEETS.dieDrawing).find((c) => c.header === 'Type')?.value as (r: object) => unknown;
    expect([type({ drawingType: 'auto' }), type({ drawingType: 'manual' })]).toEqual(['Auto', 'Manual']);
    // The MR list's columns as the current list screen (owner decision 2026-10-31: department and urgency kept)
    expect(EXPORT_SHEETS.materialRequisition.columns.map((c) => c.header)).toEqual(['MR number', 'Job Card', 'SOB No.', 'Department', 'Customer', 'Items', 'Urgency', 'Status', 'Required by']);
    // A row's other fields in its words: a PO's stage, an RFQ's quotes, a step's kind
    const statusOf = (key: keyof typeof EXPORT_SHEETS, row: object, header = 'Status') => (exportColumnsOf(EXPORT_SHEETS[key]).find((c) => c.header.endsWith(header))?.value as (r: object) => unknown)(row);
    // Names too: an RFQ's item types, an adjustment's type, as the current app's screens name them; its reason the Reasons master's label (the row's)
    expect([statusOf('rfq', { itemTypes: ['ink', 'paper'] }, 'Item type'), statusOf('stockAdjustment', { adjustmentType: 'write_off' }, 'Type'), statusOf('stockAdjustment', { reasonCode: 'found', reasonLabel: 'Found / recovered' }, 'Reason')])
      .toEqual(['Ink & chemicals, Paper', 'Write off (damage / loss)', 'Found / recovered']);
    expect([statusOf('purchaseOrder', { stage: 'sent' }), statusOf('purchaseOrder', { stage: 'on_hold' }), statusOf('quotationReview', { stage: 'sent_back' })]).toEqual(['Sent to Vendor', 'On Hold', 'Returned']);
    expect([statusOf('rfq', { status: 'sent', suppliers: 2, quotes: 1, responses: 1 }), statusOf('rfq', { status: 'sent', suppliers: 2, quotes: 1, responses: 2 })]).toEqual(['Partially Received', 'All Received']);
    expect([statusOf('foils', { kind: 'foils', status: 'done' }), statusOf('printingPlate', { kind: 'printing_plate', status: 'sent', currentRound: 2 }), statusOf('jobCard', { status: 'open' })]).toEqual(['Sent', 'Sent 2', 'Open']);
  });
});

describe("the reports' own downloads (domain/report-exports.ts)", () => {
  const head = { date: '2026-10-20', productName: 'Pantop 40 carton', poNo: 'PO-7781', artworkNumber: '-', sobNo: 'SOB-12', clientName: 'Sun Pharma Ltd', categoryName: 'Box', paperTypeName: 'Art Card' };
  const entry = (batchName: string, jobCardNo: string, orderQty: number, productionQty: number, pendingQtyDisplay: string) => ({ batchName, jobCardNo, orderQty, productionQty, pendingQtyDisplay });
  test('Pending Qty: an order with one entry (or none yet) one row; with more, its row and then each entry\'s; the history one row per Set to 0', () => {
    const one = { ...head, jobCardNo: 'JC-1', orderQty: 10000, productionQty: 6000, pendingQtyDisplay: '-4000', batches: [entry('B1', 'JC-1', 10000, 6000, '-4000')] };
    const none = { ...head, jobCardNo: '-', orderQty: 5000, productionQty: 0, pendingQtyDisplay: '-5000', batches: [] };
    const two = { ...head, jobCardNo: 'JC-1, JC-2', orderQty: 10000, productionQty: 9500, pendingQtyDisplay: '-500', batches: [entry('-', 'JC-1', 10000, 6000, '-4000'), entry('-', 'JC-2', 4000, 3500, '-500')] };
    const pick = (r: Record<string, unknown>) => [r.batchName, r.jobCardNumber, r.orderQty, r.productionQty, r.pendingQtyDisplay, r.sobNumber];
    expect(pendingExportRows([one, none, two], false).map(pick)).toEqual([
      ['B1', 'JC-1', 10000, 6000, '-4000', 'SOB-12'], ['-', '-', 5000, 0, '-5000', 'SOB-12'],
      ['-', 'JC-1, JC-2', 10000, 9500, '-500', 'SOB-12'], ['-', 'JC-1', 10000, 6000, '-4000', 'SOB-12'], ['-', 'JC-2', 4000, 3500, '-500', 'SOB-12'],
    ]);
    const closed = { ...head, batchName: 'B2', jobCardNo: '-', orderQty: 4000, productionQty: 1000, pendingQtyDisplay: '0', earlierPendingQtyDisplay: '-3000', closedReason: 'Client took less' };
    expect(pendingExportRows([closed], true).map((r) => [r.batchName, r.pendingQtyDisplay, r.earlierPendingQtyDisplay, r.closedReason])).toEqual([['B2', '0', '-3000', 'Client took less']]);
    expect([pendingSheet(false).fileName, pendingSheet(true).fileName, pendingSheet(true).columns.map((c) => c.header).slice(-2)]).toEqual(['PendingQtyReport.xlsx', 'PendingQtyHistoryReport.xlsx', ['OLD PENDING QTY', 'CLOSED REASON']]);
  });

  test('Product-Wise Progress: the stage\'s number columns as the current page leaves them out; the product with its code; Stage n/6', () => {
    const headers = (step: number | null) => progressSheet(step, '2026-10-31').columns.map((c) => c.header).filter((h) => h.endsWith(' NO'));
    expect([1, 2, 3, 4, 5, 6, null].map((step) => [step, headers(step)])).toEqual([
      [1, []], [2, ['SOB NO']], [3, ['SOB NO']], [4, ['SOB NO', 'JOB SHEET NO']], [5, ['SOB NO', 'JOB CARD NO']], [6, ['SOB NO', 'JOB SHEET NO', 'JOB CARD NO']], [null, ['SOB NO', 'JOB SHEET NO', 'JOB CARD NO']],
    ]);
    const sheet = progressSheet(null, '2026-10-31');
    expect(sheet.fileName).toBe('Product_Wise_Progress_Report_2026-10-31.xlsx');
    const value = (header: string, row: object) => (sheet.columns.find((c) => c.header === header)?.value as (r: object) => unknown)(row);
    expect([value('PRODUCT NAME', { productName: 'Pantop', productCode: 'P00001BO' }), value('PRODUCT NAME', { productName: 'P00001BO Pantop', productCode: 'P00001BO' }), value('PRODUCT NAME', { productName: 'Pantop', productCode: '-' })])
      .toEqual(['Pantop (P00001BO)', 'P00001BO Pantop', 'Pantop']);
    expect([value('STAGE PROGRESS', { stageProgress: { step: 4 } }), value('SOB NO', { sobNo: '' }), value('QTY', { qty: '12' })]).toEqual(['Stage 4/6', '-', 12]);
  });

  test('the stock reports: the balance\'s columns by its grouping; every file and sheet named', () => {
    expect(['itemType', 'location', 'item', 'lot', 'anything'].map((g) => stockBalanceSheet(g).columns[0].header)).toEqual(['Item Type', 'Bin', 'Item', 'Item', 'Item Type']);
    expect([STOCK_AGING_SHEET.fileName, stockBalanceSheet('lot').fileName, LEDGER_CHECK_SHEET.fileName]).toEqual(['StockAgingReport.xlsx', 'StockBalanceReport.xlsx', 'LedgerCheckReport.xlsx']);
    const flags = STOCK_AGING_SHEET.columns.find((c) => c.header === 'Flags')?.value as (r: object) => unknown;
    expect([flags({ expired: true, held: true }), flags({ retestSuggested: true }), flags({})]).toEqual([['Expired', 'Held'], ['Re-test'], []]);
  });
});

describe('a list\'s tab counts (common/list-counts.ts)', () => {
  test('one count query: the total and each condition, tabs first then views, in the order given; a list of statuses counted per status', () => {
    const dialect = new PgDialect();
    const cols = tabCountColumns([sql`status = 'draft'`, undefined]);
    expect(Object.keys(cols)).toEqual(['total', 't0', 't1']);
    expect(dialect.sqlToQuery(cols.t0).sql).toBe(`(count(*) filter (where status = 'draft'))::int`);
    expect(dialect.sqlToQuery(cols.t1).sql).toBe('count(*)::int');
    expect(tabCountsOf({ total: 5, t0: 2, t1: 3, t2: 1 }, ['draft', 'sent'], ['overdue'])).toEqual({ total: 5, byStatus: { draft: 2, sent: 3 }, views: { overdue: 1 } });
    expect(tabCountsOf(undefined, ['draft'])).toEqual({ total: 0, byStatus: { draft: 0 }, views: {} });
    // Per status: every tab, 0 for none; a status not among the tabs still counts in the total (so the sum check finds it)
    expect(statusCountsOf([{ status: 'open', n: 2 }, { status: 'odd', n: 1 }], ['open', 'complete'])).toEqual({ total: 3, byStatus: { open: 2, complete: 0 }, views: {} });
  });
});
