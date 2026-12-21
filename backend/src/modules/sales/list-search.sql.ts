import { or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { DATE_FORMATS, looksLikeDate, serialPattern, type SearchToken } from './domain/list-search';

/** Text contains the search (ILIKE, its % and _ as text) */
export const contains = (col: AnyColumn | SQL, q: string): SQL => sql`${col} ilike ${likeText(q)}`;

/** A date column typed as DD/MM/YYYY, YYYY-MM-DD or DD-MM-YYYY (or a part of one); undefined: the search is not a date */
export const dateMatches = (col: AnyColumn | SQL, q: string): SQL | undefined =>
  looksLikeDate(q) ? or(...DATE_FORMATS.map((f) => sql`to_char(${col}, ${f}) ilike ${likeText(q.trim())}`)) : undefined;

/** A document number as a token asks it: the text it contains, or its serial ("175" → …-0175) */
export const numberMatches = (col: AnyColumn | SQL, t: SearchToken): SQL | undefined =>
  or(contains(col, t.text), t.serial ? sql`${col} ~* ${serialPattern(t.serial)}` : undefined);
