/**
 * Supplier tax profile (R2, #15): how GST applies to purchases from a supplier, decided in ONE place.
 *
 * Place of supply = the supplier's state: from its GSTIN (the first two digits are the GST state code, the
 * legally binding source), else the state on the supplier master. Our state is COMPANY_STATE.
 *   registered     same state → CGST + SGST, other state → IGST; input tax credit (ITC) available
 *   composition    may not charge GST (CGST Act s.10): no GST on the order, no ITC
 *   unregistered   charges no GST: no GST on the order, no ITC
 *   sez            supplies from an SEZ are inter-state: IGST
 *   overseas       import: no GST on the PO (IGST is paid at customs on the bill of entry)
 * A registered supplier with neither a GSTIN nor a state cannot be taxed correctly: strict callers (the PO)
 * refuse it instead of guessing "same state" (R2).
 */
const ApiError = require('../../../core/utils/ApiError');

const STATE_CODES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', 10: 'Bihar', 11: 'Sikkim', 12: 'Arunachal Pradesh', 13: 'Nagaland',
  14: 'Manipur', 15: 'Mizoram', 16: 'Tripura', 17: 'Meghalaya', 18: 'Assam', 19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha',
  22: 'Chhattisgarh', 23: 'Madhya Pradesh', 24: 'Gujarat', 25: 'Dadra and Nagar Haveli and Daman and Diu', 26: 'Dadra and Nagar Haveli and Daman and Diu',
  27: 'Maharashtra', 28: 'Andhra Pradesh', 29: 'Karnataka', 30: 'Goa', 31: 'Lakshadweep', 32: 'Kerala', 33: 'Tamil Nadu', 34: 'Puducherry',
  35: 'Andaman and Nicobar Islands', 36: 'Telangana', 37: 'Andhra Pradesh', 38: 'Ladakh', 97: 'Other Territory',
};
const TYPES = ['registered', 'composition', 'unregistered', 'sez', 'overseas'];

/** "Daman & Diu", "dadra and nagar haveli and daman and diu" → comparable key */
const norm = (name) => String(name || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const isValidGstin = (gstin) => GSTIN_RE.test(String(gstin || '').trim().toUpperCase());
const stateOfGstin = (gstin) => {
  const g = String(gstin || '').trim().toUpperCase();
  if (!isValidGstin(g)) return null;
  return STATE_CODES[g.slice(0, 2)] || STATE_CODES[Number(g.slice(0, 2))] || null;
};
const stateNameOf = (supplier) => {
  const raw = supplier?.state;
  const name = typeof raw === 'string' ? raw : raw?.name;
  return name && String(name).trim() ? String(name).trim() : null;
};
const companyState = () => (process.env.COMPANY_STATE || 'Gujarat').trim();

/** Same state? Daman & Diu (25) and DNH&DD (26) count as one since their merger */
const sameState = (a, b) => norm(a) === norm(b);

/**
 * @param {Object} supplier - { supplierName, state, gstNo, gstRegistrationType }
 * @param {{ strict?: boolean }} options - strict: refuse when the place of supply is unknown
 * @returns {{ type, placeOfSupply, isInterState, chargesGst, itcEligible, known, note }}
 */
const taxProfileOf = (supplier, { strict = false } = {}) => {
  const type = TYPES.includes(supplier?.gstRegistrationType) ? supplier.gstRegistrationType : 'registered';
  const name = supplier?.supplierName || 'This supplier';
  if (type === 'overseas') return { type, placeOfSupply: 'Import', isInterState: false, chargesGst: false, itcEligible: false, known: true, note: 'Import: no GST on the order; IGST is paid at customs' };
  const placeOfSupply = stateOfGstin(supplier?.gstNo) || stateNameOf(supplier);
  if (type === 'sez') return { type, placeOfSupply: placeOfSupply || 'SEZ', isInterState: true, chargesGst: true, itcEligible: true, known: true, note: 'SEZ supply: IGST' };
  if (!placeOfSupply) {
    if (strict && type === 'registered') {
      throw ApiError.badRequest(`${name} has no state and no GSTIN on the supplier master, so it cannot be decided whether CGST + SGST or IGST applies. Add the GSTIN (or the state) on the supplier first.`);
    }
    return { type, placeOfSupply: null, isInterState: false, chargesGst: type === 'registered', itcEligible: type === 'registered', known: false, note: 'Place of supply unknown' };
  }
  const isInterState = !sameState(placeOfSupply, companyState());
  if (type === 'composition') return { type, placeOfSupply, isInterState, chargesGst: false, itcEligible: false, known: true, note: 'Composition supplier: may not charge GST, no input tax credit' };
  if (type === 'unregistered') return { type, placeOfSupply, isInterState, chargesGst: false, itcEligible: false, known: true, note: 'Unregistered supplier: no GST charged, no input tax credit' };
  return { type, placeOfSupply, isInterState, chargesGst: true, itcEligible: true, known: true, note: isInterState ? 'Other state: IGST' : 'Same state: CGST + SGST' };
};

/** Lines as the supplier may bill them: a supplier that charges no GST gets 0% on every line */
const applyTaxProfile = (items = [], profile) => (profile && profile.chargesGst === false ? items.map((l) => ({ ...l, gstPercent: 0 })) : items);

/** Supplier master check: a GSTIN must be well formed and agree with the state chosen */
const checkSupplierGst = ({ gstNo, state, gstRegistrationType }) => {
  const g = String(gstNo || '').trim().toUpperCase();
  if (g && !isValidGstin(g)) return 'GSTIN must be 15 characters like 24ABCDE1234F1Z5';
  if (g && ['unregistered', 'overseas'].includes(gstRegistrationType)) return `An ${gstRegistrationType} supplier has no GSTIN; clear it or change the registration type`;
  const fromGstin = stateOfGstin(g);
  const chosen = stateNameOf({ state });
  if (fromGstin && chosen && !sameState(fromGstin, chosen) && !(['25', '26'].includes(g.slice(0, 2)) && /daman|dadra/i.test(chosen))) {
    return `GSTIN ${g} belongs to ${fromGstin}, but the state chosen is ${chosen}`;
  }
  return null;
};

module.exports = { STATE_CODES, TYPES, isValidGstin, stateOfGstin, taxProfileOf, applyTaxProfile, checkSupplierGst, companyState, sameState };
