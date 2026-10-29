import { DomainError } from '../domain-error';

/**
 * GSTIN and PAN checks (domain). A GSTIN is: 2-digit state code, the holder's 10-character PAN, the entity number,
 * 'Z', and a check character computed from the first 14 (it catches a mistyped GSTIN before it reaches an invoice).
 */
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export const gstinCheckChar = (first14: string): string => {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const product = CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36];
};

/** The GSTIN, upper-cased, or a refusal saying what is wrong with it */
export const normaliseGstin = (value: string): string => {
  const gstin = value.trim().toUpperCase();
  if (!GSTIN.test(gstin)) throw new DomainError(`Not a valid GSTIN: ${gstin}`, 422);
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin[14]) throw new DomainError(`GSTIN ${gstin} has a wrong check character: check it for a typing mistake`, 422);
  return gstin;
};

export const normalisePan = (value: string): string => {
  const pan = value.trim().toUpperCase();
  if (!PAN.test(pan)) throw new DomainError(`Not a valid PAN: ${pan}`, 422);
  return pan;
};

export const stateCodeOf = (gstin: string): string => gstin.slice(0, 2);
export const panOf = (gstin: string): string => gstin.slice(2, 12);
