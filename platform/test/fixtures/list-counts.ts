/**
 * A list's tab counts (GET <list>/counts, owner decision 2026-10-31) checked against the list itself: for the same
 * query, the total is the list's total with no status asked, the tabs add up to it (each document under one), and
 * each tab and view is the list's total with ?status=<word>. The query's own status is not a filter of the counts (the
 * tabs are the statuses), every other filter is. For the MR list, its Review queue's tabs the same way (?reviewStatus).
 */
import type supertest from 'supertest';
import { expect } from 'vitest';

type Http = () => supertest.Agent;
type Headers = Record<string, string>;

const totalOf = async (http: Http, base: string, params: URLSearchParams, headers: Headers): Promise<number> => {
  const res = await http().get(`${base}?${params.toString()}`).set(headers);
  expect(res.status, `${base}?${params}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.data.pagination.total;
};

export const expectCountsMatchList = async (
  http: Http, path: string, headers: Headers, { tabs, views = [] }: { tabs: readonly string[]; views?: readonly string[] }, opts: { reviewTabs?: readonly string[] } = {},
) => {
  const [base, query = ''] = path.split('?');
  const res = await http().get(`${base}/counts${query ? `?${query}` : ''}`).set(headers);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const counts = res.body.data as { total: number; byStatus: Record<string, number>; views: Record<string, number>; reviewTabs?: { total: number; byTab: Record<string, number> } };
  const params = new URLSearchParams(query);
  const status = params.get('status');
  params.delete('status');
  params.set('limit', '1');
  // The tabs and views asked, in their order
  expect(Object.keys(counts.byStatus)).toEqual([...tabs]);
  expect(Object.keys(counts.views)).toEqual([...views]);
  // Each tab the list's total for it; together the list's total
  expect(counts.total).toBe(await totalOf(http, base, params, headers));
  expect(Object.values(counts.byStatus).reduce((t, n) => t + n, 0)).toBe(counts.total);
  for (const word of [...tabs, ...views]) {
    const p = new URLSearchParams(params);
    p.set('status', word);
    expect([word, (counts.byStatus[word] ?? counts.views[word])]).toEqual([word, await totalOf(http, base, p, headers)]);
  }
  if (opts.reviewTabs) {
    const review = new URLSearchParams(params);
    if (status) review.set('status', status);
    review.delete('reviewStatus');
    expect(Object.keys(counts.reviewTabs?.byTab ?? {})).toEqual([...opts.reviewTabs]);
    const all = new URLSearchParams(review);
    all.set('reviewStatus', 'all');
    expect(counts.reviewTabs?.total).toBe(await totalOf(http, base, all, headers));
    expect(Object.values(counts.reviewTabs?.byTab ?? {}).reduce((t, n) => t + n, 0)).toBe(counts.reviewTabs?.total);
    for (const tab of opts.reviewTabs) {
      const p = new URLSearchParams(review);
      p.set('reviewStatus', tab);
      expect([tab, counts.reviewTabs?.byTab[tab]]).toEqual([tab, await totalOf(http, base, p, headers)]);
    }
  }
  return counts;
};
