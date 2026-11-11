/**
 * Planning policies on the database (phase 1, owner 2026-11-06): the reorder table grown into the one record of how an
 * item is planned and bought. A row that isn't a company-wide rule of one item, in force today, is no reorder level;
 * what applies to an item is read in one place; the database itself refuses what the rules refuse.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { ItemsService } from '../src/modules/masters/items.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PlanningPolicyService } from '../src/modules/stock/planning-policy.service';
import { ReorderService } from '../src/modules/stock/reorder.service';
import { PlanningService } from '../src/modules/planning/planning.service';
import { policyRowOf } from '../src/modules/stock/planning-policy.service';
import { materialPlanningPolicies } from '../src/db/schema';
import { Principal } from '../src/core/authz/authz';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const row = (o: Record<string, unknown>) => {
  const cols = Object.keys(o);
  return owner.query(`insert into material_planning_policies (tenant_id, company_id, ${cols.join(', ')}) values ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')})`, [s.t.tenantId, s.t.companyId, ...Object.values(o)]);
};
const levels = async () => (await s.inT((ctx) => app.get(ReorderService).listRules(ctx, 'all'))).rows.map((r) => r.itemId);
const lot = () => s.inT((ctx) => app.get(MrService).lotOf(ctx, s.t.companyId, s.t.ink));
const policy = (plantId: string | null = null) => s.inT((ctx) => app.get(PlanningPolicyService).of(ctx, { companyId: s.t.companyId, plantId, item: { id: s.t.ink, itemType: 'ink' } }));

describe('what is a reorder level', () => {
  test('a company-wide row of one item with a reorder point, in force today', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 20 });
    expect(await levels()).toEqual([s.t.ink]);
  });
  test('a version waiting for its date, one ended, a plant\'s row and a type default are not', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 20, effective_from: inDays(5) });
    await row({ item_id: s.t.paper, reorder_point: 5, reorder_qty: 20, effective_from: inDays(-9), effective_to: inDays(-1) });
    await row({ item_id: s.t.paper, reorder_point: 5, reorder_qty: 20, plant_id: s.t.ahd });
    await row({ item_type: 'ink', moq: 10 });
    expect(await levels()).toEqual([]);
  });
  test('two versions of one item read as one level, the one in force', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 20, effective_from: inDays(-9), effective_to: inDays(-1) });
    await row({ item_id: s.t.ink, reorder_point: 7, reorder_qty: 20 });
    await row({ item_id: s.t.ink, reorder_point: 9, reorder_qty: 20, effective_from: inDays(5) });
    expect((await s.inT((ctx) => app.get(ReorderService).listRules(ctx, 'all'))).rows.map((r) => r.reorderLevel)).toEqual([7]);
  });
});

describe('how an item is bought', () => {
  test('no policy: the item\'s own pack and no MOQ, as before', async () => {
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.ink, { attributes: { packing: '20' } }));
    expect(await lot()).toMatchObject({ pack: 20, reorderQty: null, moq: null });
  });
  test('the policy\'s pack and MOQ come first; a shade\'s reorder quantity keeps the ink default\'s pack', async () => {
    await row({ item_type: 'ink', pack_multiple: 200, moq: 50 });
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 20 });
    expect(await lot()).toMatchObject({ pack: 200, moq: 50, reorderQty: 20 });
  });
  test('a plant\'s own row counts at that plant only', async () => {
    await row({ item_id: s.t.ink, moq: 1 });
    await row({ item_id: s.t.ink, moq: 2, plant_id: s.t.vapi });
    expect((await policy(s.t.vapi)).moq).toBe(2);
    expect((await policy(s.t.ahd)).moq).toBe(1);
    expect((await policy()).moq).toBe(1);
  });
});

describe('the Buying List follows the whole policy, on an item with a reorder level too', () => {
  const low = async () => (await s.inT((ctx) => app.get(ReorderService).low(ctx, 'all'))).rows.find((r) => r.itemId === s.t.ink);
  /** Material Planning's proposals for the ink (what replaced the Buying List's MR) */
  const planned = async () => (await s.inT((ctx) => app.get(PlanningService).run(ctx, { companyId: s.t.companyId }), 'nita')).proposals.filter((p) => p.itemId === s.t.ink);

  test('no pack or MOQ in any policy: the reorder quantity, as before', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30 });
    expect((await low())?.suggestedQty).toBe(30);
  });
  test('the ink default\'s pack rounds the suggestion up to whole packs', async () => {
    await row({ item_type: 'ink', pack_multiple: 20 });
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30 });
    expect((await low())?.suggestedQty).toBe(40);
  });
  test('the MOQ lifts it, then the pack rounds it', async () => {
    await row({ item_type: 'ink', pack_multiple: 20, moq: 50 });
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30 });
    expect((await low())?.suggestedQty).toBe(60);
  });
  test('Min-Max fills to the Max, then the pack rounds up: the Min is the reorder point', async () => {
    await row({ item_type: 'ink', pack_multiple: 20, lot_sizing: 'min_max' });
    await row({ item_id: s.t.ink, reorder_point: 5, max_stock: 50 });
    expect((await low())?.suggestedQty).toBe(60);
  });
  test('Material Planning proposes the same Min-Max quantity the list shows', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, max_stock: 35, lot_sizing: 'min_max' });
    expect((await low())?.suggestedQty).toBe(35);
    expect((await planned()).map((p) => [p.action, p.quantity])).toEqual([['buy', 35]]);
  });
  test('lot for lot buys only the gap to the level', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30, lot_sizing: 'lot_for_lot' });
    expect((await low())?.suggestedQty).toBe(5);
  });
  test('a level raised to the Max is refused on the reorder route too', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30, max_stock: 40 });
    const [{ id }] = (await owner.query(`select id from material_planning_policies where item_id = $1`, [s.t.ink])).rows;
    await expect(s.inT((ctx) => app.get(ReorderService).updateRule(ctx, undefined, id, { reorderLevel: 40, reorderQty: 30 }))).rejects.toThrow(/must be above the reorder point/);
  });
  test('the database itself refuses a lot sizing it doesn\'t know, a Max on a type and a Max under the Min', async () => {
    await expect(row({ item_id: s.t.ink, lot_sizing: 'weekly' })).rejects.toThrow(/material_planning_policies_lot_sizing/);
    await expect(row({ item_type: 'ink', max_stock: 40 })).rejects.toThrow(/material_planning_policies_max/);
    await expect(row({ item_id: s.t.ink, reorder_point: 50, max_stock: 40 })).rejects.toThrow(/material_planning_policies_max_above_min/);
    await expect(row({ item_id: s.t.ink, review_method: 'sometimes' })).rejects.toThrow(/material_planning_policies_review/);
  });
  test('the new figures are kept through a version: a change of the reorder level keeps the Max and the lot sizing', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30, max_stock: 40, lot_sizing: 'min_max', review_method: 'periodic', review_days: 7, effective_from: inDays(-3) });
    const [{ id }] = (await owner.query(`select id from material_planning_policies where item_id = $1`, [s.t.ink])).rows;
    await s.inT((ctx) => app.get(ReorderService).updateRule(ctx, undefined, id, { reorderLevel: 6, reorderQty: 30 }));
    expect(await policy()).toMatchObject({ reorderPoint: 6, maxStock: 40, lotSizing: 'min_max', reviewMethod: 'periodic', reviewDays: 7 });
  });
  test('the lead time the item leaves empty comes from the ink default, and the row shows it', async () => {
    await row({ item_type: 'ink', lead_time_days: 10 });
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30 });
    expect((await low())?.leadTimeDays).toBe(10);
  });
  test('Material Planning proposes the pack quantity, ordered today and needed in that lead time', async () => {
    await row({ item_type: 'ink', pack_multiple: 20, lead_time_days: 10 });
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 30 });
    const [buy] = await planned();
    expect([buy.action, buy.quantity, buy.requiredBy, buy.orderBy]).toEqual(['buy', 40, inDays(10), inDays(0)]);
  });
});

describe('the database refuses it too', () => {
  const refused = (o: Record<string, unknown>) => expect(row(o)).rejects.toThrow();
  test('a reorder point on a whole type', () => refused({ item_type: 'ink', reorder_point: 5 }));
  test('both an item and a type, or neither', async () => { await refused({ item_id: s.t.ink, item_type: 'ink' }); await refused({ moq: 5 }); });
  test('an unknown buying type, a pack of 0, an end before the start', async () => {
    await refused({ item_id: s.t.ink, buying_type: 'whenever' });
    await refused({ item_id: s.t.ink, pack_multiple: 0 });
    await refused({ item_id: s.t.ink, effective_from: inDays(2), effective_to: inDays(1) });
  });
  test('two live rows of one item and plant starting the same day; a removed one leaves the date free', async () => {
    await row({ item_id: s.t.ink, moq: 1 });
    await refused({ item_id: s.t.ink, moq: 2 });
    await row({ item_id: s.t.ink, moq: 2, plant_id: s.t.ahd });
    await owner.query(`update material_planning_policies set status = 'deleted' where plant_id is null`);
    await row({ item_id: s.t.ink, moq: 3 });
  });
});

describe('saving a policy', () => {
  const policies = () => app.get(PlanningPolicyService);
  const everyone = () => ({ grants: [{ permission: 'stock_update', companyId: s.t.companyId, plantId: null }] }) as unknown as Principal;
  const save = (o: Record<string, unknown>, who: Principal = everyone()) => s.inT((ctx) => policies().save(ctx, who, { companyId: s.t.companyId, itemId: s.t.ink, effectiveFrom: inDays(0), ...o }));
  const rows = () => s.inT(async (ctx) => (await ctx.tx.select().from(materialPlanningPolicies)).map(policyRowOf));
  const on = async (date: string) => (await s.inT((ctx) => policies().of(ctx, { companyId: s.t.companyId, item: { id: s.t.ink, itemType: 'ink' }, on: date }))).moq;

  test('a later start closes the old row the day before; both stay, each in force on its own dates', async () => {
    await save({ moq: 1 });
    await save({ moq: 2, effectiveFrom: inDays(10) });
    expect((await rows()).map((r) => [r.moq, r.effectiveFrom, r.effectiveTo]).sort()).toEqual([[1, inDays(0), inDays(9)], [2, inDays(10), null]]);
    expect([await on(inDays(9)), await on(inDays(10))]).toEqual([1, 2]);
  });

  test('on its own start day a change corrects the row: no second row, and the audit keeps the old value', async () => {
    const made = await save({ moq: 1 });
    const again = await save({ moq: 3 });
    expect(again.id).toBe(made.id);
    expect((await rows()).map((r) => r.moq)).toEqual([3]);
    const logged = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [made.id])).rows;
    expect(JSON.stringify(logged)).toContain('"from":1');
  });

  test('a start in the past, or dates over another version, are refused', async () => {
    await expect(save({ moq: 1, effectiveFrom: inDays(-1) })).rejects.toThrow(/past/);
    await save({ moq: 1 });
    await save({ moq: 2, effectiveFrom: inDays(10) });
    await expect(save({ moq: 3, effectiveFrom: inDays(5) })).rejects.toThrow(/overlap/);
  });

  test('a type default and a plant\'s row are separate from the item\'s: none closes another', async () => {
    await save({ moq: 1 });
    await save({ itemId: null, itemType: 'ink', moq: 2, effectiveFrom: inDays(3) });
    await save({ plantId: s.t.ahd, moq: 3, effectiveFrom: inDays(3) });
    expect((await rows()).filter((r) => r.effectiveTo)).toEqual([]);
  });

  test('a Vapi-only user can change Vapi, not Ahmedabad and not the whole company', async () => {
    const vapi = { grants: [{ permission: 'stock_update', companyId: s.t.companyId, plantId: s.t.vapi }] } as unknown as Principal;
    await expect(save({ moq: 1, plantId: s.t.ahd }, vapi)).rejects.toThrow(/right/);
    await expect(save({ moq: 1 }, vapi)).rejects.toThrow(/right/);
    expect((await save({ moq: 1, plantId: s.t.vapi }, vapi)).moq).toBe(1);
  });

  test('another company\'s plant, an unknown supplier and finished goods are refused', async () => {
    await expect(save({ moq: 1, preferredSupplierId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow(/supplier/i);
    await expect(save({ moq: 1, plantId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow(/plant/i);
    await expect(save({ itemId: null, itemType: 'finished', moq: 1 })).rejects.toThrow(/item type/i);
  });

  test('two saves at the same moment leave one row', async () => {
    await Promise.all([save({ moq: 1 }), save({ moq: 2 })]);
    expect(await rows()).toHaveLength(1);
  });

  test('removed: it no longer applies, and it stays in the history', async () => {
    const made = await save({ moq: 1 });
    await s.inT((ctx) => policies().remove(ctx, everyone(), made.id));
    expect(await on(inDays(0))).toBeNull();
    expect((await s.inT((ctx) => policies().list(ctx, 'all', { itemId: s.t.ink, history: true }))).map((r) => r.status)).toEqual(['deleted']);
    expect(await s.inT((ctx) => policies().list(ctx, 'all', { itemId: s.t.ink }))).toEqual([]);
  });

  test('the list says the item, the plant and the supplier by name', async () => {
    await save({ moq: 1, plantId: s.t.ahd, preferredSupplierId: s.t.local });
    expect((await s.inT((ctx) => policies().list(ctx, 'all', {})))[0]).toMatchObject({ itemName: 'Process Cyan', plantName: 'Ahmedabad', preferredSupplierName: expect.any(String), moq: 1 });
  });

  test('editing a reorder level that started before today makes a new version, the old one kept', async () => {
    await row({ item_id: s.t.ink, reorder_point: 5, reorder_qty: 20, lead_time_days: 3, effective_from: inDays(-9) });
    const [{ id }] = (await owner.query(`select id from material_planning_policies`)).rows;
    const edited = await s.inT((ctx) => app.get(ReorderService).updateRule(ctx, undefined, id, { reorderLevel: 8 }));
    expect(edited).toMatchObject({ reorderLevel: 8, reorderQty: 20, leadTimeDays: 3 });
    expect((await rows()).map((r) => [r.reorderPoint, r.effectiveTo]).sort()).toEqual([[5, inDays(-1)], [8, null]]);
  });
});
