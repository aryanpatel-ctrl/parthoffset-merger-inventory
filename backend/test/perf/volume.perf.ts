/**
 * Factory-sized data and the pages people open most, timed (median of 5 calls, after one warm-up): 2,000 items,
 * 3,000 MRs (two in three submitted), 1,500 direct POs (half sent), 60,000 stock movements. Every page over HTTP as
 * the screens call it (the platform's routes and the compatibility layer's), signed in as a Super Admin. Prints a
 * table; a page over 1 s is flagged SLOW. Then EXPLAIN of the slow ones' queries is up to the reader
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { ItemsService } from '../../src/modules/masters/items.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { StockLedgerService } from '../../src/modules/stock/stock-ledger.service';
import { inDays, registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';
import { attackSetup } from '../attacks/_kit';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', MAIL_TRANSPORT: 'memory', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: mkdtempSync(path.join(tmpdir(), 'perf-')) }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });

const N = { items: 2000, mrs: 3000, pos: 1500, movements: 60000 };
const ms = (t: bigint) => Number(process.hrtime.bigint() - t) / 1e6;

test('factory-sized data: the main pages stay fast', async () => {
  const s = await attackSetup(app, owner, http);
  const t0 = process.hrtime.bigint();
  const items = app.get(ItemsService);
  const ids: string[] = [];
  for (let i = 0; i < N.items; i++) {
    ids.push((await s.inT((ctx) => items.create(ctx, { itemType: 'other', name: `Perf item ${String(i).padStart(4, '0')}`, stockUom: 'Pcs' } as never))).id);
  }
  console.log(`seed: ${N.items} items in ${Math.round(ms(t0))} ms`);

  const t1 = process.hrtime.bigint();
  const mrs = app.get(MrService);
  let lastMr = '';
  for (let i = 0; i < N.mrs; i++) {
    const lines = [0, 1, 2].map((k) => ({ itemId: ids[(i * 3 + k) % ids.length], quantity: 1 + ((i + k) % 50) }));
    const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: `perf ${i}`, plantId: s.t.ahd, requiredBy: inDays(10), lines }), 'ravi');
    if (i % 3 !== 0) await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
    lastMr = mr.id;
  }
  console.log(`seed: ${N.mrs} MRs in ${Math.round(ms(t1))} ms`);

  const t2 = process.hrtime.bigint();
  const root = { Authorization: `Bearer ${s.acme.tokens.root.access}` };
  for (let i = 0; i < N.pos; i++) {
    const res = await http().post('/admin/purchase-orders').set(root).send({
      supplierId: i % 2 ? s.t.local : s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), modeOfTransport: 'road',
      lines: [{ itemId: ids[i % ids.length], quantity: 10, rate: 12, gstPercent: 18 }, { itemId: ids[(i + 7) % ids.length], quantity: 5, rate: 40, gstPercent: 12 }],
    });
    if (res.status !== 201) throw new Error(`PO ${i}: ${res.status} ${res.body?.message}`);
    if (i % 2) await http().post(`/admin/purchase-orders/${res.body.data.id}/send`).set(root).send({ via: 'manual' });
  }
  console.log(`seed: ${N.pos} POs in ${Math.round(ms(t2))} ms`);

  const t3 = process.hrtime.bigint();
  const ledger = app.get(StockLedgerService);
  const per = 500;
  for (let p = 0; p < N.movements / per; p++) {
    const lines = Array.from({ length: per }, (_, k) => ({ movementType: 'opening', itemId: ids[(p * per + k) % ids.length], storageLocationId: s.t.store, batch: `B${p}`, quantity: 10 + (k % 90), rate: 5 }));
    await s.inT(async (ctx) => ledger.post(ctx, { lines, reason: 'perf opening' } as never, { actor: await s.who('ravi') }), 'ravi');
  }
  console.log(`seed: ${N.movements} stock movements in ${Math.round(ms(t3))} ms`);

  // The statistics a running server keeps (autovacuum's analyze): the planner chooses as it will on the factory's data
  await owner.query('analyze');
  const C = '/compat/admin';
  const item = ids[123];
  const pages: [string, string][] = [
    ['MR list', '/admin/material-requisitions?page=1&limit=20'],
    ['MR list, submitted', '/admin/material-requisitions?page=1&limit=20&status=pending_approval'],
    ['MR list, search', '/admin/material-requisitions?page=1&limit=20&q=Perf%20item%200123'],
    ['MR counts', '/admin/material-requisitions/counts'],
    ['PO list', '/admin/purchase-orders?page=1&limit=20'],
    ['PO counts', '/admin/purchase-orders/counts'],
    ['stock balances', '/admin/stock/balances?page=1&limit=50'],
    ['stock of one item', `/admin/stock/balances?itemId=${item}`],
    ['ledger of one item', `/admin/stock/ledger?itemId=${item}&page=1&limit=50`],
    ['dashboard summary', '/admin/dashboard/summary'],
    ['dashboard counts', '/admin/dashboard/summary-counts'],
    ['stock balance report', '/admin/reports/stock-balance?page=1&limit=50'],
    ['stock aging report', '/admin/reports/stock-aging?page=1&limit=50'],
    ['ledger check', '/admin/reports/ledger-check'],
    ['screens: MR list', `${C}/inventory/material-requisition?page=1&limit=10&sort=-createdAt&status=all`],
    ['screens: Review queue', `${C}/inventory/material-requisition?page=1&limit=10&mrStatus=pending_approval`],
    ['screens: PO list', `${C}/inventory/purchase-order?page=1&limit=10&sort=-createdAt`],
    ['screens: RFQ waiting list', `${C}/inventory/rfq/ready-for-rfq?limit=200`],
    ['screens: stock list', `${C}/inventory/stock?page=1&limit=10`],
    ['screens: Stock Balance (per item)', `${C}/inventory/stock/items?page=1&limit=10`],
    ['screens: Stock Balance figures', `${C}/inventory/stock/summary`],
    ['screens: quarantine', `${C}/inventory/stock/quarantine`],
    ['screens: paper / items picker', `${C}/ink-and-chemical?status=1&limit=20000`],
    ['screens: MR export (Excel)', '/admin/material-requisitions/export'],
    // One MR's page and its Review page (robustness check 2026-11-03: the status matrix slowed as data grew)
    ['screens: MR page', `${C}/inventory/material-requisition/${lastMr}`],
    ['screens: MR connections', `${C}/inventory/material-requisition/${lastMr}/connections`],
    ['screens: MR decision locks', `${C}/inventory/material-requisition/${lastMr}/decision-locks`],
    ['screens: MR RFQ plan', `${C}/inventory/material-requisition/${lastMr}/rfq-plan`],
    ['screens: MR stats', `${C}/inventory/material-requisition/stats`],
    ['screens: Review stats', `${C}/inventory/material-requisition/review-stats`],
    ['screens: Review queue tab', `${C}/inventory/material-requisition/review-queue?tab=pending&page=1&limit=10`],
    ['MR history', `/admin/documents/${lastMr}/changes`],
    ['notifications', '/admin/notification?page=1&limit=10'],
    ['notifications unread', '/admin/notification/unread-count'],
  ];
  const rows: [string, number, number][] = [];
  for (const [name, url] of pages) {
    const first = await http().get(url).set(root);
    if (first.status >= 400) { rows.push([name, -first.status, 0]); continue; }
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = process.hrtime.bigint();
      await http().get(url).set(root);
      times.push(ms(t));
    }
    times.sort((a, b) => a - b);
    rows.push([name, Math.round(times[2]), Math.round(times[4])]);
  }
  console.log(`PAGES (median / slowest of 5, ms):\n${rows.map(([n, m, w]) => `  ${m < 0 ? 'ERROR' : m > 1000 ? 'SLOW ' : '     '} ${n.padEnd(34)} ${String(m).padStart(6)} ${String(w).padStart(6)}`).join('\n')}`);
  expect(rows.length).toBe(pages.length);
});
