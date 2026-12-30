import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { artworks, categories, documents, items, ordersReceived, paperTypes, processOptions, salesOrderBookings, workOrders } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { JobSheetService } from '../production/job-sheet.service';
import { ReservationService } from '../stock/reservation.service';
import { cmOf, Fact, JOB_TYPE_WORDS, JobProcesses, operationFacts, OptionFact, overallOf, percentOf, ProgressStep, SideDetails, sideDetails } from './domain/job-details-rules';
import { paperCutWords } from './domain/job-plan-rules';
import { JobPlanService } from './job-plan.service';
import { WorkOrderService } from './work-order.service';

const unique = <T>(list: (T | null | undefined)[]): T[] => [...new Set(list.filter((x): x is T => x !== null && x !== undefined && x !== ''))];
const joined = (list: (string | null | undefined)[]) => unique(list).join(', ') || null;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Two products' sides as the one sheet they are printed on (an older sheet of several products) */
const together = (list: SideDetails[]): SideDetails => {
  if (list.length === 1) return list[0];
  const all = (of: (s: SideDetails) => string[]) => unique(list.flatMap(of));
  const colours = ['C', 'M', 'Y', 'K'].filter((c) => list.some((s) => s.colours.includes(c)));
  const pantones = all((s) => s.pantones);
  const colourCount = colours.length + pantones.length;
  return {
    used: list.some((s) => s.used), colours, pantones, colourCount, printingPlates: colourCount, coatings: all((s) => s.coatings), coatingPlates: Math.max(0, ...list.map((s) => s.coatingPlates)),
    laminations: all((s) => s.laminations), foils: all((s) => s.foils), spotUv: list.some((s) => s.spotUv), pages: joined(list.map((s) => s.pages)),
  };
};

/**
 * The job's details (owner 2026-12-26: the good parts of the old Job Card, on the Job Plan and every step after it): new
 * or repeat, the paper and sheet sizes, each side's colours, plates, coatings, laminations, foils and spot UV, the
 * processes after printing, and its products with their batches. Read from the Job Sheet, its SOBs, orders and ArtWorks
 * as they are; nothing is copied. Then what one operation's operator reads of it, the plan's materials against the
 * stock, and the whole job at a glance: material asked, issued and still to issue, every document, each step's share done
 */
@Injectable()
export class JobDetailsService {
  constructor(
    private readonly docs: DocumentService,
    private readonly sheets: JobSheetService,
    private readonly plans: JobPlanService,
    private readonly workOrders: WorkOrderService,
    private readonly reservations: ReservationService,
    private readonly itemsMaster: ItemsService,
    private readonly opTypes: OperationTypesService,
  ) {}

  /** The details of a Job Sheet's job */
  async of(ctx: Ctx, jobSheetId: string) {
    const sheet = await this.sheets.get(ctx, jobSheetId);
    const [paper] = await ctx.tx.select({ name: items.name, attributes: items.attributes }).from(items).where(eq(items.id, sheet.paperItemId)).limit(1);
    const ids = <K extends 'sobId' | 'orderId' | 'artworkId'>(k: K) => unique(sheet.rows.map((r) => r[k]));
    if (!sheet.rows.length) throw new DomainError(`${sheet.number} has no product on it`, 422);
    const sobs = new Map((await ctx.tx.select().from(salesOrderBookings).where(inArray(salesOrderBookings.id, ids('sobId')))).map((s) => [s.id, s]));
    const orders = new Map((await ctx.tx.select({
      id: ordersReceived.id, poNo: ordersReceived.poNo, gsm: ordersReceived.gsm, artworkKind: ordersReceived.artworkKind, artworkNumber: ordersReceived.artworkNumber,
      category: categories.name, paperType: paperTypes.name,
    }).from(ordersReceived).leftJoin(categories, eq(categories.id, ordersReceived.categoryId)).leftJoin(paperTypes, eq(paperTypes.id, ordersReceived.paperTypeId))
      .where(inArray(ordersReceived.id, ids('orderId')))).map((o) => [o.id, o]));
    const aws = new Map((await ctx.tx.select({ id: artworks.id, none: artworks.nvzNone, nvzIds: artworks.nvzIds, other: artworks.otherNvz }).from(artworks).where(inArray(artworks.id, ids('artworkId')))).map((a) => [a.id, a]));

    const all = [...sobs.values()];
    const optionIds = unique([
      ...all.flatMap((s) => [...(s.front?.coatingIds ?? []), ...(s.front?.laminationIds ?? []), ...(s.back?.coatingIds ?? []), ...(s.back?.laminationIds ?? []), ...s.embossTypeIds, ...s.bindingIds, s.bindingId, s.pestingId, s.boxStyleId, s.labelTypeId]),
      ...[...aws.values()].flatMap((a) => a.nvzIds),
    ]);
    const options = new Map<string, OptionFact>(optionIds.length
      ? (await ctx.tx.select({ id: processOptions.id, name: processOptions.name, needsPlate: processOptions.needsPlate }).from(processOptions).where(inArray(processOptions.id, optionIds))).map((o) => [o.id, { name: o.name, needsPlate: o.needsPlate }])
      : []);
    const inkIds = unique(all.flatMap((s) => [...(s.front?.pantoneInkIds ?? []), ...(s.back?.pantoneInkIds ?? [])]));
    const inks = new Map(inkIds.length ? (await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, inkIds))).map((i) => [i.id, i.name]) : []);
    const name = (id: string | null) => (id ? options.get(id)?.name ?? null : null);
    const kinds = await this.opTypes.catalogue(ctx);

    const a = (paper?.attributes ?? {}) as Record<string, unknown>;
    const paperSize = typeof a.widthIn === 'number' && typeof a.lengthIn === 'number' ? `${a.widthIn}x${a.lengthIn}` : null;
    const orderOf = (id: string) => orders.get(id);
    const jobTypes = unique(sheet.rows.map((r) => orderOf(r.orderId)?.artworkKind));
    const front = together(all.map((s) => sideDetails(s.front, options, inks)));
    const back = together(all.map((s) => sideDetails(s.back, options, inks)));
    const processes: JobProcesses = {
      dieCut: all.some((s) => s.dieCut),
      // Its types; ticked with none named still says so
      emboss: unique(all.flatMap((s) => (s.emboss || s.dieCutEmboss ? (s.embossTypeIds.length ? s.embossTypeIds.map((id) => name(id)) : ['Yes']) : []))),
      dieCutEmboss: all.some((s) => s.dieCutEmboss), pasting: joined(all.map((s) => name(s.pestingId))),
      backToBackPasting: all.some((s) => s.backToBackPesting), windowPasting: all.some((s) => s.windowPesting), cutting: all.some((s) => s.cutting), folding: all.some((s) => s.folding),
      binding: unique(all.flatMap((s) => (s.bindingIds.length ? s.bindingIds : [s.bindingId])).map((id) => name(id))),
      other: unique(all.flatMap((s) => s.otherOperations)).map((op) => (kinds.has(op) ? kinds.label(op) : op)),
    };
    const nvzOf = (id: string) => {
      const w = aws.get(id);
      return !w ? null : w.none ? 'No' : joined([...w.nvzIds.map((x) => name(x)), w.other]);
    };
    const products = sheet.rows.flatMap((r) => {
      const sob = sobs.get(r.sobId);
      const order = orderOf(r.orderId);
      const head = {
        artworkId: r.artworkId, artworkNumber: r.designNumber ?? r.artworkNumber, artworkStatus: r.artworkStatus, productName: r.productName, clientName: r.clientName,
        sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber, poNo: order?.poNo ?? null, referenceId: sob?.referenceId ?? null,
        categoryName: order?.category ?? null, paperTypeName: order?.paperType ?? null, gsm: order?.gsm ?? null, boxStyle: name(sob?.boxStyleId ?? null) ?? name(sob?.labelTypeId ?? null),
        sizeMm: sob?.sizeInMm ?? null, nvz: nvzOf(r.artworkId), comment: sob?.comment ?? null,
      };
      return r.batches.length
        ? r.batches.map((b) => ({ ...head, batch: b.name as string | null, ups: b.ups, orderQty: b.orderQuantity ?? r.orderQuantity, productionQty: b.productionQty }))
        : [{ ...head, batch: null as string | null, ups: r.ups, orderQty: r.orderQuantity, productionQty: r.productionQty }];
    });
    return {
      jobSheetId, jobSheetNumber: sheet.number, jobSheetDate: sheet.postingDate, companyId: sheet.companyId, plantId: sheet.plantId,
      jobType: jobTypes.length === 1 ? jobTypes[0] : jobTypes.length ? 'both' : null,
      jobTypeWord: jobTypes.map((t) => JOB_TYPE_WORDS[t] ?? t).join(' and ') || null,
      clientName: joined(products.map((p) => p.clientName)), categoryName: joined(products.map((p) => p.categoryName)), sobNumbers: joined(products.map((p) => p.sobNumber)), poNumbers: joined(products.map((p) => p.poNo)),
      referenceIds: joined(products.map((p) => p.referenceId)),
      paper: {
        itemId: sheet.paperItemId, name: paper?.name ?? sheet.paperName, paperTypeName: joined(products.map((p) => p.paperTypeName)), quality: typeof a.quality === 'string' ? a.quality : null, gsm: typeof a.gsm === 'number' ? a.gsm : null,
        mill: typeof a.mill === 'string' ? a.mill : null, sizeIn: paperSize, sizeCm: cmOf(paperSize),
      },
      sheetSizeIn: sheet.jobSize, sheetSizeCm: cmOf(sheet.jobSize), machineName: sheet.machineName, ups: sheet.rows.reduce((t, r) => t + r.ups, 0),
      front, back, processes, products,
    };
  }

  /** What the Job Plan says of the sheet, for its Work Order and the steps after it: the cut, the sheets and the trim waste */
  async sheetPlan(ctx: Ctx, jobPlanId: string) {
    const p = await this.plans.get(ctx, jobPlanId);
    return { paperCut: p.paperCut, paperCutWords: paperCutWords(p.paperCut, p.paperCutPattern), paperSheets: p.paperSheets, extraSheets: p.extraSheets, printingSheets: p.printingSheets, trimWaste: p.trimWaste };
  }

  /** What one operation's operator (or its job worker) reads of the job */
  async forOperation(ctx: Ctx, job: { jobSheetId: string; jobPlanId: string }, operation: string, orderId: string | null = null): Promise<{ jobTypeWord: string | null; facts: Fact[] }> {
    const d = await this.of(ctx, job.jobSheetId);
    // A sales order's own operation reads its own product
    const products = orderId ? d.products.filter((p) => p.orderId === orderId) : d.products;
    const plan = operation === 'sheeting' ? await this.sheetPlan(ctx, job.jobPlanId) : null;
    return {
      jobTypeWord: d.jobTypeWord,
      facts: operationFacts(operation, {
        front: d.front, back: d.back, processes: d.processes, paper: d.paper.name, sheetSize: d.sheetSizeIn, ups: d.ups, machine: d.machineName,
        paperSize: d.paper.sizeIn, paperCut: plan?.paperCutWords ?? null, trimWaste: plan?.trimWaste ?? null,
        boxStyles: unique(products.map((p) => p.boxStyle)), sizesMm: unique(products.map((p) => p.sizeMm)),
      }),
    };
  }

  /**
   * A plan's lines against the stock now (the old Job Card's stock check; to know, it holds and stops nothing): what is
   * free at its plant (on hand less what other jobs hold) and what is short, in the unit the item is stocked in. Two
   * lines of one item share what is there. Null once its Work Order is made: its MR says what is held and issued
   */
  async stockOf(ctx: Ctx, plan: { id: string; plantId: string; status: string; lines: { itemId: string | null; quantity: number | null; unit: string }[] }) {
    if (plan.status === 'cancelled' || await this.workOrders.liveOf(ctx, plan.id)) return null;
    const itemIds = unique(plan.lines.map((l) => l.itemId));
    if (!itemIds.length) return plan.lines.map(() => null);
    const free = new Map([...await this.reservations.allocations(ctx, itemIds, [plan.plantId])].map(([key, a]) => [key.split('|')[0], a.free]));
    const uoms = new Map((await ctx.tx.select({ id: items.id, uom: items.stockUom }).from(items).where(inArray(items.id, itemIds))).map((i) => [i.id, i.uom]));
    const out = [];
    for (const l of plan.lines) {
      if (!l.itemId || l.quantity === null) { out.push(null); continue; }
      const there = free.get(l.itemId) ?? 0;
      let need: number;
      try {
        need = await this.itemsMaster.toStockUnits(ctx, l.itemId, l.quantity, l.unit);
      } catch (e) {
        // Its unit has no conversion to the stock unit: what is there is still said, the shortage can't be
        if (!(e instanceof DomainError)) throw e;
        out.push({ inStock: round3(there), short: null, unit: uoms.get(l.itemId) as string });
        continue;
      }
      out.push({ inStock: round3(there), short: round3(Math.max(0, need - there)), unit: uoms.get(l.itemId) as string });
      free.set(l.itemId, Math.max(0, there - need));
    }
    return out;
  }

  /** The whole job at a glance, from its plan (the list's and the pages' Job details popup) */
  async whole(ctx: Ctx, planId: string) {
    const plan = await this.plans.get(ctx, planId);
    const details = await this.of(ctx, plan.jobSheetId);
    const made = await ctx.tx.select({ id: workOrders.id }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id))
      .where(and(eq(workOrders.jobPlanId, planId), ne(documents.status, 'cancelled'))).orderBy(asc(documents.createdAt), asc(documents.number));
    const wos = [];
    for (const w of made) wos.push(await this.workOrders.get(ctx, w.id));
    const materials = wos.some((w) => w.mr)
      ? wos.flatMap((w) => (w.mr?.lines ?? []).map((l) => ({
        workOrder: w.number, itemName: l.itemName as string | null, unit: l.uom, required: l.quantity as number | null, issued: l.issuedQty, pending: l.atFloor ? 0 : l.stillToIssue, status: l.status, atFloor: l.atFloor,
      })))
      : plan.lines.map((l) => ({ workOrder: null as string | null, itemName: l.itemName, unit: l.unit, required: l.quantity, issued: 0, pending: l.quantity ?? 0, status: null as string | null, atFloor: false }));

    const steps: ProgressStep[] = [{ key: 'job_plan', label: 'Job Plan', percent: plan.status === 'approved' ? 100 : 0, says: plan.status === 'approved' ? 'Approved' : plan.status === 'draft' ? 'Draft' : 'Cancelled' }];
    steps.push({ key: 'work_order', label: 'Work Order', percent: wos.length ? 100 : 0, says: joined(wos.map((w) => w.number)) ?? 'Not made yet' });
    const fromStore = materials.filter((m) => !m.atFloor && (m.required ?? 0) > 0);
    const shareOf = (m: { required: number | null; pending: number }) => Math.min(1, Math.max(0, 1 - m.pending / (m.required as number)));
    const over = wos.length > 0 && wos.every((w) => ['completed', 'closed'].includes(w.status));
    // Nothing more is issued once it is completed, whatever was left of the plan
    const issued = over ? 100 : wos.length ? (fromStore.length ? percentOf(fromStore.reduce((t, m) => t + shareOf(m), 0), fromStore.length) : 100) : 0;
    steps.push({ key: 'material', label: 'Material issued', percent: issued, says: wos.length ? `${fromStore.filter((m) => m.pending <= 0).length} of ${fromStore.length} store items` : 'Not asked yet' });
    // Each work order's operations; a make-up order's carry its number
    for (const [i, w] of wos.entries()) {
      for (const o of w.operations) {
        const good = o.run?.good ?? 0;
        const done = o.run?.status === 'done';
        steps.push({
          key: `${w.number}-${o.seq}`, label: `${o.label}${i ? ` (${w.number})` : ''}`, percent: done || over ? 100 : Math.min(99, percentOf(good, o.outQty ?? 0)),
          says: o.run ? `${good.toLocaleString('en-IN')} of ${(o.outQty ?? 0).toLocaleString('en-IN')} ${o.outUnit ?? ''} good${done ? ', done' : ''}` : o.state ?? 'Not started',
        });
      }
    }
    if (!wos.length) for (const s of plan.steps) steps.push({ key: `plan-${s.seq}`, label: s.label, percent: 0, says: 'Not started' });
    steps.push({ key: 'completed', label: 'Completed', percent: over ? 100 : 0, says: over ? 'Finished goods received' : 'Not yet' });
    const orderIds = unique(details.products.map((p) => p.orderId));
    const orders = await ctx.tx.select({ delivered: ordersReceived.perDelivered, status: documents.status }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id)).where(inArray(ordersReceived.id, orderIds));
    const sent = orders.reduce((t, o) => t + (o.status === 'closed' ? 100 : Math.min(100, Number(o.delivered))), 0) / orders.length;
    steps.push({ key: 'dispatch', label: 'Dispatch', percent: percentOf(sent, 100), says: sent >= 100 ? 'Dispatched' : sent > 0 ? 'Part dispatched' : 'Not yet' });

    // Every document of the job but the stock ledger's postings, in the order they were made
    const seen = new Set<string>([planId]);
    const documentsOf = [];
    for (const f of await this.docs.flow(ctx, planId)) {
      if (seen.has(f.id) || f.docType === 'MATDOC' || f.status === 'cancelled') continue;
      seen.add(f.id);
      documentsOf.push({ id: f.id, docType: f.docType, label: f.label, status: f.status, depth: f.depth });
    }
    return {
      jobPlanId: planId, jobPlanNumber: plan.number, jobPlanStatus: plan.status, jobSheetNumber: plan.jobSheetNumber, productName: plan.productName,
      clientName: details.clientName, jobTypeWord: details.jobTypeWord, categoryName: details.categoryName, sobNumbers: details.sobNumbers, targetQty: plan.targetQty,
      progress: { percent: overallOf(steps), steps }, materials, documents: documentsOf,
    };
  }
}
