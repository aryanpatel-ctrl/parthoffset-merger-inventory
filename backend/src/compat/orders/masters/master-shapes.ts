import { legacyId } from '../../compat-ids';
import { titleWords } from '../../compat-shapes';
import { cityObject, countryObject, isIndiaName, placeName as locationName, stateObject } from '../../location-shapes';

/**
 * The current app's master documents (main:backend/modules/master/models), from the platform's master rows and back
 * (pure: no database). Field map: docs/masters-compat.md. Ids stay the platform's here; the controllers send every
 * answer through mongoIds (legacy 24-hex ids) and read every id sent through platformId.
 */

type Row = Record<string, unknown>;
const isObject = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (body: Row, key: string) => Object.prototype.hasOwnProperty.call(body, key);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

// ─── Status and reasons ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * A list's `status` as the platform's (1 active, 0 inactive, all): the current app lists active and inactive by
 * default ('all' too); its Deleted / Cancelled Records tabs (2, 3, 'deleted') are the platform's inactive records
 * (a master is deactivated, never deleted: its DELETE and list Cancel deactivate it)
 */
export const listStatus = (status: string | undefined): 'all' | '1' | '0' => {
  const s = (status ?? '').trim().toLowerCase();
  if (!s || s === 'all') return 'all';
  if (s === '1') return '1';
  return '0';
};

/** A dropdown's `status` (the current getDropdown): active by default, 'all' both, 0 inactive */
export const dropdownStatus = (status: string | undefined): 'all' | '1' | '0' => {
  const s = (status ?? '').trim().toLowerCase();
  if (s === 'all') return 'all';
  if (s === '0') return '0';
  return '1';
};

/** A status sent in an edit body (1 active; 0 inactive; 2 deleted and 3 cancelled are inactive here), or none */
export const statusSent = (body: Row): 0 | 1 | undefined => {
  if (!has(body, 'status') || body.status === null || body.status === '') return undefined;
  const n = Number(body.status);
  if (n === 1) return 1;
  if ([0, 2, 3].includes(n)) return 0;
  return undefined;
};

/** The reason the screens send with an edit or a cancel (cancelReason, editReasons, reasonForEdit, editReason, _editReasons, reason) */
export const reasonOf = (body: Row, query: Row = {}): string | undefined => {
  const words = (v: unknown): string => {
    if (typeof v === 'string') return v.trim();
    if (Array.isArray(v)) return v.map(words).filter(Boolean).join('; ');
    if (isObject(v)) return Object.values(v).map(words).filter(Boolean).join('; ');
    return '';
  };
  for (const v of [body.cancelReason, body.editReasons, body.reasonForEdit, body.editReason, body._editReasons, body.reason, query.reason]) {
    const w = words(v);
    if (w) return w.slice(0, 500);
  }
  return undefined;
};

const dates = (r: Row) => ({ createdAt: r.createdAt, updatedAt: r.updatedAt });

// ─── Paper types, categories, order modes ────────────────────────────────────────────────────────────────────────

/**
 * Category and paper type codes carry a prefix on the screens (stored without it): the settings
 * masters.category_code_prefix and masters.paper_type_code_prefix, PARC- and PARPT- unless set
 */
export interface CodePrefixes { category: string; paperType: string }
export const DEFAULT_CODE_PREFIXES: Readonly<CodePrefixes> = { category: 'PARC-', paperType: 'PARPT-' };
export const withPrefix = (prefix: string, code: unknown) => (str(code) ? `${prefix}${str(code)}` : '');
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const withoutPrefix = (prefix: string, code: unknown) => {
  const bare = prefix.replace(/[\s-]+$/, '');
  return bare ? str(code).trim().replace(new RegExp(`^${escaped(bare)}[\\s-]*`, 'i'), '') : str(code).trim();
};

export const oldPaperType = (p: Row, prefixes: CodePrefixes = DEFAULT_CODE_PREFIXES) => ({ id: p.id, name: p.name, code: withPrefix(prefixes.paperType, p.code), allowsBinding: p.allowsBinding === true, uncoated: p.uncoated === true, status: p.status, ...dates(p) });

export const paperTypeInput = (body: Row, prefixes: CodePrefixes = DEFAULT_CODE_PREFIXES) => ({
  ...(has(body, 'name') ? { name: body.name ?? body.paperTypeName } : has(body, 'paperTypeName') ? { name: body.paperTypeName } : {}),
  ...(has(body, 'code') ? { code: withoutPrefix(prefixes.paperType, body.code) || null } : {}),
  ...(has(body, 'allowsBinding') ? { allowsBinding: body.allowsBinding === true || body.allowsBinding === 'true' } : {}),
  ...(has(body, 'uncoated') ? { uncoated: body.uncoated === true || body.uncoated === 'true' } : {}),
});

/** A category: its paper types populated (list and page) or as ids (the dropdown, as the current getDropdown) */
export const oldCategory = (c: Row, { populated = true, prefixes = DEFAULT_CODE_PREFIXES }: { populated?: boolean; prefixes?: CodePrefixes } = {}) => {
  const types = (Array.isArray(c.paperTypes) ? c.paperTypes : []) as Row[];
  return {
    id: c.id, name: c.name, code: withPrefix(prefixes.category, c.code), sizeDimensions: c.sizeDimensions, processForm: c.processForm ?? 'general',
    allowedPaperTypes: populated ? types.map((p) => oldPaperType(p, prefixes)) : types.map((p) => p.id),
    // The list's Used In Orders (counted for the list only)
    ...(typeof c.usedInOrders === 'number' ? { usedInOrders: c.usedInOrders } : {}),
    status: c.status, ...dates(c),
  };
};

/** allowedPaperTypes: ids or populated objects, as the forms send them */
export const idsIn = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map((x) => (isObject(x) ? x._id ?? x.id : x));

export const oldOrderMode = (m: Row) => ({ id: m.id, name: m.name, status: m.status, ...dates(m) });

// ─── Production options ──────────────────────────────────────────────────────────────────────────────────────────

/** A coating / lamination / binding / pesting: { _id, name, status } (a coating also says whether it needs its own plate) */
export const oldOption = (o: Row) => ({
  id: o.id, name: o.name, ...(o.kind === 'coating' ? { needsPlate: o.needsPlate } : {}), ...(o.kind === 'lamination' ? { role: o.role ?? null } : {}),
  ...(o.kind === 'pesting' ? { glueFactor: o.glueFactor ?? null, glueItemId: o.glueItemId ?? null, glueItemName: o.glueItemName ?? null } : {}),
  categoryIds: Array.isArray(o.categoryIds) ? o.categoryIds : [], status: o.status, ...dates(o),
});

// ─── Clients ─────────────────────────────────────────────────────────────────────────────────────────────────────

// The location objects: one shape for clients, suppliers and vendors (compat/location-shapes.ts)
export { cityObject, countryObject, stateObject };
/** A location sent as the form's object ({ name, iso2 }) or as text: its name, or null */
export const placeName = (v: unknown): string | null => locationName(v) ?? null;
/** A client's country: none given counts as India (the form's default) */
const isIndia = (country: unknown) => !str(country).trim() || isIndiaName(country);

interface PlatformAddress {
  id: string | null; kind: 'office' | 'factory'; name: string | null; address: string; country: string; state: string | null; city: string | null;
  district: string | null; pincode: string | null; contactName: string | null; contactPhone: string | null; contactEmail: string | null;
}

/**
 * A client as the current app's document: the office and the first factory flattened (office…, factory…), the other
 * factories as factoryUnits; GST number, phone and contact under the current names
 */
export const oldClient = (c: Row) => {
  const addresses = (Array.isArray(c.addresses) ? c.addresses : []) as PlatformAddress[];
  const office = addresses.find((a) => a.kind === 'office');
  const factories = addresses.filter((a) => a.kind === 'factory');
  const [main, ...units] = factories;
  const flat = (prefix: 'office' | 'factory', a: PlatformAddress | undefined) => ({
    [`${prefix}Address`]: a?.address ?? '',
    [`${prefix}Country`]: a ? countryObject(a.country) : null,
    [`${prefix}State`]: a ? stateObject(a.state, a.country) : null,
    [`${prefix}City`]: a ? cityObject(a.city) : null,
    [`${prefix}Dist`]: a?.district ?? '',
    [`${prefix}Pincode`]: a?.pincode ?? '',
    [`${prefix}ConcernPersonName`]: a?.contactName ?? '',
    [`${prefix}ConcernPersonPhoneNo`]: a?.contactPhone ?? '',
    [`${prefix}ConcernPersonEmail`]: a?.contactEmail ?? '',
  });
  return {
    id: c.id,
    clientCode: c.code,
    clientName: c.name,
    mailingName: c.mailingName ?? '',
    companyNumber: c.phone ?? '',
    email: c.email ?? '',
    website: c.website ?? '',
    // An overseas client's own tax number in the GST number field, as the current app keeps it
    gstNo: c.gstin ?? c.taxId ?? '',
    pan: c.pan ?? '',
    gstRegistrationType: c.gstRegistrationType,
    stateCode: c.stateCode ?? null,
    concernPersonName: c.contactName ?? '',
    concernPersonPhoneNo: c.contactPhone ?? '',
    concernPersonEmail: c.contactEmail ?? '',
    creditLimit: c.creditLimit === null || c.creditLimit === undefined ? null : Number(c.creditLimit),
    wasteOwnJobOnly: !!c.wasteOwnJobOnly,
    // Its Payment Terms Template (by id)
    paymentTermsTemplateId: c.paymentTermsTemplateId ?? null,
    // Its default Price List (ERPNext Customer.default_price_list; by id)
    defaultPriceListId: c.defaultPriceListId ?? null,
    ...flat('office', office),
    isFactory: main ? 'true' : 'false',
    ...flat('factory', main),
    isSameAddress: false,
    addMoreFactories: units.length ? 'true' : 'false',
    factoryUnits: units.map((u) => ({
      id: u.id, unitName: u.name ?? '', address: u.address, country: countryObject(u.country), state: stateObject(u.state, u.country), city: cityObject(u.city),
      dist: u.district ?? '', pincode: u.pincode ?? '', concernPersonName: u.contactName ?? '', concernPersonPhoneNo: u.contactPhone ?? '', concernPersonEmail: u.contactEmail ?? '',
    })),
    status: c.status,
    ...(Array.isArray(c.warnings) && c.warnings.length ? { warnings: c.warnings } : {}),
    ...dates(c),
  };
};

/** A list row of clients (the platform's light row) with its addresses, as the current list and dropdown carry them */
export const oldClientRow = (row: Row, addresses: PlatformAddress[]) => oldClient({ ...row, addresses });

const yes = (v: unknown) => v === true || v === 'true' || v === 'yes' || v === 1 || v === '1';
const no = (v: unknown) => v === false || v === 'false' || v === 'no' || v === 0 || v === '0';
const ADDRESS_KEYS = ['officeAddress', 'officeCountry', 'officeState', 'officeCity', 'officeDist', 'officePincode', 'officeConcernPersonName', 'officeConcernPersonPhoneNo',
  'officeConcernPersonEmail', 'factoryAddress', 'factoryCountry', 'factoryState', 'factoryCity', 'factoryDist', 'factoryPincode', 'factoryConcernPersonName',
  'factoryConcernPersonPhoneNo', 'factoryConcernPersonEmail', 'isFactory', 'isSameAddress', 'addMoreFactories', 'factoryUnits'];
export const sendsAddresses = (body: Row) => ADDRESS_KEYS.some((k) => has(body, k));

/**
 * The platform's addresses from the current client document (`doc`: the body over the client as it was, so a partial
 * edit keeps the rest). Each keeps the id of the address it was (the office's, the main factory's, a unit's own
 * `_id` already read as the platform's), so an address sent back unchanged stays as it is.
 */
export const addressesIn = (doc: Row, ids: { office?: string | null; factory?: string | null; units?: (string | null)[] }) => {
  const out: Row[] = [];
  const one = (prefix: 'office' | 'factory', id: string | null | undefined, from: Row = doc) => ({
    id: id ?? null, kind: prefix, address: str(from[`${prefix}Address`]) || null, country: placeName(from[`${prefix}Country`]) || 'India',
    state: placeName(from[`${prefix}State`]), city: placeName(from[`${prefix}City`]), district: str(from[`${prefix}Dist`]) || null,
    pincode: str(from[`${prefix}Pincode`]) || null, contactName: str(from[`${prefix}ConcernPersonName`]) || null,
    contactPhone: str(from[`${prefix}ConcernPersonPhoneNo`]) || null, contactEmail: str(from[`${prefix}ConcernPersonEmail`]) || null,
  });
  if (str(doc.officeAddress).trim()) out.push(one('office', ids.office));
  const factory = no(doc.isFactory) ? false : yes(doc.isFactory) || !!str(doc.factoryAddress).trim() || yes(doc.isSameAddress);
  if (factory) {
    // The factory "same as the office": the office's address as the factory's (where the form left it empty)
    const same = yes(doc.isSameAddress) && !str(doc.factoryAddress).trim();
    const from = same ? Object.fromEntries(Object.entries(doc).filter(([k]) => k.startsWith('office')).map(([k, v]) => [k.replace(/^office/, 'factory'), v])) : doc;
    out.push(one('factory', ids.factory, from));
  }
  if (!no(doc.addMoreFactories) && Array.isArray(doc.factoryUnits)) {
    (doc.factoryUnits as Row[]).forEach((u, i) => {
      if (!isObject(u) || !str(u.address).trim()) return;
      out.push({
        id: ids.units?.[i] ?? null, kind: 'factory', name: str(u.unitName) || null, address: str(u.address), country: placeName(u.country) || 'India',
        state: placeName(u.state), city: placeName(u.city), district: str(u.dist) || null, pincode: str(u.pincode) || null,
        contactName: str(u.concernPersonName) || null, contactPhone: str(u.concernPersonPhoneNo) || null, contactEmail: str(u.concernPersonEmail) || null,
      });
    });
  }
  return out;
};

/** The platform's client fields from the current body (only the fields sent: a partial edit changes only them) */
export const clientInput = (body: Row) => {
  const out: Row = {};
  const map: [string, string][] = [['clientName', 'name'], ['mailingName', 'mailingName'], ['companyNumber', 'phone'], ['email', 'email'], ['website', 'website'],
    ['concernPersonName', 'contactName'], ['concernPersonPhoneNo', 'contactPhone'], ['concernPersonEmail', 'contactEmail']];
  for (const [from, to] of map) if (has(body, from)) out[to] = body[from] === '' ? null : body[from];
  if (has(body, 'clientCode') && str(body.clientCode).trim()) out.code = str(body.clientCode).trim();
  if (has(body, 'creditLimit')) out.creditLimit = body.creditLimit === '' ? null : body.creditLimit;
  if (has(body, 'wasteOwnJobOnly')) out.wasteOwnJobOnly = body.wasteOwnJobOnly;
  if (has(body, 'paymentTermsTemplateId')) out.paymentTermsTemplateId = body.paymentTermsTemplateId === '' ? null : body.paymentTermsTemplateId;
  if (has(body, 'defaultPriceListId')) out.defaultPriceListId = body.defaultPriceListId === '' ? null : body.defaultPriceListId;
  if (has(body, 'gstRegistrationType')) out.gstRegistrationType = body.gstRegistrationType;
  if (has(body, 'gstNo') || has(body, 'pan')) {
    // A client abroad keeps its own tax number (the current app's gstNo / pan for one outside India)
    const abroad = has(body, 'officeCountry') && !isIndia(placeName(body.officeCountry));
    if (abroad) {
      out.gstRegistrationType = out.gstRegistrationType ?? 'overseas';
      out.gstin = null;
      out.pan = null;
      out.taxId = str(body.gstNo).trim() || str(body.pan).trim() || null;
    } else {
      if (has(body, 'gstNo')) out.gstin = str(body.gstNo).trim() || null;
      if (has(body, 'pan')) out.pan = str(body.pan).trim() || null;
    }
  }
  return out;
};

// ─── Products ────────────────────────────────────────────────────────────────────────────────────────────────────

/** "Product Master", "Order Received", "Sales Order Booking": where a rate or GSM change was made, as the current app writes it */
const sourceWords = (v: unknown) => (str(v) ? titleWords(str(v)) : null);

/**
 * A product as the current app's document; its category and client populated (lists and the page) or as ids (the
 * dropdown, whose rows the order forms read: code, name, category, client, GSM, size, rate)
 */
export const oldProduct = (p: Row, { populated = true, prefixes = DEFAULT_CODE_PREFIXES }: { populated?: boolean; prefixes?: CodePrefixes } = {}) => {
  const category = isObject(p.category) ? p.category : { id: p.categoryId, name: p.categoryName };
  const client = isObject(p.client) ? p.client : { id: p.clientId, name: p.clientName };
  return {
    id: p.id,
    productCode: p.code,
    productName: p.name,
    category: populated ? { id: category.id, name: category.name, ...(category.code ? { code: withPrefix(prefixes.category, category.code) } : {}), ...(category.status !== undefined ? { status: category.status } : {}) } : category.id,
    client: populated ? { id: client.id, clientName: client.name, ...(client.code ? { clientCode: client.code } : {}), ...(client.status !== undefined ? { status: client.status } : {}) } : client.id,
    gsm: p.gsm,
    size: p.size ?? '',
    artWork: p.artwork ?? '',
    rate: p.rate ?? null,
    // Its usual specs (owner 2026-11-17)
    boxStyle: p.boxStyle ?? '',
    boardDirection: p.boardDirection ?? '',
    ups: p.ups ?? null,
    // Its packing (Rev3 packing by pack size): the packing item and the pieces usually in one pack
    packingItemId: p.packingItemId ?? null,
    packingItemName: p.packingItemName ?? null,
    piecesPerPack: p.piecesPerPack ?? null,
    // Who made it, by name (one product read); "Not recorded" for one made before makers were kept
    ...(has(p, 'createdByName') ? { createdBy: { name: p.createdByName ?? 'Not recorded' } } : {}),
    ...(has(p, 'rateChangeReason') ? {
      rateChangeReason: p.rateChangeReason ?? null, rateEffectiveDate: p.rateEffectiveDate ?? null, rateChangeSource: sourceWords(p.rateChangeSource), rateChangeRef: p.rateChangeRef ?? null,
      gsmChangeReason: p.gsmChangeReason ?? null, gsmEffectiveDate: p.gsmEffectiveDate ?? null, gsmChangeSource: sourceWords(p.gsmChangeSource), gsmChangeRef: p.gsmChangeRef ?? null,
    } : {}),
    status: p.status,
    ...dates(p),
  };
};

/**
 * The platform's product fields from the current body (sent fields only). The effective dates are not passed: in the
 * product master a change takes effect today, which the platform sets itself (the form sends the moment as a UTC
 * instant, another day before 05:30 IST). Screen-only fields (categoryLabel, clientLabel, categoryName) are dropped.
 */
export const productInput = (body: Row) => {
  const out: Row = {};
  if (has(body, 'productName')) out.name = body.productName;
  if (has(body, 'productCode') && str(body.productCode).trim()) out.code = str(body.productCode).trim();
  if (has(body, 'gsm')) out.gsm = body.gsm === '' ? null : body.gsm;
  if (has(body, 'size')) out.size = body.size === '' ? null : body.size;
  if (has(body, 'artWork')) out.artwork = body.artWork === '' ? null : body.artWork;
  if (has(body, 'rate')) out.rate = body.rate === '' ? null : body.rate;
  if (has(body, 'boardDirection')) out.boardDirection = body.boardDirection === '' ? null : body.boardDirection;
  if (has(body, 'ups')) out.ups = body.ups === '' || body.ups === null ? null : Number(body.ups);
  if (has(body, 'piecesPerPack')) out.piecesPerPack = body.piecesPerPack === '' || body.piecesPerPack === null ? null : Number(body.piecesPerPack);
  if (has(body, 'rateChangeReason') && str(body.rateChangeReason).trim()) out.rateChangeReason = body.rateChangeReason;
  if (has(body, 'gsmChangeReason') && str(body.gsmChangeReason).trim()) out.gsmChangeReason = body.gsmChangeReason;
  return out;
};

/** One rate / GSM history row as the current app's (product.service.js getProductRateGsmHistory) */
export const oldHistoryRow = (h: Row, userName: string | null) => {
  type Figure = { from: number; to: number; reason: string | null; effectiveDate: string | null; source: string | null; ref: string | null } | null;
  const rate = h.rate as Figure;
  const gsm = h.gsm as Figure;
  const code = str(h.code);
  return {
    _id: `${legacyId(str(h.productId))}-${h.at instanceof Date ? h.at.getTime() : str(h.at)}`,
    productId: h.productId,
    createdAt: h.at,
    productCode: code,
    productName: `${code ? `${code} - ` : ''}${str(h.name)}`.trim() || 'N/A',
    oldRate: rate?.from ?? null,
    newRate: rate?.to ?? null,
    oldGsm: gsm?.from ?? null,
    newGsm: gsm?.to ?? null,
    rate: rate?.to ?? null,
    gsm: gsm?.to ?? null,
    rateChanged: !!rate,
    gsmChanged: !!gsm,
    rateReason: rate?.reason ?? null,
    gsmReason: gsm?.reason ?? null,
    rateEffectiveDate: rate?.effectiveDate ?? null,
    gsmEffectiveDate: gsm?.effectiveDate ?? null,
    rateSource: rate ? sourceWords(rate.source) ?? 'Product Master' : null,
    rateRef: rate?.ref ?? null,
    gsmSource: gsm ? sourceWords(gsm.source) ?? 'Product Master' : null,
    gsmRef: gsm?.ref ?? null,
    oldQuantity: null,
    quantity: null,
    qtyChanged: false,
    userName: userName ?? 'Developer',
    source: rate ? sourceWords(rate.source) ?? 'Product Master' : gsm ? sourceWords(gsm.source) ?? 'Product Master' : 'Product Master',
  };
};

// ─── Machines ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The current app keeps a machine's plate size and gripper in inches (its form shows the mm next to them); the platform in mm */
const MM_PER_INCH = 25.4;
export const inchesOf = (mm: unknown): string => (typeof mm === 'number' && Number.isFinite(mm) ? String(Math.round((mm / MM_PER_INCH) * 100) / 100) : '');
/** "28", "28.00 (711.20 mm)", 28 → mm (two decimals); empty → null */
export const mmOfInches = (inches: unknown): number | null => {
  const text = str(inches).split('(')[0].trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return Number.NaN;
  return Math.round(n * MM_PER_INCH * 100) / 100;
};

/** A figure as the current form shows it: the number, else the text kept in the extra details (not a number), else empty */
const figure = (m: Row, value: unknown, kept: string) => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  const extra = (m.extraDetails ?? {}) as Row;
  return str(extra[kept]);
};

export const oldMachine = (m: Row) => ({
  id: m.id,
  machineIdentifier: m.code,
  machineName: m.name,
  machineType: m.machineType ?? '',
  // Its type and plate type from their masters (0215: Master › Machine Types, Master › Reasons › Plate type)
  machineTypeId: m.machineTypeId ?? null, plateTypeId: m.plateTypeId ?? null,
  serialNumber: m.serialNumber ?? '',
  lastCalibratedOn: m.lastCalibratedOn ?? '',
  calibrationDueOn: m.calibrationDueOn ?? '',
  operationKinds: m.operationKinds ?? [],
  // The most colours it prints in one pass (a press: its passes are planned from it; owner 2026-12-12)
  maxColours: m.maxColours ?? '',
  minGsm: m.minGsm ?? '', maxGsm: m.maxGsm ?? '',
  plateType: m.plateType ?? '',
  underDepartment: m.department ?? '',
  // Its department from the Department master (owner 2026-11-21), and what kind of place it is
  departmentId: m.departmentId ?? null, placeKind: m.placeKind ?? 'machine',
  // Its own Holiday List (0234; none: its plant's, else its company's)
  holidayListId: m.holidayListId ?? null, holidayListName: m.holidayListName ?? '',
  // ERPNext: Workstation › Job Capacity (0235): cards it runs side by side
  productionCapacity: m.productionCapacity ?? 1,
  // ERPNext: Workstation › Description and its Status set by hand (0236)
  description: m.description ?? '', floorStatus: m.floorStatus ?? '',
  plateSizeLength: inchesOf(m.plateLengthMm),
  plateSizeWidth: inchesOf(m.plateWidthMm),
  gripper: inchesOf(m.gripperMm),
  // The work-centre figures (per hour, minutes, rupees, inches: owner 2026-11-02) in the current form's fields
  machineSpeed: figure(m, m.speedPerHour, 'speed'),
  makeReadyTime: figure(m, m.makeReadyMinutes, 'make-ready time'),
  jobChangeOverTime: figure(m, m.changeOverMinutes, 'job change-over time'),
  costPerHour: figure(m, m.costPerHour, 'cost per hour'),
  // The hours it runs a day (owner 2026-11-05: set here): what the Job Schedule measures its load against
  capacityHoursPerDay: figure(m, m.capacityHoursPerDay, 'hours a day'),
  maximumSheetSizeLength: figure(m, m.maxSheetLengthIn, 'maximum sheet length'),
  maximumSheetSizeWidth: figure(m, m.maxSheetWidthIn, 'maximum sheet width'),
  minimumSheetSizeLength: figure(m, m.minSheetLengthIn, 'minimum sheet length'),
  minimumSheetSizeWidth: figure(m, m.minSheetWidthIn, 'minimum sheet width'),
  // The operators the platform keeps no column for (read-only, as moved)
  machineOperator: figure(m, null, 'operator'),
  assistantOperator: figure(m, null, 'assistant operator'),
  userList: figure(m, null, 'user'),
  status: m.status,
  ...dates(m),
});

/** The current form's work-centre fields and the platform's (the platform reads the numbers and the text with a unit) */
const MACHINE_FIGURES: [string, string][] = [['machineSpeed', 'speedPerHour'], ['makeReadyTime', 'makeReadyMinutes'], ['jobChangeOverTime', 'changeOverMinutes'],
  ['costPerHour', 'costPerHour'], ['capacityHoursPerDay', 'capacityHoursPerDay'], ['maximumSheetSizeLength', 'maxSheetLengthIn'], ['maximumSheetSizeWidth', 'maxSheetWidthIn'],
  ['minimumSheetSizeLength', 'minSheetLengthIn'], ['minimumSheetSizeWidth', 'minSheetWidthIn']];

/**
 * The platform's machine fields from the current body (sent fields only): the speed, times, cost per hour and sheet
 * sizes too (owner 2026-11-02); the operator, assistant and user list it picks kept as given (the platform's own
 * operators are the shop-floor people, with no login)
 */
export const machineInput = (body: Row) => {
  const out: Row = {};
  if (has(body, 'machineIdentifier') && str(body.machineIdentifier).trim()) out.code = str(body.machineIdentifier).trim();
  if (has(body, 'machineName')) out.name = body.machineName;
  if (has(body, 'machineType')) out.machineType = body.machineType === '' ? null : body.machineType;
  // A box choosing from the masters sends the id (it wins over the words)
  if (has(body, 'machineTypeId')) out.machineTypeId = body.machineTypeId === '' ? null : body.machineTypeId;
  if (has(body, 'plateTypeId')) out.plateTypeId = body.plateTypeId === '' ? null : body.plateTypeId;
  // The processes it does (owner 2026-11-19: chosen on the form; not sent, a new machine takes its type's usual ones)
  if (has(body, 'operationKinds')) out.operationKinds = body.operationKinds;
  if (has(body, 'maxColours')) out.maxColours = body.maxColours === '' ? null : body.maxColours;
  for (const k of ['minGsm', 'maxGsm']) if (has(body, k)) out[k] = body[k] === '' ? null : body[k];
  for (const k of ['serialNumber', 'lastCalibratedOn', 'calibrationDueOn']) if (has(body, k)) out[k] = body[k] === '' ? null : body[k];
  if (has(body, 'productionCapacity')) out.productionCapacity = body.productionCapacity === '' ? null : body.productionCapacity;
  for (const k of ['description', 'floorStatus']) if (has(body, k)) out[k] = body[k] === '' ? null : body[k];
  if (has(body, 'plateType')) out.plateType = body.plateType === '' ? null : body.plateType;
  if (has(body, 'plateSizeLength')) out.plateLengthMm = mmOfInches(body.plateSizeLength);
  if (has(body, 'plateSizeWidth')) out.plateWidthMm = mmOfInches(body.plateSizeWidth);
  if (has(body, 'gripper')) out.gripperMm = mmOfInches(body.gripper);
  for (const [old, now] of MACHINE_FIGURES) if (has(body, old)) out[now] = str(body[old]).trim() || null;
  // The operator, assistant and user list it picks (users): kept as given, shown again (MachinesService KEPT_OPERATORS)
  const operators = ['machineOperator', 'assistantOperator', 'userList'].filter((k) => has(body, k));
  if (operators.length) out.keptOperators = Object.fromEntries(operators.map((k) => [k === 'machineOperator' ? 'operator' : k, str(body[k])]));
  return out;
};

// ─── Tools: offset dies, emboss blocks, foils blocks ─────────────────────────────────────────────────────────────

export type ToolPath = 'offset-die' | 'emboss-block' | 'foils-block';
export const TOOL_OF_PATH: Readonly<Record<ToolPath, 'offset_die' | 'emboss_block' | 'foils_block'>> = { 'offset-die': 'offset_die', 'emboss-block': 'emboss_block', 'foils-block': 'foils_block' };

/**
 * A tool as the current app's document: its client and vendor populated ({ _id, clientName } / { _id, vendorName }) as
 * its lists and pages read them. An offset die's job card number is the platform's reference; an emboss or foils
 * block's "Ref." is (its job card number has no place on the platform)
 */
export const oldTool = (t: Row) => ({
  id: t.id,
  clientName: t.clientId ? { id: t.clientId, clientName: t.clientName ?? '' } : null,
  toolCode: t.code,
  toolName: t.name,
  vendorName: t.supplierId ? { id: t.supplierId, vendorName: t.supplierName ?? '' } : null,
  totalUps: t.ups === null || t.ups === undefined ? '' : String(t.ups),
  ...(t.kind === 'offset_die' ? { jobCardNo: t.reference ?? '', dieType: t.dieType ?? '', dieTypeId: t.dieTypeId ?? null } : { jobCardNo: '', ref: t.reference ?? '' }),
  remark: t.remark ?? '',
  productId: t.productId ?? null,
  productName: t.productName ?? null,
  artWorkNumber: t.artworkNumber ?? null,
  status: t.status,
  ...dates(t),
});

/** The platform's tool fields from the current body (sent fields only; client, vendor and product ids still to read) */
export const toolInput = (kind: 'offset_die' | 'emboss_block' | 'foils_block', body: Row) => {
  const out: Row = {};
  if (has(body, 'toolCode') && str(body.toolCode).trim()) out.code = str(body.toolCode).trim();
  if (has(body, 'toolName')) out.name = body.toolName;
  if (has(body, 'totalUps')) out.ups = str(body.totalUps).trim() === '' ? null : str(body.totalUps).trim();
  if (has(body, 'remark')) out.remark = body.remark === '' ? null : body.remark;
  if (kind === 'offset_die') {
    if (has(body, 'jobCardNo')) out.reference = str(body.jobCardNo) || null;
    if (has(body, 'dieType')) out.dieType = str(body.dieType) || null;
  } else if (has(body, 'ref')) out.reference = str(body.ref) || null;
  for (const k of ['artWorkNumber', 'artworkNumber']) if (has(body, k)) out.artworkNumber = str(body[k]) || null;
  return out;
};

/** A linked id the screens send: the id itself, or the populated object's _id */
export const linkedId = (v: unknown): unknown => (isObject(v) ? v._id ?? v.id : v);
