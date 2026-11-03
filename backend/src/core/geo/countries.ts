import { INDIAN_STATES } from '../tax/indian-states';

/**
 * Countries and regions as system data (robustness check 2026-11-03; SAP: countries and regions, D365: address setup):
 * the forms' lists come from here, never from a website the user's browser must reach. Countries: ISO 3166-1 (its 249
 * two-letter codes) named by the runtime's CLDR data in English; India's states and union territories: the GST list
 * (core/tax/indian-states) with their ISO 3166-2 codes (GJ, MH …)
 */

/** Codes CLDR names that are not ISO 3166-1 countries: groupings, exceptional reservations, old codes, Kosovo (user-assigned) */
const NOT_COUNTRIES = new Set([
  'EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ', 'AC', 'CP', 'CQ', 'DG', 'EA', 'IC', 'TA', 'XK',
  'AN', 'BU', 'CS', 'DD', 'DY', 'FX', 'HV', 'NH', 'RH', 'SU', 'TP', 'UK', 'VD', 'YD', 'YU', 'ZR',
]);

let countries: { name: string; iso2: string }[] | null = null;
/** Every country: { name, iso2 }, by name */
export const COUNTRIES = (): { name: string; iso2: string }[] => {
  if (countries) return countries;
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const out: { name: string; iso2: string }[] = [];
  for (const a of L) for (const b of L) {
    const iso2 = a + b;
    const name = NOT_COUNTRIES.has(iso2) ? undefined : names.of(iso2);
    if (name) out.push({ name, iso2 });
  }
  countries = out.sort((x, y) => x.name.localeCompare(y.name, 'en'));
  return countries;
};

/** ISO 3166-2:IN subdivision codes of the GST states (by GST code) */
const IN_ISO: Record<string, string> = {
  '01': 'JK', '02': 'HP', '03': 'PB', '04': 'CH', '05': 'UT', '06': 'HR', '07': 'DL', '08': 'RJ', '09': 'UP', '10': 'BR', '11': 'SK', '12': 'AR',
  '13': 'NL', '14': 'MN', '15': 'MZ', '16': 'TR', '17': 'ML', '18': 'AS', '19': 'WB', '20': 'JH', '21': 'OR', '22': 'CT', '23': 'MP', '24': 'GJ',
  '26': 'DH', '27': 'MH', '29': 'KA', '30': 'GA', '31': 'LD', '32': 'KL', '33': 'TN', '34': 'PY', '35': 'AN', '36': 'TG', '37': 'AP', '38': 'LA',
};

/** A country's states: India's 36 (by name); other countries none (their region is typed) */
export const STATES_OF = (countryIso2: string): { name: string; iso2: string }[] => (countryIso2.toUpperCase() === 'IN'
  ? INDIAN_STATES.filter((s) => IN_ISO[s.code]).map((s) => ({ name: s.name, iso2: IN_ISO[s.code] })).sort((x, y) => x.name.localeCompare(y.name, 'en'))
  : []);
