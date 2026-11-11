/**
 * A job made the way Phase 1 makes it, through the application's own services: an Order → SOB (front CMYK) → ArtWork
 * approved internally → Job Sheet complete → Job Card (its JMD made by the system). Optionally its plate made, its
 * material put in as opening stock, and released. Several orders on one sheet make a ganged sheet (its Gang Job
 * made and submitted through GangJobService, as test/production.test.ts does).
 */
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import { ArtworkService } from '../../../src/modules/artwork/artwork.service';
import { JobReleaseService } from '../../../src/modules/manufacturing/job-release.service';
import { ProcessStepsService } from '../../../src/modules/process-steps/process-steps.service';
import { JobCardService } from '../../../src/modules/production/job-card.service';
import { JobSheetService } from '../../../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../../../src/modules/sales/order-flow.service';
import { OrdersService } from '../../../src/modules/sales/orders.service';
import { SobService } from '../../../src/modules/sales/sob.service';
import { MrService } from '../../../src/modules/stock/mr.service';
import { InkCalculatorService } from '../../../src/modules/production/ink-calculator.service';
import { PDFDocument, PDFName } from 'pdf-lib';
import { GangJobService } from '../../../src/modules/production/gang-job.service';
import { runner, World } from './world';

export const jobs = (app: INestApplication, owner: Pool, w: () => World) => {
  const { inT, opening } = runner(app, w);
  /** An order to its approved ArtWork */
  const ordered = async (productId = w().product, quantity = 10000) => inT(async (ctx) => {
    const [o] = await app.get(OrdersService).create(ctx, { plantId: w().ahd, orderModeId: w().mode, clientId: w().client, productId, quantity });
    const { sob } = await app.get(OrderFlowService).completeOrder(ctx, o.id);
    await app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true } } });
    await app.get(OrderFlowService).completeSob(ctx, sob.id);
    const aws = app.get(ArtworkService);
    const aw = await aws.openOfSob(ctx, sob.id) as { id: string };
    await aws.update(ctx, aw.id, { nvz: ['Batch No'] });
    await aws.approveInternal(ctx, aw.id, { imageUrl: 'https://cdn.example.com/final.jpg' });
    return { orderId: o.id, sobId: sob.id, awId: aw.id, quantity };
  });
  /** A complete sheet of these orders (4 UPS each), its Gang Job approved when there are several, and its Job Card */
  const carded = async (orders: Awaited<ReturnType<typeof ordered>>[], ups = 4, paperItemId = w().paper) => {
    const sheets = app.get(JobSheetService);
    const gang = orders.length > 1;
    // A ganged sheet: its imposed PDF read (C, M, Y, K a quarter each) and each product's separated sheet, as test/production.test.ts does
    let frontInkReadingId: string | undefined;
    if (gang) {
      const doc = await PDFDocument.create();
      const page = doc.addPage([1000, 1000]);
      page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream('1 0 0 0 k 0 0 250 1000 re f 0 1 0 0 k 250 0 250 1000 re f 0 0 1 0 k 500 0 250 1000 re f 0 0 0 1 k 750 0 250 1000 re f')));
      const ink = app.get(InkCalculatorService);
      const measured = await ink.measure({ originalname: 'gang.pdf', buffer: Buffer.from(await doc.save({ useObjectStreams: false })) } as never);
      frontInkReadingId = (await inT((ctx) => ink.keep(ctx, 'gang.pdf', measured))).id;
    }
    const cut = gang ? { separatedWidthIn: 5, separatedLengthIn: 15, separatedSheetsPerParent: 2 } : {};
    const sheet = await inT((ctx) => sheets.create(ctx, { plantId: w().ahd, paperItemId, paperCut: 2, wastage: 100, jobSize: '20 x 30', machineName: 'Heidelberg CD 102', frontImageUrl: 'https://files.example/front.png', ...(frontInkReadingId ? { frontInkReadingId } : {}), rows: orders.map((o) => ({ artworkId: o.awId, ups, productionQty: o.quantity, ...cut })) }));
    const done = await inT((ctx) => sheets.complete(ctx, sheet.id));
    if (gang) {
      const gang = await inT((ctx) => app.get(GangJobService).create(ctx, { jobSheetId: sheet.id }));
      await inT((ctx) => app.get(GangJobService).submit(ctx, gang.id));
    }
    const card = await inT((ctx) => app.get(JobCardService).generate(ctx, { jobSheetId: sheet.id }));
    const { mr } = await inT((ctx) => app.get(JobCardService).demandOf(ctx, card.id));
    return { sheet: done, card, jmd: mr };
  };
  const plateMade = async (sheetId: string) => {
    const steps = app.get(ProcessStepsService);
    const made = await inT((ctx) => steps.makeFromSheet(ctx, { jobSheetId: sheetId, kind: 'printing_plate' }));
    await inT((ctx) => steps.markDone(ctx, made.steps[0].id, { note: 'made in house' }));
  };
  /** Opening stock for every line of the job's demand (what it still needs), at rate 1 */
  const stocked = async (jmdId: string, rate = 1) => {
    const mr = await inT((ctx) => app.get(MrService).get(ctx, jmdId));
    for (const l of mr.lines) await opening(l.itemId, l.quantity, w().store, rate);
  };
  const release = (cardId: string) => inT((ctx) => app.get(JobReleaseService).release(ctx, cardId, { reason: 'audit: the client takes what comes' }));
  /** One order, carded, plate made, stock in, released */
  const released = async (productId = w().product, { stock = true } = {}) => {
    const o = await ordered(productId);
    const c = await carded([o]);
    await plateMade(c.sheet.id);
    if (stock) await stocked(c.jmd.id);
    await release(c.card.id);
    return { ...o, ...c };
  };
  const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0]?.status as string;
  return { ordered, carded, plateMade, stocked, release, released, statusOf };
};
