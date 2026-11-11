import { AnyColumn, SQL, sql } from 'drizzle-orm';

/**
 * A list's sort from its column headers (owner 2026-11-09: one list look, every list sorts by its columns): ?sort=field
 * ascending, ?sort=-field descending, one of the list's own sortable columns. The database sorts, so the order covers every
 * page, not the one on the screen. Anything not in the list's columns is its usual order; that order also breaks a tie, so a
 * page never shifts between two reads. Empty values go last either way.
 */
export type SortColumns = Record<string, SQL | AnyColumn>;

export const sortOf = (asked: unknown, columns: SortColumns, usual: SQL[]): SQL[] => {
  const text = typeof asked === 'string' ? asked.trim() : '';
  const column = columns[text.replace(/^-/, '')];
  if (!column) return usual;
  return [sql`${column} ${sql.raw(text.startsWith('-') ? 'desc' : 'asc')} nulls last`, ...usual];
};

/** The same as one ORDER BY clause, for a list written in SQL */
export const sortSql = (asked: unknown, columns: SortColumns, usual: SQL[]): SQL => sql.join(sortOf(asked, columns, usual), sql`, `);
