import { XLSX_MAX_ROWS } from '../integration/excel/xlsx';

/**
 * List paging, with the current app's answer shape (its list screens read it):
 *   data: { data: [...], pagination: { total, page, limit, totalPages, hasNextPage, hasPrevPage } }
 */
export const parsePaging = (query: { page?: string | number; limit?: string | number }) => {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const limit = Math.min(200, Math.max(1, Math.floor(Number(query.limit) || 10)));
  return { page, limit, offset: (page - 1) * limit };
};

export const paged = <T>(rows: T[], total: number, { page, limit }: { page: number; limit: number }) => ({
  data: rows,
  pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
});

export type Paging = ReturnType<typeof parsePaging>;

/**
 * A list's Excel export: every row in one page, one more than a file takes (XLSX_MAX_ROWS, 100000), so a list too
 * long is refused (narrow it first), never cut
 */
export const EXPORT_PAGING: Paging = { page: 1, limit: XLSX_MAX_ROWS + 1, offset: 0 };

/** The page asked for, or every row for the export */
export const pagingOf = (query: { page?: string | number; limit?: string | number }, all = false): Paging => (all ? EXPORT_PAGING : parsePaging(query));
