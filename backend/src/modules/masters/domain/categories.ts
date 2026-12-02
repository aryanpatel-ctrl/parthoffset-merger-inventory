import { DomainError } from '../../../core/domain-error';

/**
 * Categories and paper types (domain). A category's code is part of its products' codes (P00001BO: a Box), so it is
 * short, starts with a letter, and never changes once given. Both codes are worked out from the name the way the
 * current app does it when none is given: its standard categories have fixed codes, any other name gives the first
 * letters of its first two words ("Mono Carton" → MC) or the first two letters of a one-word name ("Sticker" → ST).
 * (The current app shows them with its own prefix: PARC-BO, PARPT-AP.)
 */
export const CATEGORY_CODE = /^[A-Z][A-Z0-9]{0,5}$/;

/** The prefix a category / paper type code is shown with (settings; PARC- / PARPT- unless set) */
export const CATEGORY_CODE_PREFIX = 'masters.category_code_prefix';
export const PAPER_TYPE_CODE_PREFIX = 'masters.paper_type_code_prefix';
/** A shown prefix: up to 10 letters, digits and dashes (may be empty: the bare code) */
export const CODE_PREFIX = /^[A-Za-z0-9-]{0,10}$/;

/** The current app's codes for its standard categories (the order form's list) */
export const STANDARD_CATEGORY_CODES: Readonly<Record<string, string>> = {
  box: 'BO',
  brochure: 'BR',
  label: 'LB',
  'catch cover': 'CC',
  leaflet: 'LF',
  'table calendar': 'TC',
  'wall calendar': 'WC',
  'visual - ad': 'VA',
  'visual ad': 'VA',
  'visual-ad': 'VA',
};

/** Categories whose products are measured L x B x H (the others: L x B), as in the current app */
const THREE_MEASURES = ['box', 'catch cover'];

/** "Art Paper" → AP, "Maplitho" → MA, "FBB" → FB: initials of the first two words, or a one-word name's first two letters */
export const abbreviation = (name: string): string => {
  const words = name.trim().split(/[\s-]+/).map((w) => w.replace(/[^A-Za-z0-9]/g, '')).filter(Boolean);
  if (!words.length) return '';
  return (words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
};

/** The code a category gets from its name, or null when the name gives none that fits (then one must be given) */
export const categoryCodeFromName = (name: string): string | null => {
  const code = STANDARD_CATEGORY_CODES[name.trim().toLowerCase().replace(/\s+/g, ' ')] ?? abbreviation(name);
  return CATEGORY_CODE.test(code) ? code : null;
};

/** A category code given by hand, checked */
export const categoryCode = (value: string): string => {
  const code = value.trim().toUpperCase();
  if (!CATEGORY_CODE.test(code)) throw new DomainError(`A category code is 1 to 6 capital letters or digits, starting with a letter ("${code}")`, 422);
  return code;
};

/** 3 for boxes and catch covers (L x B x H), 2 for the others (L x B) */
export const defaultSizeDimensions = (name: string): 2 | 3 => (THREE_MEASURES.includes(name.trim().toLowerCase()) ? 3 : 2);

export const sizeDimensionsOf = (value: unknown): 2 | 3 => {
  if (value !== 2 && value !== 3) throw new DomainError('A size has 2 measures (L x B) or 3 (L x B x H)', 422);
  return value;
};

/** A paper type's code: given (up to 20 characters) or worked out from its name; not unique, as in the current app */
export const paperTypeCode = (given: string | null | undefined, name: string): string | null => {
  const code = given?.trim().toUpperCase();
  if (code) {
    if (code.length > 20) throw new DomainError('A paper type code is at most 20 characters', 422);
    return code;
  }
  return abbreviation(name) || null;
};

/** The paper types of a category: at least one, each once */
export const paperTypeIdsOf = (ids: unknown): string[] => {
  if (!Array.isArray(ids) || !ids.length) throw new DomainError('A category needs at least one paper type', 422);
  return [...new Set(ids.map(String))];
};
