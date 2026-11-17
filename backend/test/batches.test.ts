/**
 * Batches on the database: the expiry a delivery comes with (the supplier's, else the receipt date + the item's shelf
 * life) kept on its GRN line, its batch and its postings; one batch, one expiry date; expired goods rejected at QC,
 * never issued, never moved into usable stock, never covering an MR; retests by QC (pass: a new expiry date; fail: the
 * batch blocked, its usable stock moved to blocked stock even when an MR held it) and expiry extensions with their
 * reason and QC result, kept append-only; batches made from another one follow it; documents keep the expiry they were
 * made with.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { BatchQualityService } from '../src/modules/stock/batch-quality.service';
import { GrnInput, GrnService, QcInput } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { ReservationService } from '../src/modules/stock/reservation.service';
import { PostingInput, StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { dayWords } from '../src/modules/stock/hold-history.service';
import { SchedulerService } from '../src/integration/scheduler/scheduler.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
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
const ledger = () => app.get(StockLedgerService);
const quality = () => app.get(BatchQualityService);
const create = (input: GrnInput) => s.inT(async (ctx) => grns().create(ctx, input, await s.who('sunil')), 'sunil');
const sendToQc = (id: string) => s.inT(async (ctx) => grns().sendToQc(ctx, id, await s.who('sunil')), 'sunil');
const qc = (id: string, input: QcInput) => s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), id, input), 'qadir');
const post = (input: PostingInput) => s.inT((ctx) => ledger().post(ctx, input), 'ravi');
const opening = (batch: string, quantity: number, expiryDate?: string | null, extra: Partial<PostingInput['lines'][0]> = {}) => post({ lines: [{ movementType: 'opening', itemId: s.t.ink, storageLocationId: s.t.store, batch, quantity, rate: 450, expiryDate, ...extra }] });
const retest = (input: Record<string, unknown>, by = 'qadir') => s.inT(async (ctx) => quality().retest(ctx, await s.who(by), { plantId: s.t.ahd, itemId: s.t.ink, ...input }), by);
const extend = (input: Record<string, unknown>, by = 'qadir') => s.inT(async (ctx) => quality().extendExpiry(ctx, await s.who(by), { plantId: s.t.ahd, itemId: s.t.paper, ...input }), by);
const batchOf = async (itemId: string, batch: string) => {
  const [b] = await s.inT((ctx) => quality().list(ctx, { itemId, batch }));
  return b;
};
const allocation = (itemId = s.t.ink) => s.inT((ctx) => app.get(ReservationService).allocation(ctx, itemId, s.t.ahd));
const lots = (itemId = s.t.ink) => s.inT(async (ctx) => (await ledger().balances(ctx, { itemId })).map((b) => [b.location, b.batch, b.stockType, b.quantity, b.expiryDate, b.expired]));

/** An approved job MR for the ink (6 Kg): it reserves usable ink */
const jobMr = async (quantity = 6) => {
  const mrs = app.get(MrService);
  const jobId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
  const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.ink, quantity }] }), 'ravi');
  await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
  await s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
  return s.inT((ctx) => mrs.get(ctx, mr.id));
};

describe('expiry at receipt', () => {
  test('a GRN line keeps the expiry its delivery came with: the supplier\'s, else receipt date + shelf life; its batch and postings take it; one batch, one expiry date', async () => {
    const items = app.get(ItemsService);
    expect(await refusal(s.inT((ctx) => items.update(ctx, s.t.ink, { shelfLifeDays: 0 })))).toBe('Shelf life is a whole number of days from 1 to 36500');
    expect(await s.inT((ctx) => items.update(ctx, s.t.ink, { shelfLifeDays: 180 }))).toMatchObject({ shelfLifeDays: 180 });
    const { po: p } = await s.sentPo('local');
    const [paper, ink] = p.lines;
    const base = { poId: p.id, storageLocationId: s.t.store };
    expect(await refusal(create({ ...base, lines: [{ poLineId: paper.id, quantity: 3000, batch: 'MILL-77', expiryDate: '2027-02-30' }] }))).toBe('Line 1: the expiry date is a date like 2026-10-30 ("2027-02-30")');
    const grn = await create({ ...base, lines: [{ poLineId: paper.id, quantity: 3000, batch: 'MILL-77', expiryDate: '2027-06-30' }, { poLineId: ink.id, quantity: 5 }] });
    expect(grn.lines.map((l) => [l.batch, l.expiryDate, l.expiryFrom])).toEqual([['MILL-77', '2027-06-30', 'supplier'], [grn.number, inDays(180), 'shelf_life']]);
    const { materialDocument } = await sendToQc(grn.id);
    expect(materialDocument.movements.map((m) => [m.batch, m.stockType, m.expiryDate])).toEqual([['MILL-77', 'quality', '2027-06-30'], [grn.number, 'quality', inDays(180)]]);
    expect(await batchOf(s.t.paper, 'MILL-77')).toMatchObject({ expiryDate: '2027-06-30', status: 'usable', expired: false, lots: [{ location: 'Main store', stockType: 'quality', quantity: 3000 }] });

    // A later delivery of the same supplier batch: no expiry given takes the batch's; another date is refused
    const { po: m } = await s.sentPo('mumbai');
    const line = { poLineId: m.lines[0].id, quantity: 6, batch: 'MILL-77' };
    expect(await refusal(create({ poId: m.id, storageLocationId: s.t.store, lines: [{ ...line, expiryDate: '2027-07-31' }] }))).toBe('Line 1: batch MILL-77 already has the expiry date 2027-06-30 (one batch, one expiry date)');
    const second = await create({ poId: m.id, storageLocationId: s.t.store, lines: [line] });
    expect(second.lines[0]).toMatchObject({ expiryDate: '2027-06-30', expiryFrom: 'batch' });
    // Each GRN's own batch takes the shelf life from its receipt date
    const third = await s.sentPo('local');
    const draft = await create({ poId: third.po.id, storageLocationId: s.t.store, lines: [{ poLineId: third.po.lines[1].id, quantity: 5 }] });
    expect(draft.lines[0].expiryDate).toBe(inDays(180));
  });

  test('expired goods are rejected at QC, never accepted', async () => {
    const { po: p } = await s.sentPo('local');
    const [paper, ink] = p.lines;
    const grn = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 3000 }, { poLineId: ink.id, quantity: 5, batch: 'C-9', expiryDate: inDays(-1) }] });
    await sendToQc(grn.id);
    const lineOf = (i: number) => grn.lines[i].id;
    expect(await refusal(qc(grn.id, { lines: [{ lineId: lineOf(0), accepted: 3000 }, { lineId: lineOf(1), accepted: 5 }] }))).toBe(`Line 2: batch C-9 of Process Cyan expired on ${inDays(-1)}: it can't be accepted (reject it)`);
    const done = await qc(grn.id, { lines: [{ lineId: lineOf(0), accepted: 3000 }, { lineId: lineOf(1), rejected: 5, reason: 'expired' }] });
    expect(done.purchaseReturnId).toBeTruthy();
    // The rejected goods' batch follows C-9 (they are its goods): retested only through C-9
    expect(await lots()).toEqual([['QC area', `QC-${grn.number}`, 'blocked', 5, inDays(-1), true]]);
    expect(await refusal(retest({ batch: `QC-${grn.number}`, result: 'pass', newExpiryDate: inDays(60) }))).toBe(`Batch QC-${grn.number} of Process Cyan was made from batch C-9 and follows it: retest or extend batch C-9`);
  });
});

describe('expired stock', () => {
  test('never issued, never moved into usable stock, covers no MR; moved to blocked stock or quarantine, or scrapped, it may be', async () => {
    const store2 = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'STORE2', name: 'Second store' }));
    await opening('C-OLD', 10, inDays(-1));
    await opening('C-NEW', 2, inDays(30));
    expect(await lots()).toEqual([['Main store', 'C-NEW', 'unrestricted', 2, inDays(30), false], ['Main store', 'C-OLD', 'unrestricted', 10, inDays(-1), true]]);
    // Only the 2 Kg that are good are usable stock: the MR's 6 Kg find 2
    const mr = await jobMr(6);
    expect(await allocation()).toMatchObject({ onHand: 2, free: 0, reserved: new Map([[mr.lines[0].id, 2]]) });
    const issue = (batch: string, quantity: number, storageLocationId = s.t.store) => s.inT(async (ctx) => app.get(MrService).issue(ctx, { mrId: mr.id, lineId: mr.lines[0].id, storageLocationId, batch, quantity }, await s.who('ravi')), 'ravi');
    expect(await refusal(issue('C-OLD', 1))).toBe(`Line 1: batch C-OLD of Process Cyan expired on ${inDays(-1)}: expired stock is never issued (retest it with a new expiry date, or scrap it)`);
    const move = (extra: Partial<PostingInput['lines'][0]>) => post({ lines: [{ movementType: 'transfer', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-OLD', quantity: 4, ...extra }] });
    expect(await refusal(move({ toStorageLocationId: store2.id }))).toBe(`Line 1: batch C-OLD of Process Cyan expired on ${inDays(-1)}: its stock can't be moved into usable stock (only into blocked stock, a quarantine or a scrap location)`);
    // Into a fresh batch it would escape its expiry: the new batch follows it, so still refused
    expect(await refusal(move({ toBatch: 'C-RENAMED' }))).toMatch(/batch C-OLD of Process Cyan expired on .*: its stock can't be moved into usable stock/);
    // Out of usable stock: to blocked stock, to quarantine, scrapped (nothing reserved holds it: no free-stock refusal)
    await move({ toStockType: 'blocked' });
    await move({ toStorageLocationId: s.t.qc });
    await post({ lines: [{ movementType: 'scrap', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-OLD', quantity: 2 }] });
    expect(await lots()).toEqual([['Main store', 'C-NEW', 'unrestricted', 2, inDays(30), false], ['Main store', 'C-OLD', 'blocked', 4, inDays(-1), true], ['QC area', 'C-OLD', 'unrestricted', 4, inDays(-1), true]]);
    // The good batch is issued as usual (an issue dated before the expiry would have been allowed too)
    expect((await issue('C-NEW', 2)).materialDocument.movements[0]).toMatchObject({ quantity: -2, expiryDate: inDays(30) });
  });

  test('a batch change never gives stock a longer life; a new batch made from a known one follows it', async () => {
    await opening('C-1', 10, inDays(30));
    await opening('C-2', 10, inDays(200));
    const move = (toBatch: string) => post({ lines: [{ movementType: 'transfer', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 3, toBatch }] });
    expect(await refusal(move('C-2'))).toBe(`Line 1: batch C-2 keeps until ${inDays(200)}, batch C-1 only until ${inDays(30)}: moving the stock into it would give it a longer life (retest or extend batch C-1 first)`);
    const moved = await move('C-3');
    expect(moved.movements.map((m) => [m.batch, m.expiryDate])).toEqual([['C-1', inDays(30)], ['C-3', inDays(30)]]);
    const c3 = await s.inT(async (ctx) => quality().get(ctx, (await batchOf(s.t.ink, 'C-3')).id as string));
    expect(c3).toMatchObject({ batch: 'C-3', follows: 'C-1', expiryDate: inDays(30) });
    // An opening of an existing batch brings the same expiry date or none
    expect(await refusal(opening('C-1', 1, inDays(31)))).toBe(`Line 1: batch C-1 of Process Cyan already has the expiry date ${inDays(30)} (one batch, one expiry date)`);
    expect(await refusal(post({ lines: [{ movementType: 'transfer', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 1, toStockType: 'blocked', expiryDate: inDays(30) }] }))).toBe('Line 1: an expiry date comes with a receipt or opening stock');
    expect(await refusal(opening('', 1, inDays(30)))).toBe('Line 1: an expiry date belongs to a batch: give the batch');
  });
});

describe('retest and extend expiry', () => {
  test('retest by QC: pass gives a new expiry date (usable again, an MR takes it); fail blocks the batch and moves its usable stock to blocked stock, even what an MR held; kept append-only', async () => {
    await opening('C-1', 10, inDays(-1));
    expect(await allocation()).toMatchObject({ onHand: 0 });
    // ravi has no QC right
    expect(await refusal(retest({ batch: 'C-1', result: 'pass', newExpiryDate: inDays(90) }, 'ravi'))).toBe('You do not have the right to retest batch C-1 for this company / plant (grn_qc)');
    const passed = await retest({ batch: 'C-1', result: 'pass', newExpiryDate: inDays(90), notes: 'viscosity and shade in spec' });
    expect(passed.batch).toMatchObject({ expiryDate: inDays(90), status: 'usable', expired: false });
    const mr = await jobMr(6);
    expect(await allocation()).toMatchObject({ onHand: 10, free: 4, reserved: new Map([[mr.lines[0].id, 6]]) });

    expect(await refusal(retest({ batch: 'C-1', result: 'fail', notes: 'bad' }))).toBe('Write what the retest found (at least 5 characters)');
    const failed = await retest({ batch: 'C-1', result: 'fail', notes: 'skin formed on the ink' });
    expect(failed.batch).toMatchObject({ status: 'blocked', expiryDate: inDays(90), lots: [{ location: 'Main store', stockType: 'blocked', quantity: 10 }] });
    expect(failed.materialDocument?.movements.map((m) => [m.movementType, m.stockType, m.quantity])).toEqual([['transfer', 'unrestricted', -10], ['transfer', 'blocked', 10]]);
    // Nothing is usable now: the MR holds nothing (it is short)
    expect(await allocation()).toMatchObject({ onHand: 0, free: 0, reserved: new Map([[mr.lines[0].id, 0]]) });
    const releasing = { lines: [{ movementType: 'transfer', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', stockType: 'blocked', quantity: 10, toStockType: 'unrestricted' }] };
    // Not by a posting of no document; nor by a document (a release from quarantine) while the batch is blocked
    expect(await refusal(post(releasing))).toMatch(/^Line 1: Process Cyan is blocked stock: it leaves only through its own document/);
    expect(await refusal(s.inT((ctx) => ledger().post(ctx, releasing, { fromDocument: true }), 'ravi'))).toBe('Line 1: batch C-1 of Process Cyan failed its retest: it is blocked (a retest that passes releases it): its stock can\'t be moved into usable stock (only into blocked stock, a quarantine or a scrap location)');
    expect(await refusal(retest({ batch: 'C-1', result: 'fail', notes: 'still skinned over' }))).toBe('Batch C-1 is already blocked by a failed retest');
    expect(await refusal(s.inT(async (ctx) => quality().extendExpiry(ctx, await s.who('qadir'), { plantId: s.t.ahd, itemId: s.t.ink, batch: 'C-1', newExpiryDate: inDays(120), reason: 'tested again', qcResult: 'ok' }), 'qadir')))
      .toBe('Batch C-1 failed its retest: only a retest that passes releases it');

    // A retest that passes releases it and moves what the failed retest blocked back to usable stock (SAP: the usage
    // decision posts the stock); the MR holds its 6 again
    const repassed = await retest({ batch: 'C-1', result: 'pass', newExpiryDate: inDays(60), notes: 'filtered, in spec again' });
    expect(repassed.materialDocument?.movements.map((m) => [m.movementType, m.stockType, m.quantity])).toEqual([['transfer', 'blocked', -10], ['transfer', 'unrestricted', 10]]);
    expect(repassed.batch.lots).toEqual([expect.objectContaining({ stockType: 'unrestricted', quantity: 10 })]);
    expect(await allocation()).toMatchObject({ onHand: 10, reserved: new Map([[mr.lines[0].id, 6]]) });
    const history = await s.inT(async (ctx) => quality().get(ctx, (await batchOf(s.t.ink, 'C-1')).id as string));
    expect(history.inspections.map((i) => [i.kind, i.result, i.expiryBefore, i.expiryAfter, i.statusBefore, i.statusAfter, !!i.materialDocId])).toEqual([
      ['retest', 'pass', inDays(-1), inDays(90), 'usable', 'usable', false],
      ['retest', 'fail', inDays(90), inDays(90), 'usable', 'blocked', true],
      ['retest', 'pass', inDays(90), inDays(60), 'blocked', 'usable', true],
    ]);
    expect(history.changes.map((c) => c.reason)).toEqual(['Line 1: received with its expiry date', `Retest passed on ${inDays(0)}: viscosity and shade in spec`, `Retest failed on ${inDays(0)}: skin formed on the ink`, `Retest passed on ${inDays(0)}: filtered, in spec again`]);
    // The record of the retests can't be changed or deleted by the app
    expect(await refusal(s.inT((ctx) => ctx.tx.execute(`delete from batch_inspections` as never)))).toMatch(/permission denied/);
  });

  test('extend expiry: a later date with its reason and QC result; the GRN line and the postings keep the expiry they were made with; rejected goods follow their batch', async () => {
    const { po: p } = await s.sentPo('local');
    const [paper, ink] = p.lines;
    const grn = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 3000, batch: 'MILL-77', expiryDate: inDays(10) }, { poLineId: ink.id, quantity: 5 }] });
    const { materialDocument: receipt } = await sendToQc(grn.id);
    const { purchaseReturnId } = await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2700, rejected: 300, reason: 'physical_damage' }, { lineId: grn.lines[1].id, accepted: 5 }] });

    expect(await refusal(extend({ batch: 'MILL-77', newExpiryDate: inDays(120), reason: 'ok', qcResult: 'GSM and moisture in spec' }))).toBe('Give the reason for extending the expiry (at least 5 characters)');
    expect(await refusal(extend({ batch: 'MILL-77', newExpiryDate: inDays(120), reason: 'kept dry, tested again', qcResult: '' }))).toBe('Give the QC result the extension rests on (the test and what it found)');
    const extended = await extend({ batch: 'MILL-77', newExpiryDate: inDays(120), reason: 'kept dry, tested again', qcResult: 'GSM and moisture in spec (QC-LAB-14)' });
    expect(extended.batch).toMatchObject({ expiryDate: inDays(120), inspections: [{ kind: 'extension', result: 'pass', notes: 'GSM and moisture in spec (QC-LAB-14)', reason: 'kept dry, tested again', expiryBefore: inDays(10), expiryAfter: inDays(120) }] });
    // Point-in-time: the GRN line and the receipt keep the expiry they were made with; a new posting carries the new one
    expect((await s.inT((ctx) => grns().get(ctx, grn.id))).lines[0]).toMatchObject({ expiryDate: inDays(10), expiryFrom: 'supplier' });
    expect((await s.inT((ctx) => ledger().get(ctx, receipt.id))).movements[0].expiryDate).toBe(inDays(10));
    // The rejected goods follow MILL-77: blocked by a failed retest, they can't be kept into usable stock; released, they can
    expect(await batchOf(s.t.paper, `QC-${grn.number}`)).toMatchObject({ expiryDate: inDays(120), lots: [{ location: 'QC area', stockType: 'blocked', quantity: 300 }] });
    await s.inT(async (ctx) => quality().retest(ctx, await s.who('qadir'), { plantId: s.t.ahd, itemId: s.t.paper, batch: 'MILL-77', result: 'fail', notes: 'coating cracks on folding' }), 'qadir');
    const keep = () => s.inT(async (ctx) => app.get(PurchaseReturnService).review(ctx, await s.who('mohan'), purchaseReturnId as string, { lines: [{ lineId: (await app.get(PurchaseReturnService).get(ctx, purchaseReturnId as string)).lines[0].id, keep: 300 }], note: 'usable for inner cartons' }), 'mohan');
    expect(await refusal(keep())).toMatch(/^Line 1: batch QC-GRN-\d{4}-0001 of Art Card - 300 GSM - ITC failed its retest: it is blocked \(a retest that passes releases it\): its stock can't be moved into usable stock/);
    await s.inT(async (ctx) => quality().retest(ctx, await s.who('qadir'), { plantId: s.t.ahd, itemId: s.t.paper, batch: 'MILL-77', result: 'pass', newExpiryDate: inDays(90), notes: 'second sample folds clean' }), 'qadir');
    const kept = await keep();
    expect(kept.materialDocument?.movements.map((m) => [m.batch, m.stockType, m.quantity, m.expiryDate])).toEqual([[`QC-${grn.number}`, 'blocked', -300, inDays(90)], ['MILL-77', 'unrestricted', 300, inDays(90)]]);
  });

  test('a retest that fails and an issue at the same moment: the issue comes before the block or is refused, never after it', async () => {
    await opening('C-1', 10, inDays(30));
    const mr = await jobMr(6);
    for (let round = 0; round < 3; round += 1) {
      const [issued, failed] = await Promise.allSettled([
        s.inT(async (ctx) => app.get(MrService).issue(ctx, { mrId: mr.id, lineId: mr.lines[0].id, storageLocationId: s.t.store, batch: 'C-1', quantity: 2 }, await s.who('ravi')), 'ravi'),
        retest({ batch: 'C-1', result: 'fail', notes: 'skin formed on the ink' }),
      ]);
      expect(failed.status).toBe('fulfilled');
      const blocked = (await lots()).filter((l) => l[2] === 'blocked').reduce((t, l) => t + (l[3] as number), 0);
      const unrestricted = (await lots()).filter((l) => l[2] === 'unrestricted').reduce((t, l) => t + (l[3] as number), 0);
      if (issued.status === 'rejected') expect((issued.reason as Error).message).toMatch(/failed its retest: it is blocked|Not enough stock/);
      expect(unrestricted).toBe(0);
      expect(blocked + (await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0].issuedQty).toBe(10);
      // The pass puts back exactly what the fail blocked
      await retest({ batch: 'C-1', result: 'pass', newExpiryDate: inDays(30), notes: 'retested, in spec' });
      expect((await lots()).filter((l) => l[2] === 'blocked').reduce((t, l) => t + (l[3] as number), 0)).toBe(0);
    }
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('through the API: the batches with their expiry and stock by the caller\'s plants; a retest by the QC inspector', async () => {
    await opening('C-1', 10, inDays(-1));
    const token = s.t.users.qadir.token;
    const listed = await http().get(`/admin/stock/batches?itemId=${s.t.ink}&expired=true`).set('Authorization', `Bearer ${token}`);
    expect(listed.body).toMatchObject({ status: true, message: 'Batches', data: [{ batch: 'C-1', expiryDate: inDays(-1), expired: true, status: 'usable', lots: [{ location: 'Main store', quantity: 10 }] }] });
    const res = await http().post('/admin/stock/batches/retest').set('Authorization', `Bearer ${token}`).send({ plantId: s.t.ahd, itemId: s.t.ink, batch: 'C-1', result: 'pass', newExpiryDate: inDays(45) });
    expect([res.status, res.body.message, res.body.data.batch.expiryDate]).toEqual([201, 'Retest recorded', inDays(45)]);
    const ravi = await http().post('/admin/stock/batches/retest').set('Authorization', `Bearer ${s.t.users.ravi.token}`).send({ plantId: s.t.ahd, itemId: s.t.ink, batch: 'C-1', result: 'fail', notes: 'looks thick' });
    expect([ravi.status, ravi.body.message]).toEqual([403, 'You do not have the right to do this (grn_qc)']);
  });
});

describe('the hold history of stock a job held (owner 2026-11-17)', () => {
  test('lost: a failed retest (by QC, its notes the reason), a batch found expired (by the system: the scheduler\'s daily run, or the item\'s next posting), said once; usable again (a pass, a later expiry) it comes back', async () => {
    await opening('C-1', 4, inDays(30));
    await opening('C-2', 4, inDays(60));
    const mr = await jobMr(6);
    const log = async () => (await owner.query(`select user_id, reason, meta from change_log where doc_id = $1 and kind = 'hold' order by seq`, [mr.id])).rows.map((r) => [r.user_id, r.meta.text, r.reason]);
    const { meena, qadir, ravi } = s.t.users;
    expect(await log()).toEqual([[meena.id, 'held 6 Kg of Process Cyan; 0 short', null]]);
    await retest({ batch: 'C-1', result: 'fail', notes: 'skin formed on the ink' });
    expect((await log()).at(-1)).toEqual([qadir.id, 'blocked batch C-1 (failed its retest): 2 Kg of Process Cyan lost; holds 4; 2 short', 'skin formed on the ink']);
    await retest({ batch: 'C-1', result: 'pass', newExpiryDate: inDays(30), notes: 'retested, in spec' });
    expect((await log()).at(-1)).toEqual([qadir.id, 'released batch C-1 (passed its retest): 2 Kg of Process Cyan came to this line; holds 6; 0 short', 'retested, in spec']);

    // C-2's date passes: nothing is said until its holds are next looked at; the scheduler's daily run says it
    await owner.query(`update stock_batches set expiry_date = $1 where batch = 'C-2'`, [inDays(-1)]);
    expect(await log()).toHaveLength(3);
    expect((await app.get(SchedulerService).runDue(new Date())).expiredHolds).toBe(1);
    expect((await log()).at(-1)).toEqual([null, `found batch C-2 expired on ${dayWords(inDays(-1))}: 2 Kg of Process Cyan lost; holds 4; 2 short`, null]);
    // Said once: the next posting of the ink says only what it gives
    await opening('C-3', 1, inDays(90));
    expect((await log()).at(-1)).toEqual([ravi.id, 'posted a stock movement: 1 Kg of Process Cyan came to this line; holds 5; 1 short', null]);
    expect(await log()).toHaveLength(5);
    // A later expiry date (QC): usable again, it holds again
    await s.inT(async (ctx) => quality().extendExpiry(ctx, await s.who('qadir'), { plantId: s.t.ahd, itemId: s.t.ink, batch: 'C-2', newExpiryDate: inDays(20), reason: 'sealed tins, tested again', qcResult: 'viscosity in spec' }), 'qadir');
    expect((await log()).at(-1)).toEqual([qadir.id, `extended the expiry of batch C-2 to ${dayWords(inDays(20))}: 1 Kg of Process Cyan came to this line; holds 6; 0 short`, 'sealed tins, tested again']);
    // Its new date passes too (another expiry date): said again, at the next posting of the ink, before what that gives
    await owner.query(`update stock_batches set expiry_date = $1 where batch = 'C-2'`, [inDays(-2)]);
    await opening('C-4', 1, inDays(90));
    expect((await log()).slice(-2)).toEqual([
      [null, `found batch C-2 expired on ${dayWords(inDays(-2))}: 1 Kg of Process Cyan lost; holds 5; 1 short`, null],
      [ravi.id, 'posted a stock movement: 1 Kg of Process Cyan came to this line; holds 6; 0 short', null],
    ]);
  });
});
