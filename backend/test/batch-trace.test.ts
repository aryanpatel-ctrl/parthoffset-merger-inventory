/**
 * Batch trace (gap 2 of the inventory fit-gap, 2026-11-03; SAP batch where-used / Dynamics 365 batch tracing) on the
 * database, from a real flow: a PO received with the supplier's batch, QC rejecting part of it into its own blocked
 * batch, the job's MR issued from the batch with part of it back from the floor, a cancelled issue, the rejected goods
 * sent back to the supplier. Forward: where the batch went and what is left, its check in − out = now; the rejected
 * batch made from it. Backward: from the job to the batches it used and the supplier each came from. The search finds
 * a batch by our batch, the supplier's batch and the GRN number, and the job by its number; the right and the plants.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { GrnService } from '../src/modules/receiving/grn.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { BatchTraceService } from '../src/modules/reports/batch-trace.service';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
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
const returns = () => app.get(PurchaseReturnService);
const issues = () => app.get(MaterialIssueService);
const trace = () => app.get(BatchTraceService);
const get = (path: string, as = 'ravi') => http().get(`/admin/reports/batch-trace${path}`).set('Authorization', `Bearer ${s.t.users[as].token}`);

/** The local PO received: 3000 sheets in the supplier's batch MILL-77 (300 rejected at QC), 5 Kg ink without a batch */
const received = async () => {
  const { mr, po } = await s.sentPo('local');
  const [paper, ink] = po.lines;
  const grn = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 3000, batch: 'MILL-77' }, { poLineId: ink.id, quantity: 5 }] }, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns().sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
  const done = await s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2700, rejected: 300, reason: 'physical_damage' }, { lineId: grn.lines[1].id, accepted: 5 }] }), 'qadir');
  return { mr, po, grn, purchaseReturnId: done.purchaseReturnId as string };
};
/** A material issue slip of the MR's paper line from MILL-77, issued */
const issued = async (mr: { id: string; lines: { id: string }[] }, quantity: number) => {
  const slip = await s.inT(async (ctx) => issues().create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity, batch: 'MILL-77' }] }, await s.who('ravi')), 'ravi');
  return s.inT(async (ctx) => issues().issue(ctx, slip.id, await s.who('ravi')), 'ravi');
};

describe('batch trace', () => {
  test('forward: received from the supplier, rejected part into its own batch and back to the supplier, issued to the job net of what came back; a cancelled issue leaves nothing; in − out = now', async () => {
    const { mr, po, grn, purchaseReturnId } = await received();
    const slip = await issued(mr, 1000);
    await s.inT(async (ctx) => issues().recordReturn(ctx, slip.id, { lines: [{ lineId: slip.lines[0].id, quantity: 100, returnTo: 'stock', reason: 'job ran short of plates, sheets not used' }] }, await s.who('ravi')), 'ravi');
    const wrong = await issued(mr, 50);
    await s.inT(async (ctx) => issues().cancel(ctx, wrong.id, 'issued to the wrong machine', await s.who('ravi')), 'ravi');
    // The rejected 300 go back to the supplier (a debit note)
    const who = await s.who('mohan');
    await s.inT((ctx) => returns().send(ctx, who, purchaseReturnId, { via: 'manual' }), 'mohan');
    await s.inT((ctx) => returns().decide(ctx, who, purchaseReturnId, { decision: 'debit_note', remarks: 'agreed on the phone' }), 'mohan');
    await s.inT((ctx) => returns().dispatch(ctx, who, purchaseReturnId, {}), 'mohan');
    const pr = await s.inT((ctx) => returns().get(ctx, purchaseReturnId));

    const res = await get(`?itemId=${s.t.paper}&batch=MILL-77`);
    expect([res.status, res.body.message]).toEqual([200, 'Batch trace']);
    const t = res.body.data;
    expect(t).toMatchObject({ item: { id: s.t.paper, uom: 'Sheets' }, batch: 'MILL-77', cut: false });
    expect(t.batches.map((b: { batch: string; level: number }) => [b.batch, b.level])).toEqual([['MILL-77', 0], [`QC-${grn.number}`, 1]]);
    const [mill, rejected] = t.batches;
    // Came from: the GRN, its PO and the supplier, with the supplier's batch
    expect(mill.cameFrom).toEqual([expect.objectContaining({
      kind: 'receipt', quantity: 3000, document: expect.objectContaining({ id: grn.id, number: grn.number }), purchaseOrder: expect.objectContaining({ id: po.id, number: po.number }),
      supplier: { id: s.t.local, name: 'Gujarat Board House' }, supplierBatch: 'MILL-77',
    })]);
    // Went to: 300 rejected into their own batch; 900 kept by the job (1000 issued, 100 back); the cancelled 50 nowhere
    expect(mill.wentTo.map((l: { kind: string; quantity: number; otherBatch: string | null; otherStockType: string | null; document: { number: string } }) => [l.kind, l.quantity, l.otherBatch, l.otherStockType, l.document.number]))
      .toEqual([['to_batch', 300, `QC-${grn.number}`, 'blocked', grn.number], ['issue', 900, null, null, slip.number]]);
    expect(mill.wentTo[1]).toMatchObject({ requisition: { id: mr.id }, job: { id: expect.any(String), type: 'TJOB' } });
    expect(mill.now).toEqual([expect.objectContaining({ location: 'Main store', stockType: 'unrestricted', quantity: 1800 })]);
    expect(mill.totals).toEqual({ in: 3000, out: 1200, now: 1800, matches: true });
    // The rejected batch: made from MILL-77, back to the supplier on the purchase return, nothing left
    expect(rejected.cameFrom.map((l: { kind: string; quantity: number; otherBatch: string }) => [l.kind, l.quantity, l.otherBatch])).toEqual([['from_batch', 300, 'MILL-77']]);
    expect(rejected.wentTo.map((l: { kind: string; quantity: number; document: { number: string } }) => [l.kind, l.quantity, l.document.number])).toEqual([['to_supplier', 300, pr.number]]);
    expect(rejected.totals).toEqual({ in: 300, out: 300, now: 0, matches: true });
    // Its movements: every posting of MILL-77, the cancelled issue and its reversal among them
    expect(t.movements.filter((m: { reference: { number: string } | null }) => m.reference?.number === wrong.number).map((m: { quantity: number }) => m.quantity)).toEqual([-50, 50]);

    // Traced from the rejected batch: back to MILL-77 and its receipt
    const back = (await get(`?itemId=${s.t.paper}&batch=QC-${grn.number}`)).body.data;
    expect(back.batches.map((b: { batch: string; level: number }) => [b.batch, b.level])).toEqual([['MILL-77', -1], [`QC-${grn.number}`, 0]]);
    expect(back.batches[0].cameFrom[0]).toMatchObject({ kind: 'receipt', supplier: { name: 'Gujarat Board House' } });
  });

  test('backward from the job: the batches its MR was issued and the supplier each came from; the search by batch, supplier batch, GRN and job number; the right and the plants', async () => {
    const { mr, grn } = await received();
    await issued(mr, 400);
    const job = (await owner.query(`select d.id, d.number from material_requisitions mr join documents d on d.id = mr.job_doc_id where mr.id = $1`, [mr.id])).rows[0];
    const used = (await get(`/job/${job.id}`)).body.data;
    expect(used.job).toEqual({ id: job.id, type: 'TJOB', number: job.number });
    expect(used.materials).toEqual([expect.objectContaining({
      itemId: s.t.paper, batch: 'MILL-77', quantity: 400, uom: 'Sheets',
      origin: [expect.objectContaining({ kind: 'receipt', quantity: 3000, supplier: { id: s.t.local, name: 'Gujarat Board House' }, document: expect.objectContaining({ number: grn.number }) })],
    })]);

    const found = async (q: string) => (await get(`/search?q=${encodeURIComponent(q)}`)).body.data;
    expect((await found('mill-7')).batches.map((b: { batch: string; found: string }) => [b.batch, b.found])).toEqual([['MILL-77', 'batch']]);
    const byGrn = await found(grn.number);
    // The GRN's lines (the paper's MILL-77, the ink named after the GRN) and the rejected batch named after it
    expect(byGrn.batches.map((b: { batch: string }) => b.batch).sort()).toEqual(['MILL-77', grn.number, `QC-${grn.number}`].sort());
    expect((await found(job.number)).jobs).toEqual([{ id: job.id, type: 'TJOB', number: job.number }]);
    // % is a character searched for, not a wildcard
    expect((await found('%%')).batches).toEqual([]);
    expect((await get('/search?q=M')).body).toMatchObject({ status: false, message: 'Give at least 2 characters of a batch, a supplier\'s batch, a GRN or a Work Order number' });

    // The right: stock_read (the buyer has none); the plants: only the ones where the user holds it
    expect((await get(`?itemId=${s.t.paper}&batch=MILL-77`, 'kavya')).status).toBe(403);
    expect(await refusal(s.inT((ctx) => trace().trace(ctx, { companyIds: [], plantIds: [s.t.vapi] }, s.t.paper, 'MILL-77'))))
      .toBe('No stock of Art Card - 300 GSM - ITC has ever been in batch MILL-77 at a plant you may see');
    // (ravi holds stock_read at Ahmedabad only: the answer says so)
    expect((await get(`?itemId=${s.t.paper}&batch=NOPE`)).body).toMatchObject({ status: false, message: 'No stock of Art Card - 300 GSM - ITC has ever been in batch NOPE at a plant you may see' });
  });
});
