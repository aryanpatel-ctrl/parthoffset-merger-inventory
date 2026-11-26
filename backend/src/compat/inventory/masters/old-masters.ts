import type { items, suppliers } from '../../../db/schema';
import { sizeInInches } from '../../../modules/masters/domain/item-types';
import type { ItemInput } from '../../../modules/masters/items.service';
import type { SupplierInput } from '../../../modules/masters/suppliers.service';
import { mongoIds } from '../../compat-shapes';
import type { PersonRef } from '../shared';

/**
 * The current app's supplier, vendor, paper and ink & chemical masters (main:backend/modules/master/models) from the
 * platform's supplier master and its one item master, and their request bodies back (pure: no database). No rule here:
 * renames and shapes only; the platform's own checks (GSTIN check character, one active supplier per GSTIN, a paper's
 * quality and GSM, units …) decide.
 *
 *   Supplier        → suppliers (role material); Vendor → suppliers with the role tooling (owner decision 2026-10-30:
 *                     no separate Vendor master); Paper → items of type paper; InkAndChemical → items of type ink
 *   country / state / city: the current app keeps location objects ({ name, iso2 } / { id, name }); the platform keeps
 *   names: the objects are rebuilt from the names (iso2 for India and its states, as the location list the forms use)
 *   Fields the platform does not keep come back null (a paper's purchaseRateType, rateToCharge, otherStockCode,
 *   productGroupName; an ink's supplierName, purchaseUnit kept as the rate's unit, estimatedRate, productGroupName,
 *   otherStockCode; a vendor's machineId) and are not taken from a body.
 */

export type SupplierRecord = typeof suppliers.$inferSelect;
/**
 * An item with its purchase units and its reorder level (the company's: material_planning_policies, the one place for an item's
 * minimum; the current forms' "minimum stock level" and "reorder qty" show it)
 */
export type ItemRecord = typeof items.$inferSelect & { purchaseUoms: { uom: string; factor: number }[]; stockLevel?: { reorderLevel: number; reorderQty: number } | null };
type Body = Record<string, unknown>;

// ---------------------------------------------------------------- locations

/** The location list's (countriesnow) codes of India's states and union territories, by name */
const INDIA_STATE_ISO: Record<string, string> = {
  'andaman and nicobar islands': 'AN', 'andhra pradesh': 'AP', 'arunachal pradesh': 'AR', assam: 'AS', bihar: 'BR', chandigarh: 'CH',
  chhattisgarh: 'CT', 'dadra and nagar haveli and daman and diu': 'DH', delhi: 'DL', goa: 'GA', gujarat: 'GJ', haryana: 'HR',
  'himachal pradesh': 'HP', 'jammu and kashmir': 'JK', jharkhand: 'JH', karnataka: 'KA', kerala: 'KL', ladakh: 'LA', lakshadweep: 'LD',
  'madhya pradesh': 'MP', maharashtra: 'MH', manipur: 'MN', meghalaya: 'ML', mizoram: 'MZ', nagaland: 'NL', odisha: 'OR', puducherry: 'PY',
  punjab: 'PB', rajasthan: 'RJ', sikkim: 'SK', 'tamil nadu': 'TN', telangana: 'TG', tripura: 'TR', 'uttar pradesh': 'UP', uttarakhand: 'UT',
  'west bengal': 'WB',
};
const keyOf = (name: string) => name.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
const isIndia = (country: string | null | undefined) => ['india', 'in'].includes(String(country ?? '').trim().toLowerCase());

/** A country name as the forms keep it: { name, iso2 } */
export const countryObject = (name: string | null | undefined) => (name ? { name, iso2: isIndia(name) ? 'IN' : '' } : null);
/** A state name as the forms keep it: { name, iso2 } (iso2 known for India's states, else '') */
export const stateObject = (name: string | null | undefined, country?: string | null) => {
  if (!name) return null;
  return { name, iso2: (country === undefined || country === null || isIndia(country)) ? INDIA_STATE_ISO[keyOf(name)] ?? '' : '' };
};
/** A city name as the forms keep it: { id, name } */
export const cityObject = (name: string | null | undefined) => (name ? { id: name, name } : null);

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

// ---------------------------------------------------------------- helpers

const n = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));
/** A text the screens send ('' and null: none); undefined when not sent */
const text = (v: unknown): string | null | undefined => (v === undefined ? undefined : v === null || v === '' ? null : String(v).trim() || null);
/** A number the screens send as a number or digits ('' and null: none); anything else as sent (the platform refuses it) */
const num = (v: unknown): unknown => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return v;
};
/** Only the keys that were sent (an edit that leaves a field out keeps it) */
const present = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** The current app's purchase units ({ uom, conversionFactor }) as the platform's ({ uom, factor }) */
const uomsIn = (v: unknown): { uom: string; factor: number }[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  return v.map((r) => ({ uom: String((r as Body)?.uom ?? ''), factor: num((r as Body)?.conversionFactor ?? (r as Body)?.factor) as number }));
};
const uomsOut = (list: { uom: string; factor: number }[]) => list.map((u) => ({ uom: u.uom, conversionFactor: u.factor }));

const whatsappConsentOf = (v: unknown) => {
  const c = v as { given?: boolean; at?: string; by?: string | null } | null;
  return c && typeof c === 'object' ? { given: c.given === true, at: c.at ?? null, by: c.by ?? null } : { given: false };
};

// ---------------------------------------------------------------- status

/**
 * A status the screens put on a master (PUT /:id): 1 active (the Cancelled Records "Revoke": { status: 1,
 * isRevoked: true }), 0 inactive (the form), 3 the list's Cancel ({ status: 3, cancelReason }), 2 deleted: the
 * platform keeps active (1) and inactive (0) only, with the reason on its change document. null: no status sent
 */
export const statusChange = (body: Body): { to: 0 | 1; reason: string | null } | null => {
  if (body.status === undefined || body.status === null || body.status === '') return null;
  const s = Number(body.status);
  const reasons = body.cancelReason ?? body.editReasons ?? body.reason;
  const reason = Array.isArray(reasons) ? reasons.map(String).join(', ') || null : text(reasons) ?? null;
  if (s === 1) return { to: 1, reason: body.isRevoked ? reason ?? 'Revoked' : reason };
  if ([0, 2, 3].includes(s)) return { to: 0, reason };
  return null;
};

/**
 * The current list's ?status= as the platform list's: none / all → every row (the current app: active and
 * inactive), 1 active, 0 / 2 / 3 / deleted (the Deleted tab and Cancelled Records: not active) → inactive
 */
export const listStatus = (status: unknown): string | undefined => {
  const s = typeof status === 'string' ? status.trim().toLowerCase() : status === undefined || status === null ? '' : String(status);
  if (s === '' || s === 'all') return 'all';
  if (s === '1') return undefined;
  return '0';
};

/** A /dropdown's ?status=: none / 1 active, all every row, 0 inactive */
export const dropdownStatus = (status: unknown): string | undefined => {
  const s = typeof status === 'string' ? status.trim() : '';
  if (s === 'all') return 'all';
  if (s === '0') return '0';
  return undefined;
};

/** The words of a dropdown search (every word must match, as the current app's), filler words left out */
export const searchWords = (search: unknown, stopWords: string[] = []): string[] =>
  String(search ?? '').toLowerCase().replace(/×/g, 'x').split(/\s+/).map((w) => w.trim()).filter((w) => w && !stopWords.includes(w));

// ---------------------------------------------------------------- suppliers

/** A supplier as the current app's Supplier document (dropdown, by-item-types, list and :id: one shape) */
export const oldSupplier = (r: SupplierRecord, createdBy: PersonRef | null = null) => mongoIds({
  id: r.id,
  supplierCode: r.code,
  supplierName: r.name,
  mailingName: r.mailingName,
  phoneNo: r.phone,
  officeAddress: r.address,
  address: r.address,
  factoryAddress: r.factoryAddress,
  country: countryObject(r.country),
  state: stateObject(r.state, r.country),
  city: cityObject(r.city),
  pincode: r.pincode,
  email: r.email,
  website: r.website,
  pan: r.pan,
  gstNo: r.gstin,
  gstRegistrationType: r.gstRegistrationType,
  stateCode: r.stateCode,
  concernPersonName: r.contactName,
  concernPersonPhoneNo: r.contactPhone,
  concernPersonEmail: r.contactEmail,
  paymentTerms: r.paymentTerms,
  whatsappNumber: r.whatsappNumber,
  whatsappConsent: whatsappConsentOf(r.whatsappConsent),
  itemTypes: r.itemTypes,
  roles: r.roles,
  status: r.status,
  createdBy: createdBy ?? (r.createdBy ? { _id: r.createdBy, id: r.createdBy, name: null, userName: null } : null),
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/** The party fields a Supplier or Vendor body sends, as the platform's (only the ones sent) */
const partyInput = (b: Body): SupplierInput => present({
  mailingName: text(b.mailingName),
  phone: text(b.phoneNo),
  address: b.officeAddress !== undefined ? text(b.officeAddress) : text(b.address),
  factoryAddress: text(b.factoryAddress),
  country: placeName(b.country) ?? (b.country === undefined ? undefined : 'India'),
  state: placeName(b.state),
  city: placeName(b.city),
  pincode: text(b.pincode),
  email: text(b.email),
  website: text(b.website),
  pan: text(b.pan),
  gstin: text(b.gstNo),
  gstRegistrationType: text(b.gstRegistrationType) ?? undefined,
  contactName: text(b.concernPersonName),
  contactPhone: text(b.concernPersonPhoneNo),
  contactEmail: text(b.concernPersonEmail),
  paymentTerms: text(b.paymentTerms),
  whatsappNumber: text(b.whatsappNumber),
}) as SupplierInput;

/** A Supplier body (POST / PUT) as the platform's SupplierInput: only the fields sent (an edit keeps the others) */
export const supplierInput = (b: Body): SupplierInput => present({
  ...partyInput(b),
  code: text(b.supplierCode) ?? undefined,
  name: b.supplierName === undefined ? undefined : String(b.supplierName ?? ''),
  itemTypes: Array.isArray(b.itemTypes) ? b.itemTypes.map(String) : undefined,
}) as SupplierInput;

/** The WhatsApp consent a body asks for (true / false), or undefined when it sends none */
export const consentWanted = (b: Body): boolean | undefined => {
  const c = b.whatsappConsent as { given?: unknown } | null | undefined;
  if (c === undefined) return undefined;
  return !!(c && typeof c === 'object' && c.given);
};

// ---------------------------------------------------------------- vendors

/** A tooling supplier as the current app's Vendor document */
export const oldVendor = (r: SupplierRecord, createdBy: PersonRef | null = null) => mongoIds({
  id: r.id,
  vendorCode: r.code,
  vendorName: r.name,
  mailingName: r.mailingName,
  phoneNo: r.phone,
  officeAddress: r.address,
  address: r.address,
  factoryAddress: r.factoryAddress,
  country: countryObject(r.country),
  state: stateObject(r.state, r.country),
  city: cityObject(r.city),
  pincode: r.pincode,
  email: r.email,
  website: r.website,
  pan: r.pan,
  gstNo: r.gstin,
  gstRegistrationType: r.gstRegistrationType,
  concernPersonName: r.contactName,
  concernPersonPhoneNo: r.contactPhone,
  concernPersonEmail: r.contactEmail,
  paymentTerms: r.paymentTerms,
  // The current Vendor's machine: the platform's suppliers have none
  machineId: null,
  roles: r.roles,
  status: r.status,
  createdBy: createdBy ?? (r.createdBy ? { _id: r.createdBy, id: r.createdBy, name: null, userName: null } : null),
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const NEEDS_GSTIN = ['registered', 'composition', 'sez'];

/**
 * A Vendor body as the platform's SupplierInput. The current Vendor master has no GST registration type: a vendor
 * with a GSTIN is registered, one without is unregistered; on an edit a type that still fits the GSTIN is kept.
 * A new vendor is a supplier with the role tooling
 */
export const vendorInput = (b: Body, before?: { gstRegistrationType: string; gstin: string | null }): SupplierInput => {
  const party = partyInput(b);
  if (!party.gstRegistrationType && 'gstin' in party) {
    const has = !!party.gstin;
    party.gstRegistrationType = before && NEEDS_GSTIN.includes(before.gstRegistrationType) === has ? before.gstRegistrationType : has ? 'registered' : 'unregistered';
  } else if (!party.gstRegistrationType && !before) {
    party.gstRegistrationType = 'unregistered';
  }
  return present({
    ...party,
    code: text(b.vendorCode) ?? undefined,
    name: b.vendorName === undefined ? undefined : String(b.vendorName ?? ''),
    roles: before ? undefined : ['tooling'],
  }) as SupplierInput;
};

// ---------------------------------------------------------------- items

const commonItemOut = (r: ItemRecord) => ({
  id: r.id,
  itemType: r.itemType,
  code: r.code,
  name: r.name,
  description: r.description,
  hsnCode: r.hsnCode,
  gstRate: n(r.gstRate),
  stockUom: r.stockUom,
  purchaseUoms: uomsOut(r.purchaseUoms),
  purchaseRate: n(r.rate),
  purchaseRateUom: r.rateUom,
  minimumStockLevel: r.stockLevel?.reorderLevel ?? null,
  shelfLifeDays: r.shelfLifeDays,
  productGroupName: null,
  otherStockCode: null,
  status: r.status,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const creatorOf = (r: ItemRecord, createdBy: PersonRef | null) => createdBy ?? (r.createdBy ? { _id: r.createdBy, id: r.createdBy, name: null, userName: null } : null);
const attr = (r: ItemRecord) => (r.attributes ?? {}) as Record<string, unknown>;
const textOut = (v: unknown) => (v === undefined || v === null ? null : String(v));
/** A sheet size in inches as the paper form keeps it after typing: "23.00 (584.20 mm)" */
export const sizeOut = (v: unknown) => (typeof v === 'number' ? `${v.toFixed(2)} (${(v * 25.4).toFixed(2)} mm)` : textOut(v));
/**
 * A sheet size the paper form sends, in inches: "23.00 (584.20 mm)" is in inches and "58.42 (23.00 in)" in cm, whatever
 * the unit; a bare number ("23", 58.42) is in the paper's size unit. Anything else as sent (the platform refuses it)
 */
export const sizeIn = (v: unknown, unit: 'in' | 'cm' = 'in'): unknown => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v === 'number') return sizeInInches(v, unit);
  const s = String(v);
  const m = s.match(/^\s*(\d+(\.\d+)?)/);
  if (!m) return v;
  const given = /\(\s*[\d.]+\s*mm\s*\)/i.test(s) ? 'in' : /\(\s*[\d.]+\s*in\s*\)/i.test(s) ? 'cm' : unit;
  return sizeInInches(Number(m[1]), given);
};

/** The paper form's size unit ('cm', 'inch'; undefined: not sent) as the item keeps it: 'cm', or none for inches */
const sizeUnitIn = (v: unknown): unknown => {
  if (v === undefined) return undefined;
  if (v === null || v === '' || v === 'inch' || v === 'in') return null;
  return v === 'cm' ? 'cm' : v;
};

/** A paper item as the current app's Paper document */
export const oldPaper = (r: ItemRecord, createdBy: PersonRef | null = null) => {
  const a = attr(r);
  return mongoIds({
    ...commonItemOut(r),
    quality: textOut(a.quality),
    gsm: a.gsm ?? null,
    mill: textOut(a.mill),
    finish: textOut(a.finish),
    sizeWidth: sizeOut(a.widthIn),
    sizeLength: sizeOut(a.lengthIn),
    caliper: textOut(a.caliper),
    packing: textOut(a.packing),
    unitPerPacking: textOut(a.unitPerPacking),
    isStandardPaper: a.isStandardPaper === true ? 'Yes' : a.isStandardPaper === false ? 'No' : null,
    // Its Paper Type (owner 2026-11-22): its id (the screens name it from the preloaded Paper Type master)
    paperType: typeof a.paperTypeId === 'string' ? a.paperTypeId : null,
    // The sizes above are always inches ("23.00 (584.20 mm)": the MR, RFQ and PO screens read them so); the form shows
    // them in this unit
    sizeUnit: a.sizeUnit === 'cm' ? 'cm' : 'inch',
    reOrderQty: r.stockLevel?.reorderQty ?? null,
    purchaseRateType: null,
    rateToCharge: null,
    createdBy: creatorOf(r, createdBy),
  });
};

/** An ink & chemical item as the current app's InkAndChemical document */
export const oldInk = (r: ItemRecord, createdBy: PersonRef | null = null) => {
  const a = attr(r);
  return mongoIds({
    ...commonItemOut(r),
    materialName: r.name,
    itemCode: r.code,
    materialQuality: textOut(a.materialQuality),
    packing: textOut(a.packing),
    density: textOut(a.density),
    stockSection: r.stockSection,
    unitSymbol: r.stockUom,
    // The unit the rate is for (the current app's purchase unit); the supplier and estimated rate are not kept
    purchaseUnit: r.rateUom,
    reOrderQuantity: r.stockLevel?.reorderQty ?? null,
    estimatedRate: null,
    supplierName: null,
    createdBy: creatorOf(r, createdBy),
  });
};

/**
 * The type's details a body sends, over the item's (an edit keeps the details not sent; one sent empty is cleared);
 * undefined when the body sends none of them
 */
const attributesOf = (sent: Record<string, unknown>, before?: Record<string, unknown>): Record<string, unknown> | undefined => {
  const given = Object.entries(sent).filter(([, v]) => v !== undefined);
  if (!given.length) return undefined;
  const out: Record<string, unknown> = { ...(before ?? {}) };
  for (const [k, v] of given) {
    if (v === null || v === '') delete out[k];
    else out[k] = v;
  }
  return out;
};

const boolOf = (v: unknown): boolean | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['yes', 'true', '1'].includes(s)) return true;
  if (['no', 'false', '0'].includes(s)) return false;
  return v as never;
};

const commonItemIn = (b: Body, creating: boolean): ItemInput => {
  const uoms = uomsIn(b.purchaseUoms);
  return present({
    hsnCode: text(b.hsnCode),
    rate: num(b.purchaseRate) as number | null | undefined,
    rateUom: text(b.purchaseRateUom),
    // A new item sent without purchase units gets its type's (paper: Ream, and Kg from its GSM and size)
    purchaseUoms: creating && uoms && !uoms.length ? undefined : uoms,
  }) as ItemInput;
};

/** A Paper body as the platform's ItemInput of type paper (its name follows quality, GSM and mill) */
export const paperInput = (b: Body, before?: Record<string, unknown>): ItemInput => {
  const sentText = (v: unknown) => (v === undefined ? undefined : v === null || v === '' ? null : String(v).trim() || null);
  const sizeUnit = sizeUnitIn(b.sizeUnit);
  const unit = (sizeUnit === undefined ? before?.sizeUnit : sizeUnit) === 'cm' ? 'cm' : 'in';
  const attributes = attributesOf({
    quality: sentText(b.quality),
    gsm: num(b.gsm),
    mill: sentText(b.mill),
    finish: sentText(b.finish),
    widthIn: sizeIn(b.sizeWidth, unit),
    lengthIn: sizeIn(b.sizeLength, unit),
    sizeUnit,
    caliper: sentText(b.caliper),
    packing: sentText(b.packing),
    unitPerPacking: sentText(b.unitPerPacking),
    isStandardPaper: boolOf(b.isStandardPaper),
    // The paper type the route found from what was sent (its id or name; null: taken off)
    paperTypeId: b.paperTypeId === undefined ? undefined : b.paperTypeId === null ? null : String(b.paperTypeId),
  }, before);
  return present({
    ...commonItemIn(b, !before),
    itemType: before ? undefined : 'paper',
    stockUom: text(b.stockUom) ?? undefined,
    attributes: attributes ?? (before ? undefined : {}),
  }) as ItemInput;
};

/** An InkAndChemical body as the platform's ItemInput of type ink (the item code is the platform's code) */
export const inkInput = (b: Body, before?: Record<string, unknown>): ItemInput => {
  const sentText = (v: unknown) => (v === undefined ? undefined : v === null || v === '' ? null : String(v).trim() || null);
  const attributes = attributesOf({ materialQuality: sentText(b.materialQuality), packing: sentText(b.packing), density: sentText(b.density) }, before);
  return present({
    ...commonItemIn(b, !before),
    itemType: before ? undefined : 'ink',
    code: text(b.itemCode) ?? undefined,
    name: b.materialName === undefined ? undefined : String(b.materialName ?? ''),
    stockUom: text(b.stockUom) ?? text(b.unitSymbol) ?? undefined,
    stockSection: text(b.stockSection) ?? undefined,
    attributes: attributes ?? (before ? undefined : {}),
  }) as ItemInput;
};

/**
 * The reorder level a Paper or InkAndChemical body sends (its "minimum stock level" and reorder quantity; undefined:
 * not sent, null: sent empty), for the item's reorder level (CompatItemsController)
 */
export const stockLevelIn = (b: Body, kind: 'paper' | 'ink'): { level: unknown; qty: unknown } => ({
  level: num(b.minimumStockLevel),
  qty: num(kind === 'paper' ? b.reOrderQty : b.reOrderQuantity),
});

// ---------------------------------------------------------------- duplicates (the supplier form, on save)

/** "Naman Innovation Pvt. Ltd." and "Naman Innovation Ltd" compare equal (the current app's supplier.service.js) */
const NAME_NOISE = /\b(m\/s|the|and|pvt|private|ltd|limited|llp|co|company|corp|corporation|inc|enterprises?)\b/g;
export const nameKey = (v: unknown) => String(v || '').toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9\s/]/g, ' ').replace(NAME_NOISE, ' ').replace(/[^a-z0-9]/g, '');
const phoneKey = (v: unknown) => String(v || '').replace(/\D/g, '').slice(-10);
const emailKey = (v: unknown) => String(v || '').trim().toLowerCase();
const upper = (v: unknown) => (typeof v === 'string' ? v.trim().toUpperCase() : '');

export interface DuplicateCandidate { id: string; name: string; code: string; gstin: string | null; pan: string | null; phone: string | null; contactPhone: string | null; email: string | null; contactEmail: string | null; status: number }

/**
 * Suppliers that look like the one being entered, as the current app answers POST /supplier/check-duplicates:
 * blocking, the same GSTIN on an active supplier (the platform refuses a second active supplier per GSTIN; the same
 * GSTIN on an inactive one is a warning, as the platform saves it); warnings, the same PAN, a very similar name, the
 * same phone or email. `others` are the other suppliers (ids as the screens keep them)
 */
export const findDuplicates = (data: Body, others: DuplicateCandidate[]) => {
  const brief = (s: DuplicateCandidate) => ({ _id: s.id, supplierName: s.name, supplierCode: s.code || '' });
  const gst = upper(data.gstNo);
  const pan = upper(data.pan);
  const name = nameKey(data.supplierName);
  // A number of one digit repeated (0000000000: "not known", kept where the old data had none) is nobody's phone
  const phones = [data.phoneNo, data.concernPersonPhoneNo].map(phoneKey).filter((p) => p.length === 10 && !/^(\d)\1+$/.test(p));
  const emails = [data.email, data.concernPersonEmail].map(emailKey).filter(Boolean);
  const blocking: { field: string; reason: string; supplier: ReturnType<typeof brief> }[] = [];
  const warnings: { reason: string; supplier: ReturnType<typeof brief> }[] = [];
  for (const s of others) {
    if (gst && upper(s.gstin) === gst && s.status === 1) {
      blocking.push({ field: 'gstNo', reason: `Same GST No (${gst})`, supplier: brief(s) });
      continue;
    }
    const reasons: string[] = [];
    if (gst && upper(s.gstin) === gst) reasons.push(`same GST No (${gst}) on an inactive supplier`);
    if (pan && upper(s.pan) === pan) reasons.push(`same PAN (${pan})`);
    if (name && name.length >= 3 && nameKey(s.name) === name) reasons.push('very similar name');
    const theirPhones = [s.phone, s.contactPhone].map(phoneKey);
    const phone = phones.find((p) => theirPhones.includes(p));
    if (phone) reasons.push(`same phone (${phone})`);
    const theirEmails = [s.email, s.contactEmail].map(emailKey);
    const email = emails.find((e) => theirEmails.includes(e));
    if (email) reasons.push(`same email (${email})`);
    if (reasons.length) warnings.push({ reason: reasons.join(', '), supplier: brief(s) });
  }
  return { blocking, warnings };
};
