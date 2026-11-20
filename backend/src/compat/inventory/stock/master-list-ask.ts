import { paged } from '../../../common/paging';
import { oldPaging } from '../../orders/orders-shared';
import { listAsk } from '../../orders/production/list-ask';

/**
 * What a Setup master's list asks (owner 2026-11-17: Shifts, Reasons and Floor People in the Job Sheet Preparation list):
 * listAsk's words, its tab's statuses as the master's status (active 1, inactive 0; anything else matches nothing), and
 * whether the layout asked at all (its tab in ?filter= or its ?page=). Not the layout: the old screen's ?status=all
 */
export const masterListAsk = (query: Record<string, unknown>, statusField: string) => {
  const ask = listAsk(query, statusField);
  const statuses = [...new Set(ask.statuses.map((s) => (s === 'active' || s === '1' ? 1 : s === 'inactive' || s === '0' ? 0 : -1)))];
  return { ...ask, statuses, layout: ask.statuses.length > 0 || query.page !== undefined };
};

/** One page of a short master's rows, in the list's answer shape ({ data, pagination }) */
export const pageOfRows = <T>(rows: T[], query: Record<string, unknown>) => {
  const paging = oldPaging(query, 10);
  return paged(rows.slice(paging.offset, paging.offset + paging.limit), rows.length, paging);
};
