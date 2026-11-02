import { categories, categoryPaperTypes, clientAddresses, clients, machines, masterCodeCounters, orderModes, paperTypes, processOptions, products, settings, tools } from '../../db/schema';
import { DomainError } from '../../core/domain-error';
import { normaliseGstin, normalisePan } from '../../core/tax/gstin';
import { CATEGORY_CODE, categoryCodeFromName, defaultSizeDimensions, paperTypeCode } from '../../modules/masters/domain/categories';
import { handCode } from '../../modules/masters/domain/fields';
import { kindsForMachineType } from '../../modules/masters/domain/operations';
import { masterName, optionalText } from '../../common/fields';
import { Address, AddressInput, checkAddresses, clientStateCode, gstDetails, isIndia } from '../../modules/masters/domain/parties';
import { checkEmail, checkPhone } from '../../common/fields';
import { costPerHourOf, minutesOf, mmOf, plateSizeOf, sheetSizesOf, speedOf, speedUnitOf, TOOL_KINDS, ToolKind, upsOf } from '../../modules/masters/domain/production-masters';
import { checkGsm, checkRate, parseSize } from '../../modules/masters/domain/products';
import { Doc, localDay, refId, text } from '../core';
import { Move, Step } from '../context';
import { supplierOfVendor } from './items-suppliers';

/**
 * Order masters (rules orders.masters.*, clients.*, products.*, machines.*, tools.*): paper types, categories with
 * their paper types, order modes, clients with their addresses, products, the production options (coatings,
 * laminations, bindings, pestings → process_options), machines and tools (offset dies, emboss blocks, foils blocks).
 * Each record keeps its id formula m.id(<collection>, _id), its status (1 active, 0 inactive; the current app's 2,
 * deleted, becomes 0: the platform never deletes a master) and who made it when; the platform's own checks are
 * applied and a record they refuse stops the move, named.
 */

export const CLIENT_CODE_PATTERN = 'PARC{####}';
export const PRODUCT_CODE_PATTERN = 'P{#####}{CAT}';
export const PROCESS_OPTION_SOURCES: [collection: string, kind: string][] = [['coatings', 'coating'], ['laminations', 'lamination'], ['bindings', 'binding'], ['pestings', 'pesting']];
export const TOOL_SOURCES: [collection: string, kind: ToolKind][] = [['offsetdies', 'offset_die'], ['embossblocks', 'emboss_block'], ['foilsblocks', 'foils_block']];

/** A master's status: 1 active, 0 inactive, the current app's 2 (deleted) inactive; anything else null (stops) */
export const masterStatus = (d: Doc): 0 | 1 | null => (d.status === 1 ? 1 : d.status === 0 || d.status === 2 ? 0 : null);

export const nameKey = (v: unknown): string => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** A location as the current app keeps it ({ name, iso2 }, { id, name } or text) → its name */
export const placeName = (v: unknown): string | null => (v && typeof v === 'object' ? text((v as Doc).name) : text(v));

/** A platform domain check: its refusal becomes a stop naming the record */
export const checked = <T>(m: Move, rule: string, at: string, fn: () => T): T | undefined => {
  try {
    return fn();
  } catch (e) {
    m.problems.stop(rule, `${at}: ${(e as Error).message}`);
    return undefined;
  }
};

const stamp = (m: Move, d: Doc, at: string) => ({
  createdBy: m.user(d.createdBy, at), createdAt: d.createdAt ?? m.cfg.goLive, updatedAt: d.updatedAt ?? d.createdAt ?? m.cfg.goLive,
});

/** The code the current app shows with its prefix (PARC-BO, PARPT-AP), without it */
const unprefixed = (v: unknown, prefix: string): string | null => {
  const t = text(v);
  if (!t) return null;
  return t.toUpperCase().startsWith(prefix) ? t.slice(prefix.length).trim() || null : t;
};

/** A category's code on the platform: its code without PARC-, else from its name (as the current app makes it) */
export const categoryCodeOf = (c: Doc): string | null => unprefixed(c.code, 'PARC-')?.toUpperCase() ?? categoryCodeFromName(String(c.name ?? ''));

/** A paper type's code: its code without PARPT-, else from its name */
export const paperTypeCodeOf = (p: Doc): string | null => paperTypeCode(unprefixed(p.code, 'PARPT-'), String(p.name ?? '').trim());

/**
 * A category's size measures (2: L x B, 3: L x B x H): the count all of its products' sizes have when they agree,
 * else the platform's default for its name (3 for Box and Catch Cover)
 */
const sizeCounts = new WeakMap<Move, Map<string, Set<number>>>();
export const categorySizeDimensions = (m: Move, c: Doc): 2 | 3 => {
  let byCategory = sizeCounts.get(m);
  if (!byCategory) {
    byCategory = new Map();
    for (const p of m.src.all('products')) {
      const cat = refId(p.category);
      if (!cat || !text(p.size)) continue;
      try {
        const n = (parseSize(p.size) as string).split(' x ').length;
        byCategory.set(cat, (byCategory.get(cat) ?? new Set<number>()).add(n));
      } catch { /* that product stops on it */ }
    }
    sizeCounts.set(m, byCategory);
  }
  const counts = byCategory.get(String(c._id)) ?? new Set<number>();
  return counts.size === 1 ? ([...counts][0] as 2 | 3) : defaultSizeDimensions(String(c.name ?? ''));
};

/** A client's addresses as the platform keeps them: office, main factory, factory units (ids from the formula) */
export const clientAddressInputs = (m: Move, c: Doc): (AddressInput & { id: string; sourceKey: string })[] => {
  const out: (AddressInput & { id: string; sourceKey: string })[] = [];
  const has = (...vals: unknown[]) => vals.some((v) => (v && typeof v === 'object' ? !!placeName(v) : !!text(v)));
  if (has(c.officeAddress, c.officeState, c.officeCity, c.officeDist, c.officePincode)) {
    out.push({
      id: m.id('clients.addresses', `${c._id}:office`), sourceKey: 'office', kind: 'office', address: text(c.officeAddress), country: placeName(c.officeCountry),
      state: placeName(c.officeState), city: placeName(c.officeCity), district: text(c.officeDist), pincode: text(c.officePincode),
      contactName: text(c.officeConcernPersonName), contactPhone: text(c.officeConcernPersonPhoneNo), contactEmail: text(c.officeConcernPersonEmail),
    });
  }
  if (has(c.factoryAddress, c.factoryState, c.factoryCity, c.factoryDist, c.factoryPincode)) {
    out.push({
      id: m.id('clients.addresses', `${c._id}:factory`), sourceKey: 'factory', kind: 'factory', address: text(c.factoryAddress), country: placeName(c.factoryCountry),
      state: placeName(c.factoryState), city: placeName(c.factoryCity), district: text(c.factoryDist), pincode: text(c.factoryPincode),
      contactName: text(c.factoryConcernPersonName), contactPhone: text(c.factoryConcernPersonPhoneNo), contactEmail: text(c.factoryConcernPersonEmail),
    });
  }
  for (const [i, u] of (c.factoryUnits ?? []).entries()) {
    const key = u._id ? `unit:${u._id}` : `unit:${i}`;
    out.push({
      id: m.id('clients.addresses', `${c._id}:${key}`), sourceKey: key, kind: 'factory', name: text(u.unitName), address: text(u.address), country: placeName(u.country),
      state: placeName(u.state), city: placeName(u.city), district: text(u.dist), pincode: text(u.pincode),
      contactName: text(u.concernPersonName), contactPhone: text(u.concernPersonPhoneNo), contactEmail: text(u.concernPersonEmail),
    });
  }
  return out;
};

/**
 * A client's GST details from the current app's (rule clients.gst): a valid GSTIN → registered; no valid GSTIN with
 * the billing address abroad → overseas (export), the text kept as its own tax number; no GSTIN in India →
 * unregistered (its GST state from the billing address, rule clients.state); a GSTIN that is not one in India stops
 */
export const clientGst = (c: Doc, addresses: Address[]) => {
  const billing = addresses.find((a) => a.kind === 'office') ?? addresses[0];
  const abroad = !!billing && !isIndia(billing.country);
  const gstText = text(c.gstNo);
  const panText = text(c.pan);
  let gstin: string | null = null;
  if (gstText) {
    try { gstin = normaliseGstin(gstText); } catch (e) {
      if (!abroad) throw new DomainError(`GSTIN "${gstText}" is not a valid GSTIN (${(e as Error).message})`, 422);
    }
  }
  if (gstin) return gstDetails({ gstRegistrationType: 'registered', gstin, pan: panText });
  if (abroad) {
    let pan: string | null = null;
    let taxId = gstText;
    if (panText) {
      try { pan = normalisePan(panText); } catch {
        if (taxId) throw new DomainError(`an overseas client with tax number ${taxId} and PAN "${panText}", which is not a PAN`, 422);
        taxId = panText;
      }
    }
    return gstDetails({ gstRegistrationType: 'overseas', pan, taxId });
  }
  return gstDetails({ gstRegistrationType: 'unregistered', pan: panText });
};

/** The process option of a kind with this name (case and spaces aside), among the moved ones; null when not one */
export const processOptionByName = (m: Move, kind: string, name: string): string | null => {
  const coll = PROCESS_OPTION_SOURCES.find(([, k]) => k === kind)?.[0];
  if (!coll) return null;
  const found = m.src.all(coll).filter((d) => nameKey(d.name) === nameKey(name));
  return found.length === 1 ? m.id(coll, found[0]._id) : null;
};

const statusOrStop = (m: Move, d: Doc, at: string): 0 | 1 | null => {
  const s = masterStatus(d);
  if (s === null) m.problems.stop('masters.status', `${at}: status ${String(d.status)} is not 0, 1 or 2`);
  return s;
};

const deletedNote = (d: Doc) => (d.status === 2 ? 'deleted there: inactive here' : undefined);

/** One record per key (a name, a code): a second one stops, naming the first */
const unique = (m: Move, rule: string, what: string) => {
  const seen = new Map<string, string>();
  return (key: string | null, at: string): boolean => {
    if (!key) return true;
    const other = seen.get(key);
    if (other) { m.problems.stop(rule, `${at}: ${what} is also ${other}'s`); return false; }
    seen.set(key, at);
    return true;
  };
};

/** Paper types, categories (with their paper types), order modes, the production options */
export const orderMastersStep: Step = {
  type: 'order-masters',
  label: 'Paper types, categories, order modes, coatings / laminations / bindings / pestings',
  plan: (m: Move) => {
    const b = m.builder('order-masters', 'Paper types, categories, order modes, coatings / laminations / bindings / pestings');
    const counts: Record<string, number> = {};
    // Paper types: one per name (case aside: the platform's index; the current app does not check)
    const ptName = unique(m, 'orders.masters.unique', 'the name');
    for (const p of m.src.all('papertypes')) {
      b.read += 1;
      const at = `Paper type ${p.name ?? ''} (${p._id})`;
      const name = checked(m, 'orders.masters.names', at, () => masterName(p.name, 'A paper type'));
      const code = checked(m, 'orders.masters.codes', at, () => paperTypeCodeOf(p));
      const status = statusOrStop(m, p, at);
      if (!name || code === undefined || status === null || !ptName(nameKey(name), at)) continue;
      const id = m.id('papertypes', p._id);
      const st = stamp(m, p, at);
      b.row(paperTypes, { id, tenantId: m.tenantId, code, name, status, ...st });
      b.map('papertypes', p._id, 'paper_types', id);
      b.movedRecord('PAPER_TYPE', id, { collection: 'papertypes', id: String(p._id) }, st.createdBy, p.createdAt ?? null, deletedNote(p));
      counts.paperTypes = (counts.paperTypes ?? 0) + 1;
    }
    // Categories: code without PARC- (unique, never changes), one per name, at least one paper type
    const catName = unique(m, 'orders.masters.unique', 'the name');
    const catCode = unique(m, 'orders.masters.unique', 'the code');
    const links: Record<string, unknown>[] = [];
    for (const c of m.src.all('categories')) {
      b.read += 1;
      const at = `Category ${c.name ?? ''} (${c._id})`;
      const name = checked(m, 'orders.masters.names', at, () => masterName(c.name, 'A category'));
      const code = categoryCodeOf(c);
      if (!code || !CATEGORY_CODE.test(code)) { m.problems.stop('orders.masters.codes', `${at}: code "${c.code ?? ''}" is not 1 to 6 capital letters or digits starting with a letter, and its name gives none`); continue; }
      const status = statusOrStop(m, c, at);
      if (!name || status === null || !catName(nameKey(name), at) || !catCode(code, at)) continue;
      const allowed = [...new Set((c.allowedPaperTypes ?? []).map((x: unknown) => refId(x)).filter(Boolean))] as string[];
      if (!allowed.length) { m.problems.stop('orders.masters.category_paper_types', `${at}: no paper type is allowed (a category needs at least one)`); continue; }
      const id = m.id('categories', c._id);
      const st = stamp(m, c, at);
      b.row(categories, { id, tenantId: m.tenantId, code, name, sizeDimensions: categorySizeDimensions(m, c), status, ...st });
      for (const pt of allowed) {
        const ptId = m.ref('papertypes', pt, `${at}'s allowed paper type`);
        if (ptId) links.push({ tenantId: m.tenantId, categoryId: id, paperTypeId: ptId });
      }
      b.map('categories', c._id, 'categories', id);
      b.movedRecord('CATEGORY', id, { collection: 'categories', id: String(c._id) }, st.createdBy, c.createdAt ?? null, deletedNote(c));
      counts.categories = (counts.categories ?? 0) + 1;
    }
    b.rows(categoryPaperTypes, links, [categoryPaperTypes.categoryId, categoryPaperTypes.paperTypeId]);
    // Order modes: one per name
    const modeName = unique(m, 'orders.masters.unique', 'the name');
    for (const o of m.src.all('ordermodes')) {
      b.read += 1;
      const at = `Order mode ${o.name ?? ''} (${o._id})`;
      const name = checked(m, 'orders.masters.names', at, () => masterName(o.name, 'An order mode'));
      const status = statusOrStop(m, o, at);
      if (!name || status === null || !modeName(nameKey(name), at)) continue;
      const id = m.id('ordermodes', o._id);
      const st = stamp(m, o, at);
      b.row(orderModes, { id, tenantId: m.tenantId, name, status, ...st });
      b.map('ordermodes', o._id, 'order_modes', id);
      b.movedRecord('ORDER_MODE', id, { collection: 'ordermodes', id: String(o._id) }, st.createdBy, o.createdAt ?? null, deletedNote(o));
      counts.orderModes = (counts.orderModes ?? 0) + 1;
    }
    // Coatings, laminations, bindings, pestings → process options of their kind; a coating named Drip Off needs its plate
    for (const [coll, kind] of PROCESS_OPTION_SOURCES) {
      const optName = unique(m, 'orders.masters.unique', 'the name');
      for (const o of m.src.all(coll)) {
        b.read += 1;
        const at = `${kind[0].toUpperCase()}${kind.slice(1)} ${o.name ?? ''} (${o._id})`;
        const name = checked(m, 'orders.masters.names', at, () => masterName(o.name, `A ${kind}`));
        const status = statusOrStop(m, o, at);
        if (!name || status === null || !optName(nameKey(name), at)) continue;
        const id = m.id(coll, o._id);
        const st = stamp(m, o, at);
        b.row(processOptions, { id, tenantId: m.tenantId, kind, name, needsPlate: kind === 'coating' && /drip\s*off/i.test(name), status, ...st });
        b.map(coll, o._id, 'process_options', id);
        b.movedRecord('PROCESS_OPTION', id, { collection: coll, id: String(o._id) }, st.createdBy, o.createdAt ?? null, deletedNote(o));
        counts[kind] = (counts[kind] ?? 0) + 1;
      }
    }
    b.note(`${counts.paperTypes ?? 0} paper types, ${counts.categories ?? 0} categories (${links.length} allowed paper types), ${counts.orderModes ?? 0} order modes, `
      + `${counts.coating ?? 0} coatings, ${counts.lamination ?? 0} laminations, ${counts.binding ?? 0} bindings, ${counts.pesting ?? 0} pestings`);
    const deleted = ['papertypes', 'categories', 'ordermodes', ...PROCESS_OPTION_SOURCES.map(([c]) => c)].reduce((n, coll) => n + m.src.all(coll).filter((d) => d.status === 2).length, 0);
    if (deleted) b.note(`${deleted} of them deleted in the current app: moved inactive (the platform never deletes a master)`);
    return b.build();
  },
};

/** Clients and their addresses; the client code pattern PARC{####} and its counter */
export const clientsStep: Step = {
  type: 'clients',
  label: 'Clients and their addresses',
  plan: (m: Move) => {
    const b = m.builder('clients', 'Clients and their addresses');
    const codes = unique(m, 'clients.codes', 'the client code');
    const addressRows: Record<string, unknown>[] = [];
    const moved: string[] = [];
    let unregistered = 0; let overseas = 0;
    for (const c of m.src.all('clients')) {
      b.read += 1;
      const at = `Client ${c.clientCode ?? ''} ${c.clientName ?? ''} (${c._id})`;
      const code = checked(m, 'clients.codes', at, () => handCode(String(c.clientCode ?? ''), 'Client'));
      const name = checked(m, 'clients.details', at, () => masterName(c.clientName, 'A client'));
      const status = statusOrStop(m, c, at);
      const inputs = clientAddressInputs(m, c);
      // The platform's address checks, but only the state is required (lead decision 2026-10-31: GST needs the state):
      // an address in India without its city, district or PIN code is moved with them empty, listed for review
      const PENDING = '-';
      const missing: string[] = [];
      const filled = inputs.map((a, n) => {
        if (!isIndia(a.country ?? 'India')) return a;
        const gaps = (['city', 'district', 'pincode'] as const).filter((f) => !text(a[f]));
        if (gaps.length) missing.push(`address ${n + 1}: ${gaps.map((f) => (f === 'pincode' ? 'PIN code' : f)).join(', ')}`);
        return { ...a, city: text(a.city) ?? PENDING, district: text(a.district) ?? PENDING, pincode: text(a.pincode) ?? '999999' };
      });
      const addresses = checked(m, 'clients.addresses', at, () => checkAddresses(filled).map((a, n) => ({
        ...a, city: text(inputs[n].city) ?? null, district: text(inputs[n].district) ?? null, pincode: text(inputs[n].pincode) ?? null,
      })));
      if (missing.length) b.note(`${at}: moved without ${missing.join('; ')} (only the state is required: complete them on the platform)`);
      if (!code || !name || status === null || !addresses || !codes(code, at)) continue;
      const gst = checked(m, 'clients.gst', at, () => clientGst(c, addresses));
      if (!gst) continue;
      // The GST state (place of supply): from the GSTIN, else the billing address's state (owner decision 2026-10-31)
      const stateCode = checked(m, 'clients.state', at, () => clientStateCode(gst, addresses));
      if (stateCode === undefined) continue;
      const contact = checked(m, 'clients.details', at, () => ({
        mailingName: optionalText(c.mailingName, 'Mailing name', 200), phone: checkPhone(c.companyNumber, 'phone'), email: checkEmail(c.email, 'email'),
        website: optionalText(c.website, 'Website', 200), contactName: optionalText(c.concernPersonName, 'Contact name', 100),
        contactPhone: checkPhone(c.concernPersonPhoneNo, 'contact phone'), contactEmail: checkEmail(c.concernPersonEmail, 'contact email'),
      }));
      if (!contact) continue;
      const id = m.id('clients', c._id);
      const st = stamp(m, c, at);
      b.row(clients, { id, tenantId: m.tenantId, code, name, ...contact, ...gst, stateCode, status, ...st });
      addresses.forEach((a, position) => {
        const { id: _none, ...fields } = a;
        addressRows.push({ ...fields, id: inputs[position].id, tenantId: m.tenantId, clientId: id, position });
        b.map('clients.addresses', `${c._id}:${inputs[position].sourceKey}`, 'client_addresses', inputs[position].id);
      });
      b.map('clients', c._id, 'clients', id);
      const notes = [deletedNote(c), c.isSameAddress === true && !text(c.factoryAddress) ? 'factory "same as office" without its own address: no factory address' : undefined].filter(Boolean).join('; ');
      b.movedRecord('CLIENT', id, { collection: 'clients', id: String(c._id) }, st.createdBy, c.createdAt ?? null, notes || undefined);
      if (gst.gstRegistrationType === 'unregistered') unregistered += 1;
      if (gst.gstRegistrationType === 'overseas') { overseas += 1; b.note(`${at}: billing address abroad and no GSTIN: overseas (export)${gst.taxId ? `, tax number ${gst.taxId}` : ''}`); }
      moved.push(code);
    }
    // Rows after their clients (the addresses' foreign key)
    b.rows(clientAddresses, addressRows);
    b.row(settings, { id: m.id('setting', 'code_pattern.client'), tenantId: m.tenantId, key: 'code_pattern.client', value: CLIENT_CODE_PATTERN });
    const max = Math.max(0, ...moved.map((c) => Number(c.match(/^PARC(\d+)$/)?.[1] ?? 0)));
    if (max) b.row(masterCodeCounters, { tenantId: m.tenantId, kind: 'client', nextValue: max + 1 }, [masterCodeCounters.tenantId, masterCodeCounters.kind]);
    b.note(`${moved.length} clients (${unregistered} unregistered: GST state from the billing address; ${overseas} overseas), ${addressRows.length} addresses; code pattern ${CLIENT_CODE_PATTERN}, next number ${max + 1}`);
    return b.build();
  },
};

const CHANGE_SOURCE: Record<string, string> = { 'Product Master': 'product_master', 'Sales Order Booking': 'sales_order_booking', 'Order Received': 'order_received' };

/** Products (a client's printed products); the product code pattern P{#####}{CAT} and its counter */
export const productsStep: Step = {
  type: 'products',
  label: 'Products',
  plan: (m: Move) => {
    const b = m.builder('products', 'Products');
    const codes = unique(m, 'products.codes', 'the product code');
    const active = unique(m, 'products.unique', 'the name in this category for this client (an active product)');
    const moved: string[] = [];
    for (const p of m.src.all('products')) {
      b.read += 1;
      const at = `Product ${p.productCode ?? ''} ${p.productName ?? ''} (${p._id})`;
      const code = checked(m, 'products.codes', at, () => handCode(String(p.productCode ?? ''), 'Product'));
      const name = checked(m, 'products.details', at, () => masterName(p.productName, 'A product'));
      const status = statusOrStop(m, p, at);
      if (!refId(p.category)) { m.problems.stop('products.category', `${at}: no category (a product's code carries its category)`); continue; }
      if (!refId(p.client)) { m.problems.stop('products.client', `${at}: no client (a product is a client's)`); continue; }
      const categoryId = m.ref('categories', p.category, `${at}'s category`);
      const clientId = m.ref('clients', p.client, `${at}'s client`);
      const category = m.src.byId('categories', p.category);
      const gsm = checked(m, 'products.details', at, () => checkGsm(p.gsm));
      const rate = checked(m, 'products.details', at, () => checkRate(p.rate));
      const size = category ? checked(m, 'products.details', at, () => parseSize(p.size, categorySizeDimensions(m, category))) : undefined;
      let sourcesOk = true;
      const sources = ([['rate change source', p.rateChangeSource], ['GSM change source', p.gsmChangeSource]] as const).map(([field, v]) => {
        if (v === null || v === undefined || v === '') return null;
        if (!CHANGE_SOURCE[String(v)]) { m.problems.stop('products.details', `${at}: ${field} "${v}" is not Product Master, Sales Order Booking or Order Received`); sourcesOk = false; return null; }
        return CHANGE_SOURCE[String(v)];
      });
      if (!code || !name || status === null || !categoryId || !clientId || gsm === undefined || rate === undefined || size === undefined || !sourcesOk) continue;
      if (!codes(code, at)) continue;
      if (status === 1 && !active(`${nameKey(name)}|${categoryId}|${clientId}`, at)) continue;
      const id = m.id('products', p._id);
      const st = stamp(m, p, at);
      b.row(products, {
        id, tenantId: m.tenantId, code, name, categoryId, clientId, gsm, size, artwork: text(p.artWork), rate: rate === null ? null : String(rate),
        rateChangeReason: text(p.rateChangeReason), rateEffectiveDate: localDay(p.rateEffectiveDate, m.cfg.timeZone), rateChangeSource: sources[0], rateChangeRef: text(p.rateChangeRef),
        gsmChangeReason: text(p.gsmChangeReason), gsmEffectiveDate: localDay(p.gsmEffectiveDate, m.cfg.timeZone), gsmChangeSource: sources[1], gsmChangeRef: text(p.gsmChangeRef),
        status, ...st,
      });
      b.map('products', p._id, 'products', id);
      b.movedRecord('PRODUCT', id, { collection: 'products', id: String(p._id) }, st.createdBy, p.createdAt ?? null, deletedNote(p));
      moved.push(code);
    }
    b.row(settings, { id: m.id('setting', 'code_pattern.product'), tenantId: m.tenantId, key: 'code_pattern.product', value: PRODUCT_CODE_PATTERN });
    // The counter after the highest number, P00007BO and the legacy PO00007 alike (as the current app counts them)
    const max = Math.max(0, ...moved.map((c) => Number(c.match(/^PO?(\d{5})/)?.[1] ?? 0)));
    if (max) b.row(masterCodeCounters, { tenantId: m.tenantId, kind: 'product', nextValue: max + 1 }, [masterCodeCounters.tenantId, masterCodeCounters.kind]);
    b.note(`${moved.length} products; code pattern ${PRODUCT_CODE_PATTERN}, next number ${max + 1}`);
    return b.build();
  },
};

/**
 * What a tool is for (rule tools.for): the platform needs its product and / or design number. The current app keeps
 * neither, only the Job Card No it was made for: the product and design number of the orders on that Job Card's sheet
 * when they are one each; else the move stops
 */
export const toolTarget = (m: Move, t: Doc): { productId: string | null; artworkNumber: string | null; clientOf: string | null } | string => {
  const no = text(t.jobCardNo);
  if (!no) return 'no Job Card No, and the platform needs what a tool is for (its product and / or design number)';
  const sheets = m.src.all('jobsheetpreparations').filter((s) => text(s.jobCardNo)?.toUpperCase() === no.toUpperCase());
  if (sheets.length !== 1) return `Job Card No ${no} is ${sheets.length ? `${sheets.length} Job Sheets'` : 'no Job Sheet\'s'}: what the tool is for can't be told`;
  const orders = new Map<string, Doc>();
  for (const row of sheets[0].artWorkDetails ?? []) {
    const aw = m.src.byId('artworks', row.artWorkId);
    const sob = aw ? m.src.byId('salesorderbookings', aw.salesOrderBookingId) : undefined;
    const order = sob ? m.src.byId('orderreceiveds', sob.orderReceivedId) : undefined;
    if (order) orders.set(String(order._id), order);
  }
  const productIds = [...new Set([...orders.values()].map((o) => refId(o.product)).filter(Boolean))] as string[];
  const designs = [...new Set([...orders.values()].map((o) => text(o.artWorkNumber)).filter(Boolean))] as string[];
  if (productIds.length !== 1 && designs.length !== 1) return `Job Card No ${no}'s sheet has ${productIds.length} products and ${designs.length} design numbers: what the tool is for can't be told`;
  const productId = productIds.length === 1 ? productIds[0] : null;
  const product = productId ? m.src.byId('products', productId) : undefined;
  return { productId: productId ? m.id('products', productId) : null, artworkNumber: designs.length === 1 ? designs[0] : null, clientOf: product ? refId(product.client) : null };
};

/** The machine fields the platform's machine master has no column for (kept in its extra details, read-only) */
const MACHINE_NOT_KEPT: [string, string][] = [['machineOperator', 'operator'], ['assistantOperator', 'assistant operator'], ['userList', 'user']];
/** The current app's sheet sizes (inches) and their label in the extra details */
const MACHINE_SIZES: [string, string, 'minSheetLengthIn' | 'minSheetWidthIn' | 'maxSheetLengthIn' | 'maxSheetWidthIn'][] = [
  ['minimumSheetSizeLength', 'minimum sheet length', 'minSheetLengthIn'], ['minimumSheetSizeWidth', 'minimum sheet width', 'minSheetWidthIn'],
  ['maximumSheetSizeLength', 'maximum sheet length', 'maxSheetLengthIn'], ['maximumSheetSizeWidth', 'maximum sheet width', 'maxSheetWidthIn']];

/**
 * A machine's work-centre figures from the current app's text (owner 2026-11-02: speed per hour, minutes, rupees per
 * hour, inches): each that reads as a number goes to its column; one that does not stays in the extra details as
 * typed, and is listed. The sheet sizes go together (the smallest never above the largest)
 */
const machineFigures = (x: Doc) => {
  const figures: Record<string, number | null> = {};
  const kept: Record<string, string> = {};
  const notNumbers: string[] = [];
  const one = (field: string, label: string, column: string, read: (v: string) => number | null) => {
    const v = text(refId(x[field]));
    if (!v) { figures[column] = null; return; }
    try { figures[column] = read(v); } catch { figures[column] = null; kept[label] = v; notNumbers.push(`${label} "${v}"`); }
  };
  one('machineSpeed', 'speed', 'speedPerHour', speedOf);
  one('makeReadyTime', 'make-ready time', 'makeReadyMinutes', (v) => minutesOf(v, 'The make-ready time'));
  one('jobChangeOverTime', 'job change-over time', 'changeOverMinutes', (v) => minutesOf(v, 'The job change-over time'));
  one('costPerHour', 'cost per hour', 'costPerHour', costPerHourOf);
  const sizes = Object.fromEntries(MACHINE_SIZES.map(([f, , column]) => [column, text(refId(x[f]))]));
  try {
    Object.assign(figures, sheetSizesOf(sizes));
  } catch {
    for (const [f, label, column] of MACHINE_SIZES) {
      figures[column] = null;
      const v = text(refId(x[f]));
      if (v) { kept[label] = v; notNumbers.push(`${label} "${v}"`); }
    }
  }
  const asText = (v: number | null | undefined) => (v === null || v === undefined ? null : String(v));
  return {
    speedPerHour: figures.speedPerHour ?? null, makeReadyMinutes: asText(figures.makeReadyMinutes), changeOverMinutes: asText(figures.changeOverMinutes),
    costPerHour: asText(figures.costPerHour), minSheetLengthIn: asText(figures.minSheetLengthIn), minSheetWidthIn: asText(figures.minSheetWidthIn),
    maxSheetLengthIn: asText(figures.maxSheetLengthIn), maxSheetWidthIn: asText(figures.maxSheetWidthIn), kept, notNumbers,
  };
};

/** Machines and tools (offset dies, emboss blocks, foils blocks) */
export const productionMastersStep: Step = {
  type: 'production-masters',
  label: 'Machines and tools (offset dies, emboss blocks, foils blocks)',
  plan: (m: Move) => {
    const b = m.builder('production-masters', 'Machines and tools (offset dies, emboss blocks, foils blocks)');
    const codes = unique(m, 'machines.unique', 'the machine code');
    const names = unique(m, 'machines.unique', 'the machine name');
    let machineCount = 0;
    const notNumbers: string[] = [];
    for (const x of m.src.all('machines')) {
      b.read += 1;
      const at = `Machine ${x.machineIdentifier ?? ''} ${x.machineName ?? ''} (${x._id})`;
      const code = checked(m, 'machines.details', at, () => handCode(String(x.machineIdentifier ?? ''), 'Machine'));
      const name = checked(m, 'machines.details', at, () => masterName(x.machineName, 'A machine'));
      const plate = checked(m, 'machines.details', at, () => plateSizeOf(text(x.plateSizeLength), text(x.plateSizeWidth)));
      const gripper = checked(m, 'machines.details', at, () => mmOf(text(x.gripper), 'The gripper', true));
      const status = statusOrStop(m, x, at);
      if (!code || !name || !plate || gripper === undefined || status === null || !codes(code, at) || !names(nameKey(name), at)) continue;
      const id = m.id('machines', x._id);
      const st = stamp(m, x, at);
      const { kept: keptFigures, notNumbers: wrong, ...figures } = machineFigures(x);
      if (wrong.length) notNumbers.push(`${at}: ${wrong.join(', ')}`);
      // The fields the platform's master has no column for, and a figure that was not a number, as they were (lead
      // decision 2026-11-01: nothing is lost)
      const extraDetails = { ...Object.fromEntries(MACHINE_NOT_KEPT.filter(([f]) => text(refId(x[f]))).map(([f, label]) => [label, String(refId(x[f]))])), ...keptFigures };
      b.row(machines, {
        // Every machine of the current app in the main plant, the plant of the move (owner 2026-11-02)
        id, tenantId: m.tenantId, plantId: m.plantId, code, name, machineType: text(x.machineType), plateType: text(x.plateType),
        plateLengthMm: plate.plateLengthMm === null ? null : String(plate.plateLengthMm), plateWidthMm: plate.plateWidthMm === null ? null : String(plate.plateWidthMm),
        gripperMm: gripper === null ? null : String(gripper), department: text(x.underDepartment), status, ...st,
        ...figures, speedUnit: speedUnitOf(undefined, text(x.machineType)),
        // The operations its type usually runs, a first guess (the production head checks them; listed below)
        operationKinds: kindsForMachineType(text(x.machineType)),
        extraDetails: Object.keys(extraDetails).length ? extraDetails : null,
      });
      const kept = Object.entries(extraDetails).map(([label, v]) => `${label} ${v}`);
      b.map('machines', x._id, 'machines', id);
      b.movedRecord('MACHINE', id, { collection: 'machines', id: String(x._id) }, st.createdBy, x.createdAt ?? null,
        [deletedNote(x), kept.length ? `kept in its extra details: ${kept.join(', ')}` : undefined].filter(Boolean).join('; ') || undefined);
      machineCount += 1;
    }
    let toolCount = 0;
    for (const [coll, kind] of TOOL_SOURCES) {
      const toolCodes = unique(m, 'tools.unique', `the ${TOOL_KINDS[kind].label.toLowerCase()} code`);
      for (const t of m.src.all(coll)) {
        b.read += 1;
        const at = `${TOOL_KINDS[kind].label} ${t.toolCode ?? ''} ${t.toolName ?? ''} (${t._id})`;
        const code = checked(m, 'tools.details', at, () => handCode(String(t.toolCode ?? ''), TOOL_KINDS[kind].label));
        const name = checked(m, 'tools.details', at, () => masterName(t.toolName, `A ${TOOL_KINDS[kind].label.toLowerCase()}`));
        const ups = checked(m, 'tools.details', at, () => upsOf(text(t.totalUps)));
        const status = statusOrStop(m, t, at);
        const target = toolTarget(m, t);
        if (typeof target === 'string') { m.problems.stop('tools.for', `${at}: ${target}`); continue; }
        const clientOld = refId(t.clientName);
        if (clientOld && target.clientOf && clientOld !== target.clientOf) { m.problems.stop('tools.for', `${at}: its client is not the client of the product its Job Card No ${t.jobCardNo} makes`); continue; }
        const clientId = clientOld ? m.ref('clients', clientOld, `${at}'s client`) : target.clientOf ? m.id('clients', target.clientOf) : null;
        const supplierId = refId(t.vendorName) ? supplierOfVendor(m, t.vendorName, `${at}'s vendor`) : null;
        const extra = checked(m, 'tools.details', at, () => ({
          dieType: kind === 'offset_die' ? optionalText(t.dieType, 'Die type', 50) : null, reference: kind === 'offset_die' ? null : optionalText(t.ref, 'Reference', 100),
          remark: optionalText(t.remark, 'Remark', 500), artworkNumber: optionalText(target.artworkNumber, 'The design number', 50),
        }));
        if (!code || !name || ups === undefined || status === null || !extra || !toolCodes(code.toLowerCase(), at)) continue;
        const id = m.id(coll, t._id);
        const st = stamp(m, t, at);
        b.row(tools, { id, tenantId: m.tenantId, kind, code, name, clientId, productId: target.productId, supplierId, ups, ...extra, sourceStepId: null, status, ...st });
        b.map(coll, t._id, 'tools', id);
        b.movedRecord('TOOL', id, { collection: coll, id: String(t._id) }, st.createdBy, t.createdAt ?? null,
          [deletedNote(t), `Job Card No there: ${t.jobCardNo}`].filter(Boolean).join('; '));
        toolCount += 1;
      }
    }
    b.note(`${machineCount} machines, ${toolCount} tools (product and design number from the Job Card No each was made for)`);
    b.note(`Machines' operations are guessed from their type (a printing machine prints, a die cutting machine die-cuts): check them on the platform before a plant is switched on`);
    if (notNumbers.length) {
      b.note(`Machines with a figure that is not a number, kept as typed in the extra details (fill in the number on the platform): ${notNumbers.length}${notNumbers.length > 20 ? ' (the first 20 listed)' : ''}`);
      for (const line of notNumbers.slice(0, 20)) b.note(`  ${line}`);
    }
    return b.build();
  },
};

export const orderMastersSteps: Step[] = [orderMastersStep, clientsStep, productsStep, productionMastersStep];
