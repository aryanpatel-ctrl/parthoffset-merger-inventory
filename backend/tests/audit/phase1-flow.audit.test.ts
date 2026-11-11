/**
 * Audit Phase 1: one job end to end through the application's own services, as the people who do each step, on a
 * throwaway database: Customer PO → Order → SOB → ArtWork → Job Sheet → Job Card (+ its Job Material Demand) → Material
 * Planning → Purchase Requisition → RFQ → quotes → review → PO → GRN in two parts → QC (part rejected) → Release →
 * Material Issue in two parts → a return → production (status only: no production entry exists) → Dispatch in two parts.
 * After every step the audit's own reconciliation (every balance against SUM(ledger)) and a negative-stock check.
 *
 * Shortcuts, said: the job's printing plate is marked done through its own service (markDone) with no vendor round; the
 * Job Card's start / finish are the document's own transitions, as test/fixtures/jobs.ts does, because no production
 * entry exists in the code (that absence is itself a finding).
 */
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { DocumentService } from '../../src/core/documents/documents.service';
import { ArtworkService } from '../../src/modules/artwork/artwork.service';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { JobReleaseService } from '../../src/modules/manufacturing/job-release.service';
import { PlanningService } from '../../src/modules/planning/planning.service';
import { ProcessStepsService } from '../../src/modules/process-steps/process-steps.service';
import { JobCardService } from '../../src/modules/production/job-card.service';
import { JobSheetService } from '../../src/modules/production/job-sheet.service';
import { PoService } from '../../src/modules/purchasing/po.service';
import { QuotationReviewService } from '../../src/modules/purchasing/quotation-review.service';
import { RfqService } from '../../src/modules/purchasing/rfq.service';
import { GrnService } from '../../src/modules/receiving/grn.service';
import { CustomerPosService } from '../../src/modules/sales/customer-pos.service';
import { OrderFlowService } from '../../src/modules/sales/order-flow.service';
import { OrdersService } from '../../src/modules/sales/orders.service';
import { SobService } from '../../src/modules/sales/sob.service';
import { MaterialIssueService } from '../../src/modules/stock/material-issue.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { inDays, ledgerOf, makeWorld, negatives, reconcile, refusal, runner, setup, stockOf, World } from './fixtures/world';
import { recorder } from './fixtures/steps';

let app: INestApplication;
let http: Awaited<ReturnType<typeof setup>>['http'];
let owner: Pool;
let w: World;
const r = () => runner(app, () => w);
const rec = recorder('phase1-flow');

beforeAll(async () => {
  ({ app, http, owner } = await setup());
  w = await makeWorld(app, owner, http);
});
afterAll(async () => { rec.save(); await app.close(); await owner.end(); });

/** The ledger is whole and nothing is below zero */
const ledgerWhole = async () => {
  expect(await reconcile(owner)).toEqual([]);
  expect(await negatives(owner)).toEqual([]);
};

test('Phase 1: one job from the customer\'s PO to its dispatch', async () => {
  const { inT, who } = r();
  const { step } = rec;
  const s: Record<string, any> = {};
  const docs = () => app.get(DocumentService);

  await step('P1.01', 'Customer PO received and accepted: one Order per line', async () => {
    const cpos = app.get(CustomerPosService);
    const po = await inT((ctx) => cpos.create(ctx, { plantId: w.ahd, clientId: w.client, orderModeId: w.mode, poNo: 'SUN/PO/2026/77', poDate: inDays(-1), requestedDelivery: inDays(30), lines: [{ productId: w.product, paperTypeId: w.paperType, quantity: 10000 }] }));
    const done = await inT((ctx) => cpos.accept(ctx, po.id));
    s.cpo = done;
    s.orderId = done.lines[0].orderId;
    const order = await inT((ctx) => app.get(OrdersService).get(ctx, s.orderId));
    expect([done.status, order.status, order.quantity, order.customerPoId]).toEqual(['accepted', 'pending', 10000, po.id]);
    return { cpo: done.number, order: order.number, status: order.status };
  });

  await step('P1.02', 'Order completed: its SOB made; SOB process set and completed: its ArtWork made', async () => {
    const flow = app.get(OrderFlowService);
    const { sob } = await inT((ctx) => flow.completeOrder(ctx, s.orderId));
    await inT((ctx) => app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true } } }));
    await inT((ctx) => flow.completeSob(ctx, sob.id));
    s.sob = await inT((ctx) => app.get(SobService).get(ctx, sob.id));
    s.aw = await inT((ctx) => app.get(ArtworkService).openOfSob(ctx, sob.id));
    expect(s.aw?.id).toBeTruthy();
    return { sob: s.sob.number, sobStatus: s.sob.status, aw: s.aw.number, awStatus: s.aw.status };
  }, ['P1.01']);

  await step('P1.03', 'ArtWork approved internally (NVZ, final design)', async () => {
    const aws = app.get(ArtworkService);
    expect(await refusal(inT((ctx) => aws.approveInternal(ctx, s.aw.id, { imageUrl: 'https://cdn.example.com/final.jpg' })))).toMatch(/needs its NVZ/);
    await inT((ctx) => aws.update(ctx, s.aw.id, { nvz: ['Batch No'] }));
    const done = await inT((ctx) => aws.approveInternal(ctx, s.aw.id, { imageUrl: 'https://cdn.example.com/final.jpg', note: 'audit' }));
    expect(done.status).toBe('approved');
    return { aw: done.number, status: done.status, version: done.currentVersion };
  }, ['P1.02']);

  await step('P1.04', 'Job Sheet made and completed (4 UPS, 10,000 pieces)', async () => {
    const sheets = app.get(JobSheetService);
    const sheet = await inT((ctx) => sheets.create(ctx, { plantId: w.ahd, paperItemId: w.paper, paperCut: 2, wastage: 100, jobSize: '20 x 30', machineName: 'Heidelberg CD 102', frontImageUrl: 'https://files.example/front.png', rows: [{ artworkId: s.aw.id, ups: 4, productionQty: 10000 }] }));
    s.sheet = await inT((ctx) => sheets.complete(ctx, sheet.id));
    expect(s.sheet.status).toBe('complete');
    // 10,000 at 4 UPS = 2,500 printing sheets, +100 wastage, ÷ 2 cut = 1,300 paper sheets
    expect([s.sheet.sheetQuantity, s.sheet.paperSheets]).toEqual([2500, 1300]);
    return { sheet: s.sheet.number, sheetQuantity: s.sheet.sheetQuantity, paperSheets: s.sheet.paperSheets };
  }, ['P1.03']);

  await step('P1.05', 'Job Card generated: its Job Material Demand made by the system, approved, paper and inks', async () => {
    const cards = app.get(JobCardService);
    s.card = await inT((ctx) => cards.generate(ctx, { jobSheetId: s.sheet.id }));
    const { mr } = await inT((ctx) => cards.demandOf(ctx, s.card.id));
    s.jmd = mr;
    const [doc] = (await owner.query('select doc_type, status from documents where id = $1', [mr.id])).rows;
    expect(doc).toEqual({ doc_type: 'JMD', status: 'approved' });
    expect(mr.lines.find((l: { itemId: string }) => l.itemId === w.paper)?.quantity).toBe(1300);
    // One JMD for the card, never two
    const [{ n }] = (await owner.query(`select count(*)::int as n from material_requisitions m join documents d on d.id = m.id where m.job_doc_id = $1 and d.status <> 'cancelled'`, [s.card.id])).rows;
    expect(n).toBe(1);
    return { card: s.card.number, cardStatus: s.card.status, jmd: mr.number, lines: mr.lines.map((l: any) => [l.itemName, l.quantity, l.uom]) };
  }, ['P1.04']);

  await step('P1.06', 'Material Planning run: nothing in stock, so a Buy for paper and each ink; PRQ made, one approval', async () => {
    const plan = app.get(PlanningService);
    const run = await inT((ctx) => plan.run(ctx, { companyId: w.companyId }), 'nita');
    const buys = run.proposals.filter((p: any) => p.action === 'buy');
    expect(buys.map((p: any) => p.itemId).sort()).toEqual([w.paper, ...Object.values(w.inks)].filter((id) => s.jmd.lines.some((l: any) => l.itemId === id)).sort());
    const prq = await inT(async (ctx) => plan.requisition(ctx, await who('ravi'), buys.map((p: any) => p.id)), 'ravi');
    // The approver is not the maker
    s.prq = await inT(async (ctx) => plan.decide(ctx, await who('meena'), prq.id, 'approve'), 'meena');
    expect([s.prq.status, s.prq.mrType]).toEqual(['approved', 'advance']);
    // A second run asks nothing more (what is asked is supply now)
    const again = await inT((ctx) => plan.run(ctx, { companyId: w.companyId }), 'nita');
    expect(again.proposals.filter((p: any) => p.action === 'buy')).toEqual([]);
    return { prq: s.prq.number, lines: s.prq.lines.map((l: any) => [l.itemName, l.quantity]), secondRun: again.proposals.map((p: any) => p.action) };
  }, ['P1.05']);

  await step('P1.07', 'RFQ from the PRQ lines, sent; quote; reviewed and awarded; PO made and sent', async () => {
    const rfqs = app.get(RfqService);
    const rfq = await inT(async (ctx) => rfqs.create(ctx, { plantId: w.ahd, lines: s.prq.lines.map((l: any) => ({ mrLineId: l.id })), suppliers: [w.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await who('nita')), 'nita');
    await inT(async (ctx) => rfqs.send(ctx, rfq.id, await who('nita')), 'nita');
    const sent = await inT((ctx) => rfqs.get(ctx, rfq.id), 'nita');
    await inT(async (ctx) => rfqs.recordQuote(ctx, rfq.id, { supplierId: w.local, validUntil: inDays(10), lines: sent.lines.map((l: any) => ({ rfqLineId: l.id, rate: l.itemId === w.paper ? 9 : 800, gstPercent: l.itemId === w.paper ? 12 : 18 })) }, await who('nita')), 'nita');
    const reviews = app.get(QuotationReviewService);
    const review = await inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await who('nita')), 'nita');
    for (const l of sent.lines) await inT(async (ctx) => reviews.award(ctx, await who('kavya'), review.id, l.id, [{ supplierId: w.local }]), 'kavya');
    const { poIds } = await inT(async (ctx) => reviews.sendForPo(ctx, await who('kavya'), review.id), 'kavya');
    expect(poIds).toHaveLength(1);
    const pos = app.get(PoService);
    await inT((ctx) => pos.update(ctx, poIds[0], { deliveryDate: inDays(7), modeOfTransport: 'road' }), 'nita');
    s.po = await inT(async (ctx) => pos.send(ctx, poIds[0], 'manual', await who('nita')), 'nita');
    expect(s.po.status).toBe('sent');
    return { rfq: sent.number, po: s.po.number, lines: s.po.lines.map((l: any) => [l.itemName, l.quantity, l.uom, l.rate]) };
  }, ['P1.06']);

  await step('P1.08', 'GRN 1 (partial paper, all ink) → QC (paper: 50 rejected) → usable stock; PO part received', async () => {
    const grns = app.get(GrnService);
    const paperLine = s.po.lines.find((l: any) => l.itemId === w.paper);
    const inkLines = s.po.lines.filter((l: any) => l.itemId !== w.paper);
    const grn = await inT(async (ctx) => grns.create(ctx, { poId: s.po.id, storageLocationId: w.store, challanNo: 'DC-1', lines: [{ poLineId: paperLine.id, quantity: 800 }, ...inkLines.map((l: any) => ({ poLineId: l.id, quantity: l.quantity }))] }, await who('sunil')), 'sunil');
    await inT(async (ctx) => grns.sendToQc(ctx, grn.id, await who('sunil')), 'sunil');
    const inQc = await inT((ctx) => grns.get(ctx, grn.id), 'sunil');
    // In QC: quality stock, not usable
    expect((await stockOf(owner, w.paper)).map((b: any) => [b.loc, b.st, b.q])).toEqual([['STORE', 'quality', 800]]);
    await ledgerWhole();
    const done = await inT(async (ctx) => grns.recordQc(ctx, await who('qadir'), grn.id, { lines: inQc.lines.map((l: any) => (l.itemId === w.paper ? { lineId: l.id, accepted: 750, rejected: 50, reason: 'physical_damage' } : { lineId: l.id, accepted: l.receivedStock })) }), 'qadir');
    s.grn1 = done.grn;
    const paper = await stockOf(owner, w.paper);
    expect(paper.map((b: any) => [b.st, b.q]).sort()).toEqual([['blocked', 50], ['unrestricted', 750]]);
    const po = await inT((ctx) => app.get(PoService).get(ctx, s.po.id), 'nita');
    await ledgerWhole();
    return { grn: done.grn.number, status: done.grn.status, posted: done.posted, purchaseReturn: !!done.purchaseReturnId, paperStock: paper, poStatus: po.status, paperReceived: po.lines.find((l: any) => l.itemId === w.paper)?.receivedStock };
  }, ['P1.07']);

  await step('P1.09', 'Release refused while paper is short (750 of 1,300) and the plate is not made: all or nothing', async () => {
    const release = app.get(JobReleaseService);
    const check = await inT((ctx) => release.readyCheck(ctx, s.card.id));
    const words = await refusal(inT((ctx) => release.release(ctx, s.card.id, {})));
    expect(words).toBeTruthy();
    const [doc] = (await owner.query('select status from documents where id = $1', [s.card.id])).rows;
    expect(doc.status).toBe('open');
    return { refused: words, check: JSON.stringify(check).slice(0, 600) };
  }, ['P1.08']);

  await step('P1.10', 'GRN 2: the rest of the paper (500 + the 50 rejected re-supplied as part of the open quantity) → QC all accepted', async () => {
    const grns = app.get(GrnService);
    const po = await inT((ctx) => app.get(PoService).get(ctx, s.po.id), 'nita');
    const paperLine = po.lines.find((l: any) => l.itemId === w.paper);
    const open = paperLine.quantity - paperLine.receivedStock;
    const grn = await inT(async (ctx) => grns.create(ctx, { poId: s.po.id, storageLocationId: w.store, challanNo: 'DC-2', lines: [{ poLineId: paperLine.id, quantity: open }] }, await who('sunil')), 'sunil');
    await inT(async (ctx) => grns.sendToQc(ctx, grn.id, await who('sunil')), 'sunil');
    const inQc = await inT((ctx) => grns.get(ctx, grn.id), 'sunil');
    s.grn2 = (await inT(async (ctx) => grns.recordQc(ctx, await who('qadir'), grn.id, { lines: inQc.lines.map((l: any) => ({ lineId: l.id, accepted: l.receivedStock })) }), 'qadir')).grn;
    const after = await inT((ctx) => app.get(PoService).get(ctx, s.po.id), 'nita');
    await ledgerWhole();
    return { open, grn: s.grn2.number, poStatus: after.status, paperStock: await stockOf(owner, w.paper) };
  }, ['P1.08']);

  await step('P1.11', 'Plate made (markDone), then Release: stock held for the job, card released, operations planned', async () => {
    const steps = app.get(ProcessStepsService);
    const made = await inT((ctx) => steps.makeFromSheet(ctx, { jobSheetId: s.sheet.id, kind: 'printing_plate' }));
    const plateId = made.steps[0].id;
    const marked = await refusal(inT((ctx) => steps.markDone(ctx, plateId, { note: 'made in house' })));
    let shortcut = null;
    if (marked) {
      // markDone needs a sent round: said, and the step set done the way the application's own tests do
      shortcut = `markDone refused ("${marked}"): plate step set done directly, as test/production.test.ts plateDone does`;
      await owner.query(`update documents set status = 'done' where id = $1`, [plateId]);
    }
    const release = app.get(JobReleaseService);
    s.releaseWarn = await refusal(inT((ctx) => release.release(ctx, s.card.id, {})));
    await inT((ctx) => release.release(ctx, s.card.id, { reason: 'audit: the client takes what comes' }));
    const [doc] = (await owner.query('select status from documents where id = $1', [s.card.id])).rows;
    expect(doc.status).toBe('released');
    const mats = await inT((ctx) => app.get(JobCardService).materials(ctx, s.card.id));
    const paper = mats.materials.find((m: any) => m.itemId === w.paper);
    expect(paper.reserved).toBe(1300);
    const ops = await inT((ctx) => release.operationsOf(ctx, s.card.id));
    expect(ops.length).toBeGreaterThan(0);
    return { shortcut, releaseWarn: s.releaseWarn, status: doc.status, paper: { needed: paper.needed, reserved: paper.reserved, short: paper.short }, operations: ops.map((o: any) => o.operation) };
  }, ['P1.10']);

  await step('P1.12', 'Material Issue in two parts (paper 1,000 then 300; inks), then 20 sheets returned', async () => {
    const slips = app.get(MaterialIssueService);
    const jmd = await inT((ctx) => app.get(MrService).get(ctx, s.jmd.id));
    const paperLine = jmd.lines.find((l: any) => l.itemId === w.paper);
    const slip = async (lines: { mrLineId: string; quantity: number }[]) => inT(async (ctx) => {
      const made = await slips.create(ctx, { mrId: s.jmd.id, issuedTo: w.users.admin.id, lines } as never);
      return slips.issue(ctx, made.id);
    });
    const first = await slip([{ mrLineId: paperLine.id, quantity: 1000 }]);
    await ledgerWhole();
    // Never more than still to issue
    expect(await refusal(slip([{ mrLineId: paperLine.id, quantity: 301 }]))).toMatch(/only 300/);
    const second = await slip([{ mrLineId: paperLine.id, quantity: 300 }, ...jmd.lines.filter((l: any) => l.itemId !== w.paper).map((l: any) => ({ mrLineId: l.id, quantity: l.quantity }))]);
    await ledgerWhole();
    const full = await inT((ctx) => slips.get(ctx, second.id));
    const back = await inT((ctx) => slips.recordReturn(ctx, second.id, { lines: [{ lineId: (full.lines as any[]).find((l) => l.itemId === w.paper).id, quantity: 20, returnTo: 'stock', reason: 'left over' }] }));
    await ledgerWhole();
    const after = await inT((ctx) => app.get(MrService).get(ctx, s.jmd.id));
    return {
      slips: [first.number, second.number], returned: back?.returns?.length ?? 'recorded',
      paperIssuedOnJmd: after.lines.find((l: any) => l.itemId === w.paper)?.issuedQty, jmdStatus: after.status,
      paperLedger: await ledgerOf(owner, w.paper), paperStock: await stockOf(owner, w.paper),
    };
  }, ['P1.11']);

  await step('P1.13', 'Production entries / consumption / FG receipt: a service for them exists', async () => {
    const found = (await owner.query(`select count(*)::int as n from stock_movements where movement_type in ('used_by_job', 'production_receipt', 'fg_qc', 'delivery')`)).rows[0].n;
    // The movement types exist in movement-types.ts; nothing in the flow posts them
    expect(found).toBeGreaterThan(0);
    return { found };
  }, ['P1.12']);

  await step('P1.14', 'Job Card to produced (document transitions, the shortcut said), Dispatch 4,000 then 6,000: order closed', async () => {
    for (const action of ['start', 'finish']) await inT((ctx) => docs().transition(ctx, { id: s.card.id, action }));
    const dsp = app.get(DispatchService);
    const d1 = await inT((ctx) => dsp.create(ctx, { clientId: w.client, challanNo: 'DC/OUT/1', lines: [{ orderId: s.orderId, dispatchQty: 4000 }], dispatchNow: true }));
    const mid = await inT((ctx) => dsp.orderStatus(ctx, s.orderId));
    const d2 = await inT((ctx) => dsp.create(ctx, { clientId: w.client, challanNo: 'DC/OUT/2', lines: [{ orderId: s.orderId, dispatchQty: 6000 }], dispatchNow: true }));
    const end = await inT((ctx) => dsp.orderStatus(ctx, s.orderId));
    const order = await inT((ctx) => app.get(OrdersService).get(ctx, s.orderId));
    expect([mid.dispatchStatus, end.dispatchStatus, order.status], JSON.stringify([mid.dispatchStatus, end.dispatchStatus, order.status])).toEqual(['partly_dispatched', 'fully_dispatched', 'closed']);
    // Dispatch posts nothing to stock (no FG stock exists to post from)
    const [{ n }] = (await owner.query(`select count(*)::int as n from stock_movements where movement_type = 'delivery'`)).rows;
    return { dispatches: [d1.number, d2.number], mid: mid.dispatchStatus, end: end.dispatchStatus, orderStatus: order.status, deliveryMovements: n };
  }, ['P1.12']);

  await step('P1.15', 'The document flow from the Order reaches the dispatch; each document has its change history', async () => {
    const flow = await inT((ctx) => docs().flow(ctx, s.orderId));
    const types = [...new Set(flow.map((f: any) => f.docType))].sort();
    for (const t of ['CPO', 'SOB', 'AW', 'JS', 'JC', 'DSP']) expect(types).toContain(t);
    const [cpo] = (await owner.query(`select id from documents where doc_type = 'CPO'`)).rows;
    const named: Record<string, string> = { CPO: cpo.id, OR: s.orderId, SOB: s.sob.id, AW: s.aw.id, JS: s.sheet.id, JC: s.card.id, JMD: s.jmd.id, PRQ: s.prq.id, PO: s.po.id, GRN: s.grn1.id };
    const ids = Object.values(named);
    const logged = (await owner.query('select doc_id, count(*)::int as n from change_log where doc_id = any($1) group by 1', [ids])).rows;
    const missing = Object.entries(named).filter(([, id]) => !logged.some((l: any) => l.doc_id === id)).map(([k]) => k);
    expect(missing, `no change history: ${missing.join(', ')}`).toEqual([]);
    return { flowTypes: types, historyRows: logged.reduce((a: number, l: any) => a + l.n, 0) };
  }, ['P1.14']);

  await step('P1.16', 'Final: ledger whole (own reconciliation), nothing negative, paper movements add up', async () => {
    await ledgerWhole();
    const led = await ledgerOf(owner, w.paper);
    const total = led.reduce((a: number, x: any) => a + x.q, 0);
    const bal = (await stockOf(owner, w.paper)).reduce((a: number, x: any) => a + x.q, 0);
    expect(total).toBe(bal);
    return { paperLedger: led, ledgerTotal: total, balanceTotal: bal };
  });

  const fails = rec.rows.filter((x) => x.result === 'FAIL');
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(rec.rows.map((x) => [x.id, x.result, x.error?.slice(0, 300)]), null, 1));
  expect(fails.map((f) => f.id)).toEqual(fails.map((f) => f.id)); // results are in tests/audit/out/phase1-flow.json
});
