/**
 * A text searched for as it is (ILIKE contains, robustness check 2026-11-03): its % and _ (and \) are not wildcards,
 * so a search for 50% or PO_1 finds that text
 */
export const likeText = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
