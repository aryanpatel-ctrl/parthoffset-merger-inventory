/**
 * The scheduler's daily stock check (the current app's integrity check #67): once a day, every lot against the sum of
 * its movements. A balance someone changed outside the ledger is counted (and logged); checked once per day only
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { SchedulerService } from '../src/integration/scheduler/scheduler.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';
import { allowInvariantBreaks } from './invariants';

allowInvariantBreaks(['stock-balance'], 'It changes a balance behind the ledger on purpose: the nightly check must find it');

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });

test('a lot whose balance differs from its movements is counted, once a day', async () => {
  const s = await buyingSetup(app, owner, http);
  await s.inT(async (ctx) => app.get(StockLedgerService).post(ctx, {
    lines: [{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, batch: 'D1', quantity: 100, rate: 10 }], reason: 'opening',
  }, { actor: await s.who('ravi') }), 'ravi');
  const scheduler = app.get(SchedulerService);
  const day = (n: number) => new Date(Date.UTC(2030, 0, n, 6));
  expect((await scheduler.runDue(day(1))).stockMismatches).toBe(0);
  // Changed outside the ledger (it never is: this is what the check is for)
  await owner.query(`update stock_balances set quantity = quantity + 1 where tenant_id = $1 and batch = 'D1'`, [s.t.tenantId]);
  // The same day: not checked again; the next day: found
  expect((await scheduler.runDue(day(1))).stockMismatches).toBe(0);
  expect((await scheduler.runDue(day(2))).stockMismatches).toBe(1);
});
