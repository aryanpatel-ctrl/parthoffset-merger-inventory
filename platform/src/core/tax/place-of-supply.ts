import { DomainError } from '../domain-error';
import { sameState } from './indian-states';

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
