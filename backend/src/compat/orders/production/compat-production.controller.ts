import { Body, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { and, asc, desc, eq, ilike, inArray, ne, or } from 'drizzle-orm';
import { likeText } from '../../../common/like';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { alias } from 'drizzle-orm/pg-core';
import {
  artworks, categories, clients, documents, inkReadings, salesOrderBookings, items, jobCardMaterials, jobMaterialDemands, jobSheetRows, machines, materialRequisitions, orderBatches, ordersReceived, paperTypes, processOptions, products, storageLocations,
} from '../../../db/schema';
import { FilesService } from '../../../integration/files/files.service';
import { Auth, RequirePermission, RightInService } from '../../../modules/auth/auth.guard';
import { MrService } from '../../../modules/stock/mr.service';
import { STEP_KINDS, stepKindOf, stepRight } from '../../../modules/process-steps/domain/process-step-rules';
import { ProcessStepsService } from '../../../modules/process-steps/process-steps.service';
import { assertFresh } from '../../compat-version';
import { EXPORT_PAGING, parsePaging } from '../../../common/paging';
import { sendXlsx, XlsxColumn } from '../../../integration/excel/xlsx';
import { InkCalculatorService } from '../../../modules/production/ink-calculator.service';
import { FinishCalculatorService } from '../../../modules/production/finish-calculator.service';
import { JobCalculationService } from '../../../modules/production/job-calculation.service';
import { JobAvailabilityService } from '../../../modules/production/job-availability.service';
import { JobDemandService } from '../../../modules/production/job-demand.service';
import { JobCardService } from '../../../modules/production/job-card.service';
import { PlanSideService } from '../../../modules/manufacturing/plan-side.service';
import { JOB_CARD_RUNNING } from '../../../modules/production/production-types';
import { JobSheetInput, JobSheetRowInput, JobSheetService } from '../../../modules/production/job-sheet.service';
import { JS } from '../../../modules/production/production-types';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { JOB_CARD } from '../../../modules/sales/order-flow-hooks';
import { SobService } from '../../../modules/sales/sob.service';
import { attachUploads, uploadIdsOf, uploadPathOf } from '../../admin/compat-upload.controller';
import { LEGACY_ID, platformId, platformIds, UUID } from '../../compat-ids';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery } from '../../compat-shapes';
import { docOfType, oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf, listAsked } from '../orders-shared';
import { reasonOf } from '../sales/sales-input';
import { optionNames, orderIdsOfSobNumbers, orderNames, paperByWords, paperFacts } from './production-lookups';
import { oldJobCard, oldJobCardRow, oldJobSheet, oldJobSheetRow, PlatformCard, PlatformSheet, SheetRowFacts, SobProcess } from './production-shapes';

/** The largest job PDF read (the file is not stored) */
const INK_PDF_MAX_BYTES = 100 * 1024 * 1024;
const SHEET = 'jobSheetPreparation';
const CARD = 'jobcardgenerate';
const SHEET_NOT_FOUND = 'Job Sheet not found';
const CARD_NOT_FOUND = 'Job Card not found';
const LINE_NOT_FOUND = 'That material is not on this Job Card';
/** send-to-process-approval: the step kind's create right for the sheet's plant, as the platform's POST /admin/process-steps */
const STEP_CREATE_RIGHT = "the step kind's own create right for the sheet's company and plant: printingPlate_create, dieDrawing_create … (as POST /admin/process-steps)";

type Body = Record<string, unknown>;
/** A card's MRs (oldest first) and its demand's step, as a list page reads them */
type CardMaterial = { mrs: { id: string; number: string; status: string; mrType: string }[]; demandStatus: string | null };
const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const numberOf = (v: unknown, what: string): number | undefined => {
  if (blank(v)) return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  if (!Number.isFinite(n)) throw new CompatError(400, `${what} must be a number`);
  return n;
};
const refOf = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? ((v as Body)._id ?? (v as Body).id) : v);
const isId = (v: unknown) => typeof v === 'string' && (LEGACY_ID.test(v) || UUID.test(v));
const recordAsk = (body: Body): 'cancel' | 'revoke' | null => {
  if (Number(body.status) === 3 || Number(body.status) === 2) return 'cancel';
  if (body.isRevoked === true || body.isRevoked === 'true') return 'revoke';
  return null;
};
const emptyPage = (p: { page: number; limit: number }) => ({ data: [], pagination: { total: 0, page: p.page, limit: p.limit, totalPages: 0, hasNextPage: false, hasPrevPage: p.page > 1 } });

/** The record status and the document's own status words of a list query as the platform's statuses (null: every one) */
const statusesAsked = (raw: Body, filter: unknown, field: string, words: Record<string, string[]>, all: string[]): string[] | null => {
  const top = textOf(raw.status).trim().toLowerCase();
  const rec = conditionsOn(filter, 'status');
  let record: 'live' | 'cancelled' | null = null;
  if (rec.eq !== undefined) record = Number(rec.eq) === 1 ? 'live' : 'cancelled';
  else if (rec.ne !== undefined) record = Number(rec.ne) === 1 ? 'cancelled' : 'live';
  else if (rec.in) record = rec.in.map(Number).includes(1) ? (rec.in.length === 1 ? 'live' : null) : 'cancelled';
  else if (['deleted', '2', '3', '0'].includes(top)) record = 'cancelled';
  else if (top === '1') record = 'live';
  const c = conditionsOn(filter, field);
  const read = (vs: unknown[]) => [...new Set(vs.flatMap((v) => words[String(v).trim().toLowerCase()] ?? []))];
  let docs: string[] | null = c.eq !== undefined ? read([c.eq]) : c.in ? read(c.in) : null;
  if (c.nin) { const not = read(c.nin); docs = (docs ?? all).filter((s) => !not.includes(s)); }
  if (c.ne !== undefined) { const not = read([c.ne]); docs = (docs ?? all).filter((s) => !not.includes(s)); }
  let out = docs ?? (record ? [...all] : null);
  if (out && record === 'live') out = out.filter((s) => s !== 'cancelled');
  if (record === 'cancelled') out = ['cancelled'];
  return out;
};

/** Reference filters both lists take: category, paperType (their orders'), artWorkDetails.sobNo (their SOBs' orders) */
const refsAsked = async (ctx: Ctx, filter: unknown, out: Body, withOrders: boolean): Promise<boolean> => {
  const idsOf = async (field: string) => {
    const c = conditionsOn(filter, field);
    const vals = (c.eq !== undefined ? [c.eq] : c.in ?? []).map((v) => String(refOf(v))).filter(isId);
    return vals;
  };
  for (const [field, table, key] of [['category', categories, 'categoryId'], ['paperType', paperTypes, 'paperTypeId']] as const) {
    const vals = await idsOf(field);
    if (!vals.length) continue;
    const ids: string[] = [];
    for (const v of vals) { const id = await platformId(ctx.tx, table, v).catch(() => null); if (id) ids.push(id); }
    if (!ids.length) return false;
    out[key] = ids.join(',');
  }
  if (withOrders) {
    const sob = conditionsOn(filter, 'artWorkDetails.sobNo');
    const numbers = sob.eq !== undefined ? [sob.eq] : sob.in ?? [];
    if (numbers.length) {
      const orders = await orderIdsOfSobNumbers(ctx, numbers);
      if (!orders.length) return false;
      out.orderId = orders.join(',');
    }
  }
  return true;
};

const SHEET_WORDS: Record<string, string[]> = { pending: ['pending'], complete: ['complete'], completed: ['complete'], cancelled: ['cancelled'], deleted: ['cancelled'] };
const CARD_WORDS: Record<string, string[]> = {
  // The current screens' pending is every status before complete
  pending: [...JOB_CARD_RUNNING], open: ['open'], not_started: ['not_started'], in_process: ['in_process'], stopped: ['stopped'], complete: ['completed'], completed: ['completed'], closed: ['closed'],
  cancelled: ['cancelled'], deleted: ['cancelled'],
};

class ProductionBase {
  constructor(
    protected readonly db: DbService,
    protected readonly docs: DocumentService,
    protected readonly sheets: JobSheetService,
    protected readonly cards: JobCardService,
    protected readonly sobs: SobService,
    protected readonly steps: ProcessStepsService,
    protected readonly mrs: MrService,
  ) {}

  /** The SOBs' process (what the current documents copy from them), each SOB once */
  protected async sobProcesses(ctx: Ctx, sobIds: string[]) {
    const out = new Map<string, SobProcess>();
    for (const id of [...new Set(sobIds)]) {
      try { out.set(id, await this.sobs.get(ctx, id) as unknown as SobProcess); } catch { /* gone */ }
    }
    return out;
  }

  protected async sheetDoc(ctx: Ctx, sheetId: string) {
    const s = await this.sheets.get(ctx, sheetId) as unknown as PlatformSheet;
    const sobs = await this.sobProcesses(ctx, s.rows.map((r) => r.sobId));
    const flow = await this.docs.flow(ctx, sheetId);
    const card = flow.find((f) => f.depth === 1 && f.docType === JOB_CARD && f.status !== 'cancelled');
    const steps = await this.steps.ofSheet(ctx, sheetId).catch(() => null);
    return oldJobSheet(s, {
      paper: (await paperFacts(ctx, [s.paperItemId])).get(s.paperItemId) ?? null,
      orders: await orderNames(ctx, s.rows.map((r) => r.orderId)),
      sobs,
      options: await optionNames(ctx, [...sobs.values()].flatMap((p) => [...p.front.laminationIds, ...p.back.laminationIds, ...p.front.coatingIds, ...p.back.coatingIds, p.bindingId, p.pestingId])),
      liveCard: card ? { id: card.id, number: card.label } : null,
      stepKinds: steps ? [...new Set(steps.steps.filter((x) => x.status !== 'cancelled').map((x) => x.kind as string))] : [],
      // What its process steps ask and where each stands (owner 2026-12-02: no gang jobs)
      processSteps: steps ? steps.needs.filter((n) => n.needed).map((n) => ({
        kind: n.kind, label: n.label,
        steps: steps.steps.filter((x) => x.kind === n.kind && x.status !== 'cancelled').map((x) => ({ id: x.id, number: x.number, status: x.status })),
      })) : [],
    });
  }

  /**
   * The cards' MRs (number, status, type; oldest first) and their demands' steps, each read once for a list page: a
   * card's own read would read every MR whole, with its lines
   */
  protected async cardMaterial(ctx: Ctx, cardIds: string[]) {
    const out = new Map<string, CardMaterial>(cardIds.map((id) => [id, { mrs: [], demandStatus: null }]));
    if (!cardIds.length) return out;
    const mrs = await ctx.tx.select({ id: materialRequisitions.id, jobDocId: materialRequisitions.jobDocId, number: documents.number, status: documents.status, mrType: materialRequisitions.mrType })
      .from(materialRequisitions).innerJoin(documents, eq(documents.id, materialRequisitions.id)).where(inArray(materialRequisitions.jobDocId, cardIds))
      .orderBy(asc(materialRequisitions.createdAt), asc(materialRequisitions.id));
    for (const m of mrs) out.get(m.jobDocId as string)?.mrs.push({ id: m.id, number: m.number ?? '', status: m.status, mrType: m.mrType });
    const demands = await ctx.tx.select({ cardId: jobMaterialDemands.cardId, status: documents.status }).from(jobMaterialDemands).innerJoin(documents, eq(documents.id, jobMaterialDemands.id))
      .where(inArray(jobMaterialDemands.cardId, cardIds));
    for (const d of demands) { const x = out.get(d.cardId); if (x && x.demandStatus === null) x.demandStatus = d.status; }
    return out;
  }

  /** A card's own page: its list row's reads (cardMaterial: its MRs and its demand's step, the same as the list's) and its SOBs' process */
  protected async cardDoc(ctx: Ctx, cardId: string) {
    const c = await this.cards.get(ctx, cardId) as unknown as PlatformCard;
    const options = await optionNames(ctx, c.process.sobs.flatMap((s) => [...s.front.laminationIds, ...s.back.laminationIds, ...s.front.coatingIds, ...s.back.coatingIds,
      (s.finishing.bindingId as string | null) ?? null, (s.finishing.pestingId as string | null) ?? null]));
    const material = await this.cardMaterial(ctx, [cardId]);
    const papers = await paperFacts(ctx, [c.paperItemId]);
    const orders = await orderNames(ctx, c.rows.map((r) => r.orderId));
    // Its demand's step (owner 2026-11-11): draft (its MR not made yet), then its MR's
    return oldJobCard(c, { ...material.get(cardId), paper: papers.get(c.paperItemId) ?? null, orders, options });
  }
}

/**
 * Job Sheet (the current app's /admin/job-sheet-preparation: main:backend/modules/production): the list, plan a sheet, the
 * sheet, its edit (PUT and PATCH: fields, complete, back to pending, the list's Cancel), the Job Card from it, and
 * "Send to process approval" (a process step of one kind). On the platform's JobSheetService / JobCardService /
 * ProcessStepsService, their rights (jobSheetPreparation_*, jobcardgenerate_create, the step kind's) and plant checks.
 */
@CompatController('job-sheet-preparation')
export class CompatJobSheetController extends ProductionBase {
  constructor(db: DbService, docs: DocumentService, sheets: JobSheetService, cards: JobCardService, sobs: SobService, steps: ProcessStepsService, mrs: MrService, private readonly ink: InkCalculatorService, private readonly files: FilesService, private readonly planSide: PlanSideService, private readonly finish: FinishCalculatorService) {
    super(db, docs, sheets, cards, sobs, steps, mrs);
  }

  /**
   * ERPNext's Sales Order › Create › Production Plan: a new Job Sheet's rows from an Order (or every Order of a Customer
   * PO), not saved; the form opens with them. Refused when none is available ("Sales Order … is not available for production")
   */
  private async draftOf(who: Principal, orderIds: (ctx: Ctx) => Promise<{ ids: string[]; label: string }>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const { ids, label } = await orderIds(ctx);
      const draft = await this.sheets.draftFromOrders(ctx, ids, label);
      assertCan(who, `${SHEET}_create`, { companyId: (await this.docs.get(ctx, draft.rows[0].orderId)).companyId, plantId: draft.plantId }, 'plan Job Sheets here');
      return { ...draft, artworkIds: draft.rows.map((r) => r.artworkId), categoryIds: [...new Set(draft.rows.map((r) => r.categoryId))], paperTypeIds: [...new Set(draft.rows.flatMap((r) => (r.paperTypeId ? [r.paperTypeId] : [])))] };
    });
    return oldOk('Job Sheet from the order', mongoIds(out));
  }

  @Get('from-order/:orderId')
  @RequirePermission(`${SHEET}_create`)
  async fromOrder(@Auth() who: Principal, @Param('orderId') orderId: string) {
    return this.draftOf(who, async (ctx) => {
      const id = await docOfType(ctx, orderId, 'OR', 'Order not found');
      return { ids: [id], label: (await this.docs.get(ctx, id)).label };
    });
  }

  @Get('from-customer-po/:cpoId')
  @RequirePermission(`${SHEET}_create`)
  async fromCustomerPo(@Auth() who: Principal, @Param('cpoId') cpoId: string) {
    return this.draftOf(who, async (ctx) => {
      const id = await docOfType(ctx, cpoId, 'CPO', 'Customer PO not found');
      const orders = await ctx.tx.select({ id: ordersReceived.id }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
        .where(eq(ordersReceived.customerPoId, id)).orderBy(asc(documents.number));
      return { ids: orders.map((o) => o.id), label: (await this.docs.get(ctx, id)).label };
    });
  }

  /** The sheet's plan side (ERPNext's Production Plan): status, totals, progress, Sales Orders, row figures, connections */
  @Get(':id/plan')
  @RequirePermission(`${SHEET}_read`)
  async plan(@Auth() who: Principal, @Param('id') id: string) {
    const plan = await readAs(this.db, who, async (ctx) => this.planSide.plan(ctx, await ownedDoc(this.docs, ctx, who, id, JS, `${SHEET}_read`, SHEET_NOT_FOUND)));
    return oldOk('Production Plan', mongoIds(plan));
  }

  /** Production Plan Summary (ERPNext's report): per row its Work Order (Job Card), planned, produced and pending */
  @Get(':id/plan-summary')
  @RequirePermission(`${SHEET}_read`)
  async planSummary(@Auth() who: Principal, @Param('id') id: string) {
    const out = await readAs(this.db, who, async (ctx) => this.planSide.summary(ctx, await ownedDoc(this.docs, ctx, who, id, JS, `${SHEET}_read`, SHEET_NOT_FOUND)));
    return oldOk('Production Plan Summary', mongoIds(out));
  }

  /**
   * Download Required Materials (ERPNext's Preview Required Materials): ?warehouses= (storage location ids, comma
   * separated; none: each item's issue place), ?considerProjected= (default on), ?includeSafetyStock= (default off),
   * ?format=csv for the file (named after the sheet), else the rows
   */
  @Get(':id/required-materials')
  @RequirePermission(`${SHEET}_read`)
  async requiredMaterials(@Auth() who: Principal, @Param('id') id: string, @Query() query: Body, @Res({ passthrough: true }) res: Response) {
    const flag = (v: unknown, fallback: boolean) => (blank(v) ? fallback : ['1', 'true', 'yes', 'on'].includes(textOf(v).toLowerCase()));
    const out = await readAs(this.db, who, async (ctx) => {
      const sheetId = await ownedDoc(this.docs, ctx, who, id, JS, `${SHEET}_read`, SHEET_NOT_FOUND);
      const raw = textOf(query.warehouses).split(',').map((x) => x.trim()).filter(Boolean);
      const warehouseIds = await platformIds(ctx.tx, storageLocations, raw, 'Warehouse not found');
      return this.planSide.requiredMaterials(ctx, sheetId, { warehouseIds, considerProjected: flag(query.considerProjected, true), includeSafetyStock: flag(query.includeSafetyStock, false) });
    });
    if (textOf(query.format).toLowerCase() === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${String(out.number).replace(/[^\w.-]+/g, '_')}.csv"`);
      return out.csv;
    }
    const { csv: _csv, ...rest } = out;
    return oldOk('Required Materials', mongoIds(rest));
  }

  /**
   * The paper's quality, or its Paper Type: the form names the paper by its Paper Type (owner 2026-11-22: a paper item
   * has its type, so it is found by it; a paper with no type yet by a quality of the same name)
   */
  private async qualityOf(ctx: Ctx, body: Body, details: Body[] | null): Promise<{ quality: unknown; paperTypeId?: string }> {
    if (!blank(body.quality)) return { quality: body.quality };
    const ref = [body.paperType, ...(Array.isArray(body.paperTypes) ? body.paperTypes : [])].map(refOf).find(isId);
    if (!ref) return { quality: details?.[0]?.paper };
    const id = await platformId(ctx.tx, paperTypes, ref, 'Paper type not found');
    const [type] = await ctx.tx.select({ name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.id, id)).limit(1);
    return { quality: type?.name, paperTypeId: id };
  }

  /** The sheet's picture made from its PDF, staged as an upload; none where files are not set up */
  private async previewPath(ctx: Ctx, pdfName: string | undefined, picture: Buffer) {
    try {
      return uploadPathOf((await this.files.stage(ctx, { originalname: `${(pdfName || 'job').replace(/\.pdf$/i, '')}.jpg`, buffer: picture })).id);
    } catch (e) {
      if (e instanceof DomainError) return null;
      throw e;
    }
  }

  private readingOf(ctx: Ctx, value: unknown) {
    const ref = refOf(value);
    return blank(ref) ? null : platformId(ctx.tx, inkReadings, ref, 'That PDF reading was not found: upload the PDF again');
  }

  /**
   * The current form's body as the platform's: the paper by id (paperItemId) or by its words (quality, GSM, mill,
   * jobPaperSize), the rows from artWorkDetails (each row's ArtWork: artWorkId, else the artWork list's at its place),
   * production and UPS per row or batch, the images, the paper cut (1 when not sent: a paper sheet is a printing sheet)
   */
  private async inputOf(ctx: Ctx, body: Body, before?: PlatformSheet): Promise<JobSheetInput> {
    const input: JobSheetInput = {};
    const details = Array.isArray(body.artWorkDetails) ? (body.artWorkDetails as Body[]) : null;
    if (!blank(refOf(body.paperItemId))) input.paperItemId = await platformId(ctx.tx, items, refOf(body.paperItemId), 'Paper not found');
    else if (['quality', 'mill', 'jobPaperSize', 'gsm'].some((k) => !blank(body[k]))) {
      input.paperItemId = await paperByWords(ctx, { ...(await this.qualityOf(ctx, body, details)), gsm: body.gsm ?? details?.[0]?.gsm, mill: body.mill, size: body.jobPaperSize });
    }
    if (body.jobSize !== undefined) input.jobSize = blank(body.jobSize) ? null : String(body.jobSize);
    const cut = numberOf(body.paperCut, 'Paper cut');
    if (cut !== undefined) input.paperCut = cut;
    else if (!before) input.paperCut = 1;
    const wastage = numberOf(body.wastage, 'Wastage');
    if (wastage !== undefined) input.wastage = wastage;
    if (body.machineName !== undefined) input.machineName = blank(body.machineName) ? null : String(body.machineName);
    if (body.frontImage !== undefined) input.frontImageUrl = blank(body.frontImage) ? '' : String(body.frontImage);
    if (body.backImage !== undefined) input.backImageUrl = blank(body.backImage) ? null : String(body.backImage);
    if (body.frontInkReading !== undefined) input.frontInkReadingId = await this.readingOf(ctx, body.frontInkReading);
    if (body.backInkReading !== undefined) input.backInkReadingId = await this.readingOf(ctx, body.backInkReading);
    if (body.extraNotes !== undefined) input.notes = blank(body.extraNotes) ? null : String(body.extraNotes);
    // ERPNext's Posting Date (blank: today where its company is, on a new sheet; an edit keeps the one it has)
    if (body.postingDate !== undefined && !blank(body.postingDate)) input.postingDate = String(body.postingDate).slice(0, 10);
    const awList = Array.isArray(body.artWork) ? body.artWork.map(refOf) : [];
    if (details || awList.length) {
      const rows: JobSheetRowInput[] = [];
      const list: Body[] = details ?? awList.map((id) => ({ artWorkId: id }));
      for (const [i, d] of list.entries()) {
        const ref = [d.artWorkId, d.artWork, d._artWorkId].map(refOf).find(isId) ?? awList[i];
        if (!isId(ref)) throw new CompatError(400, `Which ArtWork is row ${i + 1} (${String(d.artWorkNo ?? '')})? Choose it again`);
        const row: JobSheetRowInput = { artworkId: await platformId(ctx.tx, artworks, ref, 'ArtWork not found') };
        const ups = numberOf(d.ups, 'UPS');
        if (ups !== undefined) row.ups = ups;
        const qty = numberOf(d.productionQty, 'Production quantity');
        if (qty !== undefined) row.productionQty = qty;
        if (d.separatedWidthIn !== undefined || d.separatedLengthIn !== undefined || d.separatedSheetsPerParent !== undefined) {
          row.separatedWidthIn = d.separatedWidthIn ?? null;
          row.separatedLengthIn = d.separatedLengthIn ?? null;
          row.separatedSheetsPerParent = d.separatedSheetsPerParent ?? null;
        }
        if (d.piecesPerPack !== undefined) row.piecesPerPack = d.piecesPerPack;
        if (Array.isArray(d.artWorkBatches) && d.artWorkBatches.length) {
          row.batches = [];
          for (const b of d.artWorkBatches as Body[]) {
            const batchId = isId(refOf(b.batchId)) ? await platformId(ctx.tx, orderBatches, refOf(b.batchId), 'Batch not found') : undefined;
            row.batches.push({ batchId, ups: numberOf(b.ups, 'UPS'), productionQty: numberOf(b.productionQty, 'Production quantity') });
          }
        }
        rows.push(row);
      }
      input.rows = rows;
    }
    const reason = reasonOf(body);
    if (reason) input.reason = reason;
    return input;
  }

  /** The sheets' rows (in line order) with their ArtWorks', SOBs', clients' and products' names, in one read for a list page */
  private async sheetRowFacts(ctx: Ctx, sheetIds: string[]): Promise<SheetRowFacts[]> {
    if (!sheetIds.length) return [];
    const aw = alias(documents, 'aw');
    const sd = alias(documents, 'sd');
    return ctx.tx.select({
      sheetId: jobSheetRows.sheetId, artworkId: jobSheetRows.artworkId, artworkNumber: aw.number, artworkStatus: aw.status, sobNumber: sd.number, orderId: jobSheetRows.orderId,
      clientName: clients.name, productName: products.name,
    }).from(jobSheetRows).innerJoin(aw, eq(aw.id, jobSheetRows.artworkId)).innerJoin(sd, eq(sd.id, jobSheetRows.sobId))
      .innerJoin(ordersReceived, eq(ordersReceived.id, jobSheetRows.orderId)).innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .where(inArray(jobSheetRows.sheetId, sheetIds)).orderBy(asc(jobSheetRows.sheetId), asc(jobSheetRows.lineNo));
  }

  @Get()
  @RequirePermission(`${SHEET}_read`)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const paging = oldPaging(query);
    const page = await readAs(this.db, who, async (ctx) => {
      const q = oldListQuery(query);
      const ask: Body = {};
      if (q.search) ask.q = q.search;
      if (!(await refsAsked(ctx, q.filter, ask, true))) return emptyPage(paging);
      const statuses = statusesAsked(query, q.filter, 'jobSheetStatus', SHEET_WORDS, ['pending', 'complete', 'cancelled']);
      if (statuses && !statuses.length) return emptyPage(paging);
      if (statuses) ask.status = statuses.join(',');
      for (const k of ['fromDate', 'toDate']) if (textOf(query[k])) ask[k] = textOf(query[k]);
      const got = await this.sheets.list(ctx, ask, scopeOfAny(who, [`${SHEET}_read`]), paging);
      // List rows, never a whole sheet per row: the page's sheet rows and their orders' names read once for the page
      const lines = await this.sheetRowFacts(ctx, got.data.map((r) => r.id));
      const orders = await orderNames(ctx, lines.map((l) => l.orderId));
      const data = got.data.map((r) => oldJobSheetRow(r as Parameters<typeof oldJobSheetRow>[0], lines.filter((l) => l.sheetId === r.id), orders));
      return { data, pagination: got.pagination };
    });
    return oldOk('JobSheetPreparations fetched successfully', mongoIds(page));
  }

  /**
   * The job's PDF for a side, read as soon as it is chosen: its plates kept as a reading and its picture staged for the
   * sheet's image (the PDF itself is not stored, so the upload limit is the read's). A sheet's sides take only a PDF
   * (owner 2026-11-04). Read outside any transaction: it takes seconds
   */
  @Post('ink-read')
  @HttpCode(200)
  @RequirePermission([`${SHEET}_create`, `${SHEET}_update`])
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: INK_PDF_MAX_BYTES, files: 1 } }))
  async inkRead(@Auth() who: Principal, @UploadedFile() file: { originalname?: string; buffer?: Buffer } | undefined) {
    const measured = await this.ink.measure(file);
    const reading = await runAs(this.db, who, async (ctx) => ({
      ...await this.ink.keep(ctx, file?.originalname, measured),
      preview: measured.preview ? await this.previewPath(ctx, file?.originalname, measured.preview) : null,
    }));
    return oldOk('PDF read successfully', mongoIds(reading));
  }

  /** What the read PDFs need for the sheets and paper on the form: Kg per plate and per ink, nothing saved */
  @Post('ink-calculate')
  @HttpCode(200)
  @RequirePermission(`${SHEET}_read`)
  async inkCalculate(@Auth() who: Principal, @Body() body: Body) {
    const plan = await readAs(this.db, who, async (ctx) => {
      const paperItemId = !blank(refOf(body?.paperItemId)) ? await platformId(ctx.tx, items, refOf(body.paperItemId), 'Paper not found') : null;
      const quality = paperItemId ? (await paperFacts(ctx, [paperItemId])).get(paperItemId)?.quality : textOf(body?.quality);
      return this.ink.plan(ctx, {
        plantId: await plantFor(ctx, who, `${SHEET}_read`, body?.plantId).catch(() => null),
        sheets: (numberOf(body?.sheets, 'Sheets') ?? 0) + (numberOf(body?.wastage, 'Wastage') ?? 0), paperQuality: quality, paperItemId,
        readings: { front: await this.readingOf(ctx, body?.frontInkReading), back: await this.readingOf(ctx, body?.backInkReading) },
        // As the Job Card does: a spot with a designer's own name is the one Pantone the job names
        namedPantones: await platformIds(ctx.tx, items, (Array.isArray(body?.pantones) ? body.pantones : []).filter(isId), 'Ink not found'),
      });
    });
    return oldOk('Ink worked out', mongoIds(plan));
  }

  /**
   * The coating and lamination the form's SOBs ask, for its sheets, paper and cut (owner 2026-12-14: every calculation
   * shown, as the ink is): each material's Kg and how it is worked out. Nothing saved
   */
  @Post('finish-calculate')
  @HttpCode(200)
  @RequirePermission(`${SHEET}_read`)
  async finishCalculate(@Auth() who: Principal, @Body() body: Body) {
    const plan = await readAs(this.db, who, async (ctx) => {
      const paperItemId = !blank(refOf(body?.paperItemId)) ? await platformId(ctx.tx, items, refOf(body.paperItemId), 'Paper not found') : null;
      const sobNos = [...new Set((Array.isArray(body?.sobNos) ? body.sobNos : []).map((x: unknown) => String(x ?? '').trim()).filter(Boolean))].slice(0, 50) as string[];
      if (!paperItemId || !sobNos.length) return null;
      const sobs = await ctx.tx.select({ sobId: salesOrderBookings.id, processSide: salesOrderBookings.processSide, front: salesOrderBookings.front, back: salesOrderBookings.back })
        .from(salesOrderBookings).innerJoin(documents, eq(documents.id, salesOrderBookings.id)).where(and(inArray(documents.number, sobNos), ne(documents.status, 'cancelled')));
      const cut = numberOf(body?.paperCut, 'Paper cut') ?? 1;
      return this.finish.plan(ctx, {
        plantId: await plantFor(ctx, who, `${SHEET}_read`, body?.plantId).catch(() => null),
        sheets: (numberOf(body?.sheets, 'Sheets') ?? 0) + (numberOf(body?.wastage, 'Wastage') ?? 0), paperItemId, cut: cut > 0 ? cut : 1, withFixed: true,
        sobs: sobs.map((x) => ({ sobId: x.sobId, processSide: x.processSide, front: (x.front ?? {}) as never, back: (x.back ?? {}) as never })), rows: [],
        readings: { front: await this.readingOf(ctx, body?.frontInkReading), back: await this.readingOf(ctx, body?.backInkReading) },
      });
    });
    return oldOk('Coating and lamination worked out', mongoIds(plan));
  }

  @Post()
  @RequirePermission(`${SHEET}_create`)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const plantId = await plantFor(ctx, who, `${SHEET}_create`, body?.plantId);
      const number = blank(body?.jobCardNo) || typeof body.jobCardNo !== 'string' ? null : body.jobCardNo.trim();
      const sheet = await this.sheets.create(ctx, { ...(await this.inputOf(ctx, body || {})), plantId, number });
      assertCan(who, `${SHEET}_create`, { companyId: sheet.companyId, plantId: sheet.plantId }, 'plan Job Sheets here');
      await attachUploads(this.files, ctx, who, sheet.id, body?.frontImage, body?.backImage);
      return this.sheetDoc(ctx, sheet.id);
    });
    return oldOk('JobSheetPreparation created successfully', mongoIds(doc));
  }

  /**
   * The Job Sheet list's rows, slim (owner 2026-11-09): number, clients, artworks (approved of all), paper, sheets, status and
   * its next step's facts (its Job Card, its Gang Job); status and card (made / none) as the tabs ask; the counts from /counts
   */
  @Get('rows')
  @RequirePermission(`${SHEET}_read`)
  async rows(@Auth() who: Principal, @Query() query: Body) {
    const paging = parsePaging({ page: query.page as string | undefined, limit: query.limit as string | undefined });
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    // The Job Sheet report's days too (fromDate, toDate: the days they were made on)
    const got = await readAs(this.db, who, async (ctx) => this.sheets.list(ctx, {
      ...await listAsked(ctx, query), status: text(query.status), card: text(query.card), fromDate: text(query.fromDate), toDate: text(query.toDate),
      // ERPNext's Production Plan list: by its status, Closed left out unless asked
      planStatus: text(query.planStatus), hideClosed: text(query.hideClosed),
    }, scopeOfAny(who, [`${SHEET}_read`]), paging));
    return oldOk('Job Sheets', mongoIds(got));
  }

  /** The Job Sheet list's counts: per status, and complete ones with or without their Job Card */
  @Get('counts')
  @RequirePermission(`${SHEET}_read`)
  async counts(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Job Sheet counts', await readAs(this.db, who, async (ctx) => this.sheets.counts(ctx, { ...await listAsked(ctx, query), sort: undefined }, scopeOfAny(who, [`${SHEET}_read`]))));
  }

  @Get(':id')
  @RequirePermission(`${SHEET}_read`)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const doc = await readAs(this.db, who, async (ctx) => this.sheetDoc(ctx, await ownedDoc(this.docs, ctx, who, id, JS, `${SHEET}_read`, SHEET_NOT_FOUND)));
    return oldOk('JobSheetPreparation fetched successfully', mongoIds(doc));
  }

  /** What a person should look at on the sheet as it is saved now; a completed sheet keeps what was said then */
  @Get(':id/checks')
  @RequirePermission(`${SHEET}_read`)
  async checks(@Auth() who: Principal, @Param('id') id: string) {
    const checks = await readAs(this.db, who, async (ctx) => {
      const sheet = await this.sheets.get(ctx, await ownedDoc(this.docs, ctx, who, id, JS, `${SHEET}_read`, SHEET_NOT_FOUND));
      if (sheet.status === 'complete') return { warnings: sheet.completionWarnings };
      return { warnings: await this.sheets.checks(ctx, sheet) };
    });
    return oldOk('Checks fetched successfully', mongoIds(checks));
  }

  @Put(':id')
  @RequirePermission(`${SHEET}_update`)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  @Patch(':id')
  @RequirePermission(`${SHEET}_update`)
  async patch(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  /** The list's Cancel (status 3: jobSheetPreparation_delete), the fields, then jobSheetStatus (complete / back to pending) */
  private async edit(who: Principal, id: string, body: Body) {
    const replaced: string[] = [];
    const doc = await runAs(this.db, who, async (ctx) => {
      const ask = recordAsk(body);
      const uuid = ask ? await ownedDoc(this.docs, ctx, who, id, JS, `${SHEET}_delete`, SHEET_NOT_FOUND) : await ownedDoc(this.docs, ctx, who, id, JS, `${SHEET}_update`, SHEET_NOT_FOUND);
      await assertFresh(ctx, 'job_sheets', uuid, body, 'This Job Sheet');
      if (ask === 'cancel') await this.sheets.cancel(ctx, uuid, reasonOf(body) ?? '');
      else if (ask === 'revoke') await this.sheets.restore(ctx, uuid, reasonOf(body));
      else {
        const wanted = textOf(body.jobSheetStatus).trim().toLowerCase();
        // Back to pending first: the form sends every field with the status, and a complete sheet takes no change
        if (wanted === 'pending' && (await this.sheets.get(ctx, uuid)).status === 'complete') await this.sheets.reopen(ctx, uuid, reasonOf(body));
        const fields = Object.keys(body).filter((k) => !['jobSheetStatus', 'status', 'isRevoked', 'editReasons', '_editReasons', 'reason', '_id', 'id', 'withoutPdfReason'].includes(k));
        if (fields.length) {
          const was = await this.sheets.get(ctx, uuid) as unknown as PlatformSheet;
          const input = await this.inputOf(ctx, body, was);
          if (Object.keys(input).some((k) => k !== 'reason')) await this.sheets.update(ctx, uuid, input);
          await attachUploads(this.files, ctx, who, uuid, body.frontImage, body.backImage);
          replaced.push(...await this.dropReplaced(ctx, who, uuid, was));
        }
        // A printed side with no PDF read: completed only with the reason (withoutPdfReason), as the form asks it
        if (['complete', 'completed'].includes(wanted) && (await this.sheets.get(ctx, uuid)).status === 'pending') await this.sheets.complete(ctx, uuid, { withoutPdfReason: body.withoutPdfReason });
      }
      return this.sheetDoc(ctx, uuid);
    });
    await Promise.all(replaced.map((key) => this.files.purge(key)));
    return oldOk(recordAsk(body) === 'cancel' ? 'JobSheetPreparation deleted successfully' : 'JobSheetPreparation updated successfully', mongoIds(doc));
  }

  /** The pictures a new upload replaced come off the sheet (else each new PDF would use up its files): their stored keys */
  private async dropReplaced(ctx: Ctx, who: Principal, sheetId: string, was: PlatformSheet) {
    const now = await this.sheets.get(ctx, sheetId);
    const keys: string[] = [];
    for (const [old, next] of [[was.frontImageUrl, now.frontImageUrl], [was.backImageUrl, now.backImageUrl]]) {
      if (old === next) continue;
      for (const fileId of uploadIdsOf(old)) keys.push((await this.files.remove(ctx, who, fileId)).storageKey);
    }
    return keys;
  }

  /** The Job Card from a complete sheet: { jobCard, jobSheetId, jobCardNo (the card's number) } as the current app */
  @Post('create-job-card/:id')
  @RequirePermission(`${CARD}_create`)
  @HttpCode(200)
  async createJobCard(@Auth() who: Principal, @Param('id') id: string) {
    const out = await runAs(this.db, who, async (ctx) => {
      const sheetId = await ownedDoc(this.docs, ctx, who, id, JS, `${CARD}_create`, SHEET_NOT_FOUND);
      const card = await this.cards.generate(ctx, { jobSheetId: sheetId });
      return { jobCard: await this.cardDoc(ctx, card.id), jobSheetId: sheetId, jobCardNo: card.number };
    });
    return oldOk('Job Card created successfully', mongoIds(out));
  }

  /** "Send to process approval" { processType: printing-plate | coating-plate | die-drawing | foils | emboss, drawingType? } */
  @Post('send-to-process-approval/:id')
  @RightInService(STEP_CREATE_RIGHT)
  @HttpCode(200)
  async sendToProcessApproval(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const processType = textOf(body?.processType);
    let kind;
    try { kind = stepKindOf(processType); } catch { throw new CompatError(400, 'Invalid process type'); }
    const made = await runAs(this.db, who, async (ctx) => {
      const sheetId = await docOfType(ctx, id, JS, SHEET_NOT_FOUND);
      const doc = await this.docs.get(ctx, sheetId);
      assertCan(who, stepRight(kind, 'create'), { companyId: doc.companyId, plantId: doc.plantId }, `make ${STEP_KINDS[kind].label.toLowerCase()} steps here`);
      // The Coating Plate popup's plates per coating: [{ id: <coating>, plates: 1-9 }]
      const asked = Array.isArray(body?.coatingPlates) ? body.coatingPlates as Body[] : null;
      let coatingPlates: { id: string; plates: unknown }[] | undefined;
      // One after another: they share the request's transaction
      if (asked) {
        coatingPlates = [];
        for (const c of asked) coatingPlates.push({ id: await platformId(ctx.tx, processOptions, refOf(c?.id ?? c?.coating), 'That coating was not found'), plates: c?.plates ?? c?.noOfPlate });
      }
      return this.steps.makeFromSheet(ctx, { jobSheetId: sheetId, kind, drawingType: body?.drawingType, coatingPlates });
    });
    return oldOk(`${processType} sent for process approval successfully.`, mongoIds(made));
  }
}

/**
 * Job Card (the current app's /admin/job-card-generate: main:backend/modules/process_approval): the list, a card from its
 * sheet, the card, its edit (PUT: fields, complete, the list's Cancel, the Cancelled Records' revoke), complete, the
 * stock check (the platform's live material: no stock status is stored) and the full details. On the platform's
 * JobCardService, its rights (jobcardgenerate_*) and plant checks.
 */
@CompatController('job-card-generate')
export class CompatJobCardController extends ProductionBase {
  constructor(db: DbService, docs: DocumentService, sheets: JobSheetService, cards: JobCardService, sobs: SobService, steps: ProcessStepsService, mrs: MrService, private readonly calculations: JobCalculationService, private readonly demands: JobDemandService, private readonly availabilities: JobAvailabilityService) {
    super(db, docs, sheets, cards, sobs, steps, mrs);
  }

  @Get()
  @RequirePermission(`${CARD}_read`)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const paging = oldPaging(query);
    const page = await readAs(this.db, who, async (ctx) => {
      const q = oldListQuery(query);
      const ask: Body = {};
      if (q.search) ask.q = q.search;
      if (!(await refsAsked(ctx, q.filter, ask, false))) return emptyPage(paging);
      const statuses = statusesAsked(query, q.filter, 'jobCardStatus', CARD_WORDS, [...JOB_CARD_RUNNING, 'completed', 'closed', 'cancelled']);
      if (statuses && !statuses.length) return emptyPage(paging);
      if (statuses) ask.status = statuses.join(',');
      for (const k of ['fromDate', 'toDate']) if (textOf(query[k])) ask[k] = textOf(query[k]);
      const got = await this.cards.list(ctx, ask, scopeOfAny(who, [`${CARD}_read`]), paging);
      // List rows (an ERP list view): the page's cards, their MRs and demands, their orders' names and their papers each
      // read once for the whole page, whatever its length; the SOBs' process is only on a card's own page (cardDoc)
      const ids = got.data.map((r) => r.id);
      const cards = await this.cards.getMany(ctx, ids);
      const material = await this.cardMaterial(ctx, ids);
      const papers = await paperFacts(ctx, [...new Set(cards.map((c) => c.paperItemId))]);
      const orders = await orderNames(ctx, cards.flatMap((c) => c.rows.map((r) => r.orderId)));
      const data = cards.map((c) => oldJobCardRow(c, { paper: papers.get(c.paperItemId) ?? null, orders, ...material.get(c.id) }));
      return { data, pagination: got.pagination };
    });
    return oldOk('JobCardGenerates fetched successfully', mongoIds(page));
  }

  /** A card from its sheet: jobCardNo (the current app's ref to the sheet) or jobSheetId; a typed number (jobCardNumber) for an import */
  @Post()
  @RequirePermission(`${CARD}_create`)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const ref = refOf(body?.jobSheetId ?? body?.jobCardNo);
      const sheetId = await ownedDoc(this.docs, ctx, who, ref, JS, `${CARD}_create`, SHEET_NOT_FOUND);
      const card = await this.cards.generate(ctx, { jobSheetId: sheetId, number: blank(body?.jobCardNumber) ? null : String(body.jobCardNumber), notes: blank(body?.extraNotes) ? null : String(body.extraNotes) });
      return this.cardDoc(ctx, card.id);
    });
    return oldOk('JobCardGenerate created successfully', mongoIds(doc));
  }

  /** How many Job Cards stand at each status, for the lists' status filter; a category narrows them */
  @Get('status-counts')
  @RequirePermission(`${CARD}_read`)
  async statusCounts(@Auth() who: Principal, @Query() query: Body) {
    const counts = await readAs(this.db, who, async (ctx) => {
      const ask: Body = {};
      if (!blank(query.category)) ask.categoryId = await platformId(ctx.tx, categories, query.category, 'Category not found');
      return this.cards.counts(ctx, ask, scopeOfAny(who, [`${CARD}_read`]));
    });
    return oldOk('Job Card counts', counts);
  }

  /** ?search: the materials a Job Card can have typed on it (active, not a finished good, not paper: the Job Sheet's), first matches, with their stock unit */
  @Get('material-options')
  @RequirePermission(`${CARD}_read`)
  async materialOptions(@Auth() who: Principal, @Query('search') search?: string) {
    return oldOk('Materials', await readAs(this.db, who, async (ctx) => {
      const q = typeof search === 'string' ? search.trim() : '';
      const rows = await ctx.tx.select({ id: items.id, code: items.code, name: items.name, itemType: items.itemType, uom: items.stockUom }).from(items)
        .where(and(eq(items.status, 1), eq(items.hasVariants, false), ne(items.itemType, 'finished'), ne(items.itemType, 'paper'), q ? or(ilike(items.name, likeText(q)), ilike(items.code, likeText(q))) : undefined)).orderBy(asc(items.name)).limit(30);
      return mongoIds(rows);
    }));
  }

  /** The press of a job: the Job Sheet's, or chosen here for a card made without one */
  @Post(':id/press')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async setPress(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      await this.cards.setPress(ctx, uuid, await platformId(ctx.tx, machines, body?.machineId, 'Machine not found'));
    });
    return oldOk('Press chosen', null);
  }

  /** Its MR made by its Create MR (owner 2026-11-11): one MR for the Job Card, waiting on Review (approved at once with the review off) */
  @Post(':id/mr')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async createMr(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.demands.createMr(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND)));
    return oldOk(done.status === 'approved' ? `${done.number} made and approved: its stock is held` : `${done.number} made: it waits on Review`, mongoIds(done));
  }

  /** "Material for this job" (owner 2026-11-17): paper and inks calculated, the rest typed on the card */
  @Get(':id/material-list')
  @RequirePermission(`${CARD}_read`)
  async materialList(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Material for this job', await readAs(this.db, who, async (ctx) => mongoIds(await this.cards.materialList(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)))));
  }

  /** A material typed on the card: itemId, quantity, uom (none: the item's stock unit), remark */
  @Post(':id/materials')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async addMaterial(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      return mongoIds(await this.cards.addMaterial(ctx, uuid, await this.materialAsk(ctx, body)));
    });
    return oldOk('Material added', out);
  }

  @Put(':id/materials/:lineId')
  @RequirePermission(`${CARD}_update`)
  async changeMaterial(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      return mongoIds(await this.cards.changeMaterial(ctx, uuid, await platformId(ctx.tx, jobCardMaterials, lineId, LINE_NOT_FOUND), await this.materialAsk(ctx, body)));
    });
    return oldOk('Material changed', out);
  }

  @Delete(':id/materials/:lineId')
  @RequirePermission(`${CARD}_update`)
  async removeMaterial(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string) {
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      return mongoIds(await this.cards.removeMaterial(ctx, uuid, await platformId(ctx.tx, jobCardMaterials, lineId, LINE_NOT_FOUND)));
    });
    return oldOk('Material removed', out);
  }

  private async materialAsk(ctx: Ctx, body: Body) {
    const b = body || {};
    const ask: { itemId?: unknown; quantity?: unknown; uom?: unknown; remark?: unknown; operation?: unknown } = {};
    if (b.itemId !== undefined) ask.itemId = blank(refOf(b.itemId)) ? '' : await platformId(ctx.tx, items, refOf(b.itemId), 'Material not found');
    for (const k of ['quantity', 'uom', 'remark', 'operation'] as const) if (b[k] !== undefined) ask[k] = b[k];
    return ask;
  }

  /** What the card's PDFs ask of each ink: none when no PDF was read */
  @Get(':id/ink')
  @RequirePermission(`${CARD}_read`)
  async ink(@Auth() who: Principal, @Param('id') id: string) {
    const plan = await readAs(this.db, who, async (ctx) => this.cards.inkOf(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)));
    return oldOk('Ink worked out', mongoIds(plan));
  }

  /** Every calculated material with its working: paper, inks, coatings, laminations (nothing saved) */
  @Get(':id/working')
  @RequirePermission(`${CARD}_read`)
  async working(@Auth() who: Principal, @Param('id') id: string) {
    const done = await readAs(this.db, who, async (ctx) => this.cards.calculationOf(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)));
    return oldOk('Calculation worked out', mongoIds(done));
  }

  /** The Material Availability Report: each material's need against what is really free, with what isn't and why */
  @Get(':id/availability')
  @RequirePermission(`${CARD}_read`)
  async availability(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Material availability', await readAs(this.db, who, async (ctx) => mongoIds(await this.availabilities.ofCard(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)))));
  }

  /** The job's material demand: its lines, with what was reserved, issued and returned, live */
  @Get(':id/demand')
  @RequirePermission(`${CARD}_read`)
  async demand(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job Material Demand', await readAs(this.db, who, async (ctx) => mongoIds(await this.demands.ofCard(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)))));
  }

  /** The job's material calculation: the latest snapshot, and its earlier revisions */
  @Get(':id/calculation')
  @RequirePermission(`${CARD}_read`)
  async calculation(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job calculation', await readAs(this.db, who, async (ctx) => mongoIds(await this.calculations.ofCard(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)))));
  }

  @Get(':id')
  @RequirePermission(`${CARD}_read`)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const doc = await readAs(this.db, who, async (ctx) => this.cardDoc(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)));
    return oldOk('JobCardGenerate fetched successfully', mongoIds(doc));
  }

  /** The list's Cancel (status 3), the Cancelled Records' revoke (isRevoked: the platform's revoke), complete, the fields */
  @Put(':id')
  @RequirePermission(`${CARD}_update`)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const b = body || {};
    const doc = await runAs(this.db, who, async (ctx) => {
      const ask = recordAsk(b);
      const uuid = ask ? await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_delete`, CARD_NOT_FOUND) : await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      await assertFresh(ctx, 'job_cards', uuid, b, 'This Job Card');
      let openBuying: { docType: string; number: string; lineNo: number; itemName: string; open: number; uom: string }[] = [];
      if (ask === 'cancel') openBuying = (await this.cards.cancel(ctx, uuid, reasonOf(b) ?? '')).openBuying;
      else if (ask === 'revoke') await this.cards.revoke(ctx, uuid, reasonOf(b));
      else {
        const input: Record<string, unknown> = {};
        if (!blank(refOf(b.paperItemId))) input.paperItemId = await platformId(ctx.tx, items, refOf(b.paperItemId), 'Paper not found');
        for (const [from, to] of [['wastage', 'wastage'], ['paperCut', 'paperCut']] as const) { const n = numberOf(b[from], from); if (n !== undefined) input[to] = n; }
        for (const [from, to] of [['jobSize', 'jobSize'], ['machineName', 'machineName'], ['extraNotes', 'notes']] as const) if (b[from] !== undefined) input[to] = blank(b[from]) ? null : String(b[from]);
        const reason = reasonOf(b);
        if (reason) input.reason = reason;
        if (Object.keys(input).some((k) => k !== 'reason')) await this.cards.update(ctx, uuid, input);
      }
      return { ...(await this.cardDoc(ctx, uuid)), openBuying: openBuying.map((o) => ({ docType: o.docType, number: o.number, lineNo: o.lineNo, itemName: o.itemName, open: o.open, uom: o.uom })) };
    });
    // A cancelled job's buying still open is named: the buyer closes those lines short or lets them come in as stock
    const still = doc.openBuying.map((o) => `${o.number} line ${o.lineNo} (${o.itemName}, ${o.open} ${o.uom})`);
    if (recordAsk(b) === 'cancel' && still.length) return oldOk(`JobCardGenerate deleted successfully. Still being bought for it: ${still.join('; ')}. Close those lines short on the PO, or let them come in as stock`, mongoIds(doc));
    return oldOk(recordAsk(b) === 'cancel' ? 'JobCardGenerate deleted successfully' : 'JobCardGenerate updated successfully', mongoIds(doc));
  }

  /** The card with its MRs and live material (the current popup's MRs, POs, GRNs and issues are on the inventory screens) */
  @Get(':id/full-details')
  @RequirePermission(`${CARD}_read`)
  async fullDetails(@Auth() who: Principal, @Param('id') id: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND);
      const jobCard = await this.cardDoc(ctx, uuid);
      const mrs = await this.mrs.ofJob(ctx, uuid);
      const materials = await this.cards.materials(ctx, uuid);
      // Each MR line with its item's name and code (its unit is its uom); the POs, GRNs and issues are on their own pages
      const itemIds = [...new Set(mrs.flatMap((m) => m.lines.map((l) => l.itemId)))];
      const named = new Map((itemIds.length ? await ctx.tx.select({ id: items.id, name: items.name, code: items.code }).from(items).where(inArray(items.id, itemIds)) : []).map((i) => [i.id, i]));
      const done = ['completed', 'closed'].includes(jobCard.jobCardStatus);
      return {
        jobCard,
        materialRequisitions: mrs.map((m) => ({
          _id: m.id, id: m.id, requisitionNo: m.number, mrStatus: m.status, mrType: m.mrType,
          items: m.lines.map((l) => ({ ...l, itemName: named.get(l.itemId)?.name ?? null, itemCode: named.get(l.itemId)?.code ?? null, unit: l.uom })),
        })),
        materials,
        progress: { steps: [{ name: 'Job Card Created', status: 'complete', date: jobCard.createdAt }], completedSteps: 1, totalSteps: 1, percentage: done ? 100 : 0 },
        summary: { totalMRs: mrs.length, totalMaterialItems: materials.materials.length },
      };
    });
    return oldOk('Job Card full details fetched successfully', mongoIds(out));
  }
}
