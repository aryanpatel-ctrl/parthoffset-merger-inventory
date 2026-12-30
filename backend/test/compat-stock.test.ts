/**
 * The compatibility layer's stock area (src/compat/inventory/stock), over HTTP under /compat/admin: the current
 * screens' stock rows, Stock Balance, item page, quarantine and ledger check from the platform's lots; storage
 * locations; reorder levels, low stock, projected stock and the MR made from it; stock adjustments through the
 * workflow and the ledger, with their activity; the inventory settings the forms read; the stock reports; and stock
 * transfers / material issues answering that they are not on the platform. Ids in the current app's 24-hex form.
 */
import { materialPlanningPolicies } from '../src/db/schema';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import ExcelJS from 'exceljs';
import type { INestApplication } from '@nestjs/common';
import { eq, or } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DbService } from '../src/db/db.service';
import { users } from '../src/db/schema';
import { legacyId } from '../src/compat/compat-ids';
import { lotIdOf } from '../src/compat/inventory/stock/lot-id';
import { AuthService } from '../src/modules/auth/auth.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { BatchQualityService } from '../src/modules/stock/batch-quality.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import * as schema from '../src/db/schema';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { GST_RATES } from '../src/core/tax/gst-rates';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import * as shared from '../src/compat/inventory/shared';
import * as lotId from '../src/compat/inventory/stock/lot-id';
import * as oldStock from '../src/compat/inventory/stock/old-stock';
import { platformId } from '../src/compat/compat-ids';
// @ts-expect-error: plain ESM JavaScript, run from dist by scripts/e2e-platform-server.mjs
import { handlers as stockHandlers } from '../scripts/e2e-s2/stock.mjs';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
type Session = { token: string; user: { id: string; name: string }; approver: { id: string; name: string; token: string }; org: { companyId: string; plantId: string; storeId: string } };
let s: Session;
let tenantId: string;
const L = (uuid: string) => legacyId(uuid) as string;
const HEX = /^[0-9a-f]{24}$/;

const as = (token: string) => ({
  get: (path: string, query: Record<string, unknown> = {}) => http().get(`/compat/admin${path}`).query(query).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  delete: (path: string, query: Record<string, unknown> = {}) => http().delete(`/compat/admin${path}`).query(query).set('Authorization', `Bearer ${token}`),
});
const admin = () => as(s.token);
const asAdmin = async <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0], who: Awaited<ReturnType<AuthService['principal']>>) => Promise<T>) => {
  const who = await app.get(AuthService).principal(s.token);
  return app.get(DbService).inContext({ tenantId, userId: who.userId }, (ctx) => work(ctx, who));
};
/** An item of type other (in the item master) and its opening stock in the Main Store */
const opening = (name: string, quantity: number, rate: number, uom: string, batch: string) => asAdmin(async (ctx, who) => {
  const item = await app.get(ItemsService).create(ctx, { itemType: 'other', name, stockUom: uom });
  await app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: item.id, storageLocationId: s.org.storeId, batch, quantity, rate }] }, { actor: who });
  return item.id;
});
const rowsOf = async (name: string) => ((await admin().get('/inventory/stock', { search: name, limit: 100 })).body.data.data as Record<string, unknown>[]).filter((r) => r.itemName === name);
/** A user holding only these platform rights */
const userWith = async (name: string, permissions: string[]) => {
  const made = await asAdmin(async (ctx, who) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `${name} role`, permissions });
    return app.get(UsersService).create(ctx, who, { name, userName: name.toLowerCase(), email: `patelaryan2707+s2-stock-${name.toLowerCase()}@gmail.com`, roles: [{ roleId: role.id }] });
  });
  return app.get(DbService).forTenant(tenantId, async (tx) => {
    const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, made.id));
    return (await app.get(AuthService).openSession(tx, tenantId, u)).accessToken;
  });
};

beforeAll(async () => {
  ({ app, http } = await startApp());
});
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  s = (await http().post('/__test/reset')).body;
  tenantId = (await app.get(AuthService).principal(s.token)).tenantId;
});

describe('stock rows, one row, the ledger check', () => {
  test('a lot as the current stock row: its figures, its bin, a 24-hex id that opens it again; the ledger matches', async () => {
    const gum = await opening('Gum', 20, 5, 'Kg', 'G1');
    const [row] = await rowsOf('Gum');
    expect(row).toMatchObject({
      itemType: 'other', item: L(gum), itemName: 'Gum', batchNumber: 'G1', quantity: 20, reservedQty: 0, availableQty: 20, unit: 'Kg', rate: 5, value: 100,
      locationName: 'Main Store', location: { _id: L(s.org.storeId), fullName: 'Main Store', locationType: 'warehouse' }, itemTotal: 20,
    });
    expect(row._id).toMatch(HEX);
    expect(row._id).toBe(lotIdOf({ storageLocationId: s.org.storeId, itemId: gum, batch: 'G1', stockType: 'unrestricted' }));
    expect(JSON.stringify(row)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    const one = await admin().get(`/inventory/stock/${row._id}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ status: true, message: 'Stock entry fetched successfully', data: { _id: row._id, quantity: 20 } });
    expect((await admin().get('/inventory/stock/0123456789abcdef01234567')).body).toMatchObject({ status: false, message: 'InventoryStock not found' });
    const rec = await admin().get('/inventory/stock/reconcile');
    expect(rec.body.data.mismatches).toEqual([]);
    expect(rec.body.message).toBe(`All ${rec.body.data.stockRows} stock rows match the stock ledger`);
    const rebuild = await admin().post(`/inventory/stock/${row._id}/rebuild`);
    expect([rebuild.status, rebuild.body.message]).toEqual([200, 'Gum already matches the stock ledger']);
    expect((await admin().get(`/inventory/stock/item/other/${L(gum)}`)).body.data).toHaveLength(1);
  });

  test('blocked stock is quarantine: no reservation, listed with what put it there', async () => {
    const glue = await opening('Board glue', 10, 4, 'Kg', 'BG1');
    await asAdmin((ctx, who) => app.get(StockLedgerService).post(ctx, {
      lines: [{ movementType: 'transfer', itemId: glue, storageLocationId: s.org.storeId, batch: 'BG1', quantity: 3, toStockType: 'blocked' }],
    }, { actor: who }));
    const rows = await rowsOf('Board glue');
    expect(rows.map((r) => [r.quantity, r.held ?? false, r.availableQty]).sort()).toEqual([[3, true, 0], [7, false, 7]]);
    const q = (await admin().get('/inventory/stock/quarantine')).body.data;
    expect(q).toMatchObject({ totalQty: 3, totalValue: 12, rows: [{ itemName: 'Board glue', quantity: 3, releasable: 3, heldBy: [], source: { movementType: 'transfer' } }] });
  });
});

describe('Stock Balance and the item page', () => {
  test('one row per item, its KPIs, the item page with its lot and movement', async () => {
    const tape = await opening('Pack tape', 12, 2.5, 'Pcs', 'PT1');
    const list = (await admin().get('/inventory/stock/items', { zero: 'hide' })).body;
    expect(list.message).toBe('Stock per item');
    expect(list.data.data).toEqual([expect.objectContaining({
      _id: `other/${L(tape)}`, item: L(tape), itemName: 'Pack tape', quantity: 12, itemTotal: 12, quarantine: 0, value: 30, rate: 2.5, lots: 1, bins: 1, reserved: 0, free: 12, status: 'in_stock', unit: 'Pcs',
    })]);
    expect((await admin().get('/inventory/stock/summary')).body.data).toEqual({ totalItems: 1, totalValue: 30, lowStockCount: 0, outOfStockCount: 0 });
    const page = (await admin().get(`/inventory/stock/items/other/${encodeURIComponent(L(tape))}`)).body.data;
    expect(page.item).toMatchObject({ itemName: 'Pack tape', quantity: 12 });
    expect(page.lots).toEqual([expect.objectContaining({ batchNumber: 'PT1', quantity: 12, state: 'usable', location: { _id: L(s.org.storeId), name: 'Main Store', code: 'STORE' } })]);
    expect(page.movements).toEqual([expect.objectContaining({ movementType: 'opening', quantity: 12, value: 30, lotBalanceAfter: 12, referenceType: 'Opening', bin: 'Main Store', batchNumber: 'PT1', by: 'E2E Admin', isCancelled: false })]);
    expect((await admin().get('/inventory/stock/items/other/~Pack%20tape')).body.data.item.itemName).toBe('Pack tape');
    expect((await admin().get('/inventory/stock/items/other/~Nothing')).body).toMatchObject({ status: false, message: 'No stock has ever been recorded for this item.' });
  });
});

describe('a batch retested or its expiry extended from the item page (the owner\'s list 2026-10-26)', () => {
  test('the batch named as the page knows it (item, bin, batch): extended, failed and blocked, released by a pass; refusals in words', async () => {
    const inDays = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const glue = await asAdmin(async (ctx, who) => {
      const item = await app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Batch glue', stockUom: 'Kg' });
      await app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: item.id, storageLocationId: s.org.storeId, batch: 'G-1', quantity: 20, rate: 90, expiryDate: inDays(10) }] }, { actor: who });
      // 3 Kg held back for another reason before any retest: a retest that passes must not release them
      await app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'transfer', itemId: item.id, storageLocationId: s.org.storeId, batch: 'G-1', quantity: 3, toStockType: 'blocked' }] }, { actor: who });
      return item.id;
    });
    const lot = { itemType: 'other', ref: L(glue), location: L(s.org.storeId), batch: 'G-1' };
    const lotsOnPage = async () => ((await admin().get(`/inventory/stock/items/other/${L(glue)}`)).body.data.lots as { batchNumber: string; quantity: number; state: string; expiryDate: string }[])
      .filter((l) => l.batchNumber === 'G-1').sort((a, b) => b.quantity - a.quantity);
    const lotOnPage = async () => (await lotsOnPage())[0];
    // Extended: a later date, its reason and the QC result
    const ext = await admin().post('/inventory/stock/batch/extend-expiry', { ...lot, newExpiryDate: inDays(40), reason: 'supplier confirmed the shelf life', qcResult: 'viscosity 18 s, within 16-20 s' });
    expect([ext.status, ext.body.message]).toEqual([200, 'Expiry extended']);
    expect((await lotOnPage()).expiryDate).toBe(inDays(40));
    // Failed: the batch is blocked, its stock no longer usable; an extension then refused in words
    expect((await admin().post('/inventory/stock/batch/retest', { ...lot, result: 'fail', notes: 'skinned over' })).status).toBe(200);
    expect((await lotOnPage()).state).not.toBe('usable');
    const refused = await admin().post('/inventory/stock/batch/extend-expiry', { ...lot, newExpiryDate: inDays(60), reason: 'try again later', qcResult: 'ok' });
    expect(refused.body).toMatchObject({ status: false, message: 'Batch G-1 failed its retest: only a retest that passes releases it' });
    // Passed: usable again with its new date; the 17 Kg the failed retest blocked are usable stock again, the 3 Kg held
    // back for another reason stay blocked
    expect((await admin().post('/inventory/stock/batch/retest', { ...lot, result: 'pass', newExpiryDate: inDays(30), notes: 'stirred, viscosity back in limits' })).status).toBe(200);
    expect((await lotsOnPage()).map((l) => [l.quantity, l.state, l.expiryDate])).toEqual([[17, 'usable', inDays(30)], [3, 'quarantine', inDays(30)]]);
    const batch = await asAdmin(async (ctx) => {
      const [b] = await ctx.tx.select().from(schema.stockBatches).where(eq(schema.stockBatches.batch, 'G-1'));
      return app.get(BatchQualityService).get(ctx, b.id);
    });
    expect(batch.inspections.map((i) => [i.kind, i.result, i.statusAfter, !!i.materialDocId])).toEqual([['extension', 'pass', 'usable', false], ['retest', 'fail', 'blocked', true], ['retest', 'pass', 'usable', true]]);
    // A second pass releases nothing more: the 3 Kg were never the retest's
    expect((await admin().post('/inventory/stock/batch/retest', { ...lot, result: 'pass', newExpiryDate: inDays(35) })).status).toBe(200);
    expect((await lotsOnPage()).map((l) => [l.quantity, l.state])).toEqual([[17, 'usable'], [3, 'quarantine']]);
    expect((await admin().get('/inventory/stock/reconcile')).body.data.mismatches).toEqual([]);
    // A lot without a batch, an unknown bin
    expect((await admin().post('/inventory/stock/batch/retest', { ...lot, batch: '' })).body.message).toBe('This lot has no batch: only a batch is retested or has its expiry extended');
    expect((await admin().post('/inventory/stock/batch/retest', { ...lot, location: 'ffffffffffffffffffffffff' })).body.message).toBe('Bin not found');
  });
});

describe('batch trace for the current screens (gap 2, 2026-11-03)', () => {
  test('a batch traced with the item page\'s names: ids in the current form, a batch made from it, the search; refusals in words', async () => {
    const tape = await opening('Trace tape', 30, 4, 'Nos', 'TT-1');
    await asAdmin((ctx, who) => app.get(StockLedgerService).post(ctx, {
      reason: 'split for the night shift', lines: [{ movementType: 'transfer', itemId: tape, storageLocationId: s.org.storeId, batch: 'TT-1', quantity: 10, toBatch: 'TT-1-N' }],
    }, { actor: who }));
    const res = await admin().get('/inventory/stock/batch-trace', { itemType: 'other', ref: L(tape), batch: 'TT-1' });
    expect([res.status, res.body.message]).toEqual([200, 'Batch trace']);
    const t = res.body.data;
    expect(t.item).toEqual({ _id: L(tape), itemType: 'other', itemName: 'Trace tape', unit: 'Nos' });
    expect(t.batches.map((b: { batch: string; level: number; totals: object }) => [b.batch, b.level, b.totals])).toEqual([
      ['TT-1', 0, { in: 30, out: 10, now: 20, matches: true }], ['TT-1-N', 1, { in: 10, out: 0, now: 10, matches: true }],
    ]);
    expect(t.batches[0].cameFrom).toEqual([expect.objectContaining({ kind: 'opening', quantity: 30, document: { _id: expect.stringMatching(HEX), type: 'MATDOC', number: expect.any(String) } })]);
    expect(t.batches[0].wentTo).toEqual([expect.objectContaining({ kind: 'to_batch', quantity: 10, otherBatch: 'TT-1-N' })]);
    expect(t.batches[0].now).toEqual([{ location: { _id: L(s.org.storeId), name: 'Main Store' }, plant: L(s.org.plantId), stockType: 'unrestricted', quantity: 20 }]);
    expect(t.movements).toHaveLength(2);
    expect(t.movements[0]).toMatchObject({ quantity: 30, by: 'E2E Admin', isReversal: false });
    expect(JSON.stringify(t)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    // The page's older address (~ + name) names the item too
    expect((await admin().get('/inventory/stock/batch-trace', { itemType: 'other', ref: '~Trace tape', batch: 'TT-1-N' })).body.data.batches.map((b: { batch: string }) => b.batch)).toEqual(['TT-1', 'TT-1-N']);
    const found = (await admin().get('/inventory/stock/batch-trace/search', { q: 'tt-1' })).body.data;
    expect(found.batches.map((b: { batch: string; item: string; found: string }) => [b.batch, b.item, b.found]).sort()).toEqual([['TT-1', L(tape), 'batch'], ['TT-1-N', L(tape), 'batch']]);
    expect(found.jobs).toEqual([]);
    expect((await admin().get('/inventory/stock/batch-trace', { itemType: 'other', ref: L(tape), batch: '' })).body).toMatchObject({ status: false, message: 'Which batch? (only stock with a batch can be traced)' });
    expect((await admin().get('/inventory/stock/batch-trace/job/0123456789abcdef01234567')).body).toMatchObject({ status: false, message: 'Job not found' });
  });
});

describe('inventory dashboard', () => {
  test('the stock value and items, the pending approvals, the last movements, value by type, today\'s activity', async () => {
    await opening('Dash glue', 10, 4, 'Kg', 'D1');
    await opening('Dash tape', 5, 2, 'Nos', 'D2');
    const res = await admin().get('/inventory/dashboard');
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.stockSummary).toEqual({ totalValue: 50, uniqueProducts: 2 });
    expect(d.pendingApprovals).toEqual({ materialRequisitions: 0, purchaseRequisitions: 0, purchaseOrders: 0, stockAdjustments: 0, total: 0 });
    expect(d.recentTransactions.map((t: { itemName: string; quantity: number; type: string }) => [t.itemName, t.quantity, t.type]).sort()).toEqual([['Dash glue', 10, 'in'], ['Dash tape', 5, 'in']]);
    expect(d.stockByCategory).toEqual([{ category: 'other', value: 50, quantity: 15, count: 2, percentage: 100 }]);
    expect(d.todayActivity).toMatchObject({ grnsCreated: 0, totalTransactions: 2 });
    expect(d.grnsPendingQC).toEqual({ total: 0, draft: 0 });
    expect(d.lowStockCount).toEqual({ total: 0, critical: 0, high: 0, medium: 0 });
  });
});

describe('stock adjustments', () => {
  test('form → submit → approve → post → cancel: the stock row and the activity follow', async () => {
    await opening('Gum', 20, 5, 'Kg', 'G1');
    const [lot] = await rowsOf('Gum');
    const made = await admin().post('/inventory/adjustments', {
      adjustmentType: 'correction', reasonCode: 'damaged', reasonDescription: '3 Kg dried out', adjustmentDate: new Date().toISOString(),
      items: [{ inventoryStock: lot._id, itemType: 'other', itemName: 'Gum', unit: 'Kg', rate: 5, systemQty: 20, adjustmentQty: -3, newQty: 17, location: L(s.org.storeId), batchNumber: 'G1' }],
    });
    expect(made.status).toBe(201);
    const adj = made.body.data;
    expect(adj).toMatchObject({ adjustmentStatus: 'draft', adjustmentType: 'correction', reasonCode: 'damaged', reasonDescription: '3 Kg dried out', requiresApproval: true, totalValue: 15 });
    expect(adj.items[0]).toMatchObject({ inventoryStock: lot._id, itemName: 'Gum', systemQty: 20, adjustmentQty: -3, newQty: 17, unit: 'Kg', rate: 5, value: 15, locationName: 'Main Store', batchNumber: 'G1' });
    expect(adj._id).toMatch(HEX);
    expect((await admin().post(`/inventory/adjustments/${adj._id}/submit`)).body).toMatchObject({ message: 'Stock adjustment submitted for approval', data: { adjustmentStatus: 'pending_approval' } });
    // Not deletable once submitted; the approver decides
    expect((await admin().delete(`/inventory/adjustments/${adj._id}`, { reason: 'no longer needed' })).body).toMatchObject({ status: false, message: 'Only draft adjustments can be deleted' });
    const ok = await as(s.approver.token).post(`/inventory/adjustments/${adj._id}/approve`);
    expect([ok.status, ok.body.data.adjustmentStatus, ok.body.data.approvedBy.name]).toEqual([200, 'approved', 'E2E Approver']);
    expect((await admin().post(`/inventory/adjustments/${adj._id}/post`)).body).toMatchObject({ message: 'Stock adjustment posted to inventory', data: { adjustmentStatus: 'posted', postedToInventory: true } });
    expect((await rowsOf('Gum'))[0]).toMatchObject({ quantity: 17, rate: 5, value: 85 });
    const cancel = await admin().post(`/inventory/adjustments/${adj._id}/cancel`, { reason: 'Counted the wrong tin' });
    expect(cancel.body.message).toBe(`${adj.adjustmentNumber} cancelled: its stock movements were reversed (1 ledger reversal).`);
    expect(cancel.body.data).toMatchObject({ adjustmentStatus: 'cancelled', remarks: 'Cancelled: Counted the wrong tin' });
    expect((await rowsOf('Gum'))[0]).toMatchObject({ quantity: 20, value: 100 });
    expect((await admin().get('/inventory/stock/reconcile')).body.data.mismatches).toEqual([]);
    const activity = (await admin().get(`/inventory/activity/adjustment/${adj._id}`)).body.data;
    expect(activity.docId).toBe(adj._id);
    expect(activity.entries.map((e: { text: string }) => e.text).reverse()).toEqual(['created this', 'submitted this for approval', 'Approved', 'posted this to stock · ₹15.00', 'Cancelled']);
    expect(activity.entries[0]).toMatchObject({ comment: 'Counted the wrong tin', actor: { id: L(s.user.id), name: 'E2E Admin' } });
    const list = (await admin().get('/inventory/adjustments', { adjustmentStatus: 'cancelled' })).body.data;
    expect(list.data.map((a: { _id: string }) => a._id)).toEqual([adj._id]);
    expect((await admin().get('/inventory/adjustments/counts')).body.data).toMatchObject({ total: 1, byStatus: { cancelled: 1, draft: 0 } });
    // S5b: the cancelled adjustment amended into a new draft of the same lines
    const amended = await admin().post(`/inventory/adjustments/${adj._id}/amend`);
    expect(amended.status).toBe(201);
    expect(amended.body.data).toMatchObject({ adjustmentStatus: 'draft' });
    expect(amended.body.data.adjustmentNumber).not.toBe(adj.adjustmentNumber);
    expect((await admin().post(`/inventory/adjustments/${amended.body.data._id}/amend`)).body.message).toMatch(/^Only a cancelled Stock Reconciliation is amended/);
  });

  test('a draft deleted from the list is cancelled with the reason; a typed line names its item, bin and batch; refusals are 400', async () => {
    const gum = await opening('Gum', 20, 5, 'Kg', 'G1');
    const made = (await admin().post('/inventory/adjustments', {
      adjustmentType: 'correction', reasonCode: 'found', items: [{ item: L(gum), itemType: 'other', itemName: 'Gum', unit: 'Kg', adjustmentQty: 2, location: L(s.org.storeId), batchNumber: 'G1' }],
    })).body.data;
    expect(made.items[0]).toMatchObject({ adjustmentQty: 2, systemQty: 20, newQty: 22 });
    const tooMuch = await admin().put(`/inventory/adjustments/${made._id}`, { adjustmentType: 'decrease', items: [{ inventoryStock: made.items[0].inventoryStock, adjustmentQty: 2 }] });
    expect(tooMuch.status).toBe(400);
    const del = await admin().delete(`/inventory/adjustments/${made._id}`, { reason: 'made by mistake' });
    expect(del.body).toMatchObject({ message: 'Stock adjustment deleted successfully', data: { adjustmentStatus: 'cancelled', remarks: 'Cancelled: made by mistake' } });
    expect((await admin().get('/inventory/adjustments/0123456789abcdef01234567')).body).toMatchObject({ status: false, message: 'Stock adjustment not found' });
    expect((await admin().get('/inventory/stock-adjustment')).body.data.data).toEqual([]);
  });
});

describe('reorder levels and low stock', () => {
  test('a level → low with the badge → one draft MR → no longer low; a second level refused in the current words; the MR hint', async () => {
    await opening('Reorder tape', 5, 10, 'Pcs', 'RT1');
    const made = await admin().post('/inventory/reorder/rules', { itemType: 'other', itemName: 'Reorder tape', unit: 'Pcs', reorderLevel: 20, reorderQty: 50, leadTimeDays: 4 });
    expect([made.status, made.body.message]).toEqual([201, 'Reorder level set for Reorder tape']);
    expect(made.body.data).toMatchObject({ itemName: 'Reorder tape', unit: 'Pcs', reorderLevel: 20, reorderQty: 50, leadTimeDays: 4, isLow: true, suggestedQty: 50, projected: { onHand: 5, projected: 5 } });
    const again = await admin().post('/inventory/reorder/rules', { itemType: 'other', itemName: 'reorder  TAPE', unit: 'Pcs', reorderLevel: 5, reorderQty: 5 });
    expect([again.status, again.body.message]).toEqual([400, '"Reorder tape" already has a reorder level (20 Pcs, reorder 50 Pcs). Edit that one instead.']);
    const low = (await admin().get('/inventory/reorder/low')).body.data;
    expect(low).toMatchObject({ counts: { below: 1, all: 1 }, data: [{ _id: made.body.data._id, projected: { projected: 5 }, suggestedQty: 50 }] });
    expect((await admin().get('/inventory/reorder/count')).body.data).toMatchObject({ total: 1 });
    // Below its level: the Low stock list's Create MR for stock makes one draft MR for stock (reorder level) of its suggestion
    // (Material Planning's proposals left with the old manufacturing, 2026-12-24)
    const mr = await admin().post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'reorder_level', text: 'Low stock' }, items: [{ itemType: 'other', itemName: 'Reorder tape', quantity: low.data[0].suggestedQty, unit: 'Pcs' }] });
    expect([mr.status, mr.body.data.mrStatus]).toEqual([201, 'draft']);
    expect((await admin().get('/inventory/reorder/count')).body.data).toMatchObject({ total: 0 });
    expect((await admin().get('/inventory/reorder/rules')).body.data.data[0]).toMatchObject({ isLow: false, projected: { projected: 55, requested: 50 } });
    const hint = (await admin().get('/inventory/reorder/projected', { itemType: 'other', itemName: 'Reorder tape', unit: 'Pcs', excludeMrId: mr.body.data._id })).body.data;
    expect(hint).toMatchObject({ unit: 'Pcs', line: { unit: 'Pcs', factor: 1, freeNow: 5, coming: 0, projected: 5 }, rule: { reorderLevel: 20 } });
    const unknown = (await admin().get('/inventory/reorder/projected', { itemType: 'other', itemName: 'Never seen', unit: 'Kg' })).body.data;
    expect(unknown).toMatchObject({ projected: 0, rule: null, line: { freeNow: 0, coming: 0, projected: 0, unit: 'Kg' } });
    const saved = await admin().put(`/inventory/reorder/rules/${made.body.data._id}`, { reorderLevel: 30, reorderQty: 60, leadTimeDays: 2 });
    expect(saved.body).toMatchObject({ message: 'Reorder level of Reorder tape saved', data: { reorderLevel: 30 } });
    expect((await admin().delete(`/inventory/reorder/rules/${made.body.data._id}`)).body).toMatchObject({ message: 'Reorder level of Reorder tape removed', data: { _id: made.body.data._id } });
  });
});

describe('locations, settings, reports, the documents not on the platform, rights', () => {
  test('process inks: read and saved per plant, only active inks, with the settings rights', async () => {
    const page = (await admin().get('/inventory/settings/process-inks')).body.data;
    expect(page.plantId).toBe(L(s.org.plantId));
    expect(page.colours).toEqual({ c: null, m: null, y: null, k: null });
    const ink = await asAdmin((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Cyan for process' }));
    expect(page.inks.some((i: { _id: string }) => i._id === L(ink.id))).toBe(false);
    const saved = await admin().put('/inventory/settings/process-inks').send({ colours: { c: L(ink.id) } });
    expect(saved.status).toBe(200);
    expect(saved.body.data.colours).toEqual({ c: L(ink.id), m: null, y: null, k: null });
    const again = (await admin().get('/inventory/settings/process-inks')).body.data;
    expect(again.colours.c).toBe(L(ink.id));
    expect(again.inks.find((i: { _id: string }) => i._id === L(ink.id)).name).toBe('Cyan for process');
    const paper = await asAdmin((ctx) => app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Test Board', gsm: 310, widthIn: 23, lengthIn: 36 } }));
    const wrong = await admin().put('/inventory/settings/process-inks').send({ colours: { m: L(paper.id) } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toContain('is not an ink');
    const nobody = await userWith('Inkless', []);
    expect((await as(nobody).get('/inventory/settings/process-inks')).status).toBe(403);
    expect((await as(nobody).put('/inventory/settings/process-inks').send({ colours: {} })).status).toBe(403);
    await admin().put('/inventory/settings/process-inks').send({ colours: {} });
  });

  test('other materials: film, blank plate entered on purpose with units and inventory, listed, changed, deactivated; paper stays on its screen; rights', async () => {
    const M = '/inventory/other-items';
    const film = await admin().post(M, { itemType: 'films', name: 'BOPP Film 18 Micron', stockUom: 'Kg', purchaseUoms: [{ uom: 'Roll', factor: 25 }], hsnCode: '39206190', gstRate: 18, stockSection: 'store', shelfLifeDays: 365 });
    expect(film.status).toBe(201);
    expect(film.body.data).toMatchObject({ itemType: 'films', name: 'BOPP Film 18 Micron', stockUom: 'Kg', stockSection: 'store', shelfLifeDays: 365, code: expect.stringMatching(/^FLM/), purchaseUoms: [{ uom: 'Roll', factor: 25 }] });
    const plate = await admin().post(M, { itemType: 'other', name: 'Blank CTP Plate 24x20', stockUom: 'Nos' });
    expect(plate.body.data).toMatchObject({ stockUom: 'Nos', code: expect.stringMatching(/^OTH/) });
    expect((await asAdmin(async (ctx) => app.get(ItemsService).toStockUnits(ctx, (await ctx.tx.select().from(schema.items).where(eq(schema.items.code, film.body.data.code)))[0].id, 2, 'Roll')))).toBe(50);
    expect((await admin().get(M, { q: 'BOPP' })).body.data.map((r: { name: string }) => r.name)).toEqual(['BOPP Film 18 Micron']);
    expect((await admin().get(M, { type: 'other', q: 'Blank' })).body.data).toHaveLength(1);
    expect((await admin().get(M, { type: 'paper' })).status).toBe(400);
    expect((await admin().post(M, { itemType: 'paper', name: 'Nope' })).status).toBe(400);
    expect((await admin().post(M, { itemType: 'films', name: 'Bad unit', stockUom: 'Bags' })).status).toBeGreaterThanOrEqual(400);
    const id = film.body.data._id;
    expect((await admin().put(`${M}/${id}`, { name: 'BOPP Film 18 Mic', stockSection: 'floor' })).body.data).toMatchObject({ name: 'BOPP Film 18 Mic', stockSection: 'floor' });
    expect((await admin().post(`${M}/${id}/status`, { status: 0, reason: 'duplicate' })).body.data.status).toBe(0);
    expect((await admin().get(M, { q: 'BOPP' })).body.data).toEqual([]);
    expect((await admin().get(M, { q: 'BOPP', status: 'all' })).body.data).toHaveLength(1);
    const paper = await asAdmin((ctx) => app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Own Screen', gsm: 300, widthIn: 23, lengthIn: 36 } }));
    expect((await admin().put(`${M}/${L(paper.id)}`, { name: 'X' })).body.message).toContain('own screen');
    const raw = (itemType: string, status: number) => asAdmin((ctx) => ctx.tx.insert(schema.items).values({ tenantId, code: `RAW-${itemType}-${status}`, itemType, name: 'Raw', stockUom: 'Nos', status }));
    await expect(raw('gadget', 1)).rejects.toThrow();
    await expect(raw('other', 7)).rejects.toThrow();
    const nobody = await userWith('Itemless', []);
    expect((await as(nobody).get(M)).status).toBe(403);
    expect((await as(nobody).post(M, { itemType: 'other', name: 'X' })).status).toBe(403);
  });

  test('organisation: the company, a plant and locations edited, codes kept, stock protected, audited, rights', async () => {
    const O = '/inventory/organisation';
    const [company] = (await admin().get(O)).body.data;
    expect(company.plants[0].storageLocations.length).toBeGreaterThan(0);
    const saved = await admin().put(`${O}/companies/${company._id}`, { name: 'Renamed Co', legalName: 'Renamed Co Pvt Ltd', gstin: company.gstin, timeZone: company.timeZone });
    expect(saved.body.data).toMatchObject({ name: 'Renamed Co', code: company.code });
    expect((await admin().put(`${O}/companies/${company._id}`, { name: '' })).status).toBe(400);
    expect((await admin().put(`${O}/companies/${company._id}`, { name: 'X', gstin: 'NOT-A-GSTIN' })).status).toBe(400);
    expect((await admin().put(`${O}/companies/${company._id}`, { name: 'X', timeZone: 'Mars/Base' })).body.message).toContain('Unknown time zone');
    await admin().put(`${O}/companies/${company._id}`, { name: company.name, legalName: company.legalName, gstin: company.gstin, timeZone: company.timeZone });

    const plantId = company.plants[0]._id;
    const last = await admin().post(`${O}/plants/${plantId}/status`, { status: 0, reason: 'closing' });
    expect(last.status).toBe(409);
    const made = await admin().post(`${O}/plants`, { companyId: company._id, code: 'pl2', name: 'Second Plant' });
    expect(made.body.data).toMatchObject({ code: 'PL2', name: 'Second Plant' });
    expect((await admin().put(`${O}/plants/${made.body.data._id}`, { name: 'Second Plant B', address: 'Vapi', code: 'HACK' })).body.data).toMatchObject({ code: 'PL2', name: 'Second Plant B', address: 'Vapi' });
    expect((await admin().post(`${O}/plants/${made.body.data._id}/status`, { status: 0 })).body.message).toContain('reason');
    expect((await admin().post(`${O}/plants/${made.body.data._id}/status`, { status: 0, reason: 'not opened' })).body.data.status).toBe(0);

    const place = (await admin().post(`${O}/locations`, { plantId, code: 'fg', name: 'FG Store', kind: 'fg' })).body.data;
    expect(place).toMatchObject({ code: 'FG', kind: 'fg' });
    expect((await admin().post(`${O}/locations`, { plantId, code: 'fg', name: 'Again', kind: 'fg' })).status).toBe(409);
    expect((await admin().put(`${O}/locations/${place._id}`, { name: 'Finished Goods', kind: 'store' })).body.data).toMatchObject({ name: 'Finished Goods', kind: 'fg' });
    expect((await admin().post(`${O}/locations/${place._id}/status`, { status: 0, reason: 'tidy up' })).body.data.status).toBe(0);
    expect((await admin().post(`${O}/locations/${place._id}/status`, { status: 1 })).body.data.status).toBe(1);

    await opening('Org Gum', 5, 5, 'Kg', 'O1');
    const held = await admin().post(`${O}/locations/${L(s.org.storeId)}/status`, { status: 0, reason: 'closing' });
    expect([held.status, held.body.message]).toEqual([409, expect.stringContaining('still holds stock')]);

    const logged = await asAdmin((ctx) => ctx.tx.select().from(schema.changeLog).where(eq(schema.changeLog.docType, 'STORAGE_LOCATION')));
    expect(logged.map((l) => l.action)).toEqual(expect.arrayContaining(['create', 'update']));
    const nobody = await userWith('Orgless', []);
    expect((await as(nobody).get(O)).status).toBe(403);
    expect((await as(nobody).put(`${O}/companies/${company._id}`, { name: 'Taken' })).status).toBe(403);
  });

  test('shifts: added, edited, deactivated and back, one active name per plant, rights', async () => {
    const S = '/inventory/shifts';
    const made = await admin().post(S, { name: 'Morning', startsAt: '06:00', endsAt: '14:00' });
    expect(made.body.data).toMatchObject({ name: 'Morning', startsAt: '06:00', endsAt: '14:00' });
    expect((await admin().post(S, { name: 'morning', startsAt: '07:00', endsAt: '15:00' })).status).toBe(409);
    expect((await admin().post(S, { name: 'Same', startsAt: '07:00', endsAt: '07:00' })).status).toBe(400);
    const id = made.body.data._id;
    expect((await admin().put(`${S}/${id}`, { name: 'Morning', startsAt: '06:30', endsAt: '14:30' })).body.data.startsAt).toBe('06:30');
    await admin().post(`${S}/${id}/status`, { status: 0, reason: 'not run now' });
    expect((await admin().get(S)).body.data.map((r: { name: string }) => r.name)).not.toContain('Morning');
    await admin().post(`${S}/${id}/status`, { status: 1 });
    const nobody = await userWith('Shiftless', []);
    expect((await as(nobody).get(S)).status).toBe(403);
    expect((await as(nobody).post(S, { name: 'X', startsAt: '01:00', endsAt: '02:00' })).status).toBe(403);
  });

  test('planning policies: saved for an item and a type, versions, history, plants, items, rights', async () => {
    const P = '/inventory/planning-policies';
    const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const ink = await asAdmin((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Policy Cyan' }));
    expect((await admin().get(`${P}/items`).query({ itemType: 'ink', search: 'Policy' })).body.data).toEqual([expect.objectContaining({ _id: L(ink.id), name: 'Policy Cyan', uom: 'Kg' })]);
    const type = await admin().post(P).send({ itemType: 'ink', buyingType: 'common_stock', packMultiple: '200', moq: '', effectiveFrom: day(0) });
    expect([type.status, type.body.message]).toEqual([201, 'Planning policy saved']);
    const item = await admin().post(P).send({ itemId: L(ink.id), reorderPoint: 5, reorderQty: 20, effectiveFrom: day(0) });
    expect(item.body.data).toMatchObject({ itemId: L(ink.id), reorderPoint: 5, reorderQty: 20 });
    await admin().post(P).send({ itemId: L(ink.id), reorderPoint: 8, reorderQty: 20, effectiveFrom: day(5) });
    const list = (await admin().get(P).query({ search: 'Policy Cyan' })).body.data;
    expect(list.plants).toEqual([expect.objectContaining({ _id: L(s.org.plantId) })]);
    expect(list.data.map((r: { reorderPoint: number; state: string }) => [r.reorderPoint, r.state])).toEqual([[8, 'waiting'], [5, 'in_force']]);
    // Page by page (the screen: 3,229 rows drawn at once were slow), with how many there are
    const second = (await admin().get(P).query({ search: 'Policy Cyan', page: 2, limit: 1 })).body.data;
    expect([second.total, second.data.map((r: { reorderPoint: number }) => r.reorderPoint), second.plants.length]).toEqual([2, [5], 1]);
    const past = await admin().post(P).send({ itemId: L(ink.id), moq: 1, effectiveFrom: day(-1) });
    expect([past.status, past.body.message]).toEqual([400, expect.stringContaining('past')]);
    const waiting = list.data[0]._id;
    expect((await admin().delete(`${P}/${waiting}`)).status).toBe(200);
    expect((await admin().get(P).query({ search: 'Policy Cyan' })).body.data.data).toHaveLength(1);
    expect((await admin().get(P).query({ search: 'Policy Cyan', history: '1' })).body.data.data.map((r: { state: string }) => r.state)).toEqual(['removed', 'in_force']);
    const nobody = await userWith('Policyless', []);
    expect((await as(nobody).get(P)).status).toBe(403);
    expect((await as(nobody).post(P).send({ itemType: 'ink', effectiveFrom: day(0) })).status).toBe(403);
  });

  test('planning policies by Excel: a file loads whole, a bad row refuses all of it and is named, the download comes back unchanged', async () => {
    const P = '/inventory/planning-policies';
    const ink = await asAdmin((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Sheet Cyan' }));
    const code = (await asAdmin((ctx) => app.get(ItemsService).get(ctx, ink.id))).code;
    const sheet = async (rows: Record<string, unknown>[]) => {
      const book = new ExcelJS.Workbook();
      const w = book.addWorksheet('Planning policies');
      const headers = ['Item Code', 'Item Type', 'Plant Code', 'Buying Type', 'Reorder Point', 'Reorder Quantity', 'Pack Multiple', 'MOQ', 'Start Date'];
      w.addRow(headers);
      for (const r of rows) w.addRow(headers.map((h) => r[h] ?? null));
      return Buffer.from(await book.xlsx.writeBuffer());
    };
    const upload = async (file: Buffer) => http().post(`/compat/admin${P}/import`).set('Authorization', `Bearer ${s.token}`).attach('file', file, 'policies.xlsx');
    const count = () => asAdmin(async (ctx) => (await ctx.tx.select().from(materialPlanningPolicies).where(eq(materialPlanningPolicies.status, 'active'))).length);
    const before = await count();

    const bad = await upload(await sheet([{ 'Item Code': code, 'Pack Multiple': 200 }, { 'Item Code': 'NOPE1' }, { 'Item Code': code, 'Pack Multiple': 0, 'Start Date': '2099-01-01' }, { 'Item Type': 'films', 'Reorder Point': 5 }]));
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/^Nothing was loaded\./);
    expect(bad.body.message).toContain('Row 3: item NOPE1 not found');
    expect(bad.body.message).toContain('Row 4: The pack multiple must be more than 0');
    expect(bad.body.message).toContain('Row 5: A reorder point');
    expect(await count()).toBe(before);

    const twice = await upload(await sheet([{ 'Item Code': code, MOQ: 1 }, { 'Item Code': code, MOQ: 2 }]));
    expect(twice.body.message).toContain('Row 3: this repeats an earlier row');
    expect(await count()).toBe(before);

    const good = await upload(await sheet([{ 'Item Code': code, 'Buying Type': 'Common stock', 'Reorder Point': 5, 'Reorder Quantity': 20, 'Pack Multiple': 200 }, { 'Item Type': 'films', MOQ: 10 }]));
    expect(good.body).toMatchObject({ status: true, message: '2 saved, 0 unchanged' });
    expect(await count()).toBe(before + 2);

    const file = await admin().get(`${P}/export`).buffer(true).parse((res, done) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => done(null, Buffer.concat(c))); });
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('PlanningPolicies');
    const back = await upload(file.body);
    expect(back.body.message).toMatch(/^0 saved, \d+ unchanged$/);
    expect(await count()).toBe(before + 2);

    expect((await admin().post(`${P}/import`)).status).toBe(400);
    expect((await upload(Buffer.from('not a workbook'))).body.message).toContain('not an Excel workbook');
    await asAdmin((ctx) => ctx.tx.update(materialPlanningPolicies).set({ status: 'deleted' }).where(or(eq(materialPlanningPolicies.itemId, ink.id), eq(materialPlanningPolicies.itemType, 'films'))));
  });

  test('item terms on the Supplier Terms screen: saved by item name, a change from today, rights; rate contracts stay refused', async () => {
    const T = '/inventory/supplier-terms/items';
    await asAdmin((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Terms Cyan' }));
    const supplier = (await asAdmin((ctx) => app.get(SuppliersService).create(ctx, { name: 'Terms Supplier', gstRegistrationType: 'unregistered', itemTypes: ['ink'] }))).id;
    const form = { supplier: L(supplier), itemType: 'ink', itemName: 'Terms Cyan', uom: 'Kg', moq: 400, packSize: 200, leadTimeDays: 14 };
    expect((await admin().post(T, form)).status).toBe(201);
    const [row] = (await admin().get(T)).body.data.filter((r: { itemName: string }) => r.itemName === 'Terms Cyan');
    expect(row).toMatchObject({ supplier: { _id: L(supplier), supplierName: 'Terms Supplier' }, itemType: 'ink', uom: 'Kg', moq: 400, packSize: 200, leadTimeDays: 14 });
    expect((await admin().put(`${T}/${row._id}`, { ...form, packSize: 100 })).status).toBe(200);
    expect((await admin().get(T)).body.data.filter((r: { itemName: string }) => r.itemName === 'Terms Cyan').map((r: { packSize: number }) => r.packSize)).toEqual([100]);
    const noItem = await admin().post(T, { ...form, itemName: 'No Such Ink' });
    expect([noItem.status, noItem.body.message]).toEqual([400, expect.stringContaining('not in the item master')]);
    const wrongUnit = await admin().post(T, { ...form, uom: 'Ream' });
    expect(wrongUnit.body.message).toContain('not one of this item');
    const other = await asAdmin((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Terms Magenta' }));
    expect(other.id).toBeTruthy();
    expect((await admin().put(`${T}/${row._id}`, { ...form, itemName: 'Terms Magenta' })).body.message).toContain('stay with their supplier and item');
    const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    expect((await admin().put(`${T}/${row._id}`, { ...form, packSize: 50, effectiveFrom: day(6) })).status).toBe(200);
    const versions = (await admin().get(T)).body.data.filter((r: { itemName: string }) => r.itemName === 'Terms Cyan');
    expect(versions.map((r: { packSize: number; state: string; effectiveFrom: string; effectiveTo: string | null }) => [r.packSize, r.state, r.effectiveFrom, r.effectiveTo])).toEqual([[50, 'waiting', day(6), null], [100, 'in_force', day(0), day(5)]]);
    expect((await admin().post(T, { ...form, effectiveFrom: day(-1) })).body.message).toContain('past');
    await admin().delete(`${T}/${versions[0]._id}`);
    expect((await admin().get(T, { history: '1' })).body.data.filter((r: { itemName: string }) => r.itemName === 'Terms Cyan').map((r: { state: string }) => r.state)).toEqual(['removed', 'in_force']);
    expect((await admin().post('/inventory/supplier-terms/contracts', {})).status).toBe(400);
    expect((await admin().delete(`${T}/${row._id}`)).status).toBe(200);
    expect((await admin().get(T)).body.data.filter((r: { itemName: string }) => r.itemName === 'Terms Cyan')).toEqual([]);
    const nobody = await userWith('Termless', []);
    expect((await as(nobody).get(T)).status).toBe(403);
    expect((await as(nobody).post(T, form)).status).toBe(403);
  });

  test('bins, the forms\' settings and enums, the stock reports', async () => {
    const dropdown = (await admin().get('/inventory/locations/dropdown')).body.data;
    // A bin named as ERPNext names a warehouse: its name and its plant's code (migration 0218, the warehouse tree)
    expect(dropdown).toEqual([{ _id: L(s.org.storeId), locationCode: 'STORE', fullName: 'Main Store - MAIN', warehouse: 'Main Plant', locationType: 'warehouse' }]);
    expect((await admin().get('/inventory/locations')).body.data[0]).toMatchObject({ _id: L(s.org.storeId), fullName: 'Main Store - MAIN', isActive: true });
    expect((await admin().get('/inventory/settings/gst')).body.data).toEqual({ roundOff: false, overReceiptTolerance: 0 });
    expect((await admin().get('/inventory/settings/approval-rules')).body.data).toMatchObject({ ownRights: { mr: true, quotationReview: true, qc: true, adjustment: true }, quotationReviewRequired: true, selfApproval: { po: false } });
    const enums = (await admin().get('/inventory/settings/enums')).body.data;
    expect(enums.itemTypes.map((o: { value: string }) => o.value)).toEqual(['paper', 'ink', 'films', 'packing', 'other']);
    // ERPNext's Stock Reconciliation and its purposes (increases and decreases are Stock Entries since 0232)
    expect(enums.adjustmentTypes).toEqual([{ value: 'correction', label: 'Stock Reconciliation' }, { value: 'opening', label: 'Opening Stock' }, { value: 'audit', label: 'Stock Reconciliation (stock count)' }]);
    expect(enums.units.map((o: { value: string }) => o.value)).toContain('Pcs');
    // The GST slabs, the platform's one list as { value, label } (BUYING-07: the screens keep no copy)
    expect(enums.gstRates).toEqual(GST_RATES.map((value) => ({ value, label: `${value}%` })));
    expect(enums.paymentTerms.find((o: { value: string }) => o.value === 'net_30')).toMatchObject({ label: 'Net 30 days' });
    expect(enums.transportModes.map((o: { value: string }) => o.value)).toEqual(['road', 'rail', 'air', 'sea', 'courier', 'other']);
    // The reasons are the Reasons master's (owner 2026-11-21): its starting lists while the company has none of its own;
    // what the platform gives itself (a reorder MR, an order increase) is not offered to pick
    const values = (list: { value: string }[]) => list.map((o) => o.value);
    expect(values(enums.adjustmentReasons)).toEqual(['damaged', 'lost', 'found', 'expired', 'correction', 'opening', 'transfer', 'audit', 'other']);
    expect(values(enums.varianceReasons)).toEqual(['transit_shortage', 'transit_damage', 'excess_supplied', 'counting_error', 'other']);
    expect(enums.mrPurposes).toEqual([
      { value: 'price_increase', label: 'Price increase expected', needsNote: false }, { value: 'bulk_discount', label: 'Bulk discount', needsNote: false },
      { value: 'safety_stock', label: 'Safety stock', needsNote: false }, { value: 'long_lead_time', label: 'Long lead time', needsNote: false }, { value: 'other', label: 'Other', needsNote: true },
    ]);
    expect(values(enums.supplementaryReasons)).toEqual(['wastage', 'other']);
    const gum = await opening('Gum', 20, 5, 'Kg', 'G1');
    const aging = (await admin().get('/inventory/reports/stock-aging')).body;
    expect(aging.message).toBe('Stock aging report generated');
    expect(aging.data.data[0]).toMatchObject({ itemName: 'Gum', stockId: lotIdOf({ storageLocationId: s.org.storeId, itemId: gum, batch: 'G1', stockType: 'unrestricted' }), itemId: L(gum), quantity: 20 });
    const summary = (await admin().get('/inventory/reports/stock-summary', { groupBy: 'item', location: L(s.org.storeId) })).body.data;
    expect(summary.data[0]).toMatchObject({ itemId: L(gum), itemName: 'Gum', totalQuantity: 20, totalValue: 100 });
  });

  test('stock transfers and material issues (S5b): their lists, counts, refusals in the current words; rights as the platform\'s', async () => {
    expect((await admin().get('/inventory/stock-transfers')).body.data).toMatchObject({ data: [], pagination: { total: 0 } });
    expect((await admin().get('/inventory/stock-transfers/counts')).body.data).toEqual({ total: 0, byStatus: { draft: 0, submitted: 0, cancelled: 0 } });
    expect((await admin().post('/inventory/stock-transfers', { toLocation: L(s.org.storeId), items: [] })).body).toMatchObject({ status: false, message: 'Add at least one line to move' });
    expect((await admin().post('/inventory/stock-transfers', { toLocation: L(s.org.storeId), items: [{ inventoryStock: '0123456789abcdef01234567', quantity: 1 }] })).body.message).toBe('A chosen stock row no longer exists. Reload and choose again.');
    expect((await admin().get('/inventory/material-issue/stats')).body.data).toMatchObject({ total: 0, pendingReturn: 0, todayCount: 0 });
    expect((await admin().get('/inventory/material-issue/0123456789abcdef01234567')).body).toMatchObject({ status: false, message: 'Material Issue not found' });
    expect((await admin().post('/inventory/material-issue/0123456789abcdef01234567/issue')).status).toBe(404);
    expect((await admin().get('/inventory/activity/issue/0123456789abcdef01234567')).status).toBe(404);
    const nobody = await userWith('Nobody', []);
    expect((await as(nobody).get('/inventory/stock')).body).toMatchObject({ status: false, message: 'You do not have permission for this action' });
    expect((await as(nobody).get('/inventory/settings/enums')).status).toBe(200);
    const reader = await userWith('Reader', ['stock_read']);
    expect((await as(reader).get('/inventory/stock')).status).toBe(200);
    expect((await as(reader).post('/inventory/reorder/rules', { itemType: 'other', itemName: 'X', unit: 'Pcs', reorderLevel: 1, reorderQty: 1 })).status).toBe(403);
    expect((await as(reader).get('/inventory/adjustments')).status).toBe(403);
  });
});

describe('the browser tests\' control endpoints (scripts/e2e-s2/stock.mjs)', () => {
  test('seed-stock / seed-item-stock post opening stock through the ledger, seed-bin makes a bin, set-setting maps or ignores', async () => {
    // The kit of scripts/e2e-s2-control.mjs, its dist modules read from src
    const dist: Record<string, unknown> = {
      './dist/modules/stock/stock-ledger.service.js': { StockLedgerService }, './dist/modules/masters/items.service.js': { ItemsService },
      './dist/core/org/org.service.js': { OrgService }, './dist/core/settings/settings.service.js': { SettingsService }, './dist/core/workflow/workflow.service.js': { WorkflowService },
      './dist/compat/inventory/shared.js': shared, './dist/compat/inventory/stock/lot-id.js': lotId, './dist/compat/inventory/stock/old-stock.js': oldStock,
    };
    const session = { bin: { id: L(s.org.storeId) }, org: { plantId: L(s.org.plantId) } };
    const kit = { requirePlatform: (p: string) => dist[p], schema, legacyId, platformId, session: () => session, tenantId: () => tenantId, asAdmin, get: (S: unknown) => app.get(S as never, { strict: false }) };
    const h = stockHandlers(kit);
    const { id } = await h['POST /seed-stock']({ itemName: 'Kraft paper', quantity: 60, rate: 10, unit: 'Kg', batchNumber: 'K1' });
    expect((await rowsOf('Kraft paper'))[0]).toMatchObject({ _id: id, quantity: 60, rate: 10, value: 600, batchNumber: 'K1' });
    await h['POST /seed-stock']({ itemName: 'Kraft paper', quantity: 5, rate: 10, unit: 'Kg', batchNumber: 'K2' });
    expect((await rowsOf('Kraft paper')).map((r) => r.quantity).sort()).toEqual([5, 60]);
    const item = (await rowsOf('Kraft paper'))[0].item;
    const more = await h['POST /seed-item-stock']({ item, itemName: 'Kraft paper', quantity: 4, rate: 10, unit: 'Kg', batchNumber: 'OPEN-1' });
    expect(more.id).toMatch(HEX);
    const binB = await h['POST /seed-bin']({});
    const q = await h['POST /seed-bin']({ locationType: 'quarantine' });
    expect(binB.name).toMatch(/^Test Store - A - \d+$/);
    expect((await admin().get('/inventory/locations')).body.data.find((l: { _id: string }) => l._id === q.id)).toMatchObject({ locationType: 'quarantine' });
    expect(await h['POST /set-setting']({ key: 'over_receipt_tolerance_percent', value: 10, category: 'procurement' })).toEqual({ key: 'over_receipt_tolerance_percent', value: 10, platformKey: 'receiving.over_receipt_percent' });
    expect(await h['POST /set-setting']({ key: 'require_batch_number', value: true })).toMatchObject({ value: true, platformKey: 'receiving.batch_required' });
    expect(await h['POST /set-setting']({ key: 'qc_allow_receiver', value: true })).toMatchObject({ ignored: true, why: expect.stringMatching(/role right \(grn_qc_own\)/) });
    // The adjustment threshold: an approval rule with no steps up to it (one at a time)
    expect((await h['POST /set-setting']({ key: 'adjustment_approval_threshold', value: 500 })).approvalRule).toMatchObject({ maxAmount: 500.01 });
    expect((await h['POST /set-setting']({ key: 'adjustment_approval_threshold', value: 100 })).approvalRule).toMatchObject({ maxAmount: 100.01 });
    const rules = await app.get(DbService).inContext({ tenantId, userId: null }, (ctx) => ctx.tx.execute<{ name: string; status: number }>("select name, status from approval_rules where doc_type = 'ADJ' order by created_at"));
    expect(rules.rows).toEqual([{ name: 'No approval up to 500', status: 0 }, { name: 'No approval up to 100', status: 1 }]);
    expect(await h['POST /set-setting']({ key: 'stock_aging_retest_days', value: 90 })).toMatchObject({ value: 90, platformKey: 'reports.stock_aging_retest_days' });
  });
});
