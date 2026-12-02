import { normaliseGstin } from '../core/tax/gstin';
import { Doc, refId, text } from './core';
import type { Check, CheckCtx } from './reconcile';
import { presence } from './reconcile-checks';
import { jobWorkerStepsOf } from './steps/items-suppliers';
import {
  categoryCodeOf, clientAddressInputs, CLIENT_CODE_PATTERN, masterStatus, PROCESS_OPTION_SOURCES, PRODUCT_CODE_PATTERN, TOOL_SOURCES,
} from './steps/order-masters';

/**
 * The order masters, the current app against the platform: every record there once with its moved id (and no row
 * more), its code, name and status (2, deleted, as 0), and the figures that matter (a category's paper types, a
 * client's GSTIN and addresses, a product's category, client, GSM and rate), the code patterns and their counters.
 */

const same = (c: CheckCtx, what: string, a: unknown, b: unknown) => {
  const norm = (v: unknown) => (v === undefined ? null : v instanceof Date ? v.toISOString() : v);
  if (JSON.stringify(norm(a)) !== JSON.stringify(norm(b))) c.diff(what, a, b);
};
const trimmed = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ');
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export const orderMastersChecks: Check[] = [
  {
    name: 'order masters: paper types',
    run: async (c) => {
      const docs = c.src.all('papertypes');
      const rows = await presence(c, 'Paper type', docs, 'paper_types', (d) => c.id('papertypes', d._id));
      for (const d of docs) {
        const r = rows.get(c.id('papertypes', d._id));
        if (!r) continue;
        same(c, `Paper type ${d.name}: name`, trimmed(d.name), r.name);
        same(c, `Paper type ${d.name}: status`, masterStatus(d), r.status);
      }
    },
  },
  {
    name: 'order masters: categories',
    run: async (c) => {
      const docs = c.src.all('categories');
      const rows = await presence(c, 'Category', docs, 'categories', (d) => c.id('categories', d._id));
      const links = await c.q<{ category_id: string; paper_type_id: string }>('select category_id, paper_type_id from category_paper_types');
      for (const d of docs) {
        const id = c.id('categories', d._id);
        const r = rows.get(id);
        if (!r) continue;
        same(c, `Category ${d.name}: name`, trimmed(d.name), r.name);
        same(c, `Category ${d.name}: code`, categoryCodeOf(d), r.code);
        same(c, `Category ${d.name}: status`, masterStatus(d), r.status);
        const want = [...new Set((d.allowedPaperTypes ?? []).map((x: unknown) => c.id('papertypes', refId(x))))].sort();
        same(c, `Category ${d.name}: paper types`, want, links.filter((l) => l.category_id === id).map((l) => l.paper_type_id).sort());
      }
    },
  },
  {
    name: 'order masters: order modes',
    run: async (c) => {
      const docs = c.src.all('ordermodes');
      const rows = await presence(c, 'Order mode', docs, 'order_modes', (d) => c.id('ordermodes', d._id));
      for (const d of docs) {
        const r = rows.get(c.id('ordermodes', d._id));
        if (r) { same(c, `Order mode ${d.name}: name`, trimmed(d.name), r.name); same(c, `Order mode ${d.name}: status`, masterStatus(d), r.status); }
      }
    },
  },
  {
    name: 'order masters: process options',
    run: async (c) => {
      const all: [string, string, Doc][] = PROCESS_OPTION_SOURCES.flatMap(([coll, kind]) => c.src.all(coll).map((d) => [coll, kind, d] as [string, string, Doc]));
      const rows = await presence(c, 'Process option', all.map(([coll, , d]) => ({ ...d, _id: `${coll}:${d._id}` })), 'process_options', (d) => {
        const [coll, id] = String(d._id).split(':');
        return c.id(coll, id);
      });
      for (const [coll, kind, d] of all) {
        const r = rows.get(c.id(coll, d._id));
        if (!r) continue;
        same(c, `${kind} ${d.name}: kind`, kind, r.kind);
        same(c, `${kind} ${d.name}: name`, trimmed(d.name), r.name);
        same(c, `${kind} ${d.name}: status`, masterStatus(d), r.status);
      }
    },
  },
  {
    name: 'order masters: clients',
    run: async (c) => {
      const docs = c.src.all('clients');
      const rows = await presence(c, 'Client', docs, 'clients', (d) => c.id('clients', d._id));
      const addresses = await c.q<{ id: string; client_id: string; kind: string; address: string; state: string | null }>(`select a.id, l.client_id, case when a.address_type in ('Office', 'Billing') then 'office' else 'factory' end as kind, concat_ws(', ', a.address_line1, a.address_line2) as address, a.state
        from addresses a join dynamic_links l on l.address_id = a.id where l.client_id is not null`);
      const expectedAddresses = new Set<string>();
      for (const d of docs) {
        const id = c.id('clients', d._id);
        const r = rows.get(id);
        const want = clientAddressInputs(c.move, d);
        want.forEach((a) => expectedAddresses.add(a.id));
        if (!r) continue;
        const at = `Client ${d.clientCode}`;
        same(c, `${at}: code`, String(d.clientCode).trim().toUpperCase(), r.code);
        same(c, `${at}: name`, trimmed(d.clientName), r.name);
        same(c, `${at}: status`, masterStatus(d), r.status);
        let gstin: string | null = null;
        try { gstin = text(d.gstNo) ? normaliseGstin(String(d.gstNo)) : null; } catch { gstin = null; }
        same(c, `${at}: GSTIN`, gstin, r.gstin);
        if (r.gst_registration_type !== 'overseas' && !r.state_code) c.diff(`${at}: GST state`, 'known (GSTIN or address)', null);
        if (gstin) same(c, `${at}: GST state`, gstin.slice(0, 2), r.state_code);
        const got = addresses.filter((a) => a.client_id === id);
        same(c, `${at}: addresses`, want.map((a) => a.id).sort(), got.map((a) => a.id).sort());
        for (const a of want) {
          const g = got.find((x) => x.id === a.id);
          if (g) { same(c, `${at}: ${a.sourceKey} address`, text(a.address), g.address); same(c, `${at}: ${a.sourceKey} state`, text(a.state), g.state); }
        }
        c.compared(want.length);
      }
      if (addresses.length !== expectedAddresses.size) c.diff('Client addresses: count', expectedAddresses.size, addresses.length);
    },
  },
  {
    name: 'order masters: products',
    run: async (c) => {
      const docs = c.src.all('products');
      const rows = await presence(c, 'Product', docs, 'products', (d) => c.id('products', d._id));
      for (const d of docs) {
        const r = rows.get(c.id('products', d._id));
        if (!r) continue;
        const at = `Product ${d.productCode}`;
        same(c, `${at}: code`, String(d.productCode).trim().toUpperCase(), r.code);
        same(c, `${at}: name`, trimmed(d.productName), r.name);
        same(c, `${at}: category`, c.id('categories', refId(d.category)), r.category_id);
        same(c, `${at}: client`, c.id('clients', refId(d.client)), r.client_id);
        same(c, `${at}: GSM`, num(d.gsm), r.gsm);
        // An empty rate is none (not 0): the platform keeps no rate for it
        same(c, `${at}: rate`, text(d.rate) === null ? null : num(d.rate), r.rate === null ? null : num(r.rate));
        same(c, `${at}: status`, masterStatus(d), r.status);
      }
    },
  },
  {
    name: 'order masters: machines and tools',
    run: async (c) => {
      const docs = c.src.all('machines');
      // A job worker's line on the schedule is the move's own (rule suppliers.job_workers), compared by itself below
      const rows = await presence(c, 'Machine', docs, 'machines', (d) => c.id('machines', d._id), 'not outside');
      const workers = await c.q('select id from machines where outside');
      c.compared();
      // Vendors of one GSTIN are one supplier
      same(c, 'Job workers on the schedule', new Set(c.src.all('vendors').filter((v) => jobWorkerStepsOf(v.vendorName)?.length).map((v) => text(v.gstNo) ?? String(v._id))).size, workers.length);
      for (const d of docs) {
        const r = rows.get(c.id('machines', d._id));
        if (!r) continue;
        same(c, `Machine ${d.machineIdentifier}: code`, String(d.machineIdentifier).trim().toUpperCase(), r.code);
        same(c, `Machine ${d.machineIdentifier}: name`, trimmed(d.machineName), r.name);
        same(c, `Machine ${d.machineIdentifier}: plate size`, [num(text(d.plateSizeLength)), num(text(d.plateSizeWidth))], [num(r.plate_length_mm), num(r.plate_width_mm)]);
        same(c, `Machine ${d.machineIdentifier}: status`, masterStatus(d), r.status);
      }
      const all: [string, string, Doc][] = TOOL_SOURCES.flatMap(([coll, kind]) => c.src.all(coll).map((d) => [coll, kind, d] as [string, string, Doc]));
      const toolRows = await presence(c, 'Tool', all.map(([coll, , d]) => ({ ...d, _id: `${coll}:${d._id}` })), 'tools', (d) => {
        const [coll, id] = String(d._id).split(':');
        return c.id(coll, id);
      });
      for (const [coll, kind, d] of all) {
        const r = toolRows.get(c.id(coll, d._id));
        if (!r) continue;
        same(c, `${kind} ${d.toolCode}: kind`, kind, r.kind);
        same(c, `${kind} ${d.toolCode}: code`, String(d.toolCode).trim().toUpperCase(), r.code);
        same(c, `${kind} ${d.toolCode}: UPS`, num(text(d.totalUps)), r.ups);
        same(c, `${kind} ${d.toolCode}: status`, masterStatus(d), r.status);
        if (!r.product_id && !r.artwork_number) c.diff(`${kind} ${d.toolCode}: what it is for`, 'a product or design number', null);
      }
    },
  },
  {
    name: 'order masters: code patterns',
    run: async (c) => {
      const s = await c.q<{ key: string; value: unknown }>(`select key, value from settings where key in ('code_pattern.client', 'code_pattern.product') and company_id is null and plant_id is null`);
      c.compared(2);
      same(c, 'Setting code_pattern.client', CLIENT_CODE_PATTERN, s.find((x) => x.key === 'code_pattern.client')?.value ?? null);
      same(c, 'Setting code_pattern.product', PRODUCT_CODE_PATTERN, s.find((x) => x.key === 'code_pattern.product')?.value ?? null);
      const counters = await c.q<{ kind: string; next_value: string }>(`select kind, next_value from master_code_counters where kind in ('client', 'product')`);
      const maxOf = (codes: string[], re: RegExp) => Math.max(0, ...codes.map((x) => Number(String(x).toUpperCase().match(re)?.[1] ?? 0)));
      const clientMax = maxOf(c.src.all('clients').map((d) => d.clientCode), /^PARC(\d+)$/);
      const productMax = maxOf(c.src.all('products').map((d) => d.productCode), /^PO?(\d{5})/);
      for (const [kind, max] of [['client', clientMax], ['product', productMax]] as const) {
        if (!max) continue;
        c.compared();
        const next = Number(counters.find((x) => x.kind === kind)?.next_value ?? 0);
        if (next <= max) c.diff(`Code counter ${kind}`, `after ${max}`, next || 'none');
      }
    },
  },
];

// Review after the move (lead decision 2026-10-31): client addresses in India moved without their city, district or PIN
orderMastersChecks.push({
  name: 'order masters: client addresses to complete',
  run: async (c) => {
    const rows = await c.q(`select cl.code, cl.name, case when a.address_type in ('Office', 'Billing') then 'office' else 'factory' end as kind, a.city, a.district, a.pincode
      from addresses a join dynamic_links l on l.address_id = a.id join clients cl on cl.id = l.client_id
      where a.country = 'India' and (a.city is null or a.district is null or a.pincode is null) order by cl.code, l.position`);
    for (const r of rows) {
      c.compared();
      const gaps = [['city', r.city], ['district', r.district], ['PIN code', r.pincode]].filter(([, v]) => !v).map(([f]) => f);
      c.note?.(`Client ${r.code} ${r.name}: its ${r.kind} address has no ${gaps.join(', ')} (only the state was required to move it)`);
    }
  },
});
