/**
 * The stock aging report on 60,000 movements, called directly (its database error, if any, printed whole) and timed
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { ItemsService } from '../../src/modules/masters/items.service';
import { StockLedgerService } from '../../src/modules/inventory/stock-ledger.service';
import { StockReportsService } from '../../src/modules/reports/stock-reports.service';
import { buyingSetup, registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });

test('stock aging on 60,000 movements', async () => {
  const s = await buyingSetup(app, owner, http);
  const items = app.get(ItemsService);
  const ids: string[] = [];
  for (let i = 0; i < 2000; i++) ids.push((await s.inT((ctx) => items.create(ctx, { itemType: 'other', name: `Aging item ${i}`, stockUom: 'Pcs' } as never))).id);
  const ledger = app.get(StockLedgerService);
  for (let p = 0; p < 120; p++) {
    const lines = Array.from({ length: 500 }, (_, k) => ({ movementType: 'opening', itemId: ids[(p * 500 + k) % ids.length], storageLocationId: s.t.store, batch: `B${p}`, quantity: 10 + (k % 90), rate: 5 }));
    await s.inT(async (ctx) => ledger.post(ctx, { lines, reason: 'perf opening' } as never, { actor: await s.who('ravi') }), 'ravi');
  }
  // The statistics a running server keeps (autovacuum's analyze): the planner chooses as it will on the factory's data
  await owner.query('analyze');
  const reports = app.get(StockReportsService);
  for (const run of [1, 2]) {
    const t = process.hrtime.bigint();
    try {
      const out = await s.inT((ctx) => reports.aging(ctx, { page: '1', limit: '50' } as never, 'all'));
      console.log(`AGING run ${run}: ${Math.round(Number(process.hrtime.bigint() - t) / 1e6)} ms, ${out.pagination?.total ?? (out as { total?: number }).total} lots`);
    } catch (e) {
      const err = e as Error & { cause?: Error & { code?: string } };
      console.log(`AGING ERROR: ${err.cause?.code} ${err.cause?.message ?? err.message}`);
      throw e;
    }
  }
  expect(true).toBe(true);
});
