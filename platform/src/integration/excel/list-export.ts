import type { Response } from 'express';
import { rowWord } from '../../common/display-words';
import { EXPORT_SHEETS, ExportSheet, ExportSheetKey } from '../../modules/reports/domain/export-columns';
import { sendXlsx, XlsxColumn } from './xlsx';

type Row = Record<string, unknown>;

/**
 * A list's export sheet as the exporter's columns: each column the row's field, a status in the current app's words
 * (the one display-words map, common/display-words.ts)
 */
export const exportColumnsOf = (sheet: ExportSheet): XlsxColumn<Row>[] => sheet.columns.map((col) => {
  const { field } = col;
  if (field === null) return { header: col.header, value: () => null };
  if (col.type === 'status') {
    if (!col.words) throw new Error(`${sheet.fileName}: the status column ${col.header} names no words`);
    const words = col.words;
    return { header: col.header, value: (row: Row) => rowWord(words, row, field) };
  }
  return { header: col.header, value: (row: Row) => row[field], ...(col.type ? { type: col.type } : {}) };
});

/**
 * A list answered as its Excel file (GET <list>/export): the rows the list gives for the same query, in its order, the
 * columns and file name of its export sheet (reports/domain/export-columns.ts)
 */
export const sendListExport = async (res: Response, key: ExportSheetKey, rows: object[]): Promise<void> => {
  const sheet: ExportSheet = EXPORT_SHEETS[key];
  await sendXlsx(res, sheet.fileName, exportColumnsOf(sheet), rows as Row[], { sheetName: sheet.sheetName });
};
