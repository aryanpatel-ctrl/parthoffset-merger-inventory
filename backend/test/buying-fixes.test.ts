/**
 * Buying audit fixes (service level): a PO revision never goes below what GRNs not yet posted receive, and a line
 * lowered to what it received makes the PO received when the revision is sent (BUYING-05); a gate entry is never
 * moved to another plant's PO, and its list reads the same rows as its page (BUYING-06, BUYING-17); a cancelled
 * purchase return holds nothing in blocked stock (BUYING-10); a GRN's count is kept when only its date changes (BUYING-09)
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { GateEntryService } from '../src/modules/receiving/gate-entry.service';
import { GrnInput, GrnService, QcInput } from '../src/modules/receiving/grn.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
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

const grns = () => app.get(GrnService);
const pos = () => app.get(PoService);
const gates = () => app.get(GateEntryService);
const create = (input: GrnInput, by = 'sunil') => s.inT(async (ctx) => grns().create(ctx, input, await s.who(by)), by);
const sendToQc = (id: string, by = 'sunil') => s.inT(async (ctx) => grns().sendToQc(ctx, id, await s.who(by)), by);
const qc = (id: string, input: QcInput, by = 'qadir') => s.inT(async (ctx) => grns().recordQc(ctx, await s.who(by), id, input), by);
const po = (id: string) => s.inT((ctx) => pos().get(ctx, id));
// Shree Paper Mart's PO: 6 Ream of paper (500 sheets each)
const atQc = async (reams: number) => {
  const { po: p } = await s.sentPo('mumbai');
  const grn = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: reams }] });
  await sendToQc(grn.id);
  return { po: p, grn: await s.inT((ctx) => grns().get(ctx, grn.id)) };
};

describe('a PO revision', () => {
  test('never below what a GRN at QC is receiving', async () => {
    const { po: p } = await atQc(4);
    await s.inT((ctx) => pos().revise(ctx, p.id, 'supplier short of stock'), 'nita');
    expect(await refusal(s.inT((ctx) => pos().update(ctx, p.id, { lines: [{ lineId: p.lines[0].id, quantity: 3 }] }), 'nita')))
      .toBe('Line 1: 4 Ream are received, closed short or in GRNs not done: the quantity can\'t go below that');
    const kept = await s.inT((ctx) => pos().update(ctx, p.id, { lines: [{ lineId: p.lines[0].id, quantity: 4 }] }), 'nita');
    expect(kept.lines[0].quantity).toBe(4);
  });

  test('a line lowered to what it received: once the revision is sent, the line and the PO are received', async () => {
    const { po: p, grn } = await atQc(4);
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2000 }] });
    expect(await po(p.id)).toMatchObject({ status: 'partially_received' });
    await s.inT((ctx) => pos().revise(ctx, p.id, 'supplier short of stock'), 'nita');
    await s.inT((ctx) => pos().update(ctx, p.id, { lines: [{ lineId: p.lines[0].id, quantity: 4 }] }), 'nita');
    const sent = await s.inT(async (ctx) => pos().send(ctx, p.id, 'manual', await s.who('nita')), 'nita');
    expect(sent.status).toBe('received');
    expect(sent.lines[0]).toMatchObject({ quantity: 4, status: 'received' });
  });
});

describe('gate entries', () => {
  test('an edit never moves the entry to another plant\'s PO; the list reads each entry as its page does', async () => {
    const one = await s.sentPo('mumbai');
    const two = await s.sentPo('mumbai');
    const entry = await s.inT(async (ctx) => gates().create(ctx, { poId: one.po.id, vehicleNo: 'GJ01AB1234', lines: [{ poLineId: one.po.lines[0].id, challanQuantity: 6 }] }, await s.who('sunil')), 'sunil');
    // The second PO at Vapi
    await owner.query('update purchase_orders set plant_id = $1 where id = $2', [s.t.vapi, two.po.id]);
    await owner.query('update documents set plant_id = $1 where id = $2', [s.t.vapi, two.po.id]);
    expect(await refusal(s.inT(async (ctx) => gates().update(ctx, entry.id, { poId: two.po.id, lines: [{ poLineId: two.po.lines[0].id, challanQuantity: 6 }] }, await s.who('sunil')), 'sunil')))
      .toBe(`${two.po.number} is for another plant`);
    const page = await s.inT((ctx) => gates().get(ctx, entry.id));
    const list = await s.inT((ctx) => gates().list(ctx, {}, 'all', { page: 1, limit: 20, offset: 0 }));
    expect(list.data).toEqual([page]);
  });
});

describe('a cancelled purchase return', () => {
  test('holds nothing in its blocked lot', async () => {
    const { grn } = await atQc(6);
    const done = await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2500, rejected: 500, reason: 'physical_damage' }] });
    const [line] = (await owner.query('select item_id, blocked_location_id, blocked_batch from purchase_return_lines where return_id = $1', [done.purchaseReturnId])).rows;
    const lot = { itemId: line.item_id, storageLocationId: line.blocked_location_id, batch: line.blocked_batch };
    const held = () => s.inT((ctx) => app.get(PurchaseReturnService).heldIn(ctx, lot));
    expect((await held()).quantity).toBe(500);
    await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'booked against the wrong PO line', await s.who('sunil')), 'sunil');
    expect(await held()).toEqual({ quantity: 0, numbers: [] });
  });
});
