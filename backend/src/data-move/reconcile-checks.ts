import { Doc } from './core';
import type { Check, CheckCtx } from './reconcile';
import { mapRights, PICK_RIGHTS } from './rights';
import { itemIndex } from './steps/items-suppliers';
import { LOCATION_KIND } from './steps/org-people';

/** Every source record is a row of `table` with its moved id, once; and the table holds no row more */
export const presence = async (c: CheckCtx, label: string, docs: Doc[], table: string, idOf: (d: Doc) => string, where = 'true'): Promise<Map<string, Record<string, any>>> => {
  const rows = await c.q(`select * from ${table} where ${where}`);
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const expected = new Set<string>();
  for (const d of docs) {
    c.compared();
    const id = idOf(d);
    expected.add(id);
    if (!byId.has(id)) c.diff(`${label} ${d._id}`, 'present', 'missing');
  }
  if (rows.length !== expected.size) c.diff(`${label}: count`, expected.size, rows.length);
  return byId;
};

const same = (c: CheckCtx, what: string, a: unknown, b: unknown) => {
  const norm = (v: unknown) => (v === undefined ? null : v instanceof Date ? v.toISOString() : v);
  if (JSON.stringify(norm(a)) !== JSON.stringify(norm(b))) c.diff(what, a, b);
};

export const MASTER_CHECKS: Check[] = [
  {
    name: 'storage locations',
    run: async (c) => {
      const docs = c.src.all('inventorylocations').filter((l) => LOCATION_KIND[String(l.locationType ?? 'warehouse')]);
      // A job worker's place is the move's own (rule suppliers.job_workers)
      const rows = await presence(c, 'Location', docs, 'storage_locations', (d) => c.id('inventorylocations', d._id), "kind <> 'vendor'");
      for (const d of docs) {
        const r = rows.get(c.id('inventorylocations', d._id));
        if (r) { same(c, `Location ${d.locationCode}: code`, String(d.locationCode).trim(), r.code); same(c, `Location ${d.locationCode}: kind`, LOCATION_KIND[String(d.locationType ?? 'warehouse')], r.kind); }
      }
    },
  },
  {
    name: 'departments and designations',
    run: async (c) => {
      for (const [coll, table] of [['departments', 'departments'], ['designations', 'designations']]) {
        const rows = await presence(c, coll, c.src.all(coll), table, (d) => c.id(coll, d._id));
        for (const d of c.src.all(coll)) { const r = rows.get(c.id(coll, d._id)); if (r) same(c, `${coll} ${d._id}: name`, String(d.name).trim(), r.name); }
      }
    },
  },
  {
    name: 'roles and rights',
    run: async (c) => {
      const rows = await presence(c, 'Role', c.src.all('roles'), 'roles', (d) => c.id('roles', d._id));
      for (const d of c.src.all('roles')) {
        const r = rows.get(c.id('roles', d._id));
        if (!r) continue;
        if (String(d.roleName).trim().toLowerCase() === 'super admin') {
          same(c, `Role ${d.roleName}: name`, 'Super Admin', r.name);
          same(c, `Role ${d.roleName}: every right`, true, r.all_rights);
          continue;
        }
        // Every right it had is there (kept or renamed), whatever was added
        const had = mapRights(d.permissions ?? []).rights;
        const missing = had.filter((x) => !(r.permissions as string[]).includes(x));
        if (missing.length) c.diff(`Role ${d.roleName}: rights`, had, r.permissions);
        for (const x of [...PICK_RIGHTS, 'dispatch_read', 'shippingLabel_read']) if (!(r.permissions as string[]).includes(x)) c.diff(`Role ${d.roleName}: ${x} (owner's rule)`, 'given', 'missing');
      }
    },
  },
  {
    name: 'users',
    run: async (c) => {
      const rows = await presence(c, 'User', c.src.all('users'), 'users', (d) => c.id('users', d._id));
      const roles = await c.q('select user_id, role_id from user_roles');
      for (const d of c.src.all('users')) {
        const r = rows.get(c.id('users', d._id));
        if (!r) continue;
        same(c, `User ${d.userName}: user name`, String(d.userName).trim(), r.user_name);
        same(c, `User ${d.userName}: status`, d.status === 1 ? 1 : 0, r.status);
        same(c, `User ${d.userName}: password`, d.password, r.password_hash);
        const want = (d.roles ?? []).map((x: string) => c.id('roles', x)).sort();
        const got = roles.filter((x) => x.user_id === r.id).map((x) => x.role_id).sort();
        same(c, `User ${d.userName}: roles`, want, got);
      }
    },
  },
  {
    name: 'items',
    run: async (c) => {
      const idx = itemIndex(c.move);
      const expected = [...idx.byMaster.values(), ...idx.byFreeText.values()];
      const rows = await c.q('select id, item_type, name, stock_uom from items');
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const it of expected) {
        c.compared();
        const r = byId.get(it.id);
        if (!r) { c.diff(`Item ${it.name}`, 'present', 'missing'); continue; }
        same(c, `Item ${it.name}: type`, it.type, r.item_type);
        same(c, `Item ${it.name}: stock unit`, it.stockUom, r.stock_uom);
        same(c, `Item ${it.name}: name`, it.name, r.name);
      }
      if (rows.length !== expected.length) c.diff('Items: count', expected.length, rows.length);
    },
  },
  {
    name: 'suppliers',
    run: async (c) => {
      const rows = await presence(c, 'Supplier', c.src.all('suppliers'), 'suppliers', (d) => c.id('suppliers', d._id), `'material' = any(roles)`);
      for (const d of c.src.all('suppliers')) {
        const r = rows.get(c.id('suppliers', d._id));
        if (r) { same(c, `Supplier ${d.supplierCode}: code`, String(d.supplierCode).toUpperCase(), r.code); same(c, `Supplier ${d.supplierCode}: name`, String(d.supplierName).trim(), r.name); }
      }
    },
  },
];

import { orderMastersChecks } from './reconcile-order-masters';
import { orderFlowChecks } from './reconcile-order-flow';
import { processStepsChecks } from './reconcile-process-steps';
import { dispatchChecks } from './reconcile-dispatch';
import { inventoryChecks } from './reconcile-inventory';
import { stockChecks } from './reconcile-stock';
import { round2Checks } from './reconcile-round2';

export const CHECKS: Check[] = [...MASTER_CHECKS, ...orderMastersChecks, ...orderFlowChecks, ...processStepsChecks, ...inventoryChecks, ...stockChecks, ...dispatchChecks, ...round2Checks];
