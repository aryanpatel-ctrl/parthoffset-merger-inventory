import { agingBucketLabel } from './stock-report-rules';
import { displayWord } from '../../../common/display-words';
import type { XlsxColumn } from '../../../integration/excel/xlsx';
import { HISTORY_COLUMNS, PENDING_COLUMNS } from './pending-rules';
import { STAGES } from './progress-rules';

/**
 * The reports' own Excel downloads (domain: no database), each its report's rows for the same query, every row, with
 * the same right (the report routes' own). Where the current app had a download, its columns and file name: Pending Qty
 * (PendingQtyReport.xlsx / PendingQtyHistoryReport.xlsx, reports.service.js generatePendingQtyReport: an order with
 * one entry as one row; with more, the order's row and then each entry's), Product-Wise Progress (its page's CSV
 * export, Product_Wise_Progress_Report_<day>.csv, as an Excel file: the same headings, the stage's number columns as
 * the page leaves them out). The stock reports had no download: the columns of their screens (Stock Aging, the Stock
 * Summary "as on", the reconcile screen), every value in its own cell. Statuses and names in the current app's words
 * (common/display-words.ts).
 */
type Row = Record<string, unknown>;

export interface ReportSheet {
  fileName: string;
  sheetName: string;
  columns: XlsxColumn<Row>[];
}

const col = (header: string, value: XlsxColumn<Row>['value'], type?: XlsxColumn<Row>['type']): XlsxColumn<Row> => (type ? { header, value, type } : { header, value });
const itemTypeLabel = (type: unknown) => displayWord('itemType', type) || null;
const list = (v: unknown) => (Array.isArray(v) ? v : []);

// ---- Pending Qty ----

/** An order of the Pending Qty report as it answers it (the active view), the fields the download reads */
export interface PendingReportRow {
  date: string; productName: string; poNo: string; artworkNumber: string; sobNo: string; clientName: string; categoryName: string; paperTypeName: string;
  jobCardNo: string; orderQty: number; productionQty: number; pendingQtyDisplay: string;
  batches?: { batchName: string; jobCardNo: string; orderQty: number; productionQty: number; pendingQtyDisplay: string }[];
  earlierPendingQtyDisplay?: string; closedReason?: string; batchName?: string;
}

/** The download's columns: the current one's (pending-rules.ts PENDING_COLUMNS, HISTORY_COLUMNS), the date a date */
export const pendingSheet = (history: boolean): ReportSheet => ({
  fileName: history ? 'PendingQtyHistoryReport.xlsx' : 'PendingQtyReport.xlsx',
  sheetName: history ? 'Pending Qty History Report' : 'Pending Qty Report',
  columns: (history ? HISTORY_COLUMNS : PENDING_COLUMNS).map((c) => col(c.header, c.key, c.key === 'date' ? 'date' : c.key === 'orderQty' || c.key === 'productionQty' ? 'number' : undefined)),
});

/**
 * The download's rows from the report's: an order with one entry (a Job Sheet or a Set to 0 of it), or none yet, is
 * one row with its figures; an order with more is its row (the order's figures) and then each entry's (what was left
 * before it, what it counts, what is left after it), as the current download writes them. The history: one row per Set
 * to 0, with the pending it closed and why. Every row carries the order's date, as the current download
 */
export const pendingExportRows = (rows: PendingReportRow[], history: boolean): Row[] => rows.flatMap((r) => {
  const head = {
    date: r.date, productName: r.productName, poNo: r.poNo, artworkNumber: r.artworkNumber, sobNumber: r.sobNo, clientName: r.clientName, categoryName: r.categoryName,
    paperTypeName: r.paperTypeName,
  };
  if (history) {
    return [{ ...head, batchName: r.batchName ?? '-', jobCardNumber: r.jobCardNo, orderQty: r.orderQty, productionQty: r.productionQty, pendingQtyDisplay: r.pendingQtyDisplay,
      earlierPendingQtyDisplay: r.earlierPendingQtyDisplay ?? '-', closedReason: r.closedReason || '-' }];
  }
  const entries = r.batches ?? [];
  const order = { ...head, batchName: entries.length === 1 ? entries[0].batchName : '-', jobCardNumber: r.jobCardNo, orderQty: r.orderQty, productionQty: r.productionQty, pendingQtyDisplay: r.pendingQtyDisplay };
  if (entries.length <= 1) return [order];
  return [order, ...entries.map((e) => ({ ...head, batchName: e.batchName, jobCardNumber: e.jobCardNo, orderQty: e.orderQty, productionQty: e.productionQty, pendingQtyDisplay: e.pendingQtyDisplay }))];
});

// ---- Product-Wise Progress ----

/**
 * The page's export columns for the stage asked (its step, null: every stage): the SOB number unless the stage is
 * Order Received, the Job Sheet number only at Job Sheet or later but not Work Order, the Work Order number only at
 * Work Order or later, as the current page leaves them out
 */
export const progressSheet = (step: number | null, today: string): ReportSheet => {
  const showSob = step !== 1;
  const showSheet = step === null || ![1, 2, 3, 5].includes(step);
  const showCard = step === null || ![1, 2, 3, 4].includes(step);
  return {
    fileName: `Product_Wise_Progress_Report_${today}.xlsx`,
    sheetName: 'Product Wise Progress',
    columns: [
      // The product with its code, unless the name already holds it
      col('PRODUCT NAME', (r) => (r.productCode && r.productCode !== '-' && !String(r.productName ?? '').includes(String(r.productCode)) ? `${r.productName || '-'} (${r.productCode})` : r.productName || '-')),
      ...(showSob ? [col('SOB NO', (r) => r.sobNo || '-')] : []),
      ...(showSheet ? [col('JOB SHEET NO', (r) => r.jobSheetNo || '-')] : []),
      ...(showCard ? [col('WORK ORDER NO', (r) => r.jobCardNo || '-')] : []),
      col('CLIENT', (r) => r.client || '-'),
      col('ORDER ID', (r) => r.orderNo || '-'),
      col('QTY', (r) => Number(r.qty) || 0, 'number'),
      col('CURRENT STAGE', (r) => r.currentStage || '-'),
      col('STAGE PROGRESS', (r) => `Stage ${(r.stageProgress as { step?: number } | undefined)?.step ?? 1}/${STAGES.length}`),
      col('DAYS ELAPSED', (r) => r.daysElapsed || '-'),
      col('DUE DATE', (r) => r.dueOn ?? null, 'date'),
      col('STATUS', (r) => r.status || '-'),
    ],
  };
};

// ---- Stock reports ----

/** Stock aging (its screen: item, batch, bin, first received, age, qty, rate, value, flags), every lot of the query */
export const STOCK_AGING_SHEET: ReportSheet = {
  fileName: 'StockAgingReport.xlsx',
  sheetName: 'Stock Aging',
  columns: [
    col('Item', 'itemName'), col('Item Code', 'itemCode'), col('Item Type', (r) => itemTypeLabel(r.itemType)), col('Batch', (r) => r.batchNumber || null),
    col('Bin', 'locationName'), col('Stock Type', (r) => displayWord('stockType', r.stockType)), col('First Received', 'sinceOn', 'date'), col('Age (days)', 'ageDays', 'number'),
    col('Age Bucket', (r) => agingBucketLabel(r.bucket)), col('Qty', 'quantity', 'number'), col('Unit', 'unit'), col('Rate', 'rate', 'number'), col('Value', 'value', 'money'),
    col('Expiry Date', 'expiryDate', 'date'),
    // The screen's badges: expired, re-test (older than the company's days without an expiry date), held (not usable)
    col('Flags', (r) => [r.expired ? 'Expired' : null, r.retestDue ? 'Re-test due' : null, r.retestSuggested ? 'Re-test' : null, r.held ? 'Held' : null].filter(Boolean)),
  ],
};

/** The stock balance by its grouping (item type, location, item, lot), as the report answers each */
export const stockBalanceSheet = (groupBy: string): ReportSheet => {
  const sheet = (columns: XlsxColumn<Row>[]): ReportSheet => ({ fileName: 'StockBalanceReport.xlsx', sheetName: 'Stock Balance', columns });
  if (groupBy === 'lot') {
    return sheet([
      col('Item', 'itemName'), col('Item Code', 'itemCode'), col('Item Type', (r) => itemTypeLabel(r.itemType)), col('Batch', (r) => r.batchNumber || null), col('Bin', 'locationName'),
      col('Stock Type', (r) => displayWord('stockType', r.stockType)), col('Quantity', 'totalQuantity', 'number'), col('Unit', 'unit'), col('Rate', 'rate', 'number'),
      col('Value', 'totalValue', 'money'), col('Expiry Date', 'expiryDate', 'date'), col('Expired', (r) => !!r.expired),
    ]);
  }
  if (groupBy === 'item') {
    return sheet([
      col('Item', 'itemName'), col('Item Code', 'itemCode'), col('Type', (r) => itemTypeLabel(r.itemType)), col('Quantity', 'totalQuantity', 'number'), col('Unit', 'unit'),
      col('Avg Rate', 'avgRate', 'money'), col('Value', 'totalValue', 'money'), col('Bins', (r) => list(r.locations)), col('Lots', 'batches', 'number'),
    ]);
  }
  if (groupBy === 'location') {
    return sheet([
      col('Bin', 'locationName'), col('Item Types', (r) => list(r.itemTypes).map(itemTypeLabel)), col('Lots', 'totalItems', 'number'), col('Quantity', 'totalQuantity', 'number'),
      col('Value', 'totalValue', 'money'),
    ]);
  }
  return sheet([
    col('Item Type', (r) => itemTypeLabel(r.itemType)), col('Items', 'uniqueItemsCount', 'number'), col('Lots', 'totalItems', 'number'), col('Quantity', 'totalQuantity', 'number'),
    col('Value', 'totalValue', 'money'),
  ]);
};

/** The ledger check (the reconcile screen: item, location, batch, stored and ledger quantity, difference), with the values */
export const LEDGER_CHECK_SHEET: ReportSheet = {
  fileName: 'LedgerCheckReport.xlsx',
  sheetName: 'Ledger Check',
  columns: [
    col('Item', 'itemName'), col('Location', 'locationName'), col('Batch', (r) => r.batch || null), col('Stock Type', (r) => displayWord('stockType', r.stockType)),
    col('Stored Qty', 'balanceQty', 'number'), col('Ledger Qty', 'ledgerQty', 'number'), col('Difference', 'quantityDifference', 'number'),
    col('Stored Value', 'balanceValue', 'money'), col('Ledger Value', 'ledgerValue', 'money'), col('Value Difference', 'valueDifference', 'money'),
    col('No Stock Row', (r) => !!r.missingBalance),
  ],
};
