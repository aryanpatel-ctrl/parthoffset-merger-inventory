/**
 * Quality Hold of a material lot (owner 2026-12-21, plan.txt step 25; QH): its whole lifecycle on a real receipt.
 * Draft → placed (the batch's free stock moved to blocked) → released (back to free); another placed and rejected
 * (scrapped: it stays out); a draft cancelled with why. Placing needs grn_qc, deciding qualityHold_decide. Written in the
 * 50-order run (2026-12-25): the hold's tests went with the old manufacturing tests.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { GrnService } from '../src/modules/receiving/grn.service';
import { LotHoldService } from '../src/modules/stock/lot-hold.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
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

const holds = () => app.get(LotHoldService);
const grns = () => app.get(GrnService);
const as = <T>(name: string, fn: (ctx: Parameters<Parameters<typeof s.inT>[0]>[0], who: Awaited<ReturnType<typeof s.who>>) => Promise<T>) => s.inT(async (ctx) => fn(ctx, await s.who(name)), name);
const free = async (batch: string) => (await s.inT((ctx) => app.get(StockLedgerService).balances(ctx, { itemId: s.t.paper })))
  .filter((b) => b.batch === batch).map((b) => [b.stockType, b.quantity]);

/** The local PO's paper received in two supplier batches, all accepted */
const received = async () => {
  const { po } = await s.sentPo('local');
  const [paper, ink] = po.lines;
  const grn = await as('sunil', (ctx, me) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 3000, batch: 'MILL-88' }, { poLineId: ink.id, quantity: 5 }] }, me));
  await as('sunil', (ctx, me) => grns().sendToQc(ctx, grn.id, me));
  await as('qadir', (ctx, me) => grns().recordQc(ctx, me, grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 3000 }, { lineId: grn.lines[1].id, accepted: 5 }] }));
};

describe('Quality Hold of a lot', () => {
  test('draft → on hold (free stock blocked) → released (free again); placed again and rejected (scrapped); a draft cancelled with why; the rights', async () => {
    await received();
    expect(await free('MILL-88')).toEqual([['unrestricted', 3000]]);
    const input = { plantId: s.t.ahd, itemId: s.t.paper, batch: 'MILL-88', reason: 'Foreign object found in a ream' };
    expect(await refusal(as('qadir', (ctx, me) => holds().create(ctx, me, { ...input, reason: 'bad' })))).toBe('Say what was found (at least 5 characters)');
    const h = await as('qadir', (ctx, me) => holds().create(ctx, me, input));
    expect(h.status).toBe('draft');
    expect(await refusal(as('qadir', (ctx, me) => holds().create(ctx, me, input)))).toMatch(/is on QH-\d{4}-\d{4} already \(Draft\)/);
    const placed = await as('qadir', (ctx, me) => holds().place(ctx, me, h.id));
    expect(placed.status).toBe('on_hold');
    expect(await free('MILL-88')).toEqual([['blocked', 3000]]);
    // Deciding needs qualityHold_decide: the inspector has none
    expect(await refusal(as('qadir', (ctx, me) => holds().release(ctx, me, h.id, 'Checked, clean')))).toMatch(/qualityHold_decide/);
    const released = await as('mohan', (ctx, me) => holds().release(ctx, me, h.id, 'Checked every ream: one stray only, removed'));
    expect(released.status).toBe('released');
    expect(await free('MILL-88')).toEqual([['unrestricted', 3000]]);
    // Found again: placed and rejected (scrapped)
    const h2 = await as('qadir', (ctx, me) => holds().create(ctx, me, { ...input, reason: 'Second foreign object in another ream' }));
    await as('qadir', (ctx, me) => holds().place(ctx, me, h2.id));
    expect(await refusal(as('mohan', (ctx, me) => holds().reject(ctx, me, h2.id, { note: 'Not usable' })))).toBe('How does it go: return it to the supplier, or scrap it?');
    const rejected = await as('mohan', (ctx, me) => holds().reject(ctx, me, h2.id, { disposition: 'scrap', note: 'Not usable for food cartons' }));
    expect(rejected.status).toBe('rejected');
    expect((await free('MILL-88')).find(([t]) => t === 'unrestricted')).toBeUndefined();
    expect(await refusal(as('qadir', (ctx, me) => holds().cancel(ctx, me, h2.id, 'entered by mistake')))).toMatch(/a hold placed is released or rejected, not cancelled/);
    // A draft is cancelled with why (the ink has no batch: the paper's other lot is used for the draft)
    const r2 = await s.sentPo('local');
    const g2 = await as('sunil', (ctx, me) => grns().create(ctx, { poId: r2.po.id, storageLocationId: s.t.store, lines: [{ poLineId: r2.po.lines[0].id, quantity: 100, batch: 'MILL-99' }] }, me));
    await as('sunil', (ctx, me) => grns().sendToQc(ctx, g2.id, me));
    await as('qadir', (ctx, me) => grns().recordQc(ctx, me, g2.id, { lines: [{ lineId: g2.lines[0].id, accepted: 100 }] }));
    const h3 = await as('qadir', (ctx, me) => holds().create(ctx, me, { ...input, batch: 'MILL-99', reason: 'Colour looks off on two sheets' }));
    expect(await refusal(as('qadir', (ctx, me) => holds().cancel(ctx, me, h3.id, 'no')))).toBe('Give the reason for cancelling (at least 5 characters)');
    expect((await as('qadir', (ctx, me) => holds().cancel(ctx, me, h3.id, 'Light in the store, colour is fine'))).status).toBe('cancelled');
  });
});
