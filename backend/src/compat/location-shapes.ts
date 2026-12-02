/**
 * The location objects of the current master forms (country-state-city lists): a country or state { name, iso2 },
 * a city { id, name }. The platform keeps the names; these are rebuilt from them. One shape for clients, suppliers
 * and vendors: iso2 '' when unknown, a city's id is its name.
 */

/** The location list's (countriesnow) ISO 3166-2 codes of India's states and union territories, by name */
const INDIA_STATE_ISO: Readonly<Record<string, string>> = {
  'andaman and nicobar islands': 'AN', 'andhra pradesh': 'AP', 'arunachal pradesh': 'AR', assam: 'AS', bihar: 'BR', chandigarh: 'CH',
  chhattisgarh: 'CT', 'dadra and nagar haveli and daman and diu': 'DH', delhi: 'DL', goa: 'GA', gujarat: 'GJ', haryana: 'HR',
  'himachal pradesh': 'HP', 'jammu and kashmir': 'JK', jharkhand: 'JH', karnataka: 'KA', kerala: 'KL', ladakh: 'LA', lakshadweep: 'LD',
  'madhya pradesh': 'MP', maharashtra: 'MH', manipur: 'MN', meghalaya: 'ML', mizoram: 'MZ', nagaland: 'NL', odisha: 'OR', puducherry: 'PY',
  punjab: 'PB', rajasthan: 'RJ', sikkim: 'SK', 'tamil nadu': 'TN', telangana: 'TG', tripura: 'TR', 'uttar pradesh': 'UP', uttarakhand: 'UT',
  'west bengal': 'WB',
};

const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const keyOf = (name: string) => name.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');

/** India, by name or code (none given: not India) */
export const isIndiaName = (country: unknown) => ['india', 'in'].includes(text(country).trim().toLowerCase());

/** A country name as the forms keep it: { name, iso2 } (iso2 'IN' for India, else '') */
export const countryObject = (name: unknown) => (text(name) ? { name: text(name), iso2: isIndiaName(name) ? 'IN' : '' } : null);

/** A state name as the forms keep it: { name, iso2 } (iso2 known for India's states, else ''); no country: India */
export const stateObject = (name: unknown, country?: unknown) => {
  if (!text(name)) return null;
  const india = country === undefined || country === null || text(country).trim() === '' || isIndiaName(country);
  return { name: text(name), iso2: india ? INDIA_STATE_ISO[keyOf(text(name))] ?? '' : '' };
};

/** A city name as the forms keep it: { id, name } */
export const cityObject = (name: unknown) => (text(name) ? { id: text(name), name: text(name) } : null);

/** A location the screens send (a name, or { name, … }) as a name; undefined when not sent */
export const placeName = (value: unknown): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'object') {
    const name = (value as { name?: unknown }).name;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  }
  return null;
};
