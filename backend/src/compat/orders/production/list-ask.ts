import { conditionsOn, oldListQuery } from '../../compat-shapes';
import { textOf } from '../orders-shared';

/**
 * What a manufacturing list asks (owner 2026-11-17: the Job Sheet Preparation list on every manufacturing page): its own
 * words (?status=, ?q=, ?sort=) or the Job Sheet style list's (?search=, ?filter={"$and":[{"<statusField>":{"$in":[…]}}]},
 * ?sort=-createdAt,-updatedAt; its ?status=all is the layout's, not a document's). `statuses` are the tab's
 */
export const listAsk = (query: Record<string, unknown>, statusField: string) => {
  const old = oldListQuery(query);
  const tab = conditionsOn(old.filter, statusField);
  const statuses = (tab.in ?? (tab.eq !== undefined ? [tab.eq] : [])).map(String);
  return {
    status: textOf(query.status), statuses,
    q: textOf(query.q) || old.search || null,
    // The first of a layout's sort list (its tie-breakers are the list's own)
    sort: (textOf(query.sort) ?? '').split(',')[0] || null,
  };
};
