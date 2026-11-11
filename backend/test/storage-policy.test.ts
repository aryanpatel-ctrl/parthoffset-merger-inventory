/**
 * Storage policies, the two new places, and a process added to the ERP after a plant's routing was made (owner's
 * blueprint 2026-11-07). Places are real rows of a real plant, so what the rules refuse is proved on the database.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { OrgService } from '../src/core/org/org.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { ProcessMasterService } from '../src/modules/masters/process-master.service';
import { StoragePolicyService } from '../src/modules/stock/storage-policy.service';
import { OPERATION_KIND_LIST } from '../src/modules/masters/domain/operations';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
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

const policies = () => app.get(StoragePolicyService);
const place = (name: string, kind: string, plantId = s.t.ahd) => s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId, code: name.toUpperCase().replace(/\s+/g, '-'), name, kind }));
const save = (o: object) => s.inT((ctx) => policies().save(ctx, { plantId: s.t.ahd, itemId: s.t.ink, ...o }));
const applied = () => s.inT((ctx) => policies().of(ctx, { plantId: s.t.ahd, item: { id: s.t.ink, itemType: 'ink' } }));

describe('a storage policy', () => {
  test('a type\'s default and an item\'s own row read together, and the list names the places', async () => {
    const cold = await place('Cold room', 'store');
    await s.inT((ctx) => policies().save(ctx, { plantId: s.t.ahd, itemType: 'ink', receivingLocationId: s.t.store, storageConditions: 'Cool and dry' }));
    await save({ receivingLocationId: cold.id, allowedLocationIds: [cold.id, s.t.store] });
    expect(await applied()).toMatchObject({ receivingLocationId: cold.id, storageConditions: 'Cool and dry' });
    const list = await s.inT((ctx) => policies().list(ctx));
    expect(list.map((r) => [r.itemName ?? r.itemType, r.receivingLocationName])).toEqual([['ink', 'Main store'], ['Process Cyan', 'Cold room']]);
    expect(list[1].allowedLocationNames.sort()).toEqual(['Cold room', 'Main store']);
    expect(await s.inT((ctx) => policies().list(ctx, { search: 'cyan' }))).toHaveLength(1);
  });

  test('one live row: a second save changes it, in the audit log; removing keeps the row and frees the subject', async () => {
    const first = await save({ receivingLocationId: s.t.store });
    const again = await save({ receivingLocationId: s.t.store, storageConditions: 'Away from sunlight' });
    expect(again.id).toBe(first.id);
    const logged = (await owner.query(`select action, changes from change_log where doc_type = 'STORAGE_POLICY' and doc_id = $1 order by seq`, [first.id])).rows;
    expect(logged.map((l) => l.action)).toEqual(['create', 'update']);
    expect(logged[1].changes).toEqual([{ field: 'storageConditions', from: null, to: 'Away from sunlight' }]);
    await save({ receivingLocationId: s.t.store, storageConditions: 'Away from sunlight' });
    expect((await owner.query(`select 1 from change_log where doc_type = 'STORAGE_POLICY'`)).rowCount).toBe(2);

    await s.inT((ctx) => policies().remove(ctx, first.id));
    expect((await owner.query(`select status from material_storage_policies`)).rows).toEqual([{ status: 'deleted' }]);
    expect(await applied()).toMatchObject({ receivingLocationId: null });
    expect((await save({ storageConditions: 'Dry' })).id).not.toBe(first.id);
  });

  test('a place of another plant, an inactive one or the wrong kind is refused', async () => {
    const vapi = await place('Vapi store', 'store', s.t.vapi);
    const floor = await place('Floor', 'production');
    await expect(save({ receivingLocationId: vapi.id })).rejects.toThrow(/not an active location of this plant/);
    await expect(save({ receivingLocationId: floor.id })).rejects.toThrow(/received into a store/);
    await expect(save({ receivingLocationId: s.t.qc })).rejects.toThrow(/received into a store/);
    await expect(save({ allowedLocationIds: [s.t.qc] })).rejects.toThrow(/kept in a store or on the production floor/);
    await expect(save({ issueLocationId: s.t.qc })).rejects.toThrow(/issued from a store/);
    expect(await save({ issueLocationId: floor.id })).toMatchObject({ issueLocationId: floor.id });
    await s.inT((ctx) => app.get(OrgService).setStorageLocationStatus(ctx, floor.id, 0, 'Closed'));
    await expect(save({ issueLocationId: floor.id })).rejects.toThrow(/not an active location/);
  });

  test('floor figures need the item marked Floor: the mark stays on the item, kept once', async () => {
    const floor = { floorMin: 1, floorMax: 9, replenishFromLocationId: s.t.store };
    await expect(save(floor)).rejects.toThrow(/marked Store/);
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.ink, { stockSection: 'floor' }));
    expect(await save(floor)).toMatchObject({ floorMin: 1, floorMax: 9, replenishFromLocationId: s.t.store });
  });

  test('another company\'s rows are not seen: row security holds the new table', async () => {
    await save({ storageConditions: 'Dry' });
    const app2 = await owner.query(`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'material_storage_policies'`);
    expect(app2.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const seen = await s.inT((ctx) => ctx.tx.execute(`select count(*)::int as n from material_storage_policies` as never));
    expect((seen as unknown as { rows: { n: number }[] }).rows[0].n).toBe(1);
    await expect(owner.query(`insert into material_storage_policies (tenant_id, plant_id, item_id, item_type) values ($1, $2, $3, 'ink')`, [s.t.tenantId, s.t.ahd, s.t.ink])).rejects.toThrow(/one_subject/);
  });
});

describe('Dispatch and the Tooling store', () => {
  test('are places a plant can have, and a plain document can\'t post into them', async () => {
    const dispatch = await place('Dispatch bay', 'dispatch');
    const tooling = await place('Tool room', 'tooling');
    expect([dispatch.kind, tooling.kind]).toEqual(['dispatch', 'tooling']);
    await expect(save({ allowedLocationIds: [tooling.id] })).rejects.toThrow(/kept in a store/);
    const res = await http().get('/compat/admin/inventory/location').set('Authorization', `Bearer ${s.t.users.ravi.token}`);
    expect(JSON.stringify(res.body)).not.toMatch(/Dispatch bay|Tool room/);
  });
});

describe('a process added after the routing was made', () => {
  const stepsOf = async () => (await owner.query(`select seq, operation, required from routing_steps order by seq`)).rows;

  test('Gang separation gets its step in the floor\'s order when the Process Master first needs it, once; other steps stay as they were', async () => {
    const [{ id }] = (await owner.query(`insert into routings (tenant_id, plant_id) values ($1, $2) returning id`, [s.t.tenantId, s.t.ahd])).rows;
    const before = OPERATION_KIND_LIST.filter((k) => k !== 'gang_separation');
    for (const [i, operation] of before.entries()) await owner.query(`insert into routing_steps (tenant_id, routing_id, seq, operation, required) values ($1, $2, $3, $4, $5)`, [s.t.tenantId, id, i + 1, operation, operation === 'packing']);
    await s.inT((ctx) => app.get(ProcessMasterService).set(ctx, 'gang_separation', {}));
    const steps = await stepsOf();
    expect(steps.map((x) => x.operation)).toEqual(OPERATION_KIND_LIST);
    expect(steps.map((x) => x.seq)).toEqual(OPERATION_KIND_LIST.map((_, i) => i + 1));
    expect(steps.filter((x) => x.required).map((x) => x.operation)).toEqual(['packing']);
    await s.inT((ctx) => app.get(ProcessMasterService).set(ctx, 'gang_separation', {}));
    expect(await stepsOf()).toHaveLength(OPERATION_KIND_LIST.length);
  });
});
