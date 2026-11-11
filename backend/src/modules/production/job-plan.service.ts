import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { machines, ordersReceived, products } from '../../db/schema';
import type { JobCardProcess, JobCardRow } from '../../db/schema/production';
import { OperationKind } from '../masters/domain/operations';
import { OperationStandardsService } from '../masters/operation-standards.service';
import { RoutingsService } from '../masters/routings.service';
import { placedSteps, planOperations, PlanRow, PlanWorkCentre } from './domain/operations-plan';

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
