import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { jobCardPlanSteps, machines, ordersReceived, products } from '../../db/schema';
import type { JobCardProcess, JobCardRow } from '../../db/schema/production';
import { OperationKind } from '../masters/domain/operations';
import { OperationStandardsService } from '../masters/operation-standards.service';
import { RoutingsService } from '../masters/routings.service';
import { placedSteps, planOperations, PlanRow, PlanStep, PlanWorkCentre } from './domain/operations-plan';
import { CardStep, copiedSteps, rowStepsOf } from './domain/plan-steps';
import { OperationTypesService } from '../masters/operation-types.service';

/** A SOB's process as a Job Card keeps it (the plan reads its finishing) */
export const processOfSob = (s: SobProcessFacts): JobCardProcess['sobs'][number] => ({
  sobId: s.id, sobNumber: s.number as string, processSide: s.processSide, boxStyle: s.boxStyle, sizeInMm: s.sizeInMm, front: s.front, back: s.back,
  finishing: {
    dieCut: s.dieCut, emboss: s.emboss, dieCutEmboss: s.dieCutEmboss, cutting: s.cutting, folding: s.folding, bindingId: s.bindingId, pestingId: s.pestingId,
    backToBackPesting: s.backToBackPesting, windowPesting: s.windowPesting, otherOperations: s.otherOperations ?? [], comment: s.comment,
  },
});

/** What processOfSob reads of a SOB */
type SobProcess = JobCardProcess['sobs'][number];
type Finishing = SobProcess['finishing'];
export interface SobProcessFacts {
  id: string; number: string | null; processSide: SobProcess['processSide']; boxStyle: SobProcess['boxStyle']; sizeInMm: SobProcess['sizeInMm']; front: SobProcess['front']; back: SobProcess['back'];
  dieCut: Finishing['dieCut']; emboss: Finishing['emboss']; dieCutEmboss: Finishing['dieCutEmboss']; cutting: Finishing['cutting']; folding: Finishing['folding']; bindingId: Finishing['bindingId'];
  pestingId: Finishing['pestingId']; backToBackPesting: Finishing['backToBackPesting']; windowPesting: Finishing['windowPesting']; comment: Finishing['comment'];
  otherOperations?: string[];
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
export interface PlanCard { id?: string; number: string | null; plantId: string; paperCut: number; paperSheets: number; sheetQuantity: number; wastage: number; machineId: string | null; process: JobCardProcess; rows: JobCardRow[] }

/**
 * The one calculation of a job's steps, wherever it is asked: when the Job Card is made, and when it is released. The
 * routings, machines and standard values it reads, put to planOperations.
 */
@Injectable()
export class JobPlanService {
  constructor(private readonly routings: RoutingsService, private readonly standards: OperationStandardsService, private readonly opTypes: OperationTypesService) {}

  /** The card's own steps (Production Planning), in its order; none: its routings are its plan */
  async cardSteps(ctx: Ctx, cardId: string): Promise<CardStep[]> {
    const rows = await ctx.tx.select().from(jobCardPlanSteps).where(eq(jobCardPlanSteps.cardId, cardId)).orderBy(asc(jobCardPlanSteps.seq));
    return rows.map((r) => ({ id: r.id, seq: r.seq, operation: r.operation, sobId: r.sobId, required: r.required, added: r.added, mayRunOutside: r.mayRunOutside, machineId: r.machineId, machineTypeId: r.machineTypeId, operatorId: r.operatorId, toolIds: r.toolIds }));
  }

  /** The card's own steps saved as the planner left them (Production Planning): every row replaced, in its order */
  async saveCardSteps(ctx: Ctx, cardId: string, steps: (CardStep & { id: string })[]) {
    await ctx.tx.delete(jobCardPlanSteps).where(eq(jobCardPlanSteps.cardId, cardId));
    if (!steps.length) return;
    await ctx.tx.insert(jobCardPlanSteps).values(steps.map((s) => ({
      id: s.id, tenantId: ctx.tenantId, cardId, seq: s.seq, operation: s.operation, sobId: s.sobId, required: s.required, added: s.added, mayRunOutside: s.mayRunOutside,
      machineId: s.machineId, machineTypeId: s.machineTypeId ?? null, operatorId: s.operatorId, toolIds: s.toolIds, updatedBy: ctx.userId,
    })));
  }

  /** Each row's routing as its plant keeps it (its product's, its category's or the standard), not yet placed on machines */
  private async routingsOf(ctx: Ctx, card: PlanCard) {
    const orderIds = [...new Set(card.rows.map((r) => r.orderId))];
    const orders = await ctx.tx.select({ id: ordersReceived.id, productId: ordersReceived.productId, categoryId: ordersReceived.categoryId, productName: products.name })
      .from(ordersReceived).leftJoin(products, eq(products.id, ordersReceived.productId)).where(inArray(ordersReceived.id, orderIds));
    const out: { row: JobCardRow; routingName: string; routing: { id: string; steps: PlanStep[] } | null }[] = [];
    for (const r of card.rows) {
      const order = orders.find((o) => o.id === r.orderId);
      const routing = order?.categoryId ? await this.routings.forJob(ctx, { plantId: card.plantId, categoryId: order.categoryId, productId: order.productId }) : null;
      out.push({
        row: r, routingName: order?.productName ?? r.productName,
        routing: routing ? { id: routing.id, steps: routing.steps.map((s) => ({ seq: s.seq, operation: s.operation as OperationKind, required: s.required, workCentreId: s.workCentreId, mayRunOutside: s.mayRunOutside })) } : null,
      });
    }
    return out;
  }

  /** The card's steps as the planner starts from them: its own, else copied from its routings (not saved) */
  async startingSteps(ctx: Ctx, card: PlanCard & { id: string }): Promise<{ steps: CardStep[]; own: boolean }> {
    const own = await this.cardSteps(ctx, card.id);
    if (own.length) return { steps: own, own: true };
    const kinds = await this.opTypes.catalogue(ctx);
    return { steps: copiedSteps((await this.routingsOf(ctx, card)).map((x) => ({ sobId: x.row.sobId, routing: x.routing })), kinds), own: false };
  }

  /** The steps its routing (or its own plan, or `steps` the planner is trying) and SOBs ask for what the card prints now, and what is missing from them */
  async of(ctx: Ctx, card: PlanCard, steps?: CardStep[]) {
    return (await this.planner(ctx, card, steps))(card);
  }

  /**
   * The plan's masters read once, then the plan for the card with other sheet figures (its wastage and paper sheets):
   * the Job Sheet's search for the wastage that would be enough asks it many times
   */
  async planner(ctx: Ctx, card: PlanCard, steps?: CardStep[]) {
    const kinds = await this.opTypes.catalogue(ctx);
    const places = await ctx.tx.select({ id: machines.id, operationKinds: machines.operationKinds, outside: machines.outside, machineTypeId: machines.machineTypeId }).from(machines)
      .where(and(eq(machines.plantId, card.plantId), eq(machines.status, 1))).orderBy(asc(machines.name));
    const normally = (await this.routings.standardSteps(ctx, card.plantId)).map((s) => ({ ...s, operation: s.operation as OperationKind }));
    // Production Planning (owner 2026-11-19): the card's own steps, when the planner has changed them, are every row's routing
    const own = steps ?? (card.id ? await this.cardSteps(ctx, card.id) : []);
    const rows: PlanRow[] = (await this.routingsOf(ctx, card)).map(({ row: r, routingName, routing }) => ({
      sobId: r.sobId, sobNumber: r.sobNumber, ups: r.ups, productionQty: r.productionQty, routingName, separatedPerParent: r.separatedSheetsPerParent,
      routing: own.length ? { id: routing?.id ?? 'card', steps: placedSteps(rowStepsOf(own, r.sobId), places, normally) }
        : routing ? { id: routing.id, steps: placedSteps(routing.steps, places, normally) } : null,
    }));
    const ids = [...new Set([card.machineId, ...rows.flatMap((r) => r.routing?.steps.map((s) => s.workCentreId) ?? [])].filter((x): x is string => !!x))];
    const found = ids.length ? await ctx.tx.select().from(machines).where(inArray(machines.id, ids)) : [];
    const workCentres = new Map<string, PlanWorkCentre>(found.map((m) => [m.id, {
      id: m.id, name: m.name, outside: m.outside, supplierId: m.supplierId, operationKinds: m.operationKinds, maxColours: m.maxColours, speedPerHour: m.speedPerHour,
      makeReadyMinutes: num(m.makeReadyMinutes), makeReadyWasteSheets: m.makeReadyWasteSheets, runningWastePct: num(m.runningWastePct),
    }]));
    const standards = await this.standards.forPlant(ctx, card.plantId);
    const machineNames = new Map(found.map((m) => [m.id, m.name]));
    return (sheet: Pick<PlanCard, 'paperSheets' | 'wastage'>) => ({
      ...planOperations({
        cardNumber: card.number as string, paperCut: card.paperCut, paperSheets: sheet.paperSheets, printingSheets: card.sheetQuantity + sheet.wastage,
        process: { paperCut: card.paperCut, sobs: card.process.sobs }, rows, workCentres, printingMachineId: card.machineId, plantId: card.plantId, standards, kinds,
      }),
      machineNames,
    });
  }
}
