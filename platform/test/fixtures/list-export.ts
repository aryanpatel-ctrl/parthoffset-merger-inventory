/**
 * A list and its Excel export side by side: the export (GET <list>/export, the same query) is downloaded and read back
 * (exceljs), and its file name, sheet, headings and every cell are checked against the list's own rows for that query,
 * written as the export sheet says (reports/domain/export-columns.ts).
 */
import ExcelJS from 'exceljs';
import type supertest from 'supertest';
import { expect } from 'vitest';
import { XLSX_MIME } from '../../src/integration/excel/xlsx';
import { rowWord } from '../../src/common/display-words';
import { EXPORT_SHEETS, ExportColumn, ExportSheetKey } from '../../src/modules/reports/domain/export-columns';

type Http = () => supertest.Agent;
type Headers = Record<string, string>;

const binary = (res: NodeJS.ReadableStream, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

/** A file route's answer with its bytes */
export const download = (http: Http, path: string, headers: Headers) => http().get(path).set(headers).buffer(true).parse(binary as never);

/** The first sheet of an .xlsx: its name, the headings and the rows (each cell's value, null when empty) */
export const readSheet = async (file: Buffer) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(file as unknown as ArrayBuffer);
  const sheet = book.worksheets[0];
  const width = sheet.getRow(1).cellCount;
  const rows: unknown[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => { rows.push(Array.from({ length: width }, (_, i) => row.getCell(i + 1).value ?? null)); });
  return { name: sheet.name, header: rows[0] as string[], rows: rows.slice(1) };
};

/** What the export writes for a list row's value (xlsx.ts): a list comma-separated, a status in its words, dates as dates */
const cellOf = (row: Record<string, unknown>, col: ExportColumn): unknown => {
  if (col.field === null) return null;
  const v = row[col.field];
  const type = col.type;
  if (type === 'status') return rowWord(col.words as NonNullable<ExportColumn['words']>, row, col.field) || null;
  if (v === null || v === undefined || v === '') return null;
  if (type === 'date' || type === 'datetime') return new Date(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : String(v));
  if (type === 'number' || type === 'money') return Number(v);
  if (Array.isArray(v)) return v.length ? v.map(String).join(', ') : null;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
};
/** Dates to the second (an Excel date is a fraction of a day) */
const norm = (v: unknown) => (v instanceof Date ? `date:${Math.round(v.getTime() / 1000)}` : v);

/**
 * The export of `path` (a list route with its query) gives exactly the list's rows for the same query: file name,
 * sheet name, headings, one row per list row in the same order, every cell its field as the sheet writes it
 */
export const expectExportMatchesList = async (http: Http, path: string, headers: Headers, key: ExportSheetKey) => {
  const sheet = EXPORT_SHEETS[key];
  const [base, query] = path.split('?');
  const list = await http().get(`${base}?${query ? `${query}&` : ''}limit=200`).set(headers);
  expect(list.status, JSON.stringify(list.body)).toBe(200);
  const rows: Record<string, unknown>[] = list.body.data.data;
  expect(list.body.data.pagination.total).toBe(rows.length);
  const file = await download(http, `${base}/export${query ? `?${query}` : ''}`, headers);
  expect(file.status, String(file.body)).toBe(200);
  expect(file.headers['content-type']).toBe(XLSX_MIME);
  expect(file.headers['content-disposition']).toBe(`attachment; filename="${sheet.fileName}"`);
  const got = await readSheet(file.body as Buffer);
  expect(got.name).toBe(sheet.sheetName);
  expect(got.header).toEqual(sheet.columns.map((c) => c.header));
  // Every field the sheet names is one the list gives
  for (const c of sheet.columns) if (c.field !== null && rows.length) expect(rows[0], `${key}: ${c.header} (${c.field})`).toHaveProperty(c.field);
  expect(got.rows.map((r) => r.map(norm))).toEqual(rows.map((r) => sheet.columns.map((c) => norm(cellOf(r, c)))));
  return { rows, cells: got.rows };
};
