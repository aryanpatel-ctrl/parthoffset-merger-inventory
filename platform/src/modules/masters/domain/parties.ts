import { z } from 'zod';
import { DomainError } from '../../../core/domain-error';
import { normaliseGstin, normalisePan, panOf, stateCodeOf } from '../../../core/tax/gstin';
import { stateCodeOfName } from '../../../core/tax/indian-states';
import { optionalText } from './fields';

/**
 * Business partners' tax and contact details (domain): clients here, checked the way suppliers are. A registered
 * client has a valid GSTIN (check character included), the PAN inside it, and its GST state from it; an overseas
 * client may have its own country's tax number instead.
 */
export const GST_REGISTRATION = ['registered', 'composition', 'unregistered', 'sez', 'overseas'] as const;
export type GstRegistration = (typeof GST_REGISTRATION)[number];
const NEEDS_GSTIN: readonly string[] = ['registered', 'composition', 'sez'];

const email = z.string().email();
const PHONE = /^\+?[0-9][0-9 -]{5,19}$/;

export const isIndia = (country: string | null | undefined): boolean => ['india', 'in'].includes(String(country ?? 'India').trim().toLowerCase());

export const checkEmail = (value: unknown, field: string): string | null => {
  const text = optionalText(value, field, 200);
  if (text && !email.safeParse(text).success) throw new DomainError(`Not a valid ${field}: ${text}`, 422);
  return text?.toLowerCase() ?? null;
};

export const checkPhone = (value: unknown, field: string): string | null => {
  const text = optionalText(value, field, 25);
  if (text && !PHONE.test(text)) throw new DomainError(`Not a valid ${field}: ${text}`, 422);
  return text;
};

/** An Indian PIN code is 6 digits, not starting with 0; elsewhere letters, digits, spaces and - up to 15 */
export const checkPincode = (value: unknown, country: string, field = 'PIN code'): string | null => {
  const text = optionalText(value, field, 15);
  if (!text) return null;
  if (isIndia(country) ? !/^[1-9][0-9]{5}$/.test(text) : !/^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(text)) throw new DomainError(`Not a valid ${field}: ${text}`, 422);
  return text;
};

export interface GstInput {
  gstRegistrationType?: string | null;
  gstin?: string | null;
  pan?: string | null;
  taxId?: string | null;
}

/**
 * The GST details, checked. With no registration type given, a client with a GSTIN is registered and one without is
 * unregistered (the current app keeps a client's GST number optional).
 */
export const gstDetails = (input: GstInput, who = 'client') => {
  let gstin = optionalText(input.gstin, 'GSTIN', 20);
  const registration = (input.gstRegistrationType || (gstin ? 'registered' : 'unregistered')) as GstRegistration;
  if (!GST_REGISTRATION.includes(registration)) throw new DomainError(`GST registration type is one of: ${GST_REGISTRATION.join(', ')}`, 422);
  if (NEEDS_GSTIN.includes(registration)) {
    if (!gstin) throw new DomainError(`A ${registration} ${who} needs its GSTIN`, 422);
    gstin = normaliseGstin(gstin);
  } else if (gstin) {
    throw new DomainError(`An ${registration} ${who} has no GSTIN: remove it or change the registration type`, 422);
  }
  const panText = optionalText(input.pan, 'PAN', 10);
  let pan = panText ? normalisePan(panText) : null;
  if (gstin) {
    if (pan && pan !== panOf(gstin)) throw new DomainError(`The PAN ${pan} is not the one in GSTIN ${gstin} (${panOf(gstin)})`, 422);
    pan = panOf(gstin);
  }
  const taxId = optionalText(input.taxId, 'Tax number', 50);
  if (taxId && registration !== 'overseas') throw new DomainError('Only an overseas client has a foreign tax number: in India use the GSTIN and PAN', 422);
  return { gstRegistrationType: registration, gstin, pan, stateCode: gstin ? stateCodeOf(gstin) : null, taxId };
};

export const ADDRESS_KINDS = ['office', 'factory'] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];
/** One office; a main factory and up to two more units, as the current app's client form */
export const MAX_FACTORIES = 3;

export interface AddressInput {
  id?: string | null;
  kind?: string;
  name?: string | null;
  address?: string | null;
  country?: string | null;
  state?: string | null;
  city?: string | null;
  district?: string | null;
  pincode?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
}

export interface Address {
  id: string | null;
  kind: AddressKind;
  name: string | null;
  address: string;
  country: string;
  state: string | null;
  city: string | null;
  district: string | null;
  pincode: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
}

/** One address, checked: an address in India has its state, city, district and a PIN code (as the current app) */
export const checkAddress = (input: AddressInput, n: number): Address => {
  const kind = String(input.kind || '') as AddressKind;
  const at = `Address ${n}`;
  if (!ADDRESS_KINDS.includes(kind)) throw new DomainError(`${at}: the kind is office or factory`, 422);
  const label = kind === 'office' ? 'Office address' : 'Factory address';
  const address = optionalText(input.address, `${label} ${n}`, 500);
  if (!address) throw new DomainError(`${label} ${n} needs its address`, 422);
  const country = optionalText(input.country, 'Country', 60) || 'India';
  const state = optionalText(input.state, 'State', 60);
  const city = optionalText(input.city, 'City', 60);
  const district = optionalText(input.district, 'District', 60);
  const pincode = checkPincode(input.pincode, country);
  if (isIndia(country)) {
    const missing = [['state', state], ['city', city], ['district', district], ['PIN code', pincode]].filter(([, v]) => !v).map(([f]) => f);
    if (missing.length) throw new DomainError(`${label} ${n} in India needs its ${missing.join(', ')}`, 422);
  }
  return {
    id: input.id ?? null, kind, name: optionalText(input.name, `${label} ${n}'s name`, 50), address, country: isIndia(country) ? 'India' : country,
    state, city, district, pincode,
    contactName: optionalText(input.contactName, 'Contact name', 100), contactPhone: checkPhone(input.contactPhone, 'contact phone'),
    contactEmail: checkEmail(input.contactEmail, 'contact email'),
  };
};

/** A client's addresses, checked: at most one office and three factories */
export const checkAddresses = (list: unknown): Address[] => {
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list)) throw new DomainError('Addresses are a list', 422);
  const addresses = list.map((a, i) => checkAddress((a ?? {}) as AddressInput, i + 1));
  if (addresses.filter((a) => a.kind === 'office').length > 1) throw new DomainError('A client has one office address', 422);
  if (addresses.filter((a) => a.kind === 'factory').length > MAX_FACTORIES) throw new DomainError(`A client has at most ${MAX_FACTORIES} factory addresses`, 422);
  const ids = addresses.map((a) => a.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) throw new DomainError('An address is listed twice', 422);
  return addresses;
};

/**
 * A client's GST state code, its place of supply: from its GSTIN; without one (an unregistered client) from its
 * billing address (the office, else the first address) and the state written there, on the GST state list (owner
 * decision 2026-10-31); none for an overseas client (export). Refused when it can't be known
 */
export const clientStateCode = (v: { gstin: string | null; gstRegistrationType: string; stateCode: string | null }, addresses: Address[]): string | null => {
  if (v.gstin) return v.stateCode;
  if (v.gstRegistrationType === 'overseas') return null;
  const billing = addresses.find((a) => a.kind === 'office') ?? addresses[0];
  if (!billing) throw new DomainError('Give the client\'s GSTIN or its address with the state: GST needs the place of supply', 422);
  const at = `${billing.kind === 'office' ? 'Office address' : 'Factory address'} ${addresses.indexOf(billing) + 1}`;
  if (!isIndia(billing.country)) {
    throw new DomainError(`${at} is in ${billing.country}: a client without a GSTIN takes its GST state from its address in India; make it overseas (export) or give its GSTIN`, 422);
  }
  const code = stateCodeOfName(billing.state);
  if (!code) throw new DomainError(`${at}: "${billing.state}" is not a state or union territory of India (GST state list): check its spelling`, 422);
  return code;
};
