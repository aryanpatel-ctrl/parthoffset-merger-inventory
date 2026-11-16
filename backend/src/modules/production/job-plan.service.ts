import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { machines, ordersReceived, products } from '../../db/schema';
import type { JobCardProcess, JobCardRow } from '../../db/schema/production';
import { OperationKind } from '../masters/domain/operations';
import { OperationStandardsService } from '../masters/operation-standards.service';
import { RoutingsService } from '../masters/routings.service';
import { placedSteps, planOperations, PlanRow, PlanWorkCentre } from './domain/operations-plan';

/** A SOB's process as a Job Card keeps it (the plan reads its finishing) */
export const processOfSob = (s: SobProcessFacts): JobCardProcess['sobs'][number] => ({
  sobId: s.id, sobNumber: s.number as string, processSide: s.processSide, boxStyle: s.boxStyle, sizeInMm: s.sizeInMm, front: s.front, back: s.back,
  finishing: {
    dieCut: s.dieCut, emboss: s.emboss, dieCutEmboss: s.dieCutEmboss, cutting: s.cutting, folding: s.folding, bindingId: s.bindingId, pestingId: s.pestingId,
    backToBackPesting: s.backToBackPesting, windowPesting: s.windowPesting, comment: s.comment,
  },
});

/** What processOfSob reads of a SOB */
type SobProcess = JobCardProcess['sobs'][number];
type Finishing = SobProcess['finishing'];
export interface SobProcessFacts {
  id: string; number: string | null; processSide: SobProcess['processSide']; boxStyle: SobProcess['boxStyle']; sizeInMm: SobProcess['sizeInMm']; front: SobProcess['front']; back: SobProcess['back'];
  dieCut: Finishing['dieCut']; emboss: Finishing['emboss']; dieCutEmboss: Finishing['dieCutEmboss']; cutting: Finishing['cutting']; folding: Finishing['folding']; bindingId: Finishing['bindingId'];
  pestingId: Finishing['pestingId']; backToBackPesting: Finishing['backToBackPesting']; windowPesting: Finishing['windowPesting']; comment: Finishing['comment'];
}

/** A Job Sheet's rows as its Job Card keeps them */
export const cardRowsOf = (sheet: { rows: SheetRowFacts[] }): JobCardRow[] => sheet.rows.map((r) => ({
  artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber,
  clientName: r.clientName, productName: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty,
  artworkVersion: r.artworkVersion, separatedWidthIn: r.separatedWidthIn, separatedLengthIn: r.separatedLengthIn, separatedSheetsPerParent: r.separatedSheetsPerParent, piecesPerPack: r.piecesPerPack,
  batches: r.batches.map((b) => ({ batchId: b.batchId, name: b.name, orderQuantity: b.orderQuantity, ups: b.ups, productionQty: b.productionQty })),
})) as JobCardRow[];
type SheetRowFacts = Omit<JobCardRow, 'batches'> & { batches: { batchId: JobCardRow['batches'][number]['batchId'] | null; name: string; orderQuantity: number | null; ups: number; productionQty: number }[] };

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** What the plan reads of a Job Card */
export interface PlanCard { number: string | null; plantId: string; paperCut: number; paperSheets: number; sheetQuantity: number; wastage: number; machineId: string | null; process: JobCardProcess; rows: JobCardRow[] }

/**
 * The one calculation of a job's steps, wherever it is asked: when the Job Card is made, and when it is released. The
 * routings, machines and standard values it reads, put to planOperations.
 */
@Injectable()
export class JobPlanService {
  constructor(private readonly routings: RoutingsService, private readonly standards: OperationStandardsService) {}

  /** The steps its routing and SOBs ask for what the card prints now, and what is missing from them */
  async of(ctx: Ctx, card: PlanCard) {
    const orderIds = [...new Set(card.rows.map((r) => r.orderId))];
    const orders = await ctx.tx.select({ id: ordersReceived.id, productId: ordersReceived.productId, categoryId: ordersReceived.categoryId, productName: products.name })
      .from(ordersReceived).leftJoin(products, eq(products.id, ordersReceived.productId)).where(inArray(ordersReceived.id, orderIds));
    const places = await ctx.tx.select({ id: machines.id, operationKinds: machines.operationKinds, outside: machines.outside }).from(machines)
      .where(and(eq(machines.plantId, card.plantId), eq(machines.status, 1))).orderBy(asc(machines.name));
    const normally = (await this.routings.standardSteps(ctx, card.plantId)).map((s) => ({ ...s, operation: s.operation as OperationKind }));
    const rows: PlanRow[] = [];
    for (const r of card.rows) {
      const order = orders.find((o) => o.id === r.orderId);
      const routing = order?.categoryId ? await this.routings.forJob(ctx, { plantId: card.plantId, categoryId: order.categoryId, productId: order.productId }) : null;
      rows.push({
        sobId: r.sobId, sobNumber: r.sobNumber, ups: r.ups, productionQty: r.productionQty, routingName: order?.productName ?? r.productName, separatedPerParent: r.separatedSheetsPerParent,
        routing: routing ? { id: routing.id, steps: placedSteps(routing.steps.map((s) => ({ seq: s.seq, operation: s.operation as OperationKind, required: s.required, workCentreId: s.workCentreId, mayRunOutside: s.mayRunOutside })), places, normally) } : null,
      });
    }
    const ids = [...new Set([card.machineId, ...rows.flatMap((r) => r.routing?.steps.map((s) => s.workCentreId) ?? [])].filter((x): x is string => !!x))];
    const found = ids.length ? await ctx.tx.select().from(machines).where(inArray(machines.id, ids)) : [];
    const workCentres = new Map<string, PlanWorkCentre>(found.map((m) => [m.id, {
      id: m.id, name: m.name, outside: m.outside, supplierId: m.supplierId, operationKinds: m.operationKinds, maxColours: m.maxColours, speedPerHour: m.speedPerHour,
      makeReadyMinutes: num(m.makeReadyMinutes), makeReadyWasteSheets: m.makeReadyWasteSheets, runningWastePct: num(m.runningWastePct),
    }]));
    const plan = planOperations({
      cardNumber: card.number as string, paperCut: card.paperCut, paperSheets: card.paperSheets, printingSheets: card.sheetQuantity + card.wastage,
      process: { paperCut: card.paperCut, sobs: card.process.sobs }, rows, workCentres, printingMachineId: card.machineId, plantId: card.plantId, standards: await this.standards.forPlant(ctx, card.plantId),
    });
    return { ...plan, machineNames: new Map(found.map((m) => [m.id, m.name])) };
  }
}
