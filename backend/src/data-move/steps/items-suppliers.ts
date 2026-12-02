import { sql } from 'drizzle-orm';
import { materialPlanningPolicies, itemUoms, items, masterCodeCounters, settings, suppliers } from '../../db/schema';
import { paymentTermCodeOf, paymentTermsFromText, STARTING_PAYMENT_TERMS } from '../../modules/purchasing/domain/payment-terms';
import { normaliseGstin, normalisePan, panOf, stateCodeOf } from '../../core/tax/gstin';
import { defaultPurchaseUoms, defaultStockSection, PaperAttributes, paperName } from '../../modules/masters/domain/item-types';
import { attributeValueKey, attributeValueName } from '../../modules/masters/domain/item-attributes';
import type { OperationKind } from '../../modules/masters/domain/operations';
import { STARTING_BOOK } from '../../modules/masters/domain/units';
import { Doc, num, optNum, Plan, text } from '../core';
import { Move, Step } from '../context';

/**
 * Items (rule items.*): Paper and Ink & Chemical masters become items of type paper and ink; the films, packing and
 * other goods the current app keeps without a master (typed on the documents and stock rows) become one item per type
 * and name (spaces and case aside). Every document line and stock row finds its item through itemOf.
 */
export const ITEM_LINE_SOURCES: [collection: string, path: string | null][] = [
  ['materialrequisitions', 'items'], ['vendorrfqs', 'items'], ['vendorquotes', 'items'], ['purchaseorders', 'items'], ['grns', 'items'],
  ['purchasereturns', 'items'], ['stockadjustments', 'items'], ['inventoryaudits', 'items'], ['materialissues', 'items'], ['stocktransfers', 'items'],
  ['inventorystocks', null], ['itemreorderrules', null],
];

const ITEM_TYPES = ['paper', 'ink', 'films', 'packing', 'other'] as const;
const CODE = /^[A-Z0-9][A-Z0-9/_-]{0,29}$/;
const HSN = /^\d{4}(\d{2}(\d{2})?)?$/;
const PATTERN: Record<string, { prefix: string; digits: number }> = {
  paper: { prefix: 'PAP', digits: 5 }, ink: { prefix: 'INK', digits: 5 }, films: { prefix: 'FLM', digits: 5 }, packing: { prefix: 'PKG', digits: 5 }, other: { prefix: 'OTH', digits: 5 },
};
const key = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * A unit as the platform spells it (Sheets, Kg, Ream …): the current app's spelling, case aside, or another spelling
 * of it (kgs, sheet, pieces); else null. The moved company starts with these units (Master › Units, itemsStep)
 */
export const unitName = (v: unknown): string | null => STARTING_BOOK.find(v)?.code ?? null;

export interface ItemIndex {
  /** source key → platform item { id, stockUom, type, name } */
  byMaster: Map<string, { id: string; stockUom: string; type: string; name: string }>;
  byFreeText: Map<string, { id: string; stockUom: string; type: string; name: string; attributes?: Record<string, unknown> }>;
  /** Units each item is bought or counted in (from its master and its documents): uom → stock units */
  uoms: Map<string, Map<string, number>>;
}

const cache = new WeakMap<Move, ItemIndex>();

const masterKey = (model: string | null | undefined, id: string) => `${model === 'InkAndChemical' ? 'inkandchemicals' : 'paper'}:${id}`;

/** Every item the move makes, worked out once per run */
export const itemIndex = (m: Move): ItemIndex => {
  const done = cache.get(m);
  if (done) return done;
  const idx: ItemIndex = { byMaster: new Map(), byFreeText: new Map(), uoms: new Map() };
  for (const p of m.src.all('paper')) {
    const name = paperName({ quality: String(p.quality ?? '').trim(), gsm: Number(p.gsm), mill: text(p.mill) ?? undefined });
    idx.byMaster.set(`paper:${p._id}`, { id: m.id('paper', p._id), stockUom: unitName(p.stockUom) ?? 'Sheets', type: 'paper', name });
  }
  for (const i of m.src.all('inkandchemicals')) {
    idx.byMaster.set(`inkandchemicals:${i._id}`, { id: m.id('inkandchemicals', i._id), stockUom: unitName(i.stockUom ?? i.unitSymbol) ?? 'Kg', type: 'ink', name: String(i.materialName ?? '').trim() });
  }
  const byName = new Map<string, { id: string; stockUom: string; type: string; name: string }>();
  for (const it of idx.byMaster.values()) byName.set(`${it.type}|${key(it.name)}`, it);
  // Free-text lines: their type and name
  for (const [coll, path] of ITEM_LINE_SOURCES) {
    for (const d of m.src.all(coll)) {
      for (const line of path ? d[path] ?? [] : [d]) {
        if (line.item || !line.itemName) continue;
        const type = String(line.itemType ?? '');
        if (!ITEM_TYPES.includes(type as (typeof ITEM_TYPES)[number])) continue;
        const k = `${type}|${key(line.itemName)}`;
        if (byName.has(k) || idx.byFreeText.has(k)) continue;
        // An ink named by text: an ink item of that name (an ink needs only its name). A paper named by text: a paper
        // item when the text says its quality and GSM ("FBB - 350 GSM - C1S - NR"), else no item here (an MR of a Job
        // Card takes the card's paper; otherwise it stops in itemOf). Lead decision 2026-11-03 on the UAT data
        let attributes: Record<string, unknown> = {};
        if (type === 'paper') {
          const p = String(line.itemName).trim().match(/^(.+?)\s*-\s*(\d+)\s*GSM(?:\s*-\s*(.+))?$/i);
          if (!p) continue;
          attributes = { quality: p[1].trim(), gsm: Number(p[2]), ...(p[3] ? { mill: p[3].trim() } : {}) };
        }
        const stockUom = unitName(line.stockUom ?? line.unit) ?? (type === 'paper' ? 'Sheets' : type === 'ink' ? 'Kg' : 'Nos');
        idx.byFreeText.set(k, { id: m.id('freeitem', k), stockUom, type, name: String(line.itemName).trim(), attributes });
      }
    }
  }
  cache.set(m, idx);
  return idx;
};

/**
 * The item of a document line or stock row (rule items.lines): its master (Paper / InkAndChemical), else the master of
 * its type with the same name, else (films, packing, other) the item made for its type and name. A paper or ink line
 * with no master stops the move.
 */
export const itemOf = (m: Move, line: Doc, what: string): { id: string; stockUom: string; type: string; name: string } | null => {
  const idx = itemIndex(m);
  if (line.item) {
    const id = String(line.item);
    const found = idx.byMaster.get(masterKey(line.itemModel, id)) ?? idx.byMaster.get(`paper:${id}`) ?? idx.byMaster.get(`inkandchemicals:${id}`);
    if (!found) m.problems.stop('items.lines', `${what}: its item ${line.itemModel ?? ''} ${id} is not in the current app's paper or ink masters`);
    return found ?? null;
  }
  const k = `${line.itemType}|${key(line.itemName)}`;
  for (const it of idx.byMaster.values()) if (`${it.type}|${key(it.name)}` === k) return it;
  const free = idx.byFreeText.get(k);
  if (!free) m.problems.stop('items.lines', `${what}: "${line.itemName}" (${line.itemType}) has no master item and a ${line.itemType} item needs one`);
  return free ?? null;
};

/** Whether a line's item is known without stopping (its master, a master of its name, or an item made for its text) */
export const knownItem = (m: Move, line: Doc): boolean => {
  const idx = itemIndex(m);
  if (line.item) return true;
  const k = `${line.itemType}|${key(line.itemName)}`;
  for (const it of idx.byMaster.values()) if (`${it.type}|${key(it.name)}` === k) return true;
  return idx.byFreeText.has(k);
};

/** A line's quantity in its item's stock unit, and its unit (rule items.units): the line's conversion factor */
export const stockQty = (m: Move, line: Doc, qty: number, what: string, item: { id: string; stockUom: string }): { stock: number; uom: string; factor: number } | null => {
  const uom = unitName(line.unit ?? line.uom) ?? null;
  if (!uom) { m.problems.stop('items.units', `${what}: unit "${line.unit}" is not one the platform knows`); return null; }
  if (uom === item.stockUom) return { stock: qty, uom, factor: 1 };
  const factor = Number(line.conversionFactor);
  // A factor of 1 to another unit (1 Ream = 1 Sheet: the current app's form default): the current app's own count,
  // kept and listed to check (lead decision 2026-11-03 on the UAT data: the copy shows what the current app shows)
  if (factor === 1) {
    m.problems.note(`${what}: 1 ${uom} = 1 ${item.stockUom} as the current app counts it: to check`);
    return { stock: qty, uom, factor: 1 };
  }
  if (!(factor > 0)) {
    m.problems.stop('items.units', `${what}: ${uom} is not its stock unit ${item.stockUom}, and the line gives no conversion`);
    return null;
  }
  return { stock: qty * factor, uom, factor };
};

/**
 * A paper family's templates (rule items.variants; ERPNext: a template item and its variants, migration 0208): the
 * papers' quality and mill in the spelling most papers use for that value (one value however it is cased, spaced or
 * punctuated: domain/item-attributes attributeValueKey), a name made from the words following them; one template per
 * quality × GSM × mill (active while one of its papers is; its HSN and paper type the ones its papers share), coded
 * TPL00001… in the order the families were first met; each paper's variant_of its template. Returns the templates
 */
export const paperTemplates = (m: Move, papers: Record<string, unknown>[]): Record<string, unknown>[] => {
  const spelling = (field: 'quality' | 'mill') => {
    const counts = new Map<string, Map<string, number>>();
    for (const p of papers) {
      const word = attributeValueName((p.attributes as Record<string, unknown>)[field]);
      const k = attributeValueKey(word);
      if (!word || !k) continue;
      const byWord = counts.get(k) ?? new Map<string, number>();
      byWord.set(word, (byWord.get(word) ?? 0) + 1);
      counts.set(k, byWord);
    }
    return new Map([...counts].map(([k, byWord]) => [k, [...byWord].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]]));
  };
  const quality = spelling('quality');
  const mill = spelling('mill');
  const families = new Map<string, Record<string, unknown> & { papers: Record<string, unknown>[] }>();
  let n = 0;
  for (const p of papers) {
    const a = p.attributes as Record<string, unknown>;
    const was = paperName(a as PaperAttributes);
    const q = quality.get(attributeValueKey(a.quality) ?? '') ?? 'Not given';
    const mi = mill.get(attributeValueKey(a.mill) ?? '');
    p.attributes = { ...a, quality: q, ...(mi ? { mill: mi } : {}) };
    if (!mi) delete (p.attributes as Record<string, unknown>).mill;
    if (typeof p.name === 'string' && p.name.startsWith(was)) p.name = paperName(p.attributes as PaperAttributes) + p.name.slice(was.length);
    const key = [attributeValueKey(q), a.gsm, attributeValueKey(mi) ?? ''].join('|');
    let t = families.get(key);
    if (!t) {
      n += 1;
      const words = { quality: q, gsm: a.gsm, ...(mi ? { mill: mi } : {}) };
      t = {
        id: m.id('papertemplate', key), tenantId: m.tenantId, code: `TPL${String(n).padStart(5, '0')}`, itemType: 'paper', name: paperName(words as PaperAttributes), stockUom: p.stockUom ?? 'Sheets',
        hsnCode: null, paperTypeId: null, attributes: words, hasVariants: true, status: 0, createdBy: null, createdAt: p.createdAt, updatedAt: p.updatedAt, papers: [],
      };
      families.set(key, t);
    }
    t.papers.push(p);
    if (p.status === 1) t.status = 1;
    p.variantOf = t.id;
  }
  return [...families.values()].map(({ papers: ps, ...t }) => {
    const same = (k: string) => (new Set(ps.map((p) => p[k] ?? null)).size === 1 ? ps[0][k] ?? null : null);
    return { ...t, hsnCode: same('hsnCode'), paperTypeId: same('paperTypeId') };
  });
};

/** Items and suppliers (vendors with them, rule suppliers.vendors) */
export const itemsStep: Step = {
  type: 'items',
  label: 'Items (paper, ink & chemicals, films, packing, other) and their units',
  plan: (m: Move) => {
    const b = m.builder('items', 'Items (paper, ink & chemicals, films, packing, other) and their units');
    // Master › Units: the moved company has the platform's starting units from the day it is made (migration 0196's
    // trigger), the current app's spellings mapped to them by unitName; the items link them
    const idx = itemIndex(m);
    // Units from the documents: every unit a line used with the factor it carried
    const uoms = new Map<string, Map<string, number>>();
    const addUom = (itemId: string, stockUom: string, uomRaw: unknown, factorRaw: unknown, what: string) => {
      const uom = unitName(uomRaw);
      if (!uom || uom === stockUom) return;
      const factor = Number(factorRaw);
      // A line in another unit without its factor gives no conversion (itemOf's caller stops on it)
      if (!(factor > 0) || factor === 1) return;
      const list = uoms.get(itemId) ?? new Map<string, number>();
      const before = list.get(uom);
      if (before !== undefined && Math.abs(before - factor) > 1e-9) m.problems.stop('items.units', `${what}: 1 ${uom} is ${factor} ${stockUom} here and ${before} elsewhere`);
      list.set(uom, factor);
      uoms.set(itemId, list);
    };
    const usedCodes = new Set<string>();
    const rows: Record<string, unknown>[] = [];
    const pending: { row: Record<string, unknown>; type: string; at: Date; source: { collection: string; id: string } }[] = [];
    const counters: Record<string, number> = {};
    const codeOf = (type: string, given: unknown, at: string): string | null => {
      const c = text(given)?.toUpperCase() ?? null;
      if (c && CODE.test(c) && !usedCodes.has(c)) { usedCodes.add(c); return c; }
      if (c) b.note(`${at}: its code "${given}" is ${usedCodes.has(c) ? 'another item\'s too' : 'not a valid code'}: given a new one`);
      return null;
    };
    const hsnOf = (v: unknown, at: string) => {
      const h = text(v)?.replace(/\s+/g, '') ?? null;
      if (h && !HSN.test(h)) { m.problems.stop('items.hsn', `${at}: HSN code "${v}" is not 4, 6 or 8 digits`); return null; }
      return h;
    };
    const statusOf = (s: unknown) => (s === 1 ? 1 : 0);

    for (const p of m.src.all('paper')) {
      b.read += 1;
      const it = idx.byMaster.get(`paper:${p._id}`)!;
      const at = `Paper ${it.name} (${p._id})`;
      const gsm = Number(p.gsm);
      if (!text(p.quality) || !(Number.isInteger(gsm) && gsm > 0)) { m.problems.stop('items.paper', `${at}: a paper item needs its quality and a whole GSM`); continue; }
      const widthIn = optNum(p.sizeWidth); const lengthIn = optNum(p.sizeLength);
      const attributes: Record<string, unknown> = { quality: String(p.quality).trim(), gsm };
      for (const [k, v] of [['mill', p.mill], ['finish', p.finish], ['caliper', p.caliper], ['packing', p.packing], ['unitPerPacking', p.unitPerPacking]] as const) if (text(v)) attributes[k] = text(v);
      if (widthIn && widthIn > 0) attributes.widthIn = widthIn;
      if (lengthIn && lengthIn > 0) attributes.lengthIn = lengthIn;
      if (text(p.isStandardPaper)) attributes.isStandardPaper = ['true', 'yes', '1'].includes(String(p.isStandardPaper).toLowerCase());
      const row = {
        id: it.id, tenantId: m.tenantId, code: codeOf('paper', p.otherStockCode, at), itemType: 'paper', name: it.name, stockUom: it.stockUom, hsnCode: hsnOf(p.hsnCode, at),
        rate: optNum(p.purchaseRate), rateUom: optNum(p.purchaseRate) !== null ? unitName(p.purchaseRateUom) ?? it.stockUom : null,
        attributes, status: statusOf(p.status),
        createdBy: m.user(p.createdBy, at), createdAt: p.createdAt ?? m.cfg.goLive, updatedAt: p.updatedAt ?? p.createdAt ?? m.cfg.goLive,
      };
      pending.push({ row, type: 'paper', at: p.createdAt ?? m.cfg.goLive, source: { collection: 'paper', id: String(p._id) } });
      (p.purchaseUoms ?? []).forEach((u: Doc) => addUom(it.id, it.stockUom, u.uom, u.conversionFactor, at));
      b.map('paper', p._id, 'items', it.id);
    }
    for (const i of m.src.all('inkandchemicals')) {
      b.read += 1;
      const it = idx.byMaster.get(`inkandchemicals:${i._id}`)!;
      const at = `Ink & chemical ${it.name} (${i._id})`;
      if (!it.name) { m.problems.stop('items.ink', `${at}: no material name`); continue; }
      const attributes: Record<string, unknown> = {};
      for (const [k, v] of [['materialQuality', i.materialQuality], ['density', i.density], ['packing', i.packing]] as const) if (text(v)) attributes[k] = text(v);
      const row = {
        id: it.id, tenantId: m.tenantId, code: codeOf('ink', i.itemCode, at), itemType: 'ink', stockSection: 'floor', name: it.name, stockUom: it.stockUom, hsnCode: hsnOf(i.hsnCode, at),
        rate: optNum(i.purchaseRate), rateUom: optNum(i.purchaseRate) !== null ? unitName(i.purchaseRateUom) ?? it.stockUom : null,
        attributes, status: statusOf(i.status),
        createdBy: m.user(i.createdBy, at), createdAt: i.createdAt ?? m.cfg.goLive, updatedAt: i.updatedAt ?? i.createdAt ?? m.cfg.goLive,
      };
      pending.push({ row, type: 'ink', at: i.createdAt ?? m.cfg.goLive, source: { collection: 'inkandchemicals', id: String(i._id) } });
      (i.purchaseUoms ?? []).forEach((u: Doc) => addUom(it.id, it.stockUom, u.uom, u.conversionFactor, at));
      b.map('inkandchemicals', i._id, 'items', it.id);
    }
    for (const [k, it] of idx.byFreeText) {
      b.read += 1;
      pending.push({ row: { id: it.id, tenantId: m.tenantId, code: null, itemType: it.type, stockSection: defaultStockSection(it.type), name: it.name, stockUom: it.stockUom, attributes: it.attributes ?? {}, status: 1, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive }, type: it.type, at: m.cfg.goLive, source: { collection: 'document lines', id: k } });
      b.map('freeitem', k, 'items', it.id);
      b.note(`Item made for the ${it.type} "${it.name}" the current app keeps without a master (${it.stockUom})`);
    }
    // Units the documents used (every unit with its factor, rule items.units)
    for (const [coll, path] of ITEM_LINE_SOURCES) {
      for (const d of m.src.all(coll)) {
        for (const line of path ? d[path] ?? [] : [d]) {
          if (!line.itemName && !line.item) continue;
          const it = line.item ? (idx.byMaster.get(masterKey(line.itemModel, String(line.item))) ?? idx.byMaster.get(`paper:${line.item}`) ?? idx.byMaster.get(`inkandchemicals:${line.item}`)) : (idx.byFreeText.get(`${line.itemType}|${key(line.itemName)}`) ?? [...idx.byMaster.values()].find((x) => `${x.type}|${key(x.name)}` === `${line.itemType}|${key(line.itemName)}`));
          if (!it) continue;
          addUom(it.id, it.stockUom, line.unit, line.conversionFactor, `${coll} ${d._id}`);
        }
      }
    }
    // Codes: kept where valid and unique, else the type's pattern in the order the items were made (rule items.codes)
    for (const p of pending.sort((a, x) => a.at.getTime() - x.at.getTime())) {
      if (!p.row.code) {
        const pat = PATTERN[p.type];
        let n = counters[p.type] ?? 1;
        let code = `${pat.prefix}${String(n).padStart(pat.digits, '0')}`;
        while (usedCodes.has(code)) { n += 1; code = `${pat.prefix}${String(n).padStart(pat.digits, '0')}`; }
        counters[p.type] = n + 1;
        usedCodes.add(code);
        p.row.code = code;
      }
      rows.push(p.row);
      b.movedRecord('ITEM', String(p.row.id), p.source, (p.row.createdBy as string | null) ?? null, (p.row.createdAt as Date) ?? null);
    }
    // Paper templates and variants (rule items.variants; ERPNext has_variants / variant_of, migration 0208): every paper's
    // quality and mill in the spelling most papers use, one template per family (quality × GSM × mill) written before
    // its papers, each paper its variant. The attribute values and rows follow by the database (0207, 0208)
    const templates = paperTemplates(m, rows.filter((r) => r.itemType === 'paper'));
    for (const t of templates) b.movedRecord('ITEM', String(t.id), { collection: 'paper families', id: String(t.name) }, null, (t.createdAt as Date) ?? null);
    if (templates.length) b.note(`${templates.length} paper templates (quality × GSM × mill), each paper a variant of its family's`);
    b.rows(items, [...templates, ...rows]);
    // A paper's purchase units as the platform's paper master gives a new paper (the Ream; the Kg when its size is
    // known): a unit a document or the old master used keeps that factor (rule items.units)
    for (const r of rows) {
      if (r.itemType !== 'paper') continue;
      const list = uoms.get(String(r.id)) ?? new Map<string, number>();
      for (const u of defaultPurchaseUoms('paper', String(r.stockUom), r.attributes as Record<string, unknown>)) if (!list.has(u.uom)) list.set(u.uom, u.factor);
      if (list.size) uoms.set(String(r.id), list);
    }
    const uomRows: Record<string, unknown>[] = [];
    for (const [itemId, list] of uoms) for (const [uom, factor] of list) uomRows.push({ tenantId: m.tenantId, itemId, uom, factor: String(factor) });
    b.rows(itemUoms, uomRows, [itemUoms.itemId, itemUoms.uom]);
    // The code counters continue after the highest code of each type's pattern
    const counterRows = Object.entries(PATTERN).map(([type, pat]) => {
      const re = new RegExp(`^${pat.prefix}(\\d+)$`);
      const max = Math.max(0, ...[...usedCodes].map((c) => Number(c.match(re)?.[1] ?? 0)));
      return { tenantId: m.tenantId, kind: `item.${type}`, nextValue: max + 1 };
    }).filter((r) => r.nextValue > 1);
    if (templates.length) counterRows.push({ tenantId: m.tenantId, kind: 'item.template', nextValue: templates.length + 1 });
    b.rows(masterCodeCounters, counterRows, [masterCodeCounters.tenantId, masterCodeCounters.kind]);
    b.note(`${rows.length} items, ${uomRows.length} purchase / document units`);
    return b.build();
  },
};

/**
 * Reorder levels (rule items.reorder; owner 2026-11-02: the Reorder Levels page is the one place for an item's minimum):
 * every ItemReorderRule of the current app, active and removed, for the move's company, on its item (its master, else
 * the item made for its type and name); a level or reorder quantity not above 0, or a unit other than the item's stock
 * unit, is not moved and is listed. Then each Paper / InkAndChemical master's minimum stock level with no active level
 * moved for its item becomes one (its reorder quantity, else the minimum; 7 lead days), listed: the forms' minimum
 * shows that level.
 */
export const reorderLevelsStep: Step = {
  type: 'reorder',
  label: 'Reorder levels (the items\' minimum stock)',
  plan: (m: Move) => {
    const b = m.builder('reorder', 'Reorder levels (the items\' minimum stock)');
    const rows: Record<string, unknown>[] = [];
    const activeFor = new Set<string>();
    const leadDays = (v: unknown) => { const d = Math.round(num(v ?? 7)); return d >= 0 && d <= 365 ? d : 7; };
    for (const r of m.src.all('itemreorderrules')) {
      b.read += 1;
      const at = `Reorder level of ${r.itemName ?? r.item} (${r._id})`;
      const it = itemOf(m, { item: r.item, itemModel: r.itemModel, itemType: r.itemType, itemName: r.itemName }, at);
      if (!it) continue;
      const level = num(r.reorderLevel);
      const qty = num(r.reorderQty);
      const active = (r.status ?? 'active') === 'active';
      if (!(level > 0) || !(qty > 0)) { b.note(`${at}: not moved, its level ${level} / reorder ${qty} (the platform keeps a level and a reorder quantity above 0)`); continue; }
      if (unitName(r.unit) && unitName(r.unit) !== it.stockUom) { b.note(`${at}: not moved, it is in ${r.unit} and the item is stocked in ${it.stockUom}`); continue; }
      if (active && activeFor.has(it.id)) { b.note(`${at}: not moved, ${it.name} already has an active level (one per item)`); continue; }
      if (active) activeFor.add(it.id);
      const id = m.id('itemreorderrules', r._id);
      const createdBy = m.user(r.createdBy, `${at} (created by)`);
      rows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, itemId: it.id, reorderPoint: String(level), reorderQty: String(qty), leadTimeDays: leadDays(r.leadTimeDays),
        status: active ? 'active' : 'deleted', createdBy, updatedBy: m.user(r.updatedBy, `${at} (updated by)`), createdAt: r.createdAt ?? m.cfg.goLive, updatedAt: r.updatedAt ?? r.createdAt ?? m.cfg.goLive,
      });
      b.map('itemreorderrules', r._id, 'material_planning_policies', id);
      b.movedRecord('ITEM_REORDER', id, { collection: 'itemreorderrules', id: String(r._id) }, createdBy, r.createdAt ?? null);
    }
    let fromMinimum = 0;
    for (const [collection, qtyField] of [['paper', 'reOrderQty'], ['inkandchemicals', 'reOrderQuantity']] as const) {
      for (const d of m.src.all(collection)) {
        const min = optNum(d.minimumStockLevel);
        if (!(min !== null && min > 0)) continue;
        const it = itemIndex(m).byMaster.get(`${collection}:${d._id}`);
        if (!it || activeFor.has(it.id) || d.status !== 1) continue;
        const qty = optNum(d[qtyField]);
        const id = m.id('itemminimum', d._id);
        rows.push({
          id, tenantId: m.tenantId, companyId: m.companyId, itemId: it.id, reorderPoint: String(min), reorderQty: String(qty !== null && qty > 0 ? qty : min), leadTimeDays: 7,
          status: 'active', createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive,
        });
        activeFor.add(it.id);
        fromMinimum += 1;
        b.movedRecord('ITEM_REORDER', id, { collection, id: String(d._id) }, null, null);
      }
    }
    b.rows(materialPlanningPolicies, rows);
    b.note(`${rows.length - fromMinimum} reorder levels moved; ${fromMinimum} made from an item's minimum stock level (no level set for it)`);
    return b.build();
  },
};

/**
 * The platform supplier of a current-app Vendor (rule suppliers.vendors): the supplier with the same GSTIN when there
 * is one (it has the tooling role too), else the vendor's own supplier row. Null (and a stop) for a vendor not there.
 */
export const supplierOfVendor = (m: Move, vendorId: unknown, what: string): string | null => {
  const v = m.src.byId('vendors', vendorId);
  // A vendor the current app no longer has (deleted): none, noted (lead decision 2026-11-03 on the UAT data)
  if (!v) { m.problems.note(`${what} names vendor ${String(vendorId)}, no longer in the current app: none`); return null; }
  // The supplier the suppliers step made of it (itself, or the supplier of its GSTIN it was merged into)
  const made = m.vendorSuppliers.get(String(v._id));
  if (made) return made;
  let gstin: string | null = null;
  try { gstin = text(v.gstNo) ? normaliseGstin(String(v.gstNo)) : null; } catch { gstin = null; }
  const same = gstin ? m.src.all('suppliers').find((s) => { try { return text(s.gstNo) && normaliseGstin(String(s.gstNo)) === gstin; } catch { return false; } }) : undefined;
  return same ? m.id('suppliers', same._id) : m.id('vendors', v._id);
};

const placeName = (v: unknown): string | null => (v && typeof v === 'object' ? text((v as Doc).name) : text(v));
const PHONE = /^\+?[0-9][0-9 -]{5,19}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The vendors who run a job's step at their works (rule suppliers.job_workers, owner 2026-11-05): the current app has no
 * such mark, so their names say it. Boxpool and Dhrashti: job workers by name and the box makers among them, so die
 * cutting, the owner's third outside process. Any other "(Jobwork)" vendor is a job worker with no process yet: the
 * Process Master gives it one
 */
const JOB_WORKER_STEPS: Record<string, OperationKind[]> = {
  'parth lamination works': ['lamination'],
  'nilkanth lamination & printing': ['lamination'],
  'u.p. lamination calender patti works': ['lamination'],
  'max foil print': ['foil'],
  'siddhivinayak foils': ['foil'],
  'bharat book binding works': ['binding'],
  'mahalaxmi printing & binding': ['binding'],
  'boxpool llp (jobwork)': ['die_cut', 'die_cut_emboss'],
  'dhrashti corporation (jobwork)': ['die_cut', 'die_cut_emboss'],
};

/** The steps a vendor of this name runs; a job worker with none named: []; no job worker: null */
export const jobWorkerStepsOf = (vendorName: unknown): OperationKind[] | null => {
  const name = String(vendorName ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return JOB_WORKER_STEPS[name] ?? (/\(\s*job\s*work\s*\)/.test(name) ? [] : null);
};

/** Its supplier gets the job work role (two vendors of one GSTIN are one supplier: their steps together) */
const markJobWorker = (m: Move, vendor: Doc, row: Record<string, unknown>) => {
  const steps = jobWorkerStepsOf(vendor.vendorName);
  if (!steps) return;
  const roles = row.roles as string[];
  if (!roles.includes('job_work')) roles.push('job_work');
  const had = m.jobWorkers.get(String(row.id))?.steps ?? [];
  m.jobWorkers.set(String(row.id), { code: String(row.code), name: String(row.name), steps: [...new Set([...had, ...steps])] });
};

export const suppliersStep: Step = {
  type: 'suppliers',
  label: 'Suppliers (and the Vendor master, as suppliers with the tooling role)',
  plan: (m: Move) => {
    const b = m.builder('suppliers', 'Suppliers (and the Vendor master, as suppliers with the tooling role)');
    const rows = new Map<string, Record<string, unknown>>();
    const byGstin = new Map<string, string>();
    const codes = new Map<string, string>();
    // What each one keeps as typed, to check (owner decision 2026-11-03): by its source id
    const toCheckOf = new Map<string, string[]>();
    // A supplier's Payment Terms Template (0216; it keeps the template's code): the typed terms read as a code of the
    // starting list ("Net 30", "30 days"), net_<n> for other days (a template added, active), else a code from the words
    // (a template added disabled, to check); the contact and address fields become Contact and Address rows by the
    // database (0217)
    const addedTerms = new Map<string, { code: string; name: string; creditDays: number; status: number; description: string }>();
    const termOf = (value: unknown, toCheck: string[]): string | null => {
      const typed = text(value);
      if (!typed) return null;
      const known = paymentTermsFromText(typed, STARTING_PAYMENT_TERMS.map((t) => ({ value: t.code, label: t.name })));
      if (known) return known;
      const days = /^(?:net[ _-]?)?(\d{1,3})(?: ?days?)?$/i.exec(typed.trim());
      const code = days ? `net_${Number(days[1])}` : paymentTermCodeOf(typed) || 'typed';
      if (!addedTerms.has(code)) {
        addedTerms.set(code, days
          ? { code, name: `Net ${Number(days[1])} days`, creditDays: Number(days[1]), status: 1, description: 'Made by the data move from a supplier\'s terms' }
          : { code, name: typed.slice(0, 100), creditDays: 0, status: 0, description: 'Made by the data move from a supplier\'s typed terms: set its schedule, or choose another template' });
      }
      if (!days) toCheck.push(`payment terms "${typed}" kept as the disabled Payment Terms Template ${code}`);
      return code;
    };
    const details = (d: Doc, at: string, kind: 'supplier' | 'vendor') => {
      const toCheck: string[] = [];
      toCheckOf.set(String(d._id), toCheck);
      const gstinText = text(d.gstNo);
      const registration = String(d.gstRegistrationType || (gstinText ? 'registered' : 'unregistered'));
      if (!['registered', 'composition', 'unregistered', 'sez', 'overseas'].includes(registration)) { m.problems.stop('suppliers.gst', `${at}: GST registration "${registration}"`); return null; }
      let gstin: string | null = null;
      try {
        if (['registered', 'composition', 'sez'].includes(registration)) {
          if (!gstinText) { m.problems.stop('suppliers.gst', `${at}: a ${registration} ${kind} needs its GSTIN`); return null; }
          gstin = normaliseGstin(gstinText);
        } else if (gstinText) {
          m.problems.stop('suppliers.gst', `${at}: an ${registration} ${kind} with GSTIN ${gstinText}: the platform keeps a GSTIN only for a registered one`);
          return null;
        }
      } catch (e) {
        // A GSTIN whose check fails: kept as typed, to check (owner decision 2026-11-03)
        if (!gstinText) { m.problems.stop('suppliers.gst', `${at}: ${(e as Error).message}`); return null; }
        gstin = gstinText.toUpperCase().replace(/\s+/g, '');
        toCheck.push(`GSTIN "${gstinText}" kept as typed (${(e as Error).message})`);
      }
      let pan = text(d.pan);
      try { pan = pan ? normalisePan(pan) : null; } catch { toCheck.push(`PAN "${pan}" kept as typed (not a PAN)`); }
      const typedGstinOk = (() => { try { return !!gstin && normaliseGstin(gstin) === gstin; } catch { return false; } })();
      if (gstin && typedGstinOk) {
        if (pan && pan !== panOf(gstin)) toCheck.push(`PAN "${pan}" is not the GSTIN's: the GSTIN's PAN taken`);
        pan = panOf(gstin);
      }
      const checks: [string, unknown, RegExp][] = [['email', d.email, EMAIL], ['contact email', d.concernPersonEmail, EMAIL], ['phone', d.phoneNo, PHONE], ['contact phone', d.concernPersonPhoneNo, PHONE], ['WhatsApp number', d.whatsappNumber, PHONE]];
      // Not a valid email, phone, WhatsApp number or PIN code: kept as typed, to check (owner decision 2026-11-03)
      for (const [field, v, re] of checks) if (text(v) && !re.test(String(v).trim())) toCheck.push(`${field} "${v}" kept as typed (not valid)`);
      const country = placeName(d.country) ?? 'India';
      const pincode = text(d.pincode);
      if (pincode && country === 'India' && !/^[1-9][0-9]{5}$/.test(pincode)) toCheck.push(`PIN code "${pincode}" kept as typed (not 6 digits)`);
      return {
        mailingName: text(d.mailingName), gstRegistrationType: registration, gstin, pan, stateCode: gstin ? (typedGstinOk ? stateCodeOf(gstin) : (/^\d{2}/.test(gstin) ? gstin.slice(0, 2) : null)) : null, country, state: placeName(d.state), city: placeName(d.city), pincode,
        address: text(d.address) ?? text(d.officeAddress), factoryAddress: text(d.factoryAddress), phone: text(d.phoneNo), email: text(d.email)?.toLowerCase() ?? null, website: text(d.website),
        contactName: text(d.concernPersonName), contactPhone: text(d.concernPersonPhoneNo), contactEmail: text(d.concernPersonEmail)?.toLowerCase() ?? null, paymentTerms: termOf(d.paymentTerms, toCheck),
        whatsappNumber: text(d.whatsappNumber),
      };
    };
    for (const s of m.src.all('suppliers')) {
      b.read += 1;
      const at = `Supplier ${s.supplierCode ?? ''} ${s.supplierName ?? ''} (${s._id})`;
      const name = text(s.supplierName);
      const code = text(s.supplierCode)?.toUpperCase();
      if (!name || !code) { m.problems.stop('suppliers.codes', `${at}: a supplier needs its name and its Supplier ID`); continue; }
      if (codes.has(code)) { m.problems.stop('suppliers.codes', `${at}: Supplier ID ${code} is also ${codes.get(code)}'s`); continue; }
      const det = details(s, at, 'supplier');
      if (!det) continue;
      // A second active supplier of one GSTIN (the same business entered twice): moved inactive, to check (merge them)
      let active = s.status === 1 ? 1 : 0;
      if (det.gstin && active) {
        if (byGstin.has(det.gstin)) { active = 0; toCheckOf.get(String(s._id))?.push(`the same GSTIN as active supplier ${byGstin.get(det.gstin)}: moved inactive`); }
        else byGstin.set(det.gstin, code);
      }
      codes.set(code, String(s._id));
      const id = m.id('suppliers', s._id);
      const consent = s.whatsappConsent && s.whatsappConsent.given !== undefined
        ? { given: !!s.whatsappConsent.given, at: s.whatsappConsent.at ?? null, by: s.whatsappConsent.by ? m.user(s.whatsappConsent.by, `${at}'s WhatsApp consent`) : null } : null;
      const itemTypes = [...new Set((s.itemTypes ?? []).filter((t: string) => ITEM_TYPES.includes(t as (typeof ITEM_TYPES)[number])))];
      rows.set(id, {
        id, tenantId: m.tenantId, code, name, ...det, whatsappConsent: consent, itemTypes, roles: ['material'], status: active,
        createdBy: m.user(s.createdBy, at), createdAt: s.createdAt ?? m.cfg.goLive, updatedAt: s.updatedAt ?? s.createdAt ?? m.cfg.goLive, sourceCollection: 'suppliers', sourceId: String(s._id),
      });
      b.map('suppliers', s._id, 'suppliers', id);
    }
    for (const v of m.src.all('vendors')) {
      b.read += 1;
      const at = `Vendor ${v.vendorCode ?? ''} ${v.vendorName ?? ''} (${v._id})`;
      const det = details(v, at, 'vendor');
      if (!det) continue;
      const same = det.gstin ? [...rows.values()].find((r) => r.gstin === det.gstin) : undefined;
      if (same) {
        // The same business: one supplier with both roles (rule suppliers.vendors)
        // (a second vendor with that GSTIN finds the first vendor's row: the role once)
        if (!(same.roles as string[]).includes('tooling')) (same.roles as string[]).push('tooling');
        markJobWorker(m, v, same);
        m.src.byId('vendors', v._id);
        b.map('vendors', v._id, 'suppliers', String(same.id));
        m.vendorSuppliers.set(String(v._id), String(same.id));
        b.note(`${at}: the same GSTIN as supplier ${same.code}: that supplier has the tooling role too`);
        continue;
      }
      const name = text(v.vendorName);
      const code = text(v.vendorCode)?.toUpperCase();
      if (!name || !code) { m.problems.stop('suppliers.codes', `${at}: a vendor needs its name and its Vendor ID`); continue; }
      if (codes.has(code)) { m.problems.stop('suppliers.codes', `${at}: Vendor ID ${code} is also supplier ${codes.get(code)}'s`); continue; }
      codes.set(code, String(v._id));
      const id = m.id('vendors', v._id);
      rows.set(id, {
        id, tenantId: m.tenantId, code, name, ...det, itemTypes: [], roles: ['tooling'], status: v.status === 1 ? 1 : 0,
        createdBy: m.user(v.createdBy, at), createdAt: v.createdAt ?? m.cfg.goLive, updatedAt: v.updatedAt ?? v.createdAt ?? m.cfg.goLive, sourceCollection: 'vendors', sourceId: String(v._id),
      });
      markJobWorker(m, v, rows.get(id) as Record<string, unknown>);
      b.map('vendors', v._id, 'suppliers', id);
      m.vendorSuppliers.set(String(v._id), id);
    }
    const list = [...rows.values()];
    for (const r of list) {
      const toCheck = toCheckOf.get(String(r.sourceId)) ?? [];
      b.movedRecord('SUPPLIER', String(r.id), { collection: String(r.sourceCollection), id: String(r.sourceId) }, (r.createdBy as string | null) ?? null, (r.createdAt as Date) ?? null, toCheck.length ? `to check: ${toCheck.join('; ')}` : undefined);
      if (toCheck.length) b.note(`Supplier ${r.code} ${r.name}: to check: ${toCheck.join('; ')}`);
    }
    for (const r of list) { delete r.sourceCollection; delete r.sourceId; }
    // The templates the starting list lacks first (a supplier links them): each a Payment Term and a template of one 100%
    // row, by the database's own function (0216 payment_terms_template_add; one already there is kept)
    const terms = [...addedTerms.values()];
    if (terms.length) {
      b.run('Payment Terms Templates the suppliers name', async (tx, tenantId) => {
        for (const t of terms) await tx.execute(sql`select payment_terms_template_add(${tenantId}::uuid, ${t.code}, ${t.name}, ${t.creditDays}, ${t.status}, ${t.description})`);
      });
      b.note(`Payment Terms Templates added: ${terms.map((t) => `${t.code} "${t.name}"${t.status ? '' : ' (disabled, to check)'}`).join(', ')}`);
    }
    b.rows(suppliers, list);
    // The current app's Supplier ID pattern (PARS0001) and its counter after the highest one (rule suppliers.codes)
    const max = Math.max(0, ...list.map((r) => Number(String(r.code).match(/^PARS(\d+)$/)?.[1] ?? 0)));
    b.row(settings, { id: m.id('setting', 'code_pattern.supplier'), tenantId: m.tenantId, key: 'code_pattern.supplier', value: 'PARS{####}' });
    if (max) b.row(masterCodeCounters, { tenantId: m.tenantId, kind: 'supplier', nextValue: max + 1 }, [masterCodeCounters.tenantId, masterCodeCounters.kind]);
    b.note(`${list.length} suppliers (${list.filter((r) => (r.roles as string[]).includes('tooling')).length} with the tooling role)`);
    return b.build();
  },
};

export { num };

/**
 * The paper items the move made for papers no master holds (Move.madePapers, rule orderflow.paper): written after the
 * items (they are found while the Job Sheets and Job Cards are planned), coded PAPM00001… in the order they were met so
 * they never take a code the item master gives, stock unit Sheets, active
 */
export const madePapersPlan = (m: Move): Plan | null => {
  if (!m.madePapers.size) return null;
  const b = m.builder('made_papers', 'Paper items made for the papers Job Sheets and Job Cards name (no paper master held them)');
  let n = 0;
  const rows: Record<string, unknown>[] = [];
  for (const [key, p] of m.madePapers) {
    b.read += 1;
    n += 1;
    rows.push({
      id: p.id, tenantId: m.tenantId, code: `PAPM${String(n).padStart(5, '0')}`, itemType: 'paper', name: p.name, stockUom: 'Sheets', hsnCode: null, rate: null, rateUom: null,
      attributes: p.attributes, status: 1, createdBy: null, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive,
    });
    b.map('made_paper', key, 'items', p.id);
  }
  b.rows(items, rows);
  // Their purchase units as the platform's paper master gives a new paper (the Ream; the Kg when the size is known)
  b.rows(itemUoms, rows.flatMap((r) => defaultPurchaseUoms('paper', 'Sheets', r.attributes as Record<string, unknown>)
    .map((u) => ({ tenantId: m.tenantId, itemId: r.id, uom: u.uom, factor: String(u.factor) }))), [itemUoms.itemId, itemUoms.uom]);
  b.note(`${rows.length} paper item${rows.length === 1 ? '' : 's'} made from the Job Sheets' and Job Cards' own words (quality, GSM, size, mill): no paper master held them; codes PAPM00001–PAPM${String(n).padStart(5, '0')}`);
  return b.build();
};

