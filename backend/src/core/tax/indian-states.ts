/**
 * India's states and union territories with their GST state codes (the first two digits of a GSTIN; the place of
 * supply on an invoice), as the current app's lists (backend supplierTax.js STATE_CODES, the client form's GST check).
 * Daman and Diu (25) merged into Dadra and Nagar Haveli and Daman and Diu (26) in 2020; Andhra Pradesh is 37 since
 * Telangana (36) was formed (28 was its code before). A GSTIN still carrying 25 or 28 is the same state as 26 or 37.
 */
export const INDIAN_STATES: readonly { code: string; name: string }[] = [
  { code: '01', name: 'Jammu and Kashmir' }, { code: '02', name: 'Himachal Pradesh' }, { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' }, { code: '05', name: 'Uttarakhand' }, { code: '06', name: 'Haryana' }, { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' }, { code: '09', name: 'Uttar Pradesh' }, { code: '10', name: 'Bihar' }, { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' }, { code: '13', name: 'Nagaland' }, { code: '14', name: 'Manipur' }, { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' }, { code: '17', name: 'Meghalaya' }, { code: '18', name: 'Assam' }, { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' }, { code: '21', name: 'Odisha' }, { code: '22', name: 'Chhattisgarh' }, { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' }, { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' }, { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' }, { code: '30', name: 'Goa' }, { code: '31', name: 'Lakshadweep' }, { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' }, { code: '34', name: 'Puducherry' }, { code: '35', name: 'Andaman and Nicobar Islands' },
  { code: '36', name: 'Telangana' }, { code: '37', name: 'Andhra Pradesh' }, { code: '38', name: 'Ladakh' }, { code: '97', name: 'Other Territory' },
];

/** Old and short names people still type, to the state's code */
const ALIASES: Record<string, string> = {
  orissa: '21', uttaranchal: '05', pondicherry: '34', newdelhi: '07', nctofdelhi: '07', nationalcapitalterritoryofdelhi: '07',
  damananddiu: '26', dadraandnagarhaveli: '26', andamanandnicobar: '35', chattisgarh: '22', jammukashmir: '01',
};

/** "Daman & Diu", "  gujarat " → a comparable key (letters only, & as "and") */
const keyOf = (name: string) => name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
const BY_KEY = new Map<string, string>([...INDIAN_STATES.map((s) => [keyOf(s.name), s.code] as [string, string]), ...Object.entries(ALIASES)]);
/** Codes that are the same state as another (since a merger or a split) */
const SAME_AS: Record<string, string> = { 25: '26', 28: '37' };

/** The GST state code of a state's name as typed (any case, & for "and", an old name), or null when it is not one */
export const stateCodeOfName = (name: string | null | undefined): string | null => (name && name.trim() ? BY_KEY.get(keyOf(name)) ?? null : null);

/** The state's name for its GST code (25 and 28 as the state they are part of now), or null */
export const stateNameOfCode = (code: string | null | undefined): string | null => {
  if (!code) return null;
  const now = SAME_AS[code] ?? code;
  return INDIAN_STATES.find((s) => s.code === now)?.name ?? null;
};

/** Two GST state codes are the same state (25 is 26, 28 is 37) */
export const sameState = (a: string, b: string): boolean => (SAME_AS[a] ?? a) === (SAME_AS[b] ?? b);
