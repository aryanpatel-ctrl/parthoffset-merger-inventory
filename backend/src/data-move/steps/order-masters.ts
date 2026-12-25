import { addresses as addressTable, categories, categoryPaperTypes, clients, contacts, dynamicLinks, machines, machineTypes, masterCodeCounters, reasons, orderModes, paperTypes, processOptions, products, settings, storageLocations, tools } from '../../db/schema';
import { addressTypeOfKind } from '../../modules/masters/address-views';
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
import { STARTING_OPTIONS } from '../../modules/masters/process-option-views';
import { sql } from 'drizzle-orm';
import { Doc, localDay, OBJECT_ID, Plan, refId, text } from '../core';
import { Move, Step } from '../context';
import { pdfGlueFactorOf } from '../../modules/production/domain/glue-rules';
import { itemIndex, supplierOfVendor } from './items-suppliers';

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
/** A master's status: 1 active; 0 inactive, 2 deleted and 3 cancelled (a list's Cancel) inactive */
export const masterStatus = (d: Doc): 0 | 1 | null => (d.status === 1 ? 1 : d.status === 0 || d.status === 2 || d.status === 3 ? 0 : null);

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
  // A kind the current app kept in its code (box style, NVZ area): the starting list the move wrote
  if (!coll) return m.createdOptions.get(`${kind}|${nameKey(name)}`) ?? null;
  const found = m.src.all(coll).filter((d) => nameKey(d.name) === nameKey(name));
  if (found.length === 1) return m.id(coll, found[0]._id);
  return found.length ? null : (m.createdOptions.get(`${kind}|${nameKey(name)}`) ?? null);
};

/**
 * Process options the SOBs name but the current app's masters do not hold (rule orderflow.sob_process, lead decision
 * 2026-11-03 on the UAT data: its Lamination, Pesting and Binding masters are empty while 2,700 SOBs name "Side",
 * "Matte" …): each name becomes an active option of its kind, as SAP adds a missing check-table value in the migration.
 * A name with a comma (several) or a lamination given as an id of nothing stays a stop
 */
const optionNamesOfSobs = (m: Move): Map<string, string> => {
  const out = new Map<string, string>();
  const want = (kind: 'lamination' | 'binding' | 'pesting', raw: unknown) => {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.toLowerCase() === 'no' || name.includes(',') || OBJECT_ID.test(name)) return;
    const coll = PROCESS_OPTION_SOURCES.find(([, k]) => k === kind)?.[0] as string;
    if (m.src.all(coll).some((d) => nameKey(d.name) === nameKey(name))) return;
    if (!out.has(`${kind}|${nameKey(name)}`)) out.set(`${kind}|${nameKey(name)}`, name);
  };
  for (const sob of m.src.all('salesorderbookings')) {
    for (const side of ['front', 'back']) for (const l of ((sob[`${side}Lamination`] ?? []) as unknown[])) want('lamination', typeof l === 'object' && l ? (l as Doc).name : l);
    want('binding', sob.binding);
    want('pesting', sob.pesting);
  }
  return out;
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
        // A paper type the current app no longer has (deleted): the link dropped, noted (lead decision 2026-11-03)
        if (!m.src.byId('papertypes', pt)) { b.note(`${at}: its allowed paper type ${String(pt)} is no longer in the current app: not linked`); continue; }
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
        // A pasting the PDF names gets its glue factor (0318: Side 1, Bottom 1.2, Side+Bottom 2.2)
        const glue = kind === 'pesting' ? pdfGlueFactorOf(name) : null;
        b.row(processOptions, { id, tenantId: m.tenantId, kind, name, needsPlate: kind === 'coating' && /drip\s*off|uv[\s_-]*matte/i.test(name), ...(glue === null ? {} : { glueFactor: String(glue) }), status, ...st });
        b.map(coll, o._id, 'process_options', id);
        b.movedRecord('PROCESS_OPTION', id, { collection: coll, id: String(o._id) }, st.createdBy, o.createdAt ?? null, deletedNote(o));
        counts[kind] = (counts[kind] ?? 0) + 1;
      }
    }
    // The names the SOBs use that the masters lack: added (see optionNamesOfSobs)
    const added: string[] = [];
    for (const [key, name] of optionNamesOfSobs(m)) {
      const kind = key.split('|')[0];
      const id = m.id(`process_option_${kind}`, nameKey(name));
      const glue = kind === 'pesting' ? pdfGlueFactorOf(name) : null;
      b.row(processOptions, { id, tenantId: m.tenantId, kind, name, needsPlate: false, ...(glue === null ? {} : { glueFactor: String(glue) }), status: 1, createdBy: null, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive });
      m.createdOptions.set(key, id);
      added.push(`${kind} ${name}`);
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
    if (added.length) b.note(`Added because SOBs name them and the masters do not hold them: ${added.join(', ')}`);
    // The kinds that were lists in the code (box style, NVZ area, label type): their starting lists, as the company's own
    // (the SOBs and ArtWorks keep them by id)
    for (const [kind, names] of Object.entries(STARTING_OPTIONS)) {
      for (const name of names ?? []) {
        const id = m.id(`process_option_${kind}`, nameKey(name));
        b.row(processOptions, { id, tenantId: m.tenantId, kind, name, needsPlate: false, status: 1, createdBy: null, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive });
        m.createdOptions.set(`${kind}|${nameKey(name)}`, id);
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

/**
 * A value the platform's check refuses, kept as typed (owner decision 2026-11-03 on the UAT data: clients' and
 * suppliers' phones, emails, PIN codes, GSTINs): listed to check, in the report and the record's change document; the
 * screens ask for it to be put right at its next edit
 */
export const asTyped = <T>(check: () => T, raw: unknown, what: string, toCheck: string[]): T | string | null => {
  try { return check(); } catch (e) {
    const t = text(raw);
    if (t) toCheck.push(`${what} "${t}" kept as typed (${(e as Error).message})`);
    return t;
  }
};

/**
 * A party's GST details with the owner's rule: a GSTIN whose check fails kept as typed (its state from its first two
 * digits); a PAN typed other than the GSTIN's: the GSTIN's (the typed one listed)
 */
export const gstAsTyped = (gst: () => ReturnType<typeof gstDetails>, gstText: string | null, panText: string | null, toCheck: string[]): ReturnType<typeof gstDetails> => {
  try { return gst(); } catch (e) {
    const raw = gstText?.toUpperCase().replace(/\s+/g, '') ?? null;
    if (!raw) throw e;
    try {
      const gstin = normaliseGstin(raw);
      toCheck.push(`PAN "${panText}" is not the GSTIN's: the GSTIN's PAN taken`);
      return gstDetails({ gstRegistrationType: 'registered', gstin, pan: null });
    } catch {
      toCheck.push(`GSTIN "${raw}" kept as typed (${(e as Error).message})`);
      return { gstRegistrationType: 'registered', gstin: raw, pan: /^[A-Z]{5}\d{4}[A-Z]$/.test(raw.slice(2, 12)) ? raw.slice(2, 12) : null, stateCode: /^\d{2}/.test(raw) ? raw.slice(0, 2) : null, taxId: null };
    }
  }
};

/** Clients and their addresses; the client code pattern PARC{####} and its counter */
export const clientsStep: Step = {
  type: 'clients',
  label: 'Clients and their addresses',
  plan: (m: Move) => {
    const b = m.builder('clients', 'Clients and their addresses');
    const codes = unique(m, 'clients.codes', 'the client code');
    // Its addresses as ERPNext's Address, linked to it (0217: client_addresses was dropped), and each address's contact
    // person a Contact at that address (a factory's for dispatch); the client's own contact becomes its primary contact
    // by the database (clients_fields_to_rows)
    const addressRows: Record<string, unknown>[] = [];
    const linkRows: Record<string, unknown>[] = [];
    const contactRows: Record<string, unknown>[] = [];
    const moved: string[] = [];
    let unregistered = 0; let overseas = 0;
    for (const c of m.src.all('clients')) {
      b.read += 1;
      const at = `Client ${c.clientCode ?? ''} ${c.clientName ?? ''} (${c._id})`;
      const toCheck: string[] = [];
      // No code kept: one from its record (PARC-xxxxxx), outside the PARC{####} counter
      const code = text(c.clientCode) ? checked(m, 'clients.codes', at, () => handCode(String(c.clientCode ?? ''), 'Client')) : `PARC-${String(c._id).slice(-6).toUpperCase()}`;
      if (!text(c.clientCode)) toCheck.push(`no code: given ${code}`);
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
        // A PIN code that is not 6 digits: kept as typed (owner decision 2026-11-03), checked as if missing
        const pin = text(a.pincode);
        if (pin && !/^\d{6}$/.test(pin)) toCheck.push(`address ${n + 1}: PIN code "${pin}" kept as typed (not 6 digits)`);
        return { ...a, city: text(a.city) ?? PENDING, district: text(a.district) ?? PENDING, pincode: pin && /^\d{6}$/.test(pin) ? pin : '999999' };
      });
      const addresses = checked(m, 'clients.addresses', at, () => checkAddresses(filled).map((a, n) => ({
        ...a, city: text(inputs[n].city) ?? null, district: text(inputs[n].district) ?? null, pincode: text(inputs[n].pincode) ?? null,
      })));
      if (missing.length) b.note(`${at}: moved without ${missing.join('; ')} (only the state is required: complete them on the platform)`);
      if (!code || !name || status === null || !addresses || !codes(code, at)) continue;
      const gst = checked(m, 'clients.gst', at, () => gstAsTyped(() => clientGst(c, addresses), text(c.gstNo), text(c.pan), toCheck));
      if (!gst) continue;
      // The GST state (place of supply): from the GSTIN, else the billing address's state (owner decision 2026-10-31)
      // A billing state the GST list doesn't know (a spelling): no state code, kept as typed, to check (owner decision 2026-11-03)
      const stateCode = checked(m, 'clients.state', at, () => { try { return clientStateCode(gst, addresses); } catch (e) { toCheck.push(`state: ${(e as Error).message}: no GST state yet`); return null; } });
      if (stateCode === undefined) continue;
      const contact = checked(m, 'clients.details', at, () => ({
        mailingName: optionalText(c.mailingName, 'Mailing name', 200), phone: asTyped(() => checkPhone(c.companyNumber, 'phone'), c.companyNumber, 'Phone', toCheck),
        email: asTyped(() => checkEmail(c.email, 'email'), c.email, 'Email', toCheck),
        website: optionalText(c.website, 'Website', 200), contactName: optionalText(c.concernPersonName, 'Contact name', 100),
        contactPhone: asTyped(() => checkPhone(c.concernPersonPhoneNo, 'contact phone'), c.concernPersonPhoneNo, 'Contact phone', toCheck),
        contactEmail: asTyped(() => checkEmail(c.concernPersonEmail, 'contact email'), c.concernPersonEmail, 'Contact email', toCheck),
      }));
      if (!contact) continue;
      const id = m.id('clients', c._id);
      const st = stamp(m, c, at);
      b.row(clients, { id, tenantId: m.tenantId, code, name, ...contact, ...gst, stateCode, status, ...st });
      const primaryAt = Math.max(0, addresses.findIndex((a) => a.kind === 'office'));
      addresses.forEach((a, position) => {
        const key = `${c._id}:${inputs[position].sourceKey}`;
        const addressId = inputs[position].id;
        addressRows.push({
          id: addressId, tenantId: m.tenantId, addressTitle: a.name, addressType: addressTypeOfKind(a.kind), addressLine1: a.address, country: a.country, state: a.state, city: a.city,
          district: a.district, pincode: a.pincode, isShippingAddress: a.kind === 'factory', status: 1, createdAt: st.createdAt, updatedAt: st.updatedAt,
        });
        linkRows.push({ id: m.id('clients.address_links', key), tenantId: m.tenantId, parentType: 'address', addressId, linkDoctype: 'client', clientId: id, isPrimary: position === primaryAt, position });
        const person = a.contactName || a.contactEmail || a.contactPhone;
        if (person) {
          const contactId = m.id('clients.address_contacts', key);
          contactRows.push({
            id: contactId, tenantId: m.tenantId, firstName: person.slice(0, 100), mobileNo: a.contactPhone, emailId: a.contactEmail, purposes: [a.kind === 'office' ? 'general' : 'dispatch'],
            addressId, status: 1, createdAt: st.createdAt, updatedAt: st.updatedAt,
          });
          linkRows.push({ id: m.id('clients.address_contact_links', key), tenantId: m.tenantId, parentType: 'contact', contactId, linkDoctype: 'client', clientId: id, position: 100 + position });
        }
        b.map('clients.addresses', key, 'addresses', addressId);
      });
      b.map('clients', c._id, 'clients', id);
      const notes = [deletedNote(c), c.isSameAddress === true && !text(c.factoryAddress) ? 'factory "same as office" without its own address: no factory address' : undefined,
        toCheck.length ? `to check: ${toCheck.join('; ')}` : undefined].filter(Boolean).join('; ');
      if (toCheck.length) b.note(`${at}: to check: ${toCheck.join('; ')}`);
      b.movedRecord('CLIENT', id, { collection: 'clients', id: String(c._id) }, st.createdBy, c.createdAt ?? null, notes || undefined);
      if (gst.gstRegistrationType === 'unregistered') unregistered += 1;
      if (gst.gstRegistrationType === 'overseas') { overseas += 1; b.note(`${at}: billing address abroad and no GSTIN: overseas (export)${gst.taxId ? `, tax number ${gst.taxId}` : ''}`); }
      moved.push(code);
    }
    // Rows after their clients (the links' foreign keys): the addresses, their contact persons, then the links
    b.rows(addressTable, addressRows);
    b.rows(contacts, contactRows);
    b.rows(dynamicLinks, linkRows);
    b.row(settings, { id: m.id('setting', 'code_pattern.client'), tenantId: m.tenantId, key: 'code_pattern.client', value: CLIENT_CODE_PATTERN });
    const max = Math.max(0, ...moved.map((c) => Number(c.match(/^PARC(\d+)$/)?.[1] ?? 0)));
    if (max) b.row(masterCodeCounters, { tenantId: m.tenantId, kind: 'client', nextValue: max + 1 }, [masterCodeCounters.tenantId, masterCodeCounters.kind]);
    b.note(`${moved.length} clients (${unregistered} unregistered: GST state from the billing address; ${overseas} overseas), ${addressRows.length} addresses; code pattern ${CLIENT_CODE_PATTERN}, next number ${max + 1}`);
    return b.build();
  },
};

/** The orders of a product, newest first (indexed once per run) */
const productOrders = new WeakMap<Move, Map<string, Doc[]>>();
const ordersOfProduct = (m: Move, productId: string): Doc[] => {
  let idx = productOrders.get(m);
  if (!idx) {
    idx = new Map();
    for (const o of m.src.all('orderreceiveds')) {
      const id = refId(o.product);
      if (id) idx.set(id, [...(idx.get(id) ?? []), o]);
    }
    for (const list of idx.values()) list.sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime());
    productOrders.set(m, idx);
  }
  return idx.get(productId) ?? [];
};

const CHANGE_SOURCE: Record<string, string> = { 'Product Master': 'product_master', 'Sales Order Booking': 'sales_order_booking', 'Order Received': 'order_received' };

/** Products (a client's printed products); the product code pattern P{#####}{CAT} and its counter */
export const productsStep: Step = {
  type: 'products',
  label: 'Products',
  plan: (m: Move) => {
    const b = m.builder('products', 'Products');
    const codes = unique(m, 'products.codes', 'the product code');
    const moved: string[] = [];
    // The placeholders (owner decision 2026-11-03 on the UAT data): a product without its client goes under an inactive
    // client "Client not recorded", one without its category under an inactive category "Category not recorded" (code
    // NR), each to be put right on the screens; written once, only when needed
    const placeholder = { client: m.id('placeholder', 'client'), category: m.id('placeholder', 'category') };
    const used = { client: 0, category: 0 };
    // Written first (the products name them), when any product needs them
    if (m.src.all('products').some((p) => !refId(p.client))) {
      b.row(clients, { id: placeholder.client, tenantId: m.tenantId, code: 'NOT-RECORDED', name: 'Client not recorded', gstRegistrationType: 'unregistered', status: 0, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive });
    }
    if (m.src.all('products').some((p) => !refId(p.category))) {
      b.row(categories, { id: placeholder.category, tenantId: m.tenantId, code: 'NR', name: 'Category not recorded', status: 0, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive });
    }
    const unnamed: { row: Record<string, unknown>; catCode: string; at: string }[] = [];
    const activeNames = new Map<string, string>();
    const toCheck: string[] = [];
    const notMoved: string[] = [];
    for (const p of m.src.all('products')) {
      b.read += 1;
      const at = `Product ${p.productCode ?? ''} ${p.productName ?? ''} (${p._id})`;
      // No code: the next one of the product pattern, given after the others (below)
      const code = text(p.productCode) ? checked(m, 'products.codes', at, () => handCode(String(p.productCode ?? ''), 'Product')) : null;
      let name = checked(m, 'products.details', at, () => masterName(p.productName, 'A product'));
      const status = statusOrStop(m, p, at);
      const categoryId = refId(p.category) ? m.ref('categories', p.category, `${at}'s category`) : (used.category += 1, placeholder.category);
      const clientId = refId(p.client) ? m.ref('clients', p.client, `${at}'s client`) : (used.client += 1, placeholder.client);
      const category = refId(p.category) ? m.src.byId('categories', p.category) : undefined;
      // No GSM on the product (lead decision 2026-11-03 on the UAT data): its orders' (the latest one keeping it); a
      // product no order uses and without its GSM is not moved (listed)
      let gsmRaw: unknown = p.gsm;
      if (!(Number(p.gsm) > 0)) {
        const used = ordersOfProduct(m, String(p._id));
        const fromOrder = used.find((o) => Number(o.gsm) > 0);
        if (fromOrder) { gsmRaw = Number(fromOrder.gsm); toCheck.push(`${at}: no GSM: ${gsmRaw}, from ${fromOrder.orderNo}`); }
        else if (!used.length) { notMoved.push(`${at}: no GSM and no order uses it`); m.skip('products', p._id, `${at}: no GSM and no order uses it`); continue; }
        else { m.skip('products', p._id, `${at}: no GSM on it nor on its orders (${used.map((o) => o.orderNo).join(', ')}): give it on the product before go-live`); continue; }
      }
      const gsm = checked(m, 'products.details', at, () => checkGsm(gsmRaw));
      const rate = checked(m, 'products.details', at, () => checkRate(p.rate));
      // A size the category's measures refuse (L x B for an L x B x H category …): kept as typed, to check
      let size: string | null | undefined;
      try { size = parseSize(p.size, category ? categorySizeDimensions(m, category) : undefined); } catch { size = text(p.size)?.slice(0, 50) ?? null; toCheck.push(`${at}: size "${p.size}" kept as typed`); }
      let sourcesOk = true;
      const sources = ([['rate change source', p.rateChangeSource], ['GSM change source', p.gsmChangeSource]] as const).map(([field, v]) => {
        if (v === null || v === undefined || v === '') return null;
        if (!CHANGE_SOURCE[String(v)]) { m.problems.stop('products.details', `${at}: ${field} "${v}" is not Product Master, Sales Order Booking or Order Received`); sourcesOk = false; return null; }
        return CHANGE_SOURCE[String(v)];
      });
      if ((text(p.productCode) && !code) || !name || status === null || !categoryId || !clientId || gsm === undefined || rate === undefined || size === undefined || !sourcesOk) continue;
      if (code && !codes(code, at)) continue;
      // Two active products of one name for one client and category: the later one keeps its code in its name
      if (status === 1) {
        const key = `${nameKey(name)}|${categoryId}|${clientId}`;
        const other = activeNames.get(key);
        if (other) { toCheck.push(`${at}: the same name as ${other}: named "${name} (${code ?? 'new code'})"`); name = `${name} (${code ?? p._id})`; }
        activeNames.set(`${nameKey(name)}|${categoryId}|${clientId}`, at);
      }
      const id = m.id('products', p._id);
      const st = stamp(m, p, at);
      const row = {
        id, tenantId: m.tenantId, code, name, categoryId, clientId, gsm, size, artwork: text(p.artWork), rate: rate === null ? null : String(rate),
        rateChangeReason: text(p.rateChangeReason), rateEffectiveDate: localDay(p.rateEffectiveDate, m.cfg.timeZone), rateChangeSource: sources[0], rateChangeRef: text(p.rateChangeRef),
        gsmChangeReason: text(p.gsmChangeReason), gsmEffectiveDate: localDay(p.gsmEffectiveDate, m.cfg.timeZone), gsmChangeSource: sources[1], gsmChangeRef: text(p.gsmChangeRef),
        status, ...st,
      };
      if (!code) { unnamed.push({ row, catCode: category ? (categoryCodeOf(category) ?? 'NR') : 'NR', at }); b.map('products', p._id, 'products', id); continue; }
      b.row(products, row);
      b.map('products', p._id, 'products', id);
      b.movedRecord('PRODUCT', id, { collection: 'products', id: String(p._id) }, st.createdBy, p.createdAt ?? null, deletedNote(p));
      moved.push(code);
    }
    if (used.client) toCheck.push(`${used.client} product${used.client === 1 ? '' : 's'} without a client: under "Client not recorded" (inactive)`);
    if (used.category) toCheck.push(`${used.category} product${used.category === 1 ? '' : 's'} without a category: under "Category not recorded" (inactive)`);
    // Products without a code: the next numbers of the pattern P{#####}{CAT}
    let next = Math.max(0, ...moved.map((c) => Number(c.match(/^PO?(\d{5})/)?.[1] ?? 0))) + 1;
    for (const u of unnamed) {
      let code = `P${String(next).padStart(5, '0')}${u.catCode}`;
      while (!codes(code, u.at)) { next += 1; code = `P${String(next).padStart(5, '0')}${u.catCode}`; }
      next += 1;
      u.row.code = code;
      b.row(products, u.row);
      b.movedRecord('PRODUCT', String(u.row.id), { collection: 'products', id: String(u.row.id) }, (u.row.createdBy as string | null) ?? null, (u.row.createdAt as Date) ?? null);
      moved.push(code);
      toCheck.push(`${u.at}: no code: given ${code}`);
    }
    if (toCheck.length) b.note(`Products to check (${toCheck.length}): ${toCheck.join('; ')}`);
    if (notMoved.length) b.note(`Products not moved (${notMoved.length}): ${notMoved.join('; ')}`);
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

/**
 * A machine's department (the current app's underDepartment: a department's id, or its name as typed) as the moved
 * Department it is (the platform keeps only the link, SCHEMA-09); null when none is given or none is called that
 */
const machineDepartmentOf = (m: Move, given: unknown): string | null => {
  const t = text(refId(given));
  if (!t) return null;
  const byId = m.src.byId('departments', t);
  if (byId) return m.id('departments', byId._id);
  const found = m.src.all('departments').filter((d) => nameKey(d.name) === nameKey(t));
  if (found.length === 1) return m.id('departments', found[0]._id);
  return m.addedDepartments.get(t.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()) ?? null;
};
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

const STARTING_MACHINE_HOURS = '12';

/**
 * The typed lists a machine and a die name, as master rows (0215: Master › Workstation Types, Master › Reasons › Plate type
 * and Die type): one row per name however cased or spaced, spelled as first met; a code from the words (capitals,
 * digits, _: 20 at most, a second name giving the same code takes _2 …). `idOf` gives a typed value's row id (none: null)
 */
const typedList = (m: Move, list: string) => {
  const rows = new Map<string, { id: string; code: string; name: string }>();
  const codes = new Set<string>();
  const keyOf = (v: string | null | undefined) => (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return {
    rows,
    idOf: (typed: string | null | undefined): string | null => {
      const key = keyOf(typed);
      if (!key) return null;
      const had = rows.get(key);
      if (had) return had.id;
      const base = key.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'OTHER';
      let code = base;
      for (let n = 2; codes.has(code); n += 1) code = `${base.slice(0, 16)}_${n}`;
      codes.add(code);
      const row = { id: m.id(list, key), code, name: String(typed).trim().replace(/\s+/g, ' ').slice(0, list === 'machine_types' ? 60 : 100) };
      rows.set(key, row);
      return row.id;
    },
  };
};
/** A stray record id the old app's machine form kept as its plate type (dev: one): no plate type */
const STRAY_ID = /^[0-9a-f]{24}$/i;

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
    // Their typed types, plate types and die types as master rows (0215), written before the machines and tools
    const types = typedList(m, 'machine_types');
    const plateTypes = typedList(m, 'reason.plate_type');
    const dieTypes = typedList(m, 'reason.die_type');
    const at0 = new Date(m.cfg.goLive);
    const machineRows: Record<string, unknown>[] = [];
    for (const x of m.src.all('machines')) {
      b.read += 1;
      const at = `Machine ${x.machineIdentifier ?? ''} ${x.machineName ?? ''} (${x._id})`;
      // No identifier: a code from its record (MAC-xxxxxx); a gripper that is not a number of mm: none, kept in its
      // details as typed (lead decision 2026-11-03 on the UAT data)
      const code = text(x.machineIdentifier) ? checked(m, 'machines.details', at, () => handCode(String(x.machineIdentifier ?? ''), 'Machine')) : `MAC-${String(x._id).slice(-6).toUpperCase()}`;
      if (!text(x.machineIdentifier)) b.note(`${at}: no identifier: given ${code}`);
      const name = checked(m, 'machines.details', at, () => masterName(x.machineName, 'A machine'));
      const plate = checked(m, 'machines.details', at, () => plateSizeOf(text(x.plateSizeLength), text(x.plateSizeWidth)));
      let gripperAsTyped: string | null = null;
      const gripper = checked(m, 'machines.details', at, () => { try { return mmOf(text(x.gripper), 'The gripper', true); } catch { gripperAsTyped = text(x.gripper); b.note(`${at}: gripper "${x.gripper}" is not a number of mm: none (kept in its details)`); return null; } });
      const status = statusOrStop(m, x, at);
      if (!code || !name || !plate || gripper === undefined || status === null || !codes(code, at) || !names(nameKey(name), at)) continue;
      const id = m.id('machines', x._id);
      const st = stamp(m, x, at);
      const { kept: keptFigures, notNumbers: wrong, ...figures } = machineFigures(x);
      if (wrong.length) notNumbers.push(`${at}: ${wrong.join(', ')}`);
      // The fields the platform's master has no column for, and a figure that was not a number, as they were (lead
      // decision 2026-11-01: nothing is lost)
      // Its department as the Department it names; one no Department is called: unlinked, the name kept in its details
      const departmentId = machineDepartmentOf(m, x.underDepartment);
      const departmentAsTyped = !departmentId && text(refId(x.underDepartment)) ? String(text(refId(x.underDepartment))) : null;
      if (departmentAsTyped) b.note(`${at}: department "${departmentAsTyped}" is not a Department of the current app: none (kept in its details; choose it on the Machine form)`);
      const strayPlate = STRAY_ID.test(text(x.plateType) ?? '') ? String(text(x.plateType)) : null;
      if (strayPlate) b.note(`${at}: plate type "${strayPlate}" is a record id, not a plate type: none (kept in its details)`);
      const extraDetails = {
        ...Object.fromEntries(MACHINE_NOT_KEPT.filter(([f]) => text(refId(x[f]))).map(([f, label]) => [label, String(refId(x[f]))])), ...keptFigures,
        ...(gripperAsTyped ? { gripper: gripperAsTyped } : {}), ...(departmentAsTyped ? { department: departmentAsTyped } : {}), ...(strayPlate ? { 'plate type': strayPlate } : {}),
      };
      machineRows.push({
        // Every machine of the current app in the main plant, the plant of the move (owner 2026-11-02)
        id, tenantId: m.tenantId, plantId: m.plantId, code, name, machineTypeId: types.idOf(text(x.machineType)), plateTypeId: strayPlate ? null : plateTypes.idOf(text(x.plateType)),
        plateLengthMm: plate.plateLengthMm === null ? null : String(plate.plateLengthMm), plateWidthMm: plate.plateWidthMm === null ? null : String(plate.plateWidthMm),
        gripperMm: gripper === null ? null : String(gripper), departmentId, status, ...st,
        // The old app kept a typed type only: its pasting / folder-gluer machines counted pieces (a one-time import)
        ...figures, speedUnit: speedUnitOf(undefined, /past|pest|fold|glu/i.test(text(x.machineType) ?? '') ? 'pieces' : 'sheets'),
        // The Day shift's 12 hours, a starting value the factory corrects on the Machine master (rule machines.hours)
        capacityHoursPerDay: STARTING_MACHINE_HOURS,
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
    // A job worker who runs a step has its line on the schedule and its stock place (rule suppliers.job_workers)
    for (const [supplierId, w] of m.jobWorkers) {
      if (!w.steps.length || !names(nameKey(w.name), `Job worker ${w.code}`)) continue;
      const id = m.id('jobworkers.machines', supplierId);
      machineRows.push({ id, tenantId: m.tenantId, plantId: m.plantId, code: `JW-${w.code}`, name: w.name, machineTypeId: types.idOf('Job Worker'), outside: true, supplierId, operationKinds: w.steps, speedUnit: 'sheets' });
      b.map('jobworkers.machines', supplierId, 'machines', id);
      const place = m.id('jobworkers.places', supplierId);
      b.row(storageLocations, { id: place, tenantId: m.tenantId, plantId: m.plantId, code: `JW-${w.code}`, name: `${w.name} (job work)`, kind: 'vendor', supplierId });
      b.map('jobworkers.places', supplierId, 'storage_locations', place);
    }
    let toolCount = 0;
    const toolRows: Record<string, unknown>[] = [];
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
          dieTypeId: kind === 'offset_die' ? dieTypes.idOf(optionalText(t.dieType, 'Die type', 100)) : null, reference: kind === 'offset_die' ? null : optionalText(t.ref, 'Reference', 100),
          remark: optionalText(t.remark, 'Remark', 500), artworkNumber: optionalText(target.artworkNumber, 'The design number', 50),
        }));
        if (!code || !name || ups === undefined || status === null || !extra || !toolCodes(code.toLowerCase(), at)) continue;
        const id = m.id(coll, t._id);
        const st = stamp(m, t, at);
        toolRows.push({ id, tenantId: m.tenantId, kind, code, name, clientId, productId: target.productId, supplierId, ups, ...extra, sourceStepId: null, status, ...st });
        b.map(coll, t._id, 'tools', id);
        b.movedRecord('TOOL', id, { collection: coll, id: String(t._id) }, st.createdBy, t.createdAt ?? null,
          [deletedNote(t), `Job Card No there: ${t.jobCardNo}`].filter(Boolean).join('; '));
        toolCount += 1;
      }
    }
    // The masters first (Machine Types; Reasons › Plate type, Die type), then what links them
    const stamped = { createdAt: at0, updatedAt: at0 };
    b.rows(machineTypes, [...types.rows.values()].map((r) => ({ id: r.id, tenantId: m.tenantId, code: r.code, name: r.name, status: 1, ...stamped })));
    b.rows(reasons, [...[...plateTypes.rows.values()].map((r) => ({ ...r, kind: 'plate_type' })), ...[...dieTypes.rows.values()].map((r) => ({ ...r, kind: 'die_type' }))]
      .map((r) => ({ id: r.id, tenantId: m.tenantId, kind: r.kind, code: r.code, label: r.name, needsNote: false, status: 1, ...stamped })));
    b.rows(machines, machineRows);
    b.rows(tools, toolRows);
    if (types.rows.size) b.note(`Workstation Types (Master › Workstation Types) from the typed ones: ${[...types.rows.values()].map((r) => r.name).join(', ')}`);
    if (plateTypes.rows.size || dieTypes.rows.size) b.note(`Plate and die types (Master › Reasons) from the typed ones: ${[...plateTypes.rows.values(), ...dieTypes.rows.values()].map((r) => r.name).join(', ')}`);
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

/** A quality or paper type name, case and spaces aside ("Art  card" = "ARTCARD") */
const qualityKey = (v: unknown): string => String(v ?? '').toLowerCase().replace(/\s+/g, '');

/**
 * Each moved paper item's Paper Type (owner 2026-11-30): the one active paper type whose name is the item's quality,
 * case and spaces aside. None or several: left blank, one note per quality for the report. Covers the paper masters,
 * the papers named by text and the papers made for Job Sheets (Move.madePapers), so it is worked out after planning.
 */
export const paperTypeLinks = (m: Move): { links: { itemId: string; paperTypeId: string }[]; notes: string[] } => {
  const types = new Map<string, string[]>();
  for (const p of m.src.all('papertypes')) {
    if (masterStatus(p) !== 1 || !text(p.name)) continue;
    const k = qualityKey(p.name);
    types.set(k, [...(types.get(k) ?? []), m.id('papertypes', p._id)]);
  }
  const idx = itemIndex(m);
  const papers: { id: string; quality: unknown }[] = [
    ...m.src.all('paper').map((p) => ({ id: idx.byMaster.get(`paper:${p._id}`)?.id ?? '', quality: p.quality })),
    ...[...idx.byFreeText.values()].filter((it) => it.type === 'paper').map((it) => ({ id: it.id, quality: it.attributes?.quality })),
    ...[...m.madePapers.values()].map((p) => ({ id: p.id, quality: p.attributes.quality })),
  ];
  const links: { itemId: string; paperTypeId: string }[] = [];
  const blank = new Map<string, { quality: string; n: number; several: boolean }>();
  for (const p of papers) {
    const quality = text(p.quality);
    if (!p.id || !quality) continue;
    const found = types.get(qualityKey(quality)) ?? [];
    if (found.length === 1) { links.push({ itemId: p.id, paperTypeId: found[0] }); continue; }
    const k = qualityKey(quality);
    const b = blank.get(k) ?? { quality, n: 0, several: found.length > 1 };
    b.n += 1;
    blank.set(k, b);
  }
  const notes = [...blank.values()].map((b) => `Paper items of quality "${b.quality}" (${b.n}): ${b.several ? 'several active paper types' : 'no active paper type'} of that name: Paper Type left blank (set it on Master › Paper)`);
  return { links, notes };
};

/** The paper items' Paper Type, written after the paper types (the items are written before them) */
export const paperTypeLinksPlan = (m: Move): Plan | null => {
  const { links, notes } = paperTypeLinks(m);
  if (!links.length && !notes.length) return null;
  // (nothing read here: the items step counted the papers)
  const b = m.builder('paper_item_types', 'Paper items: their Paper Type, from their quality');
  const byType = new Map<string, string[]>();
  for (const l of links) byType.set(l.paperTypeId, [...(byType.get(l.paperTypeId) ?? []), l.itemId]);
  if (links.length) b.run('paper items: their paper type', async (tx, tenantId) => {
    for (const [paperTypeId, ids] of byType) {
      await tx.execute(sql`update items set paper_type_id = ${paperTypeId} where tenant_id = ${tenantId} and item_type = 'paper' and paper_type_id is null and id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
    }
  });
  b.note(`${links.length} paper item${links.length === 1 ? '' : 's'} linked to the paper type of their quality`);
  for (const n of notes) b.note(n);
  return b.build();
};
