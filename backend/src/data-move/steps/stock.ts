import { sql } from 'drizzle-orm';
import { materialDocuments, stockBalances, stockBatches, stockMovements } from '../../db/schema';
import { landedLines } from '../../modules/purchasing/domain/landed-cost';
import { OPENING_REASON } from '../../modules/stock/stock-ledger.service';
import { Doc, dateOf, dec, localDay, num, round, text } from '../core';
import { isDeleted, Move, Step } from '../context';
import { itemOf, stockQty } from './items-suppliers';
import { grnLineIndex, isQuarantine } from './inventory';

/**
 * The stock (rules stock.* in docs/data-move-rules.md): the current app's balances now, one lot per item × storage
 * location × batch × stock type, as ONE opening material document at go-live; each line aged from the date that stock
 * was received (its batch's or its lot's first receipt, owner decision 2026-10-31). A GRN waiting for QC in the current
 * app (its goods not in stock there yet) has its receipt into quality-inspection stock posted at the move, one material
 * document per GRN, so its QC (or its cancel) on the platform finds it.
 */
export interface OpeningLot { key: string; itemId: string; itemName: string; locationId: string; batch: string; stockType: string; quantity: number; value: number; agedFrom: Date; expiryDate: string | null; uom: string; sources: string[] }

const lotKey = (l: { locationId: string; itemId: string; batch: string; stockType: string }) => `${l.locationId}|${l.itemId}|${l.batch}|${l.stockType}`;

/** The lots of the opening stock, from the current app's stock rows (also used by the reconciliation) */
export const openingLots = (m: Move): OpeningLot[] => {
  const lots = new Map<string, OpeningLot>();
  const rows = m.src.all('inventorystocks').filter((s) => s.status === 1 && num(s.quantity) !== 0);
  // A batch's first receipt: the oldest first receipt of any of its rows (the same item and batch, any location)
  const batchSince = new Map<string, Date>();
  for (const s of m.src.all('inventorystocks')) {
    const b = text(s.batchNumber);
    const since = dateOf(s.firstInDate) ?? dateOf(s.createdAt);
    if (!b || !since) continue;
    const k = `${s.item ?? `${s.itemType}|${s.itemName}`}|${b}`;
    const before = batchSince.get(k);
    if (!before || since < before) batchSince.set(k, since);
  }
  for (const s of rows) {
    const at = `Stock of ${s.itemName} at ${s.locationName ?? s.location} batch ${s.batchNumber ?? '(none)'} (${s._id})`;
    const qty = num(s.quantity);
    if (qty < 0) { m.problems.stop('stock.negative', `${at}: ${qty} ${s.unit} (the platform never holds stock below zero): correct it in the current app first`); continue; }
    const item = itemOf(m, s, at);
    const locationId = m.ref('inventorylocations', s.location, `${at}'s location`);
    if (!item || !locationId) continue;
    const q = stockQty(m, { unit: s.stockUom ?? s.unit }, qty, at, item);
    if (!q) continue;
    const batch = text(s.batchNumber) ?? '';
    const stockType = isQuarantine(m, s.location) ? 'blocked' : 'unrestricted';
    const value = s.value !== null && s.value !== undefined && Number.isFinite(Number(s.value)) ? num(s.value) : qty * num(s.rate);
    const own = dateOf(s.firstInDate) ?? dateOf(s.createdAt) ?? m.cfg.goLive;
    const ofBatch = batch ? batchSince.get(`${s.item ?? `${s.itemType}|${s.itemName}`}|${batch}`) : undefined;
    let agedFrom = ofBatch && ofBatch < own ? ofBatch : own;
    if (agedFrom > m.cfg.goLive) agedFrom = m.cfg.goLive;
    const lot: OpeningLot = { key: '', itemId: item.id, itemName: item.name, locationId, batch, stockType, quantity: q.stock, value, agedFrom, expiryDate: localDay(dateOf(s.expiryDate)), uom: item.stockUom, sources: [String(s._id)] };
    lot.key = lotKey(lot);
    const same = lots.get(lot.key);
    if (same) {
      // Two stock rows of one lot (another name or specification of the same item): added together (rule stock.lots)
      if (same.expiryDate !== lot.expiryDate) { m.problems.stop('stock.expiry', `${at}: its batch has another expiry date (${lot.expiryDate}) than ${same.sources[0]} (${same.expiryDate})`); continue; }
      same.quantity += lot.quantity; same.value += lot.value; same.sources.push(String(s._id));
      if (lot.agedFrom < same.agedFrom) same.agedFrom = lot.agedFrom;
    } else lots.set(lot.key, lot);
  }
  return [...lots.values()].sort((a, x) => a.key.localeCompare(x.key));
};

/** A GRN waiting for QC: its received goods, into quality-inspection stock at its location (rule stock.waiting_qc) */
export const waitingQc = (m: Move): { grn: Doc; lots: OpeningLot[] }[] => {
  const info = grnLineIndex(m);
  const out: { grn: Doc; lots: OpeningLot[] }[] = [];
  for (const grn of m.src.all('grns').filter((g) => ['pending_qc', 'qc_passed', 'qc_failed'].includes(String(g.grnStatus)) && !isDeleted(g))) {
    const po = m.src.byId('purchaseorders', grn.purchaseOrder);
    if (!po) continue;
    const poLines: Doc[] = po.items ?? [];
    // Valued as the platform values a receipt: the PO line's taxable value + its share of the PO's charges, GST claimed back
    const landed = landedLines(poLines.map((l) => ({ quantity: num(l.quantity), taxable: num(l.taxableAmount), gst: num(l.cgstAmount) + num(l.sgstAmount) + num(l.igstAmount) })),
      { charges: num(po.freightCharges) + num(po.packingCharges) + num(po.otherCharges), includeCharges: true, gstCreditable: true });
    const lots: OpeningLot[] = [];
    (grn.items ?? []).forEach((line: Doc, i: number) => {
      const at = `GRN ${grn.grnNumber} line ${i + 1} (${line.itemName})`;
      const g = info.get(String(line._id ?? `${grn._id}:${i}`));
      const item = itemOf(m, line, at);
      if (!g || !item) return;
      const q = stockQty(m, line, num(line.receivedQty), at, item);
      if (!q || q.stock <= 0) return;
      const pi = poLines.findIndex((l) => String(l._id) === String(line.poItemId));
      const unitCost = pi >= 0 ? landed[pi].unitCost / (Number(poLines[pi].conversionFactor) > 0 ? Number(poLines[pi].conversionFactor) : 1) : num(line.rate) / q.factor;
      let agedFrom = dateOf(grn.receiptDate) ?? dateOf(grn.createdAt) ?? m.cfg.goLive;
      if (agedFrom > m.cfg.goLive) agedFrom = m.cfg.goLive;
      const lot: OpeningLot = { key: '', itemId: item.id, itemName: item.name, locationId: g.location, batch: g.batch, stockType: 'quality', quantity: q.stock, value: round(q.stock * unitCost, 4), agedFrom, expiryDate: localDay(dateOf(line.expiryDate)), uom: item.stockUom, sources: [String(grn._id)] };
      lot.key = lotKey(lot);
      lots.push(lot);
    });
    out.push({ grn, lots });
  }
  return out;
};

const stockStep: Step = {
  type: 'stock',
  label: 'Opening stock (the current balances, aged from their receipt) and GRNs waiting for QC',
  plan: (m) => {
    const b = m.builder('stock', 'Opening stock (the current balances, aged from their receipt) and GRNs waiting for QC');
    const year = localDay(m.cfg.goLive)!.slice(0, 4);
    const lots = openingLots(m);
    const waiting = waitingQc(m);
    b.read = m.src.all('inventorystocks').length;
    const moment = m.cfg.goLive;
    const postingDate = localDay(moment)!;
    const balances = new Map<string, { lot: OpeningLot; quantity: number; value: number }>();
    const movementRows: Record<string, unknown>[] = [];
    const docs: { id: string; number: string; lots: OpeningLot[]; movement: string; reason: string; key: string; from?: string }[] = [];
    if (lots.length) docs.push({ id: m.id('opening', 'stock'), number: `MD-${year}-000001`, lots, movement: 'opening', key: 'data-move:opening', reason: `${OPENING_REASON} (${m.src.dbName}), each line aged from its receipt` });
    for (const { grn, lots: l } of waiting) {
      if (l.length) docs.push({ id: m.id('grn_receipt', String(grn._id)), number: `MD-${year}-${String(docs.length + 1).padStart(6, '0')}`, lots: l, movement: 'receipt', key: `data-move:grn:${grn._id}`, from: m.id('grns', grn._id), reason: `${grn.grnNumber} waiting for its QC or its posting in the current app: its goods into quality inspection at the move` });
    }
    for (const d of docs) {
      b.doc({ id: d.id, docType: 'MATDOC', number: d.number, status: 'posted', createdBy: null, createdAt: moment, updatedAt: moment, source: { collection: d.movement === 'opening' ? 'inventorystocks' : 'grns', id: d.key, status: 'posted' }, from: d.from ? [{ id: d.from, relation: 'posted_as' }] : [] });
      b.row(materialDocuments, { id: d.id, tenantId: m.tenantId, companyId: m.companyId, postingDate, moment, referenceDocId: d.from ?? null, idempotencyKey: d.key, reason: d.reason, userId: null, createdAt: moment });
      d.lots.forEach((lot, i) => {
        movementRows.push({
          id: m.id('stock_movements', `${d.key}:${lot.key}`), tenantId: m.tenantId, materialDocId: d.id, lineNo: i + 1, movementType: d.movement, itemId: lot.itemId, storageLocationId: lot.locationId,
          plantId: m.plantId, companyId: m.companyId, batch: lot.batch, stockType: lot.stockType, quantity: dec(lot.quantity, 3), value: dec(lot.value, 4), entryQuantity: dec(lot.quantity, 3), entryUom: lot.uom,
          moment, reversalOf: null, expiryDate: lot.expiryDate, agedFrom: lot.agedFrom < moment ? lot.agedFrom : null, createdAt: moment,
        });
        const bal = balances.get(lot.key) ?? { lot, quantity: 0, value: 0 };
        bal.quantity += lot.quantity; bal.value += lot.value;
        balances.set(lot.key, bal);
      });
    }
    b.rows(stockMovements, movementRows);
    b.rows(stockBalances, [...balances.values()].map(({ lot, quantity, value }) => ({
      tenantId: m.tenantId, storageLocationId: lot.locationId, itemId: lot.itemId, batch: lot.batch, stockType: lot.stockType, plantId: m.plantId, companyId: m.companyId, quantity: dec(quantity, 3), value: dec(value, 4), updatedAt: moment,
    })), [stockBalances.tenantId, stockBalances.storageLocationId, stockBalances.itemId, stockBalances.batch, stockBalances.stockType, stockBalances.specialStock, stockBalances.specialRef]);
    // Batches with an expiry date: one per company, item and batch (rule stock.batches)
    const batches = new Map<string, { itemId: string; batch: string; expiryDate: string }>();
    for (const d of docs) for (const lot of d.lots) {
      if (!lot.batch || !lot.expiryDate) continue;
      const k = `${lot.itemId}|${lot.batch}`;
      const before = batches.get(k);
      if (before && before.expiryDate !== lot.expiryDate) { m.problems.stop('stock.expiry', `${lot.itemName} batch ${lot.batch}: two expiry dates (${before.expiryDate}, ${lot.expiryDate})`); continue; }
      batches.set(k, { itemId: lot.itemId, batch: lot.batch, expiryDate: lot.expiryDate });
    }
    b.rows(stockBatches, [...batches.values()].map((x) => ({ id: m.id('stock_batches', `${x.itemId}|${x.batch}`), tenantId: m.tenantId, companyId: m.companyId, itemId: x.itemId, batch: x.batch, parentId: null, expiryDate: x.expiryDate, status: 'usable', createdAt: moment, updatedAt: moment })));
    b.note(`${lots.length} lots in the opening stock (value ${round(lots.reduce((t, l) => t + l.value, 0), 2)}), ${waiting.length} GRNs waiting for QC, ${batches.size} batches with an expiry date`);
    return b.build();
  },
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A number pattern as a regular expression: its period and its running number */
export const patternRegex = (pattern: string): { re: RegExp; parts: string[] } => {
  const parts: string[] = [];
  let src = '';
  for (const piece of pattern.split(/(\{(?:YYYY|YY|FY|#+)\})/)) {
    if (piece === '{YYYY}') { parts.push('YYYY'); src += '(\\d{4})'; } else if (piece === '{YY}') { parts.push('YY'); src += '(\\d{2})'; } else if (piece === '{FY}') { parts.push('FY'); src += '(\\d{4})(?:-\\d{2})?'; } else if (/^\{#+\}$/.test(piece)) { parts.push('#'); src += '(\\d+)'; } else src += escape(piece);
  }
  return { re: new RegExp(`^${src}$`), parts };
};

/** The counter key and value a number gives under a pattern (null: it does not follow the pattern) */
export const counterOf = (pattern: string, number: string): { period: string; value: number } | null => {
  const { re, parts } = patternRegex(pattern);
  const hit = re.exec(number);
  if (!hit) return null;
  let period = ''; let value = 0;
  parts.forEach((p, i) => {
    const v = hit[i + 1];
    if (p === 'YYYY') period = `Y${v}`; else if (p === 'YY') period = `Y20${v}`; else if (p === 'FY') period = `FY${v}`; else value = Number(v);
  });
  return { period, value };
};

/** The number ranges continue after the last moved number of each document type and period (rule numbering.continue) */
const numberingStep: Step = {
  type: 'numbering',
  label: 'Number ranges: each document type continues after its last moved number',
  plan: (m) => {
    const b = m.builder('numbering', 'Number ranges: each document type continues after its last moved number');
    b.run('number range counters from the moved numbers', async (tx, tenantId) => {
      const res = await tx.execute(sql`select doc_type, number from documents where number is not null`);
      const max = new Map<string, number>();
      for (const r of res.rows as { doc_type: string; number: string }[]) {
        const pattern = m.platform().numberPattern(r.doc_type);
        const c = pattern ? counterOf(pattern, r.number) : null;
        if (!c) continue;
        const k = `${r.doc_type}|${c.period}`;
        max.set(k, Math.max(max.get(k) ?? 0, c.value));
      }
      for (const [k, value] of max) {
        const [docType, period] = k.split('|');
        await tx.execute(sql`insert into number_range_counters (tenant_id, doc_type, company_id, period_key, next_value) values (${tenantId}, ${docType}, ${m.companyId}, ${period}, ${value + 1})
          on conflict (tenant_id, doc_type, company_id, period_key) do update set next_value = greatest(number_range_counters.next_value, excluded.next_value)`);
      }
    });
    b.note('Each document type\'s counter is set after its highest moved number of each period (a number that does not follow its pattern is left alone: it never clashes)');
    return b.build();
  },
};

export const stockSteps: Step[] = [stockStep];
export const numberingSteps: Step[] = [numberingStep];
