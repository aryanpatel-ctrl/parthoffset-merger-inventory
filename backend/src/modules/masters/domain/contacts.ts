import { DomainError } from '../../../core/domain-error';
import { normaliseGstin } from '../../../core/tax/gstin';
import { checkEmail, checkPhone, masterName, optionalText } from '../../../common/fields';
import { checkPincode, isIndia } from './parties';

/**
 * Address and Contact as ERPNext keeps them (report 2026-12-01 item 13; owner 2026-12-01). What a contact is for: purchase
 * (a supplier's RFQs and POs are emailed to these), accounts (bills and payments), dispatch (deliveries), quality
 * (complaints, QC), general. The database checks the same lists (contacts_purposes, addresses_address_type)
 */
export const CONTACT_PURPOSES = {
  purchase: 'Purchase (RFQs and POs)',
  accounts: 'Accounts (bills and payments)',
  dispatch: 'Dispatch (deliveries)',
  quality: 'Quality',
  general: 'General',
} as const;
export type ContactPurpose = keyof typeof CONTACT_PURPOSES;
export const CONTACT_PURPOSE_LIST = Object.keys(CONTACT_PURPOSES) as ContactPurpose[];
export type PartyKind = 'supplier' | 'client';

/** ERPNext's address types; an Office or Billing address is a party's office, any other its plant / delivery place */
export const ADDRESS_TYPES = ['Billing', 'Shipping', 'Office', 'Plant', 'Warehouse', 'Other'] as const;
export type AddressType = (typeof ADDRESS_TYPES)[number];
export const OFFICE_TYPES: readonly AddressType[] = ['Office', 'Billing'];

export interface ContactInput {
  firstName?: unknown; lastName?: unknown; designation?: unknown; emailId?: unknown; phone?: unknown; mobileNo?: unknown; purposes?: unknown; addressId?: unknown;
  isPrimaryContact?: unknown; reason?: unknown;
}
export interface ContactValues {
  firstName: string; lastName: string | null; designation: string | null; emailId: string | null; phone: string | null; mobileNo: string | null; purposes: ContactPurpose[];
}

/** A contact, checked: a first name, valid phone, mobile and email (or none), one purpose or more (none given: general) */
export const contactValues = (input: ContactInput): ContactValues => {
  const raw = input.purposes === undefined || input.purposes === null ? ['general'] : input.purposes;
  if (!Array.isArray(raw)) throw new DomainError('What a contact is for is a list (purchase, accounts, dispatch, quality, general)', 422);
  const wrong = raw.find((p) => !(CONTACT_PURPOSE_LIST as unknown[]).includes(p));
  if (wrong !== undefined) throw new DomainError(`A contact is for: ${CONTACT_PURPOSE_LIST.join(', ')} (not ${String(wrong)})`, 422);
  const purposes = CONTACT_PURPOSE_LIST.filter((p) => raw.includes(p));
  if (!purposes.length) throw new DomainError('Say what the contact is for (purchase, accounts, dispatch, quality or general)', 422);
  return {
    firstName: masterName(input.firstName, 'A contact', 100),
    lastName: optionalText(input.lastName, 'Last Name', 100),
    designation: optionalText(input.designation, 'Designation', 100),
    emailId: checkEmail(input.emailId, 'email'),
    phone: checkPhone(input.phone, 'phone'),
    mobileNo: checkPhone(input.mobileNo, 'mobile number'),
    purposes,
  };
};

export interface AddressInput {
  addressTitle?: unknown; addressType?: unknown; addressLine1?: unknown; addressLine2?: unknown; city?: unknown; district?: unknown; state?: unknown; pincode?: unknown;
  country?: unknown; gstin?: unknown; phone?: unknown; emailId?: unknown; isShippingAddress?: unknown; isPrimaryAddress?: unknown; reason?: unknown;
}
export interface AddressValues {
  addressTitle: string | null; addressType: AddressType; addressLine1: string; addressLine2: string | null; city: string | null; district: string | null; state: string | null;
  pincode: string | null; country: string; gstin: string | null; phone: string | null; emailId: string | null; isShippingAddress: boolean;
}

/** An address, checked: its type, its first line, a PIN code that is one, a valid GSTIN, phone and email (or none) */
export const addressValues = (input: AddressInput): AddressValues => {
  const addressType = String(input.addressType ?? '') as AddressType;
  if (!ADDRESS_TYPES.includes(addressType)) throw new DomainError(`Address Type is one of: ${ADDRESS_TYPES.join(', ')}`, 422);
  const addressLine1 = optionalText(input.addressLine1, 'Address Line 1', 500);
  if (!addressLine1) throw new DomainError('The address needs its Address Line 1', 422);
  const country = optionalText(input.country, 'Country', 60) || 'India';
  const gstinText = optionalText(input.gstin, 'GSTIN', 20);
  if (input.isShippingAddress !== undefined && input.isShippingAddress !== null && typeof input.isShippingAddress !== 'boolean') throw new DomainError('Preferred Shipping Address is yes or no', 422);
  return {
    addressTitle: optionalText(input.addressTitle, 'Address Title', 100), addressType, addressLine1, addressLine2: optionalText(input.addressLine2, 'Address Line 2', 500),
    city: optionalText(input.city, 'City', 60), district: optionalText(input.district, 'District', 60), state: optionalText(input.state, 'State', 60),
    pincode: checkPincode(input.pincode, country), country: isIndia(country) ? 'India' : country, gstin: gstinText ? normaliseGstin(gstinText) : null,
    phone: checkPhone(input.phone, 'phone'), emailId: checkEmail(input.emailId, 'email'), isShippingAddress: input.isShippingAddress === true,
  };
};
