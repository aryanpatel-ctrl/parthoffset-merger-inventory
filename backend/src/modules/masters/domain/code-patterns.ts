import { DomainError } from '../../../core/domain-error';
import { formatNumber, validatePattern } from '../../../core/numbering/pattern';

/**
 * Master code patterns (domain): the document number pattern ({####} running number, no date parts) plus named parts
 * a kind of master may fill in from the record, such as {CAT}, the product's category code: P{#####}{CAT} gives
 * P00001BO for a Box, P00002LB for a Label, the current app's product codes. The running number is shared by every
 * value of the parts (one counter per kind), so a number is never used twice, whatever the category.
 */
const DATE_TOKEN = /\{(YYYY|YY|FY)\}/;
/** A part's value: a capital letter, then capital letters or digits (it always starts with a letter, see below) */
export const PART_VALUE = /^[A-Z][A-Z0-9]{0,9}$/;

const partToken = (name: string) => new RegExp(`\\{${name}\\}`, 'g');
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Refuses a pattern without exactly one running number, with date parts, or with parts this kind doesn't have */
export const checkCodePattern = (pattern: string, parts: readonly string[] = []): void => {
  const bare = parts.reduce((p, name) => p.replace(partToken(name), ''), pattern);
  validatePattern(bare);
  if (DATE_TOKEN.test(bare)) throw new DomainError(`A master code has no date parts: "${pattern}"`, 422);
};

/** The code for running number `value`, with the record's parts filled in (a part with no value is left out) */
export const renderCode = (pattern: string, value: number, parts: Record<string, string> = {}): string => {
  const numbered = formatNumber(pattern, value, { year: 2000, month: 1 }, 4);
  const filled = Object.entries(parts).reduce((code, [name, part]) => {
    if (part && !PART_VALUE.test(part)) throw new DomainError(`Not a valid code part ${name}: "${part}"`, 422);
    return code.replace(partToken(name), part || '');
  }, numbered);
  // The number tokens are filled in; what is left in braces is a part with no value
  return filled.replace(/\{[A-Z]+\}/g, '');
};

/**
 * A (PostgreSQL) regular expression matching every code with running number `value`, whatever its parts: the counter
 * moves past a number that any code already has (an imported P00007LB keeps 7 from being given to a Box). Parts always
 * start with a letter, so P10000 + "0BO" can never be mistaken for P100000 + "BO".
 */
export const sameNumberRegex = (pattern: string, value: number, parts: readonly string[] = []): string => {
  const numbered = formatNumber(pattern, value, { year: 2000, month: 1 }, 4);
  if (!parts.length) return `^${escapeRegex(numbered)}$`;
  const split = new RegExp(`\\{(?:${parts.join('|')})\\}`);
  return `^${numbered.split(split).map(escapeRegex).join('([A-Z][A-Z0-9]*)?')}$`;
};
