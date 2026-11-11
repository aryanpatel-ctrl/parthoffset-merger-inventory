/**
 * Audit Phase 2: the stock scenarios S1–S20, each through the application's own services as a person would reach them
 * (the ledger service is what every stock document posts through, and what POST admin/stock/postings calls), all in one
 * company so that S20's final reconciliation covers every posting of the file. Each scenario records what it saw.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { DocumentService } from '../../src/core/documents/documents.service';
import { SettingsService } from '../../src/core/settings/settings.service';
import { ItemsService } from '../../src/modules/masters/items.service';
import { JobReleaseService } from '../../src/modules/manufacturing/job-release.service';
import { PlanningService } from '../../src/modules/planning/planning.service';
import { JobCardService } from '../../src/modules/production/job-card.service';
import { DirectPoService } from '../../src/modules/purchasing/direct-po.service';
import { PoService } from '../../src/modules/purchasing/po.service';
import { GrnService } from '../../src/modules/receiving/grn.service';
import { MaterialIssueService } from '../../src/modules/stock/material-issue.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { ReservationService } from '../../src/modules/stock/reservation.service';
import { OPEN_MONTHS_BACK, StockLedgerService } from '../../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../../src/modules/stock/stock-transfer.service';
import { registerTestJob } from '../../test/fixtures/purchasing';
import { jobs } from './fixtures/job';
import { recorder } from './fixtures/steps';
import { inDays, makeWorld, negatives, reconcile, refusal, runner, setup, stockOf, World } from './fixtures/world';

let app: INestApplication;
let http: Awaited<ReturnType<typeof setup>>['http'];
let owner: Pool;
let w: World;
const rec = recorder('phase2-stock');

beforeAll(async () => {
  ({ app, http, owner } = await setup());
  registerTestJob(app);
  w = await makeWorld(app, owner, http);
});
afterAll(async () => { rec.save(); await app.close(); await owner.end(); });

test('Phase 2: stock scenarios', async () => {
  const { inT, who, opening } = runner(app, () => w);
  const j = jobs(app, owner, () => w);
  const { step } = rec;
  const ledger = () => app.get(StockLedgerService);
  const post = (lines: Parameters<StockLedgerService['post']>[1]['lines'], extra: Partial<Parameters<StockLedgerService['post']>[1]> = {}, by = 'admin') => inT((ctx) => ledger().post(ctx, { lines, ...extra }), by);
  const item = (name: string, extra: Record<string, unknown> = {}) => inT(async (ctx) => (await app.get(ItemsService).create(ctx, { itemType: 'ink', name: `${name} ${randomUUID().slice(0, 4)}`, hsnCode: '3215', gstRate: 18, stockSection: 'store', ...extra } as never)).id);
  const total = async (itemId: string) => (await stockOf(owner, itemId)).reduce((a: number, b: any) => a + b.q, 0);
  const whole = async () => { expect(await reconcile(owner)).toEqual([]); expect(await negatives(owner)).toEqual([]); };
  const free = (itemId: string) => inT((ctx) => app.get(ReservationService).allocation(ctx, itemId, w.ahd));
  /** A sent PO for an item, through a Purchase Requisition (for stock) approved by another person */
  const sentPo = async (itemId: string, quantity: number, uom?: string, poQuantity?: number) => {
    const plan = app.get(PlanningService);
    const prq = await inT(async (ctx) => plan.stockRequisition(ctx, await who('ravi'), { plantId: w.ahd, reason: 'audit stock', lines: [{ itemId, quantity }] }), 'ravi');
    const approved = await inT(async (ctx) => plan.decide(ctx, await who('meena'), prq.id, 'approve'), 'meena');
    const po = await inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: w.local, mrId: approved.id, deliveryDate: inDays(7), paymentTerms: 'net_30', lines: [{ itemId, mrLineId: approved.lines[0].id, quantity: poQuantity ?? quantity, ...(uom ? { uom } : {}), rate: 10, gstPercent: 18 }] } as never));
    await inT((ctx) => app.get(PoService).update(ctx, po.id, { deliveryDate: inDays(7), modeOfTransport: 'road' }), 'nita');
    return inT(async (ctx) => app.get(PoService).send(ctx, po.id, 'manual', await who('nita')), 'nita');
  };
  const grnInQc = async (po: { id: string; lines: { id: string; quantity: number }[] }, quantity?: number) => {
    const grns = app.get(GrnService);
    const grn = await inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: w.store, challanNo: `DC-${randomUUID().slice(0, 6)}`, lines: [{ poLineId: po.lines[0].id, quantity: quantity ?? po.lines[0].quantity }] }, await who('sunil')), 'sunil');
    await inT(async (ctx) => grns.sendToQc(ctx, grn.id, await who('sunil')), 'sunil');
    return inT((ctx) => grns.get(ctx, grn.id), 'sunil');
  };
  const qcAll = async (grn: { id: string; lines: { id: string; receivedStock: number }[] }) => {
    const done = await inT(async (ctx) => app.get(GrnService).recordQc(ctx, await who('qadir'), grn.id, { lines: grn.lines.map((l) => ({ lineId: l.id, accepted: l.receivedStock })) }), 'qadir');
    if (!done.posted) throw new Error(`QC of ${done.grn.number} not posted: ${done.postError}`);
    return done.grn;
  };
  const matDocsOf = async (refId: string) => (await owner.query('select id, reversal_of from material_documents where reference_doc_id = $1 order by created_at', [refId])).rows;

  await step('S1', 'Two users issue the last 100 at the same time: one succeeds, nothing negative', async () => {
    const x = await item('S1 ink');
    await opening(x, 100);
    const one = () => post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, quantity: 100 }], {}, 'ravi');
    const results = await Promise.allSettled([one(), one()]);
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const why = results.filter((r) => r.status === 'rejected').map((r) => ((r as PromiseRejectedResult).reason as Error).message);
    expect([ok, await total(x)]).toEqual([1, 0]);
    await whole();
    return { succeeded: ok, refused: why, balance: await total(x) };
  });

  await step('S2', 'The same posting twice (retry, double click): posted once', async () => {
    const x = await item('S2 ink');
    await opening(x, 100);
    const key = `audit-${randomUUID()}`;
    const once = () => post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, quantity: 10 }], { idempotencyKey: key });
    const a = await once();
    const b = await once();
    const seq = { same: a.id === b.id, balance: await total(x) };
    // At the same time, with a new key
    const key2 = `audit-${randomUUID()}`;
    const both = await Promise.allSettled([1, 2].map(() => post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, quantity: 10 }], { idempotencyKey: key2 })));
    const concurrent = { fulfilled: both.filter((r) => r.status === 'fulfilled').length, errors: both.filter((r) => r.status === 'rejected').map((r) => ((r as PromiseRejectedResult).reason as Error).message.slice(0, 160)), balance: await total(x) };
    // A GRN sent to QC twice at once: one receipt posting
    const po = await sentPo(x, 30);
    const grns = app.get(GrnService);
    const grn = await inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: w.store, challanNo: 'DC-S2', lines: [{ poLineId: po.lines[0].id, quantity: 30 }] }, await who('sunil')), 'sunil');
    const sends = await Promise.allSettled([1, 2].map(() => inT(async (ctx) => grns.sendToQc(ctx, grn.id, await who('sunil')), 'sunil')));
    const receipts = (await owner.query(`select count(*)::int as n from material_documents where reference_doc_id = $1`, [grn.id])).rows[0].n;
    expect([seq.same, seq.balance, concurrent.balance, receipts]).toEqual([true, 90, 80, 1]);
    await whole();
    return { sequential: seq, concurrent, grnSends: sends.map((s) => s.status), grnReceiptDocs: receipts };
  });

  await step('S3', 'Issue more than there is: refused', async () => {
    const x = await item('S3 ink');
    await opening(x, 100);
    const words = await refusal(post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, quantity: 150 }]));
    expect(words).toBeTruthy();
    expect(await total(x)).toBe(100);
    return { refused: words };
  });

  await step('S4', 'Issue more than the job holds, or another job\'s held stock: refused; two jobs on one paper, only enough for one', async () => {
    // Job A released with exactly its paper; job B finds nothing free
    const a = await j.released();
    const jmd = await inT((ctx) => app.get(MrService).get(ctx, a.jmd.id));
    const paperLine = jmd.lines.find((l: any) => l.itemId === w.paper);
    const slips = app.get(MaterialIssueService);
    const over = await refusal(inT(async (ctx) => slips.create(ctx, { mrId: a.jmd.id, issuedTo: w.users.admin.id, lines: [{ mrLineId: paperLine.id, quantity: paperLine.quantity + 1 }] } as never)));
    const before = await free(w.paper);
    const direct = await refusal(post([{ movementType: 'issue', itemId: w.paper, storageLocationId: w.store, quantity: 1 }]));
    const bOrder = await j.ordered(w.product2);
    const b = await j.carded([bOrder]);
    await j.plateMade(b.sheet.id);
    const bRelease = await refusal(j.release(b.card.id));
    expect([!!over, !!direct, !!bRelease, before.free]).toEqual([true, true, true, 0]);
    // Job B's paper comes in: B releases; A still holds all of its own
    await j.stocked(b.jmd.id);
    await j.release(b.card.id);
    const aMats = (await inT((ctx) => app.get(JobCardService).materials(ctx, a.card.id))).materials.find((m: any) => m.itemId === w.paper);
    expect(aMats.reserved).toBe(paperLine.quantity);
    s4 = { a, b };
    await whole();
    return { overStillToIssue: over, directIssueOfHeld: direct, jobBRefused: bRelease, freeBefore: before.free, aStillHolds: aMats.reserved };
  });

  await step('S5', 'Material in QC hold: not issued, not moved to usable stock except by its QC', async () => {
    const x = await item('S5 ink');
    const po = await sentPo(x, 40);
    const grn = await grnInQc(po);
    const lot = (await stockOf(owner, x))[0];
    expect(lot.st).toBe('quality');
    const issueQuality = await refusal(post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, batch: lot.batch, stockType: 'quality', quantity: 5 }]));
    const issueDefault = await refusal(post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, quantity: 5 }]));
    const ledgerRelease = await refusal(post([{ movementType: 'transfer', itemId: x, storageLocationId: w.store, batch: lot.batch, stockType: 'quality', toStorageLocationId: w.store, toStockType: 'unrestricted', quantity: 40 }]));
    const transfers = app.get(StockTransferService);
    const docRelease = await refusal(inT(async (ctx) => {
      const t = await transfers.create(ctx, { plantId: w.ahd, purpose: 'transfer', fromLocationId: w.store, toLocationId: w.floor, lines: [{ itemId: x, storageLocationId: w.store, batch: lot.batch, stockType: 'quality', quantity: 5 }] }, await who('admin'));
      return transfers.submit(ctx, t.id, await who('admin'));
    }));
    const scrapQuality = await refusal(post([{ movementType: 'scrap', itemId: x, storageLocationId: w.store, batch: lot.batch, stockType: 'quality', quantity: 1 }]));
    const after = await stockOf(owner, x);
    s5 = { x, grn };
    await whole();
    const broke = { issueQuality, ledgerRelease, docRelease, scrapQuality };
    const through = Object.entries(broke).filter(([, v]) => v === null).map(([k]) => k);
    expect(through, `went through: ${through.join(', ')}; stock now ${JSON.stringify(after)}`).toEqual([]);
    return { refused: broke, issueDefault, after };
  });

  await step('S6', 'Store → Floor transfer: location changes, plant total unchanged, the job still holds it', async () => {
    const { a } = s4;
    const held = (await inT((ctx) => app.get(JobCardService).materials(ctx, a.card.id))).materials.find((m: any) => m.itemId === w.paper).reserved;
    const plantBefore = await total(w.paper);
    // The document refuses a Store Inventory item to the floor (owner rule 2026-11-05); a Floor item goes
    const transfers = app.get(StockTransferService);
    const paperToFloor = await refusal(inT(async (ctx) => {
      const t = await transfers.create(ctx, { plantId: w.ahd, purpose: 'transfer', fromLocationId: w.store, toLocationId: w.floor, lines: [{ itemId: w.paper, storageLocationId: w.store, quantity: 100 }] }, await who('admin'));
      return transfers.submit(ctx, t.id, await who('admin'));
    }));
    const glue = await item('S6 glue', { stockSection: 'floor' });
    await opening(glue, 50);
    const t = await inT(async (ctx) => transfers.create(ctx, { plantId: w.ahd, purpose: 'transfer', fromLocationId: w.store, toLocationId: w.floor, lines: [{ itemId: glue, storageLocationId: w.store, quantity: 20 }] }, await who('admin')));
    await inT(async (ctx) => transfers.submit(ctx, t.id, await who('admin')));
    const glueStock = await stockOf(owner, glue);
    // The ledger itself moves held paper to the floor (the posting route): the job still holds it at the plant
    await post([{ movementType: 'transfer', itemId: w.paper, storageLocationId: w.store, toStorageLocationId: w.floor, quantity: 100 }]);
    const heldAfter = (await inT((ctx) => app.get(JobCardService).materials(ctx, a.card.id))).materials.find((m: any) => m.itemId === w.paper).reserved;
    expect([await total(w.paper), heldAfter, await total(glue)]).toEqual([plantBefore, held, 50]);
    expect(glueStock.map((g: any) => [g.loc, g.q])).toEqual([['FLOOR', 20], ['STORE', 30]]);
    s6 = { glue };
    await whole();
    return { paperToFloorByDocument: paperToFloor, glueStock, plantTotal: [plantBefore, await total(w.paper)], held: [held, heldAfter] };
  }, ['S4']);

  await step('S7', 'A GRN with nothing issued, cancelled (before and after QC): reversed, balance back', async () => {
    const x = await item('S7 ink');
    const grns = app.get(GrnService);
    const g1 = await grnInQc(await sentPo(x, 25));
    await inT(async (ctx) => grns.cancel(ctx, g1.id, 'entered against the wrong PO', await who('sunil')), 'sunil');
    const afterFirst = await total(x);
    const g2 = await qcAll(await grnInQc(await sentPo(x, 15)));
    const cancelPosted = await refusal(inT(async (ctx) => grns.cancel(ctx, g2.id, 'supplier took it back', await who('admin'))));
    const docs = [...await matDocsOf(g1.id), ...await matDocsOf(g2.id)];
    expect([afterFirst, await total(x)]).toEqual([0, cancelPosted ? 15 : 0]);
    await whole();
    return { beforeQc: { balance: afterFirst, status: (await owner.query('select status from documents where id = $1', [g1.id])).rows[0].status }, afterQc: { refused: cancelPosted, balance: await total(x) }, materialDocs: docs.length, reversals: docs.filter((d: any) => d.reversal_of).length };
  });

  await step('S8', 'A GRN whose goods were issued: its cancel refused; its receipt reversed straight in the ledger?', async () => {
    const x = await item('S8 ink');
    const grn = await qcAll(await grnInQc(await sentPo(x, 50)));
    await post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, batch: grn.number, quantity: 45 }]);
    const cancel = await refusal(inT(async (ctx) => app.get(GrnService).cancel(ctx, grn.id, 'supplier took it back', await who('admin'))));
    // The posting route's reverse (POST admin/stock/material-documents/:id/reverse) on the GRN's own receipt document
    const [receipt] = await matDocsOf(grn.id);
    const reverse = await refusal(inT(async (ctx) => ledger().reverse(ctx, receipt.id, 'audit: undo the receipt', { actor: await who('admin') })));
    const grnStatus = (await owner.query('select status from documents where id = $1', [grn.id])).rows[0].status;
    await whole();
    return { cancelRefused: cancel, directReverse: reverse ?? 'WENT THROUGH', grnStatusAfter: grnStatus, balance: await total(x) };
  });

  await step('S8c', 'A GRN after QC, nothing issued: its QC posting reversed straight in the ledger, the GRN left as QC done?', async () => {
    const x = await item('S8c ink');
    const grn = await qcAll(await grnInQc(await sentPo(x, 20)));
    const docs = await matDocsOf(grn.id);
    const tried = [];
    for (const d of [...docs].reverse()) {
      const words = await refusal(inT(async (ctx) => ledger().reverse(ctx, d.id, 'audit: undo', { actor: await who('admin') })));
      tried.push({ doc: d.id.slice(0, 8), refused: words ?? 'REVERSED' });
    }
    const after = { grn: (await owner.query('select status from documents where id = $1', [grn.id])).rows[0].status, stock: await stockOf(owner, x) };
    await whole();
    expect(tried.filter((t) => t.refused === 'REVERSED'), `${JSON.stringify(tried)}; after: ${JSON.stringify(after)}`).toEqual([]);
    return { tried, after };
  });

  await step('S8b', 'A Material Issue\'s posting reversed straight in the ledger, its slip and MR left as they were?', async () => {
    const { b } = s4;
    const jmd = await inT((ctx) => app.get(MrService).get(ctx, b.jmd.id));
    const line = jmd.lines.find((l: any) => l.itemId === w.paper);
    const slips = app.get(MaterialIssueService);
    const slip = await inT(async (ctx) => { const m = await slips.create(ctx, { mrId: b.jmd.id, issuedTo: w.users.admin.id, lines: [{ mrLineId: line.id, quantity: 100 }] } as never); return slips.issue(ctx, m.id); });
    const before = { stock: await total(w.paper), issued: (await inT((ctx) => app.get(MrService).get(ctx, b.jmd.id))).lines.find((l: any) => l.id === line.id).issuedQty };
    const [doc] = await matDocsOf(slip.id);
    const reverse = await refusal(inT(async (ctx) => ledger().reverse(ctx, doc.id, 'audit: undo the issue', { actor: await who('admin') })));
    const after = { stock: await total(w.paper), issued: (await inT((ctx) => app.get(MrService).get(ctx, b.jmd.id))).lines.find((l: any) => l.id === line.id).issuedQty, slip: (await owner.query('select status from documents where id = $1', [slip.id])).rows[0].status };
    await whole();
    expect(reverse, `reversed straight: stock ${before.stock} → ${after.stock}, MR issued ${before.issued} → ${after.issued}, slip ${after.slip}`).not.toBeNull();
    return { reverse, before, after };
  }, ['S4']);

  await step('S9', 'A posted ledger row edited or deleted directly: refused by the database', async () => {
    const tryIt = (q: ReturnType<typeof sql>) => refusal(inT((ctx) => ctx.tx.execute(q)));
    const r = {
      updateMovement: await tryIt(sql`update stock_movements set quantity = quantity + 1 where id = (select id from stock_movements limit 1)`),
      deleteMovement: await tryIt(sql`delete from stock_movements where id = (select id from stock_movements limit 1)`),
      updateMatDoc: await tryIt(sql`update material_documents set reason = 'x' where id = (select id from material_documents limit 1)`),
      deleteChangeLog: await tryIt(sql`delete from change_log where id = (select id from change_log limit 1)`),
      updateBalance: await tryIt(sql`update stock_balances set quantity = quantity where storage_location_id = (select storage_location_id from stock_balances limit 1)`),
    };
    expect([r.updateMovement, r.deleteMovement, r.updateMatDoc, r.deleteChangeLog].every((x) => x && /permission denied/.test(x))).toBe(true);
    const routes = (await http().put('/admin/stock/movements/x').set('Authorization', `Bearer ${w.users.admin.token}`)).status;
    return { ...r, updateBalance: r.updateBalance ?? 'ALLOWED for the app role (writes only through the ledger service)', putMovementRoute: routes };
  });

  await step('S10', 'Bought in Ream, issued in Sheets: the balance in Sheets', async () => {
    const paper = await inT(async (ctx) => (await app.get(ItemsService).create(ctx, { itemType: 'paper', hsnCode: '4810', gstRate: 12, attributes: { quality: 'Art Card', gsm: 350, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id);
    const po = await sentPo(paper, 1000, 'Ream', 2);
    const line = po.lines[0] as any;
    const grn = await qcAll(await grnInQc(po, 2));
    await post([{ movementType: 'issue', itemId: paper, storageLocationId: w.store, batch: grn.number, quantity: 333 }]);
    expect([line.uom, line.factor, (grn.lines[0] as any).receivedStock, await total(paper)]).toEqual(['Ream', 500, 1000, 667]);
    await whole();
    return { poLine: [line.quantity, line.uom, line.factor, line.quantityStock], received: (grn.lines[0] as any).receivedStock, balance: await total(paper) };
  });

  await step('S11', 'Issue from a named batch: that batch goes down', async () => {
    const x = await item('S11 ink');
    await opening(x, 50, w.store, 1, 'B1');
    await opening(x, 50, w.store, 1, 'B2');
    await post([{ movementType: 'issue', itemId: x, storageLocationId: w.store, batch: 'B2', quantity: 30 }]);
    const lots = (await stockOf(owner, x)).map((b: any) => [b.batch, b.q]);
    expect(lots).toEqual([['B1', 50], ['B2', 20]]);
    return { lots };
  });

  await step('S12', 'Unused material back from the floor to the store: ledger and balance', async () => {
    const { glue } = s6;
    const transfers = app.get(StockTransferService);
    const t = await inT(async (ctx) => transfers.create(ctx, { plantId: w.ahd, purpose: 'transfer', fromLocationId: w.floor, toLocationId: w.store, lines: [{ itemId: glue, storageLocationId: w.floor, quantity: 5 }] }, await who('admin')));
    await inT(async (ctx) => transfers.submit(ctx, t.id, await who('admin')));
    const lots = (await stockOf(owner, glue)).map((b: any) => [b.loc, b.q]);
    expect(lots).toEqual([['FLOOR', 15], ['STORE', 35]]);
    await whole();
    // (Material Issue's return to stock: Phase 1 P1.12, 20 sheets back, issue_return in the ledger)
    return { lots };
  }, ['S6']);

  await step('S13', 'Production scrap / waste: posted to the SCRAP location at cost', async () => {
    const x = await item('S13 ink');
    await opening(x, 10, w.store, 50);
    await post([{ movementType: 'scrap', itemId: x, storageLocationId: w.store, quantity: 2, reason: 'spilt' } as never], { reason: 'spilt at the machine' });
    const where = await stockOf(owner, x);
    const valueOut = (await owner.query(`select sum(value)::float as v from stock_movements where item_id = $1 and movement_type = 'scrap'`, [x])).rows[0].v;
    const inScrap = where.filter((b: any) => b.loc === 'SCRAP');
    const productionWaste = (await owner.query(`select count(*)::int as n from information_schema.tables where table_name in ('production_entries', 'job_entries', 'operation_entries')`)).rows[0].n;
    await whole();
    expect(inScrap, `scrap is a write-off out of stock (value ${valueOut}); no production entry table (${productionWaste})`).not.toEqual([]);
    return { where, valueOut };
  });

  await step('S14', 'A job cancelled after its stock was held: the hold goes, the stock is free again', async () => {
    const c = await j.released(w.product2);
    const before = await free(w.paper);
    await inT((ctx) => app.get(JobCardService).cancel(ctx, c.card.id, 'client cancelled the order'));
    const after = await free(w.paper);
    const jmdStatus = await j.statusOf(c.jmd.id);
    expect(after.free - before.free).toBe(c.jmd.lines.find((l: any) => l.itemId === w.paper).quantity);
    return { card: await j.statusOf(c.card.id), jmd: jmdStatus, freeBefore: before.free, freeAfter: after.free };
  });

  await step('S15', 'A posting dated in a closed month: refused', async () => {
    const x = await item('S15 ink');
    const firstOfMonth = `${inDays(0).slice(0, 7)}-01`;
    const lastMonth = new Date(Date.parse(`${firstOfMonth}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
    const twoBack = new Date(Date.parse(`${lastMonth.slice(0, 7)}-01T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
    const set = await inT(async (ctx) => (await app.get(SettingsService).get<number>(ctx, OPEN_MONTHS_BACK, { companyId: w.companyId })).value);
    const at = (d: string) => refusal(post([{ movementType: 'opening', itemId: x, storageLocationId: w.store, quantity: 1, rate: 1 }], { postingDate: d }));
    const lastMonthOpen = await at(lastMonth);
    const twoBackRefused = await at(twoBack);
    // The period close (SAP: MMPV): last month closed through the close route, then the window widened to 12 months
    const periods = await import('../../src/modules/stock/stock-period.service');
    const svc = app.get(periods.StockPeriodService);
    const closeOther = await refusal(inT(async (ctx) => svc.close(ctx, await who('ravi'), { companyId: w.companyId, month: lastMonth.slice(0, 7) }), 'ravi'));
    const closeNow = await refusal(inT(async (ctx) => svc.close(ctx, await who('admin'), { companyId: w.companyId, month: inDays(0).slice(0, 7) })));
    await inT(async (ctx) => svc.close(ctx, await who('admin'), { companyId: w.companyId, month: lastMonth.slice(0, 7) }));
    await inT((ctx) => app.get(SettingsService).set(ctx, OPEN_MONTHS_BACK, 12, { companyId: w.companyId }));
    const closedLastMonth = await at(lastMonth);
    const closedTwoBack = await at(twoBack);
    const reopenNoReason = await refusal(inT(async (ctx) => svc.reopen(ctx, await who('admin'), { companyId: w.companyId, month: lastMonth.slice(0, 7), reason: '' })));
    await inT(async (ctx) => svc.reopen(ctx, await who('admin'), { companyId: w.companyId, month: lastMonth.slice(0, 7), reason: 'audit: a late challan to post' }));
    const reopened = await at(lastMonth);
    const logged = (await owner.query(`select changes, reason from change_log where doc_type = 'STOCK_PERIOD' order by at`)).rows;
    await inT((ctx) => app.get(SettingsService).set(ctx, OPEN_MONTHS_BACK, set, { companyId: w.companyId }));
    expect([!!twoBackRefused, !!closeOther, !!closeNow, !!closedLastMonth, !!closedTwoBack, !!reopenNoReason, reopened]).toEqual([true, true, true, true, true, true, null]);
    expect(logged).toHaveLength(2);
    return { setting: set, [lastMonth]: lastMonthOpen ?? 'posted (inside the window)', [twoBack]: twoBackRefused, closeWithoutRight: closeOther, closeCurrentMonth: closeNow, closedEvenWithWindow12: [closedLastMonth, closedTwoBack], reopenNoReason, afterReopen: reopened ?? 'posted', changeLog: logged };
  });

  await step('S17', 'A job whose material has no rate anywhere: Release blocked', async () => {
    const c = await j.ordered(w.product2);
    // A paper never bought nor valued anywhere: no rate on its item, no PO, no valued stock
    const freshPaper = await inT(async (ctx) => (await app.get(ItemsService).create(ctx, { itemType: 'paper', hsnCode: '4810', gstRate: 12, attributes: { quality: 'Art Card', gsm: 300, mill: 'JK', widthIn: 20, lengthIn: 30 } })).id);
    const d = await j.carded([c], 4, freshPaper);
    await j.plateMade(d.sheet.id);
    // The job's paper and inks in stock at rate 0 (opening without a value), no rate on the item master
    const mr = await inT((ctx) => app.get(MrService).get(ctx, d.jmd.id));
    const zero = await refusal(opening(mr.lines[0].itemId, 1, w.store, 0));
    const rates = (await owner.query(`select name, rate from items where id = any($1)`, [mr.lines.map((l: any) => l.itemId)])).rows;
    // All it needs in stock, at no value (an opening at rate 0): held, but with no rate anywhere
    for (const l of mr.lines) await opening(l.itemId, l.quantity, w.store, 0);
    const check = await inT((ctx) => app.get(JobReleaseService).readyCheck(ctx, d.card.id));
    const keys = (check.items as { key: string }[]).map((i) => i.key);
    const rateItem = (check.items as { key: string; state: string; detail: string }[]).find((i) => i.key === 'rates');
    const release = await refusal(j.release(d.card.id));
    expect([rateItem?.state, /Material rates known/.test(release ?? '')], `the ready check: ${JSON.stringify(check.items)}; item rates: ${JSON.stringify(rates)}; opening at rate 0: ${zero ?? 'taken'}`).toEqual(['block', true]);
    return { keys, rateItem, release };
  });

  await step('S18', 'MRP with stock, an approved PRQ and a PO: nothing counted twice', async () => {
    const x = await item('S18 ink');
    const plan = app.get(PlanningService);
    const demand = (quantity: number) => inT(async (ctx) => {
      const jobId = randomUUID();
      await app.get(DocumentService).register(ctx, { id: jobId, docType: 'TJOB', companyId: w.companyId, plantId: w.ahd });
      const id = randomUUID();
      await app.get(DocumentService).register(ctx, { id, docType: 'JMD', companyId: w.companyId, plantId: w.ahd, number: `JMD-A${id.slice(0, 5)}` });
      await app.get(MrService).syncDemand(ctx, { id, companyId: w.companyId, plantId: w.ahd, jobDocId: jobId, requiredBy: inDays(14), lines: [{ itemId: x, quantity, uom: 'Kg', specification: 'audit' }] });
    });
    const run = async () => (await inT((ctx) => plan.run(ctx, { companyId: w.companyId }), 'nita')).proposals.filter((p: any) => p.itemId === x);
    await demand(1000);
    await opening(x, 200);
    const r1 = await run();
    const buy1 = r1.filter((p: any) => p.action === 'buy');
    const prq = await inT(async (ctx) => plan.requisition(ctx, await who('ravi'), buy1.map((p: any) => p.id)), 'ravi');
    const approved = await inT(async (ctx) => plan.decide(ctx, await who('meena'), prq.id, 'approve'), 'meena');
    await inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: w.local, mrId: approved.id, deliveryDate: inDays(7), paymentTerms: 'net_30', lines: [{ itemId: x, mrLineId: approved.lines[0].id, quantity: 500, rate: 10, gstPercent: 18 }] } as never));
    const r2 = await run();
    await demand(300);
    const r3 = await run();
    const buys = (r: any[]) => r.filter((p) => p.action === 'buy').reduce((a, p) => a + p.quantity, 0);
    expect([buys(r1), buys(r2), buys(r3)]).toEqual([800, 0, 300]);
    return { run1: r1.map((p: any) => [p.action, p.quantity]), run2: r2.map((p: any) => [p.action, p.quantity]), run3: r3.map((p: any) => [p.action, p.quantity, p.why]) };
  });

  await step('S19', 'A Gang Job: shared paper and plates counted once; each product\'s share', async () => {
    const a = await j.ordered(w.product);
    const b = await j.ordered(w.product2);
    const g = await j.carded([a, b]);
    const paper = g.jmd.lines.filter((l: any) => l.itemId === w.paper);
    const cyan = g.jmd.lines.filter((l: any) => l.itemId === w.inks.c);
    // Both at 4 UPS, 10,000 each: the sheet runs 2,500 (the most a position needs), +100, ÷2 = 1,300 once (not 2,600)
    expect([paper.length, paper[0].quantity, cyan.length]).toEqual([1, 1300, 1]);
    const demands = (await owner.query(`select count(*)::int as n from material_requisitions m join documents d on d.id = m.id where d.doc_type = 'JMD' and m.job_doc_id = any(select id from documents where doc_type = 'PJC')`)).rows[0].n;
    const card = await inT((ctx) => app.get(JobCardService).get(ctx, g.card.id)) as any;
    return { paper: paper[0].quantity, cyan: cyan[0].quantity, productCardDemands: demands, products: (card.products ?? card.rows ?? []).map((p: any) => [p.productName ?? p.name, p.ups, p.pieces ?? p.productionQty]) };
  });

  await step('S20', 'Final reconciliation of the whole file: every balance = SUM(ledger), nothing negative', async () => {
    const off = await reconcile(owner);
    const neg = await negatives(owner);
    const [{ rows, lots }] = (await owner.query('select (select count(*)::int from stock_movements) as rows, (select count(*)::int from stock_balances) as lots')).rows;
    const app2 = await inT((ctx) => ledger().reconcile(ctx));
    expect([off, neg]).toEqual([[], []]);
    return { movements: rows, balances: lots, ownReconcileDiffs: off.length, negatives: neg.length, appReconcile: app2 };
  });

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(rec.rows.map((x) => [x.id, x.result, x.error?.slice(0, 300)]), null, 1));
});

let s4: any;
let s5: any;
let s6: any;
