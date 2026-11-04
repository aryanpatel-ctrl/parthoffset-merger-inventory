import { DomainError } from '../domain-error';
import { sameState, stateNameOfCode } from './indian-states';

/**
 * GST place of supply of a sale to a client (domain, no database; IGST Act ss. 7 and 10): the client's GST state code
 * (from its GSTIN, else from its billing address: see the client master) against the selling company's.
 *   intra_state  same state: CGST + SGST
 *   inter_state  another state, or an SEZ unit (always inter-state, s. 7(5)(b)): IGST
 *   export       an overseas client (s. 7(5)(a): inter-state, zero-rated): IGST head, export
 * Unknown (no state on either side) is refused rather than guessed as "same state".
 */
export type SupplyType = 'intra_state' | 'inter_state' | 'export';

export interface PlaceOfSupply { supplyType: SupplyType; isInterState: boolean; stateCode: string | null }

export const placeOfSupply = (
  company: { stateCode: string | null },
  client: { gstRegistrationType: string; stateCode: string | null },
): PlaceOfSupply => {
  if (client.gstRegistrationType === 'overseas') return { supplyType: 'export', isInterState: true, stateCode: null };
  if (!client.stateCode) throw new DomainError('The client has no GST state: its place of supply is not known', 422);
  if (client.gstRegistrationType === 'sez') return { supplyType: 'inter_state', isInterState: true, stateCode: client.stateCode };
  if (!company.stateCode) throw new DomainError('The company has no GST state (no GSTIN): the place of supply can\'t be compared', 422);
  const inter = !sameState(company.stateCode, client.stateCode);
  return { supplyType: inter ? 'inter_state' : 'intra_state', isInterState: inter, stateCode: client.stateCode };
};

/**
 * A purchase's GST heads, the supplier's state against the buying company's: another country or another state, IGST;
 * the same state, CGST + SGST; a supplier that charges no GST (unregistered, composition) takes neither. As for a sale,
 * the company's GST state unknown is refused rather than guessed as "same state"
 */
export const purchaseIsInterState = (company: { stateCode: string | null }, supplier: { country: string | null; stateCode: string | null; chargesGst: boolean }): boolean => {
  if ((supplier.country ?? 'India') !== 'India') return true;
  if (!supplier.chargesGst) return false;
  if (!company.stateCode) throw new DomainError('The company has no GST state (no GSTIN): set its GSTIN before buying, so CGST + SGST or IGST can be told', 422);
  return !!supplier.stateCode && !sameState(company.stateCode, supplier.stateCode);
};

/** The place of supply as an order shows it (display only: nothing is taxed from it yet) */
export interface PlaceOfSupplyView {
  /** intra_state / inter_state / export; null: not known (why in `note`) */
  supplyType: SupplyType | null;
  /** Within the state, Another state (an SEZ unit counts as one), Export */
  label: string | null;
  /** The GST heads it would take: CGST + SGST, IGST */
  taxes: string | null;
  sez: boolean;
  /** The client's GST state (its GSTIN's, else its billing address's) and the company's (its GSTIN's) */
  clientStateCode: string | null;
  clientState: string | null;
  companyStateCode: string | null;
  companyState: string | null;
  note: string | null;
}

const LABEL: Record<SupplyType, string> = { intra_state: 'Within the state', inter_state: 'Another state', export: 'Export' };
const TAXES: Record<SupplyType, string> = { intra_state: 'CGST + SGST', inter_state: 'IGST', export: 'IGST' };

/**
 * The place of supply of an order (owner decision 2026-10-31: shown, nothing taxed yet), from the client's GST state
 * and the company's, as they stand now: within the state (CGST + SGST), another state (IGST; an SEZ unit as well, even
 * in the same state) or export. Not known (a client or a company without a GST state): said, never guessed
 */
export const placeOfSupplyView = (company: { stateCode: string | null }, client: { gstRegistrationType: string; stateCode: string | null }): PlaceOfSupplyView => {
  const states = {
    clientStateCode: client.stateCode, clientState: stateNameOfCode(client.stateCode), companyStateCode: company.stateCode, companyState: stateNameOfCode(company.stateCode),
  };
  const sez = client.gstRegistrationType === 'sez';
  try {
    const p = placeOfSupply(company, client);
    return { supplyType: p.supplyType, label: sez ? 'Another state (SEZ unit)' : LABEL[p.supplyType], taxes: TAXES[p.supplyType], sez, ...states, note: null };
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    return { supplyType: null, label: null, taxes: null, sez, ...states, note: e.message };
  }
};
