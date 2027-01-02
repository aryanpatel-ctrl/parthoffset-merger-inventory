/**
 * Stock attacks the platform's own stock tests do not already make (the current app's break/stock):
 *   ST1 an issue, a transfer, a scrap and an issue slip of 6 each racing on one lot of 10: at most one wins
 *   ST2 two back-dated issues that each fit alone but not together, posted at once: one is refused
 *   ST3 an expired lot is never issued: an issue slip passes it by, an issue naming it is refused
 *   ST4 after all of that, every lot's balance (quantity and value) is the sum of its movements
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { OrgService } from '../../src/core/org/org.service';
import { MaterialIssueService } from '../../src/modules/stock/material-issue.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { StockLedgerService } from '../../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../../src/modules/stock/stock-transfer.service';
import { buyingSetup, inDays, registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';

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
const post = (lines: object[], postingDate?: string) => s.inT(async (ctx) => ledger().post(ctx, { lines: lines as never, reason: 'attack', ...(postingDate ? { postingDate } : {}) }, { actor: await s.who('ravi') }), 'ravi');
const opening = (batch: string, quantity: number, more: object = {}, postingDate?: string) => post([{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, batch, quantity, rate: 10, ...more }], postingDate);
const issue = (batch: string, quantity: number, postingDate?: string) => post([{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, batch, quantity }], postingDate);
const qtyOf = async (batch: string) => s.inT(async (ctx) => (await ledger().balances(ctx, { itemId: s.t.paper })).filter((b) => b.batch === batch).reduce((n, b) => n + b.quantity, 0));
const won = (r: PromiseSettledResult<unknown>[]) => r.filter((x) => x.status === 'fulfilled').length;
/** Every balance of the tenant that is not the sum of its movements (quantity, or value to the paisa) */
const drift = async () => (await owner.query(`
  with m as (select storage_location_id, item_id, batch, stock_type, sum(quantity) q, sum(value) v from stock_movements where tenant_id = $1 group by 1, 2, 3, 4)
  select coalesce(b.item_id, m.item_id) item, coalesce(b.batch, m.batch) batch, coalesce(b.stock_type, m.stock_type) type, b.quantity bq, m.q mq, b.value bv, m.v mv
  from stock_balances b full join m on m.storage_location_id = b.storage_location_id and m.item_id = b.item_id and m.batch = b.batch and m.stock_type = b.stock_type and b.tenant_id = $1
  where (b.tenant_id = $1 or b.tenant_id is null) and (coalesce(b.quantity, 0) <> coalesce(m.q, 0) or abs(coalesce(b.value, 0) - coalesce(m.v, 0)) >= 0.01)`, [s.t.tenantId])).rows;

describe('stock under attack', () => {
  test('ST1 an issue, a transfer, a scrap and an issue slip of 6 each racing on one lot of 10: at most one wins, never below 0', async () => {
    await opening('L10', 10);
    const press = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'PRESS', name: 'Press side', kind: 'store' }));
    const transfers = app.get(StockTransferService);
    const line = { itemId: s.t.paper, storageLocationId: s.t.store, batch: 'L10', quantity: 6 };
    const move = await s.inT(async (ctx) => transfers.create(ctx, { purpose: 'transfer', toLocationId: press.id, lines: [line] }, await s.who('ravi')), 'ravi');
    const scrap = await s.inT(async (ctx) => transfers.create(ctx, { purpose: 'scrap', reason: 'water damage', lines: [line] }, await s.who('ravi')), 'ravi');
    const mr = await s.approvedMr();
    const full = await s.inT((ctx) => app.get(MrService).get(ctx, mr.id));
    const issues = app.get(MaterialIssueService);
    const slip = await s.inT(async (ctx) => issues.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: full.lines[0].id, quantity: 6 }] }, await s.who('ravi')), 'ravi');
    const all = await Promise.allSettled([
      issue('L10', 6),
      s.inT(async (ctx) => transfers.submit(ctx, move.id, await s.who('ravi')), 'ravi'),
      s.inT(async (ctx) => transfers.submit(ctx, scrap.id, await s.who('ravi')), 'ravi'),
      s.inT(async (ctx) => issues.issue(ctx, slip.id, await s.who('ravi')), 'ravi'),
    ]);
    expect(won(all)).toBe(1);
    const inStore = await s.inT(async (ctx) => (await ledger().balances(ctx, { itemId: s.t.paper })).filter((b) => b.batch === 'L10' && b.location === 'Main store').reduce((n, b) => n + b.quantity, 0));
    expect(inStore).toBe(4);
    // 4 are left; moved to the press side, the 6 are a part of the pallet with its own number (2027-01-01)
    expect([await qtyOf('L10'), await qtyOf('L10-A')]).toEqual([4, all[1].status === 'fulfilled' ? 6 : 0]);
    expect(await drift()).toEqual([]);
  });

  test('ST2 two back-dated issues that each fit alone but not together, posted at once: one is refused', async () => {
    await opening('B1', 10, {}, inDays(-6));
    const both = await Promise.allSettled([issue('B1', 7, inDays(-3)), issue('B1', 7, inDays(-2))]);
    expect(won(both)).toBe(1);
    expect(await qtyOf('B1')).toBe(3);
    // And one dated before the goods came in is refused, though there is stock now
    expect(await issue('B1', 1, inDays(-7)).then(() => 'posted', (e: Error) => e.message)).toMatch(/./);
    expect(await qtyOf('B1')).toBe(3);
    expect(await drift()).toEqual([]);
  });

  test('ST3 an expired lot is never issued: the issue slip passes it by, an issue naming it is refused', async () => {
    const old = await opening('OLD', 50, { expiryDate: inDays(-1) }).then(() => true, () => false);
    await opening('NEW', 50, { expiryDate: inDays(300) });
    // Opening stock of an already expired lot is taken (it was counted in the store): so the attack is made
    expect(old).toBe(true);
    {
      expect(await issue('OLD', 5).then(() => 'posted', (e: Error) => e.message)).not.toBe('posted');
      const mr = await s.approvedMr();
      const full = await s.inT((ctx) => app.get(MrService).get(ctx, mr.id));
      const issues = app.get(MaterialIssueService);
      const slip = await s.inT(async (ctx) => issues.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: full.lines[0].id, quantity: 20 }] }, await s.who('ravi')), 'ravi');
      const done = await s.inT(async (ctx) => issues.issue(ctx, slip.id, await s.who('ravi')), 'ravi');
      expect(done.lines[0].lots.map((l: { batch: string }) => l.batch)).toEqual(['NEW']);
      expect(await qtyOf('OLD')).toBe(50);
    }
    expect(await drift()).toEqual([]);
  });
});
