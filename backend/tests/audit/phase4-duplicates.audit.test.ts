/**
 * Audit Phase 4 (records): can the same record be made twice? Each pair of calls runs at the same time, in two
 * transactions, as two people (or one double click) would: a Purchase Requisition from the same MRP proposals, RFQs for
 * the same requisition line, GRNs for the same PO line, a Job Card for the same sheet, a Release, an issue slip issued
 * twice, dispatches beyond the order. Phase 4's duplicate logic and endpoints are a code review (the report).
 */
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { DocumentService } from '../../src/core/documents/documents.service';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { JobReleaseService } from '../../src/modules/manufacturing/job-release.service';
import { PlanningService } from '../../src/modules/planning/planning.service';
import { JobCardService } from '../../src/modules/production/job-card.service';
import { JobSheetService } from '../../src/modules/production/job-sheet.service';
import { RfqService } from '../../src/modules/purchasing/rfq.service';
import { GrnService } from '../../src/modules/receiving/grn.service';
import { MaterialIssueService } from '../../src/modules/stock/material-issue.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { buying } from './fixtures/buying';
import { jobs } from './fixtures/job';
import { recorder } from './fixtures/steps';
import { inDays, makeWorld, negatives, reconcile, runner, setup, World } from './fixtures/world';

let app: INestApplication;
let http: Awaited<ReturnType<typeof setup>>['http'];
let owner: Pool;
let w: World;
const rec = recorder('phase4-duplicates');

beforeAll(async () => {
  ({ app, http, owner } = await setup());
  w = await makeWorld(app, owner, http);
});
afterAll(async () => { rec.save(); await app.close(); await owner.end(); });

const settled = (r: PromiseSettledResult<unknown>[]) => ({ ok: r.filter((x) => x.status === 'fulfilled').length, refused: r.filter((x) => x.status === 'rejected').map((x) => String(((x as PromiseRejectedResult).reason as Error)?.message).slice(0, 200)) });

test('Phase 4: the same record made twice at once', async () => {
  const { inT, who, opening } = runner(app, () => w);
  const j = jobs(app, owner, () => w);
  const b = buying(app, () => w);
  const { step } = rec;
  const twice = <T>(f: () => Promise<T>) => Promise.allSettled([f(), f()]);

  await step('D1', 'A Purchase Requisition from the same MRP proposals, asked twice at once: one PRQ', async () => {
    const o = await j.ordered();
    await j.carded([o]);
    const plan = app.get(PlanningService);
    const run = await inT((ctx) => plan.run(ctx, { companyId: w.companyId }), 'nita');
    const ids = run.proposals.filter((p: any) => p.action === 'buy').map((p: any) => p.id);
    const r = settled(await twice(() => inT(async (ctx) => plan.requisition(ctx, await who('ravi'), ids), 'ravi')));
    const prqs = (await owner.query(`select count(*)::int as n from documents where doc_type = 'PRQ' and status <> 'cancelled'`)).rows[0].n;
    const asked = (await owner.query(`select coalesce(sum(l.quantity), 0)::float as q from mr_lines l join documents d on d.id = l.mr_id where d.doc_type = 'PRQ' and l.item_id = $1`, [w.paper])).rows[0].q;
    expect([prqs, asked], JSON.stringify(r)).toEqual([1, 1300]);
    return { ...r, prqs, paperAsked: asked };
  });

  await step('D2', 'RFQs for the same approved requisition line, made twice at once: never more asked than the line', async () => {
    const prq = await b.approvedPrq(w.plate, 100);
    const rfqs = app.get(RfqService);
    const r = settled(await twice(() => inT(async (ctx) => rfqs.create(ctx, { plantId: w.ahd, lines: [{ mrLineId: prq.lines[0].id }], suppliers: [w.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await who('nita')), 'nita')));
    const asked = (await owner.query(`select coalesce(sum(rl.quantity), 0)::float as q, count(*)::int as n from rfq_lines rl join documents d on d.id = rl.rfq_id where rl.mr_line_id = $1 and d.status <> 'cancelled'`, [prq.lines[0].id])).rows[0];
    expect(asked.q, `two RFQs at once: ${JSON.stringify({ ...r, asked })}`).toBeLessThanOrEqual(100);
    return { ...r, rfqLines: asked.n, quantityAsked: asked.q, line: 100 };
  });

  await step('D3', 'Two GRNs for the whole of one PO line at once: never more than ordered', async () => {
    const po = await b.sentPo(w.inks.k, 20);
    const grns = app.get(GrnService);
    const r = settled(await twice(() => inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: w.store, challanNo: `DC-${Math.random()}`, lines: [{ poLineId: po.lines[0].id, quantity: 20 }] }, await who('sunil')), 'sunil')));
    const claimed = (await owner.query(`select coalesce(sum(gl.quantity), 0)::float as q from grn_lines gl join documents d on d.id = gl.grn_id where gl.po_line_id = $1 and d.status <> 'cancelled'`, [po.lines[0].id])).rows[0].q;
    expect(claimed).toBe(20);
    return { ...r, claimed };
  });

  await step('D4', 'A Job Card for the same sheet, generated twice at once: one card, one JMD', async () => {
    const o = await j.ordered(w.product2);
    const sheets = app.get(JobSheetService);
    const sheet = await inT((ctx) => sheets.create(ctx, { plantId: w.ahd, paperItemId: w.paper, paperCut: 2, wastage: 100, jobSize: '20 x 30', machineName: 'Heidelberg CD 102', frontImageUrl: 'https://files.example/front.png', rows: [{ artworkId: o.awId, ups: 4, productionQty: o.quantity }] }));
    await inT((ctx) => sheets.complete(ctx, sheet.id));
    const r = settled(await twice(() => inT((ctx) => app.get(JobCardService).generate(ctx, { jobSheetId: sheet.id }))));
    const cards = (await owner.query(`select count(*)::int as n from job_cards c join documents d on d.id = c.id where c.sheet_id = $1 and d.status <> 'cancelled'`, [sheet.id])).rows[0].n;
    const [card] = (await owner.query(`select c.id from job_cards c where c.sheet_id = $1`, [sheet.id])).rows;
    const demand = settled(await twice(() => inT((ctx) => app.get(JobCardService).demandOf(ctx, card.id))));
    const jmds = (await owner.query(`select count(*)::int as n from material_requisitions m join documents d on d.id = m.id where m.job_doc_id = $1 and d.status <> 'cancelled'`, [card.id])).rows[0].n;
    expect([cards, jmds]).toEqual([1, 1]);
    s.card = card.id;
    s.sheet = sheet.id;
    return { generate: r, cards, demandOf: demand, jmds };
  });

  await step('D5', 'Release pressed twice at once: released once, held once', async () => {
    await j.plateMade(s.sheet);
    const { mr } = await inT((ctx) => app.get(JobCardService).demandOf(ctx, s.card));
    await j.stocked(mr.id);
    // The D1 job (open, its demand earlier) wants the same paper and inks: enough for both
    await j.stocked(mr.id);
    const r = settled(await twice(() => inT((ctx) => app.get(JobReleaseService).release(ctx, s.card, { reason: 'audit: the client takes what comes' }))));
    const releases = (await owner.query('select count(*)::int as n from job_card_releases where job_card_id = $1', [s.card]).catch((e) => ({ rows: [{ n: `n/a (${e.message.slice(0, 60)})` }] }))).rows[0].n;
    const ops = (await owner.query('select count(*)::int as n from job_card_operations where job_card_id = $1', [s.card]).catch((e) => ({ rows: [{ n: `n/a (${e.message.slice(0, 60)})` }] }))).rows[0].n;
    const paper = (await inT((ctx) => app.get(JobCardService).materials(ctx, s.card))).materials.find((m: any) => m.itemId === w.paper);
    expect([r.ok, paper.reserved], JSON.stringify(r)).toEqual([1, 1300]);
    s.mr = mr.id;
    return { ...r, releaseRows: releases, operations: ops, held: paper.reserved };
  }, ['D4']);

  await step('D6', 'One issue slip issued twice at once: one posting, the MR counts it once', async () => {
    const mr = await inT((ctx) => app.get(MrService).get(ctx, s.mr));
    const line = mr.lines.find((l: any) => l.itemId === w.paper);
    const slips = app.get(MaterialIssueService);
    const slip = await inT((ctx) => slips.create(ctx, { mrId: s.mr, issuedTo: w.users.admin.id, lines: [{ mrLineId: line.id, quantity: 500 }] } as never));
    const r = settled(await twice(() => inT((ctx) => slips.issue(ctx, slip.id))));
    const docs = (await owner.query('select count(*)::int as n from material_documents where reference_doc_id = $1', [slip.id])).rows[0].n;
    const issued = (await inT((ctx) => app.get(MrService).get(ctx, s.mr))).lines.find((l: any) => l.id === line.id).issuedQty;
    expect([docs, issued]).toEqual([1, 500]);
    return { ...r, postings: docs, issuedOnMr: issued };
  }, ['D5']);

  await step('D7', 'Two dispatches of all of one order at once: never more than produced', async () => {
    for (const action of ['start', 'finish']) await inT((ctx) => app.get(DocumentService).transition(ctx, { id: s.card, action }));
    const [{ order_id: orderId }] = (await owner.query(`select f.id as order_id from documents f where f.doc_type = 'OR' order by f.created_at desc limit 1`)).rows;
    const dsp = app.get(DispatchService);
    let n = 0;
    const r = settled(await twice(() => { n += 1; const challanNo = `DC/D7/${n}`; return inT((ctx) => dsp.create(ctx, { clientId: w.client, challanNo, lines: [{ orderId, dispatchQty: 10000 }], dispatchNow: true })); }));
    const status = await inT((ctx) => dsp.orderStatus(ctx, orderId));
    expect(status.dispatched).toBeLessThanOrEqual(status.produced);
    return { ...r, ordered: status.ordered, produced: status.produced, dispatched: status.dispatched };
  }, ['D6']);

  await step('D8', 'After it all: the ledger whole, nothing negative', async () => {
    expect([await reconcile(owner), await negatives(owner)]).toEqual([[], []]);
    return { ok: true };
  });

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(rec.rows.map((x) => [x.id, x.result, x.error?.slice(0, 300)]), null, 1));
});

const s: Record<string, string> = {};
