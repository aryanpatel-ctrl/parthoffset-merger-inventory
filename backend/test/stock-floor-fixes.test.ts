/**
 * The stock audit's fixes (2026-11-28), on the database:
 *   STOCK-01 the floor top-up runs once the posting document has its status: a transfer being submitted is neither
 *            counted as coming nor given new lines
 *   STOCK-02 a top-up refused (here: an open draft at its 200-line limit) never undoes the posting that asked for it
 *   STOCK-03 a floor place switched off is never the floor a top-up fills
 *   STOCK-11 the storage policy's allowed places are kept by a transfer and a GRN (none listed: any place, as before)
 *   STOCK-06 one bin's stock rows carry the holds as the whole Stock Balance shares them
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { OrgService } from '../src/core/org/org.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../src/modules/stock/stock-transfer.service';
import { StoragePolicyService } from '../src/modules/stock/storage-policy.service';
import { FloorTopUpService } from '../src/modules/stock/floor-top-up.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { StockViewService } from '../src/compat/inventory/stock/stock-view.service';
import { scopesFor } from '../src/core/authz/authz';
import { buyingSetup, refusal, registerTestJob } from './fixtures/purchasing';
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

const ledger = () => app.get(StockLedgerService);
const transfers = () => app.get(StockTransferService);
const post = (lines: object[]) => s.inT((ctx) => ledger().post(ctx, { lines } as never), 'ravi');
const place = (code: string, name: string, kind: 'production' | 'store') => s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code, name, kind }));
const floorItem = async (name: string, floorId: string, floorMin: number, floorMax: number) => {
  const id = (await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name, hsnCode: '3215', gstRate: 18, stockSection: 'floor' }))).id;
  await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: id, issueLocationId: floorId, floorMin, floorMax, replenishFromLocationId: s.t.store }));
  return id;
};
const drafts = (itemId: string) => owner.query(`select t.id, d.number, t.to_location_id, l.quantity::float8 as q from stock_transfers t join documents d on d.id = t.id
  join stock_transfer_lines l on l.transfer_id = t.id where d.status = 'draft' and l.item_id = $1 order by d.created_at, l.line_no`, [itemId]).then((r) => r.rows);
const onHand = async (itemId: string, locationId: string) => (await s.inT((ctx) => ledger().balances(ctx, { itemId, storageLocationId: locationId }))).reduce((t, b) => t + b.quantity, 0);

describe('the floor top-up', () => {
  test('STOCK-01: submitting a top-up draft posts only its own lines; the floor still below its Min after it asks again for the rest', async () => {
    const floor = await place('FLOOR', 'Press floor', 'production');
    const magenta = await floorItem('Process Magenta', floor.id, 10, 20);
    // 5 on the floor, the store has only 3: a draft for the 3
    await post([{ movementType: 'opening', itemId: magenta, storageLocationId: s.t.store, quantity: 3, rate: 900 }, { movementType: 'opening', itemId: magenta, storageLocationId: floor.id, quantity: 5, rate: 900 }]);
    const [first] = await drafts(magenta);
    expect(first).toMatchObject({ to_location_id: floor.id, q: 3 });
    // 50 more come into the store; the store keeper moves the draft
    await post([{ movementType: 'opening', itemId: magenta, storageLocationId: s.t.store, quantity: 50, rate: 900 }]);
    const { transfer } = await s.inT((ctx) => transfers().submit(ctx, first.id), 'ravi');
    // Its lines as made (before: the lines of a new ask were added to it while it posted)
    expect([transfer.status, transfer.lines.map((l) => l.quantity)]).toEqual(['submitted', [3]]);
    expect(await onHand(magenta, floor.id)).toBe(8);
    // 8 is below the Min of 10: a new draft up to the Max (before: the transfer being submitted counted as coming too)
    expect((await drafts(magenta)).map((d) => d.q)).toEqual([12]);
  });

  test('STOCK-02: a top-up the transfer refuses is left out; the floor posting that asked for it is kept', async () => {
    const floor = await place('FLOOR', 'Press floor', 'production');
    const magenta = await floorItem('Process Magenta', floor.id, 10, 20);
    await post([{ movementType: 'opening', itemId: magenta, storageLocationId: s.t.store, quantity: 10, rate: 900 }, { movementType: 'opening', itemId: magenta, storageLocationId: floor.id, quantity: 5, rate: 900 }]);
    const [open] = await drafts(magenta);
    // The open top-up draft at its limit of 200 lines
    await owner.query(`insert into stock_transfer_lines (tenant_id, transfer_id, line_no, item_id, storage_location_id, batch, stock_type, quantity)
      select $1, $2, n, $3, $4, '', 'unrestricted', 0.001 from generate_series(2, 200) n`, [s.t.tenantId, open.id, magenta, s.t.store]);
    const black = await floorItem('Process Black', floor.id, 2, 5);
    await post([{ movementType: 'opening', itemId: black, storageLocationId: s.t.store, quantity: 10, rate: 800 }, { movementType: 'opening', itemId: black, storageLocationId: floor.id, quantity: 3, rate: 800 }]);
    // Black used below its Min: its ask would go on the full draft and is refused there; the use itself is posted
    expect(await refusal(post([{ movementType: 'issue', itemId: black, storageLocationId: floor.id, quantity: 2 }]))).toBeNull();
    expect(await onHand(black, floor.id)).toBe(1);
    expect(await drafts(black)).toEqual([]);
    expect((await owner.query('select count(*)::int as n from stock_transfer_lines where transfer_id = $1', [open.id])).rows[0].n).toBe(200);
  });

  test('STOCK-03: the policy\'s floor switched off: the top-up fills the plant\'s active floor, and the posting goes through', async () => {
    const floor = await place('FLOOR', 'Press floor', 'production');
    const old = await place('FLOOR-OLD', 'Old floor', 'production');
    const magenta = await floorItem('Process Magenta', old.id, 4, 10);
    await owner.query('update storage_locations set status = 0 where id = $1', [old.id]);
    await post([{ movementType: 'opening', itemId: magenta, storageLocationId: s.t.store, quantity: 20, rate: 900 }, { movementType: 'opening', itemId: magenta, storageLocationId: floor.id, quantity: 1, rate: 900 }]);
    expect((await drafts(magenta)).map((d) => [d.to_location_id, d.q])).toEqual([[floor.id, 9]]);
  });
});

describe('the storage policy\'s allowed places', () => {
  test('STOCK-11: a transfer into a place the item\'s policy does not allow is refused; an item with no list goes anywhere', async () => {
    const second = await place('STORE2', 'Second store', 'store');
    await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: s.t.ink, allowedLocationIds: [s.t.store] }));
    await post([{ movementType: 'opening', itemId: s.t.ink, storageLocationId: s.t.store, quantity: 5, rate: 450 }, { movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 100, rate: 4 }]);
    const move = (itemId: string, quantity: number) => s.inT(async (ctx) => transfers().create(ctx, { plantId: s.t.ahd, purpose: 'transfer', fromLocationId: s.t.store, toLocationId: second.id, lines: [{ itemId, storageLocationId: s.t.store, quantity }] }, await s.who('ravi')), 'ravi');
    expect(await refusal(move(s.t.ink, 2))).toBe('Line 1: "Process Cyan" is not kept in Second store. Its Storage Policy allows only Main store.');
    expect((await move(s.t.paper, 10)).status).toBe('draft');
  });

  test('STOCK-11: a GRN puts goods only where the item\'s policy allows them', async () => {
    const second = await place('STORE2', 'Second store', 'store');
    await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: s.t.ink, allowedLocationIds: [s.t.store] }));
    const { po } = await s.sentPo();
    const [paper, ink] = po.lines;
    const receive = (storageLocationId: string, lines: object[]) => s.inT(async (ctx) => app.get(GrnService).create(ctx, { poId: po.id, storageLocationId, lines } as never, await s.who('sunil')), 'sunil');
    expect(await refusal(receive(second.id, [{ poLineId: paper.id, quantity: 100 }, { poLineId: ink.id, quantity: 1 }])))
      .toBe('Process Cyan: "Process Cyan" is not kept in Second store. Its Storage Policy allows only Main store.');
    // Paper lists no places: any store
    expect((await receive(second.id, [{ poLineId: paper.id, quantity: 100 }])).status).toBe('draft');
    expect((await receive(s.t.store, [{ poLineId: ink.id, quantity: 1 }])).status).toBe('draft');
  });

  test('STOCK-11: a floor item with allowed places and no issue place is topped up on its allowed floor, not the plant\'s first', async () => {
    await place('FLOOR-A', 'Press floor A', 'production');
    const b = await place('FLOOR-B', 'Press floor B', 'production');
    const id = (await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Process Yellow', hsnCode: '3215', gstRate: 18, stockSection: 'floor' }))).id;
    await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: id, allowedLocationIds: [s.t.store, b.id], floorMin: 4, floorMax: 10, replenishFromLocationId: s.t.store }));
    await post([{ movementType: 'opening', itemId: id, storageLocationId: s.t.store, quantity: 20, rate: 900 }, { movementType: 'opening', itemId: id, storageLocationId: b.id, quantity: 1, rate: 900 }]);
    expect((await drafts(id)).map((d) => [d.to_location_id, d.q])).toEqual([[b.id, 9]]);
  });

  test('STOCK-11: a floor item whose allowed places hold no floor place has no floor: a job\'s floor supply leaves it, never refused', async () => {
    await place('FLOOR-A', 'Press floor A', 'production');
    const id = (await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Process Yellow', hsnCode: '3215', gstRate: 18, stockSection: 'floor' }))).id;
    await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: id, allowedLocationIds: [s.t.store], replenishFromLocationId: s.t.store }));
    await post([{ movementType: 'opening', itemId: id, storageLocationId: s.t.store, quantity: 20, rate: 900 }]);
    // Before: its floor was the plant's first, which its policy refuses, and the job submit stopped there
    const made = await s.inT((ctx) => app.get(FloorTopUpService).requestForJob(ctx, s.t.ahd, 'JOB-1', [{ itemId: id, itemName: 'Process Yellow', uom: 'kg', quantity: 5 }]), 'ravi');
    expect(made).toEqual([]);
    expect(await drafts(id)).toEqual([]);
  });
});

describe('one bin\'s stock rows (STOCK-06)', () => {
  test('the holds are shared over the item\'s every lot first: a bin whose lot is free shows it free', async () => {
    const second = await place('STORE2', 'Second store', 'store');
    await post([{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 4000, rate: 4 }]);
    // An approved MR holds 3000 of the paper: all of it fits on the main store's lot
    await s.approvedMr();
    await post([{ movementType: 'opening', itemId: s.t.paper, storageLocationId: second.id, quantity: 500, rate: 4, batch: 'LATER' }]);
    const view = app.get(StockViewService);
    const scope = scopesFor(await s.who('ravi'), 'stock_read');
    const whole = await s.inT((ctx) => view.lots(ctx, scope, { itemIds: [s.t.paper] }));
    const bin = await s.inT((ctx) => view.lots(ctx, scope, { storageLocationId: second.id }));
    const inWhole = whole.lots.find((l) => l.storageLocationId === second.id);
    expect([whole.lots.find((l) => l.storageLocationId === s.t.store)?.reserved, inWhole?.reserved]).toEqual([3000, 0]);
    expect(bin.lots.map((l) => [l.batch, l.quantity, l.reserved])).toEqual([[inWhole?.batch, inWhole?.quantity, inWhole?.reserved]]);
    expect(bin.lots[0].available).toBe(inWhole?.available);
  });
});
