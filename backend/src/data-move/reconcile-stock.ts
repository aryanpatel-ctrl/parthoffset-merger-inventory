import { num, round } from './core';
import type { Check } from './reconcile';
import { openingLots, waitingQc } from './steps/stock';

const close = (a: number, b: number, d: number) => Math.abs(round(a, d) - round(b, d)) < 10 ** -d / 2 + 1e-9;

/**
 * The stock, read from both sides: the current app's stock rows per item and storage location (quantity and value)
 * against the platform's balances; the opening material document holds them all and nothing else; every line aged
 * from its receipt; a GRN waiting for QC has its goods in quality stock.
 */
export const stockChecks: Check[] = [
  {
    name: 'stock: quantity and value per item and location',
    run: async (c) => {
      // The current app's own rows, added per item and location (its stock unit), its value as it shows it
      const want = new Map<string, { qty: number; value: number; name: string }>();
      for (const lot of openingLots(c.move)) {
        const k = `${lot.itemId}|${lot.locationId}|${lot.stockType}`;
        const w = want.get(k) ?? { qty: 0, value: 0, name: lot.itemName };
        w.qty += lot.quantity; w.value += lot.value;
        want.set(k, w);
      }
      for (const { lots } of waitingQc(c.move)) for (const lot of lots) {
        const k = `${lot.itemId}|${lot.locationId}|${lot.stockType}`;
        const w = want.get(k) ?? { qty: 0, value: 0, name: lot.itemName };
        w.qty += lot.quantity; w.value += lot.value;
        want.set(k, w);
      }
      // And from the source directly (not through the move's lots): the rows not deleted, every one
      const srcQty = c.src.all('inventorystocks').filter((s) => s.status === 1).reduce((t, s) => t + num(s.quantity), 0);
      const lotQty = openingLots(c.move).reduce((t, l) => t + l.quantity, 0);
      c.compared();
      if (!close(srcQty, lotQty, 3)) c.diff('the opening stock\'s lots: quantity of every stock row', srcQty, lotQty);
      const got = new Map((await c.q(`select item_id, storage_location_id, stock_type, sum(quantity) as qty, sum(value) as value from stock_balances group by 1, 2, 3`))
        .map((r) => [`${r.item_id}|${r.storage_location_id}|${r.stock_type}`, r]));
      for (const [k, w] of want) {
        c.compared();
        const r = got.get(k);
        if (!r) { c.diff(`Stock of ${w.name} (${k})`, w.qty, 'none'); continue; }
        if (!close(w.qty, num(r.qty), 3)) c.diff(`Stock of ${w.name} (${k}): quantity`, round(w.qty, 3), num(r.qty));
        if (!close(w.value, num(r.value), 2)) c.diff(`Stock of ${w.name} (${k}): value`, round(w.value, 2), num(r.value));
      }
      for (const [k, r] of got) if (!want.has(k) && num(r.qty) !== 0) c.diff(`Stock on the platform only (${k})`, 0, num(r.qty));
      const totals = (await c.q(`select coalesce(sum(value), 0) as value from stock_balances`))[0];
      c.compared();
      const total = [...want.values()].reduce((t, w) => t + w.value, 0);
      if (!close(total, num(totals.value), 2)) c.diff('stock value, every lot', round(total, 2), num(totals.value));
    },
  },
  {
    name: 'stock: the ledger gives the balances, every line aged from its receipt',
    run: async (c) => {
      const rows = await c.q(`select b.item_id, b.storage_location_id, b.batch, b.stock_type, b.special_stock, b.special_ref, b.quantity, coalesce(sum(m.quantity), 0) as moved
        from stock_balances b left join stock_movements m on m.item_id = b.item_id and m.storage_location_id = b.storage_location_id and m.batch = b.batch and m.stock_type = b.stock_type
          and m.special_stock = b.special_stock and m.special_ref = b.special_ref
        group by 1, 2, 3, 4, 5, 6, 7`);
      for (const r of rows) { c.compared(); if (!close(num(r.quantity), num(r.moved), 3)) c.diff(`Lot ${r.item_id} ${r.batch}: balance against its movements`, num(r.moved), num(r.quantity)); }
      const lots = openingLots(c.move);
      const aged = new Map((await c.q(`select item_id, storage_location_id, batch, stock_type, coalesce(aged_from, moment) as since from stock_movements where movement_type = 'opening'`))
        .map((r) => [`${r.storage_location_id}|${r.item_id}|${r.batch}|${r.stock_type}`, new Date(r.since)]));
      for (const lot of lots) {
        c.compared();
        const since = aged.get(lot.key);
        if (!since) { c.diff(`Opening line of ${lot.itemName} batch ${lot.batch || '(none)'}`, 'present', 'missing'); continue; }
        if (Math.abs(since.getTime() - lot.agedFrom.getTime()) > 1000) c.diff(`Opening line of ${lot.itemName} batch ${lot.batch || '(none)'}: aged from (its receipt)`, lot.agedFrom.toISOString(), since.toISOString());
      }
    },
  },
];
