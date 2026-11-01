import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { DomainError } from '../../core/domain-error';

/**
 * The generic Excel exporter any list can use: columns plus rows give an .xlsx file (one sheet, the headings bold,
 * frozen and filterable). Values keep their kind: numbers stay numbers, money has 2 decimals, dates are Excel dates
 * (a date-only "2026-10-30" is that day, never shifted by a time zone). Nothing is read or written elsewhere.
 *
 *   const columns: XlsxColumn<Row>[] = [{ header: 'PO No.', value: 'number' }, { header: 'Total', value: 'totalAmount', type: 'money' }];
 *   await sendXlsx(res, 'purchase-orders', columns, rows);
 */
export type XlsxType = 'text' | 'number' | 'money' | 'date' | 'datetime';

export interface XlsxColumn<Row> {
  /** The heading in the first row */
  header: string;
  /** The row's field, or a function of the row */
  value: (keyof Row & string) | ((row: Row) => unknown);
  /** How the value is written (default text, true / false as Yes / No; a number value is written as a number) */
  type?: XlsxType;
  /** Width in characters (default: from the heading and the values, 8 to 60) */
  width?: number;
}

export interface XlsxOptions {
  /** The sheet's name (default "Sheet1"; at most 31 characters, no : \ / ? * [ ]) */
  sheetName?: string;
}

/** The most rows one file takes (a bigger list is narrowed by its filters first) */
export const XLSX_MAX_ROWS = 100000;
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const FORMATS: Record<XlsxType, string | undefined> = { text: '@', number: undefined, money: '#,##0.00', date: 'dd-mmm-yyyy', datetime: 'dd-mmm-yyyy hh:mm' };

/** A date-only value is that day at 00:00 UTC (Excel dates have no time zone) */
const asDate = (v: unknown): Date | null => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' && v) {
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
};

const cellValue = (v: unknown, type: XlsxType): ExcelJS.CellValue => {
  if (v === null || v === undefined || v === '') return null;
  if (type === 'date' || type === 'datetime') return asDate(v) ?? String(v);
  if (type === 'number' || type === 'money') {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : String(v);
  }
  if (typeof v === 'number' || typeof v === 'boolean') return type === 'text' && typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v;
  if (v instanceof Date) return v;
  if (Array.isArray(v)) return v.length ? v.map((x) => String(x)).join(', ') : null;
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
};

const sheetNameOf = (name?: string) => (name || 'Sheet1').replace(/[:\\/?*[\]]/g, ' ').slice(0, 31).trim() || 'Sheet1';

/** The .xlsx file of these rows */
export const toXlsx = async <Row>(columns: XlsxColumn<Row>[], rows: Row[], options: XlsxOptions = {}): Promise<Buffer> => {
  if (!columns.length) throw new Error('An Excel export needs at least one column');
  if (rows.length > XLSX_MAX_ROWS) throw new DomainError(`At most ${XLSX_MAX_ROWS} rows go in one Excel file (${rows.length} asked): narrow the list first`, 422);
  const book = new ExcelJS.Workbook();
  book.creator = 'ParthOffset platform';
  // Fixed dates: the same rows always give the same file
  book.created = new Date(0);
  book.modified = new Date(0);
  const sheet = book.addWorksheet(sheetNameOf(options.sheetName), { views: [{ state: 'frozen', ySplit: 1 }] });
  const read = (c: XlsxColumn<Row>, row: Row) => (typeof c.value === 'function' ? c.value(row) : row[c.value as keyof Row]);
  const values = rows.map((row) => columns.map((c) => {
    const raw = read(c, row);
    return cellValue(raw, c.type ?? (typeof raw === 'number' ? 'number' : 'text'));
  }));
  sheet.columns = columns.map((c, i) => {
    const longest = Math.max(c.header.length, ...values.slice(0, 500).map((r) => (r[i] === null ? 0 : r[i] instanceof Date ? 12 : String(r[i]).length)));
    const type = c.type;
    return { header: c.header, key: `c${i}`, width: c.width ?? Math.min(60, Math.max(8, longest + 2)), style: type && FORMATS[type] ? { numFmt: FORMATS[type] } : {} };
  });
  for (const r of values) sheet.addRow(r);
  const head = sheet.getRow(1);
  head.font = { bold: true };
  head.alignment = { vertical: 'middle' };
  head.eachCell((cell) => { cell.numFmt = 'General'; });
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return Buffer.from(await book.xlsx.writeBuffer());
};

/** A safe file name: letters, digits, . _ - only, ending in .xlsx */
export const xlsxFileName = (name: string) => `${(name.replace(/\.xlsx$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'export').slice(0, 100)}.xlsx`;

/** The route helper: answers the rows as an .xlsx download (a controller method with @Res() calls it) */
export const sendXlsx = async <Row>(res: Response, fileName: string, columns: XlsxColumn<Row>[], rows: Row[], options: XlsxOptions = {}): Promise<void> => {
  const file = await toXlsx(columns, rows, options);
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${xlsxFileName(fileName)}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.send(file);
};
