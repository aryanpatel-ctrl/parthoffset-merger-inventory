import { SQL, sql } from 'drizzle-orm';

/**
 * A list's tab counts (GET <list>/counts, owner decision 2026-10-31: as the current app's /counts and stats routes,
 * which its list buttons read): the number of documents per tab, for the list's own query (its filters, plant scope and
 * read right) except the tabs themselves (status), worked out in the database in one query.
 *   total     the list's total for that query with no status asked
 *   byStatus  each tab word of the list (the words its status filter takes): each document is under exactly one, so
 *             they add up to total, and each is the list's total with ?status=<word>
 *   views     the list's views that cut across the tabs (a PO's overdue is also sent or partly received): each the
 *             list's total with ?status=<word>, not part of the sum
 */
export interface TabCounts {
  total: number;
  byStatus: Record<string, number>;
  views: Record<string, number>;
}

/** The columns of one count query: the total, and each tab's and view's count (column names t0, t1 …: any word is safe) */
export const tabCountColumns = (conditions: (SQL | undefined)[]) => Object.fromEntries([
  ['total', sql<number>`count(*)::int`],
  ...conditions.map((c, i) => [`t${i}`, c ? sql<number>`(count(*) filter (where ${c}))::int` : sql<number>`count(*)::int`]),
]) as Record<string, SQL<number>>;

/** The answer of a list's counts from its count query's row: the tabs, then the views, in the order the conditions were given */
export const tabCountsOf = (row: Record<string, unknown> | undefined, tabs: readonly string[], views: readonly string[] = []): TabCounts => {
  const n = (i: number) => Number(row?.[`t${i}`] ?? 0);
  return {
    total: Number(row?.total ?? 0),
    byStatus: Object.fromEntries(tabs.map((t, i) => [t, n(i)])),
    views: Object.fromEntries(views.map((v, i) => [v, n(tabs.length + i)])),
  };
};

/** The answer from counts per status (a list whose tabs are its statuses): each tab's count, 0 for none; total: every row */
export const statusCountsOf = (rows: { status: string; n: number }[], tabs: readonly string[]): TabCounts => ({
  total: rows.reduce((t, r) => t + Number(r.n), 0),
  byStatus: Object.fromEntries(tabs.map((t) => [t, Number(rows.find((r) => r.status === t)?.n ?? 0)])),
  views: {},
});
