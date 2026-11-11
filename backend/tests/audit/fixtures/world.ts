/**
 * The audit's world: a fresh company per test, built only through the application's own services, the same way the
 * application's own tests build theirs (test/production.test.ts, test/fixtures/purchasing.ts). Nothing of the
 * application is changed by it.
 *
 * Ahmedabad (main plant): a store, a QC area (quarantine), the production floor, scrap. Vapi: a store.
 * Masters: two carton products, Art Card paper (Sheets, bought by the Ream), CMYK inks, a blank plate; two suppliers.
 * A routing at Ahmedabad: sheeting, printing (the Job Sheet's press), packing.
 * Users: admin ('*'), the buying and receiving people of test/fixtures/purchasing.ts, a user with no stock right, a reader of Vapi.
 *
 * The checks the audit trusts are its own, read with the database owner, never the application's:
 *   reconcile(): every stock balance against SUM(ledger), both ways (a balance with no ledger, a ledger with no balance)
 *   negatives(): every balance below zero
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { inject } from 'vitest';
import { AccessService } from '../../../src/core/authz/access.service';
import { DocumentService } from '../../../src/core/documents/documents.service';
import { DomainError } from '../../../src/core/domain-error';
import { OrgService } from '../../../src/core/org/org.service';
import { SettingsService } from '../../../src/core/settings/settings.service';
import { gstinCheckChar } from '../../../src/core/tax/gstin';
import { Ctx, DbService } from '../../../src/db/db.service';
import { AuthService } from '../../../src/modules/auth/auth.service';
import { CategoriesService } from '../../../src/modules/masters/categories.service';
import { ClientsService } from '../../../src/modules/masters/clients.service';
import { ItemsService } from '../../../src/modules/masters/items.service';
import { MachinesService } from '../../../src/modules/masters/machines.service';
import { OrderModesService } from '../../../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../../../src/modules/masters/paper-types.service';
import { ProductsService } from '../../../src/modules/masters/products.service';
import { RoutingsService } from '../../../src/modules/masters/routings.service';
import { SuppliersService } from '../../../src/modules/masters/suppliers.service';
import { RFQ_BY_ITEM_TYPE } from '../../../src/modules/purchasing/rfq.service';
import { StockLedgerService } from '../../../src/modules/stock/stock-ledger.service';
import { startApp } from '../../../test/helpers';

export const gstin = (first14: string) => first14 + gstinCheckChar(first14);
export const inDays = (d: number) => new Date(Date.now() + d * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
/** The refusal's words, or null when it went through */
export const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));

const ROLES: Record<string, { perms: string[]; plant: 'ahd' | 'vapi' | null }> = {
  admin: { perms: ['*'], plant: null },
  // From test/fixtures/purchasing.ts: the MR maker, the approver, the buyer, the quotation reviewer, receiving and QC
  ravi: { perms: ['materialRequisition_create', 'materialRequisition_update', 'materialRequisition_read', 'stock_post', 'stock_read'], plant: 'ahd' },
  meena: { perms: ['materialRequisition_approve', 'materialRequisition_read'], plant: 'ahd' },
  nita: { perms: ['rfq_create', 'rfq_send', 'rfq_quote', 'rfq_read', 'purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send', 'quotationReview_read'], plant: 'ahd' },
  kavya: { perms: ['quotationReview_approve', 'quotationReview_read', 'purchaseOrder_read'], plant: 'ahd' },
  sunil: { perms: ['grn_create', 'grn_read', 'grn_qc', 'grn_post', 'purchaseOrder_read', 'stock_read', 'purchaseReturn_read'], plant: 'ahd' },
  qadir: { perms: ['grn_qc', 'grn_post', 'grn_read', 'purchaseReturn_read', 'stock_read'], plant: 'ahd' },
  // A user with no stock right at all, and a stock reader of Vapi only
  nobody: { perms: ['orderReceived_read'], plant: 'ahd' },
  vapi: { perms: ['stock_read', 'materialRequisition_read', 'grn_read', 'purchaseOrder_read', 'jobcardgenerate_read', 'orderreceivedreport_read', 'dispatch_read'], plant: 'vapi' },
};

export interface World {
  tenantId: string; companyId: string; ahd: string; vapi: string;
  store: string; qcArea: string; floor: string; scrap: string; vapiStore: string;
  mode: string; client: string; category: string; paperType: string; product: string; product2: string;
  paper: string; inks: Record<'c' | 'm' | 'y' | 'k', string>; plate: string;
  local: string; mumbai: string; press: string;
  users: Record<string, { id: string; token: string }>;
}

export const setup = async () => {
  const { app, http } = await startApp({ DEFAULT_TENANT_CODE: 'audit' });
  const owner = new Pool({ connectionString: inject('ownerUrl') });
  return { app, http, owner };
};

export const makeWorld = async (app: INestApplication, owner: Pool, http: () => import('supertest').Agent): Promise<World> => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('audit', 'Audit Cartons') returning id`)).rows;
  const db = app.get(DbService);
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'AUD', name: 'Audit Cartons', legalName: 'Audit Cartons Pvt Ltd', gstin: gstin('24AAACA1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const store = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'STORE', name: 'Main store' });
    const qcArea = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'QC', name: 'QC area', kind: 'quarantine' });
    const floor = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'FLOOR', name: 'Production floor', kind: 'production' });
    const scrap = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'SCRAP', name: 'Scrap', kind: 'scrap' });
    const vapiStore = await org.createStorageLocation(ctx, { plantId: vapi.id, code: 'VSTORE', name: 'Vapi store' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    const items = app.get(ItemsService);
    const sup = app.get(SuppliersService);
    const ink = async (name: string) => (await items.create(ctx, { itemType: 'ink', name, hsnCode: '3215', gstRate: 18, stockSection: 'store' })).id;
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, store: store.id, qcArea: qcArea.id, floor: floor.id, scrap: scrap.id, vapiStore: vapiStore.id,
      mode: mode.id, client: client.id, category: cat.id, paperType: pt.id,
      product: (await products.create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Pantop 20 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 9 })).id,
      paper: (await items.create(ctx, { itemType: 'paper', hsnCode: '4810', gstRate: 12, attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
      inks: { c: await ink('Process Cyan'), m: await ink('Process Magenta'), y: await ink('Process Yellow'), k: await ink('Process Black') },
      plate: (await items.create(ctx, { itemType: 'other', name: 'Blank CTP Plate' })).id,
      local: (await sup.create(ctx, { name: 'Gujarat Board House', gstin: gstin('24AABCG1234B1Z'), city: 'Ahmedabad', itemTypes: ['paper', 'ink'] })).id,
      mumbai: (await sup.create(ctx, { name: 'Shree Paper Mart', gstin: '27AAPFU0939F1ZV', city: 'Mumbai', itemTypes: ['paper'] })).id,
      press: (await app.get(MachinesService).create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing' })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, r] of Object.entries(ROLES)) {
    const [{ id: roleId }] = (await owner.query('insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id', [tenantId, `${name} role`, r.perms])).rows;
    const [{ id }] = (await owner.query('insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id', [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: r.plant ? made[r.plant] : null }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  // As test/production.test.ts routed(): the press prints, a cutter sheets, a bench packs; the routing names no press
  await owner.query(`update machines set operation_kinds = '{printing}', max_colours = 6, speed_per_hour = 8000, make_ready_minutes = 30, make_ready_waste_sheets = 20, running_waste_pct = 1 where id = $1`, [made.press]);
  await db.inContext({ tenantId, userId: users.admin.id }, async (ctx) => {
    await app.get(SettingsService).set(ctx, RFQ_BY_ITEM_TYPE, false);
    await app.get(SettingsService).set(ctx, 'production.process_inks', { c: made.inks.c, m: made.inks.m, y: made.inks.y, k: made.inks.k });
    const machines = app.get(MachinesService);
    const bench = await machines.create(ctx, { name: 'Packing bench', machineType: 'Packing', operationKinds: ['packing'] } as never);
    const cutter = await machines.create(ctx, { name: 'Cutter', machineType: 'Cutting', operationKinds: ['sheeting'] } as never);
    await app.get(RoutingsService).create(ctx, await app.get(AuthService).principal(users.admin.token), { categoryId: made.category, plantId: made.ahd, steps: [
      { operation: 'sheeting', workCentreId: cutter.id }, { operation: 'printing' }, { operation: 'packing', workCentreId: bench.id, required: true },
    ] } as never);
  });
  return { tenantId, ...made, users };
};

/** Run as a person, in the application's own transaction per call */
export const runner = (app: INestApplication, w: () => World) => {
  const db = app.get(DbService);
  const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: w().tenantId, userId: w().users[name].id }, work);
  const who = (name = 'admin') => app.get(AuthService).principal(w().users[name].token);
  /** Opening stock at a location (SAP 561), as the application's own tests put stock in */
  const opening = (itemId: string, quantity: number, storageLocationId = w().store, rate = 1, batch?: string) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
    { movementType: 'opening', itemId, storageLocationId, quantity, rate, ...(batch ? { batch } : {}) },
  ] }));
  /** A stand-in job document, as test/fixtures/purchasing.ts registerTestJob */
  const job = () => inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: w().companyId, plantId: w().ahd }); return id; });
  return { inT, who, opening, job };
};

/** The audit's own reconciliation, as the database owner: every balance against SUM(ledger), both ways */
export const reconcile = async (owner: Pool) => (await owner.query(`
  with l as (select tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref, sum(quantity) as q, sum(value) as v
             from stock_movements group by 1, 2, 3, 4, 5, 6, 7)
  select coalesce(l.item_id, b.item_id) as item_id, coalesce(l.storage_location_id, b.storage_location_id) as location, coalesce(l.batch, b.batch) as batch,
         coalesce(l.stock_type, b.stock_type) as stock_type, coalesce(l.q, 0)::float as ledger_qty, coalesce(b.quantity, 0)::float as balance_qty,
         coalesce(l.v, 0)::float as ledger_value, coalesce(b.value, 0)::float as balance_value
  from l full outer join stock_balances b on b.tenant_id = l.tenant_id and b.storage_location_id = l.storage_location_id and b.item_id = l.item_id
    and b.batch = l.batch and b.stock_type = l.stock_type and b.special_stock = l.special_stock and b.special_ref = l.special_ref
  where coalesce(l.q, 0) <> coalesce(b.quantity, 0) or abs(coalesce(l.v, 0) - coalesce(b.value, 0)) > 0.01`)).rows;

/** Every balance below zero */
export const negatives = async (owner: Pool) => (await owner.query('select item_id, storage_location_id, batch, stock_type, quantity::float as q from stock_balances where quantity < 0')).rows;

/** Stock of an item per location code, batch and stock type, as the balances hold it (non-zero only) */
export const stockOf = async (owner: Pool, itemId: string) => (await owner.query(`
  select sl.code as loc, b.batch, b.stock_type as st, b.special_stock as sp, b.quantity::float as q from stock_balances b join storage_locations sl on sl.id = b.storage_location_id
  where b.item_id = $1 and b.quantity <> 0 order by sl.code, b.batch, b.stock_type`, [itemId])).rows;

/** The total of an item's ledger rows, by movement type */
export const ledgerOf = async (owner: Pool, itemId: string) => (await owner.query(`
  select movement_type as type, sum(quantity)::float as q, count(*)::int as n from stock_movements where item_id = $1 group by 1 order by 1`, [itemId])).rows;
