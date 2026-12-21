/**
 * The Order Received / SOB lists' search box, as TEAM's app read it (their SOB list since 2026-10, base.service's
 * date match): several numbers at once ("1921, 1922"), one written with its prefix ("sob 1921", "SOB-1921") meaning
 * that kind of number only, and a date typed as DD/MM/YYYY, YYYY-MM-DD or DD-MM-YYYY. Our numbers carry the year
 * ("SOB-2026-27-0175"), so a bare serial ("175", "sob 175") matches the number's last part.
 */

export type SearchTokenKind = 'sob' | 'order' | 'any';

export interface SearchToken {
  /** sob / order: written with that prefix (only that number); any: every field the list searches */
  kind: SearchTokenKind;
  /** As typed (trimmed) */
  text: string;
  /** The serial when the token is a bare number after its prefix ("sob 0175" → "175"); null otherwise */
  serial: string | null;
}

const PREFIX = /^(sob|or)[\s\-_]*/i;

/** One token: its kind (by prefix) and its serial (the digits after the prefix, leading zeros dropped) */
export const tokenOf = (raw: string): SearchToken => {
  const text = raw.trim();
  const m = PREFIX.exec(text);
  const kind: SearchTokenKind = m && /\d/.test(text.slice(m[0].length, m[0].length + 1)) ? (m[1].toLowerCase() === 'sob' ? 'sob' : 'order') : 'any';
  const rest = kind === 'any' ? text : text.slice(m![0].length);
  const serial = /^\d+$/.test(rest) ? rest.replace(/^0+(?=\d)/, '') : null;
  return { kind, text, serial };
};

/**
 * The search split as TEAM's SOB list did: by commas, or one token when it starts with "sob<digits>"; null when the
 * search is one plain text (searched as before). A bare prefix or comma while typing ("SOB-", ",") gives no tokens
 * (an empty array: the search asks nothing yet)
 */
export const searchTokensOf = (q: string): SearchToken[] | null => {
  const text = q.trim();
  if (!text) return null;
  const hasComma = text.includes(',');
  if (!hasComma && !/^(sob|or)[\s\-_]*\d/i.test(text)) return null;
  const parts = hasComma ? text.split(',') : [text];
  return parts.map((p) => p.trim()).filter((p) => p && !/^(sob|or)[\s\-_]*$/i.test(p)).map(tokenOf);
};

/** A number's serial pattern for Postgres `~*`: "175" matches "SOB-2026-27-0175" and "SOB-175", not "SOB-2026-27-1175" */
export const serialPattern = (serial: string): string => `(^|[^0-9])0*${serial}$`;

/** A date typed in the search (DD/MM/YYYY, YYYY-MM-DD, DD-MM-YYYY, or a part of one): the formats it is looked for in */
export const DATE_FORMATS = ['DD/MM/YYYY', 'YYYY-MM-DD', 'DD-MM-YYYY'] as const;

/** Whether the search can be part of a date (digits with / or -): only then are dates compared */
export const looksLikeDate = (q: string): boolean => /^\d{1,4}([/-]\d{0,4}){0,2}$/.test(q.trim()) && /[/-]/.test(q);
