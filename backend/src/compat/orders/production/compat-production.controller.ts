import { Body, Get, HttpCode, Param, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { artworks, categories, documents, gangJobs, inkReadings, items, jobCardOperations, jobMaterialDemands, machines, orderBatches, paperTypes, shifts } from '../../../db/schema';
import { FilesService } from '../../../integration/files/files.service';
import { Auth, RequirePermission, RightInService } from '../../../modules/auth/auth.guard';
import { MrService } from '../../../modules/stock/mr.service';
import { STEP_KINDS, stepKindOf, stepRight } from '../../../modules/process-steps/domain/process-step-rules';
import { ProcessStepsService } from '../../../modules/process-steps/process-steps.service';
import { assertFresh } from '../../compat-version';
import { JobReleaseService } from '../../../modules/manufacturing/job-release.service';
import { EXPORT_PAGING, parsePaging } from '../../../common/paging';
import { sendXlsx, XlsxColumn } from '../../../integration/excel/xlsx';
import { JobFloorService } from '../../../modules/manufacturing/job-floor.service';
import { JobScheduleService, StepChange } from '../../../modules/manufacturing/job-schedule.service';
import { InkCalculatorService } from '../../../modules/production/ink-calculator.service';
import { JobCalculationService } from '../../../modules/production/job-calculation.service';
import { JobAvailabilityService } from '../../../modules/production/job-availability.service';
import { JobDemandService } from '../../../modules/production/job-demand.service';
import { JobCardService } from '../../../modules/production/job-card.service';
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
import { oldJobCard, oldJobSheet, oldJobSheetRow, PlatformCard, PlatformSheet, SobProcess } from './production-shapes';

/** The largest job PDF read (the file is not stored) */
const INK_PDF_MAX_BYTES = 100 * 1024 * 1024;
const SHEET = 'jobSheetPreparation';
const CARD = 'jobcardgenerate';
const SHEET_NOT_FOUND = 'Job Sheet not found';
const CARD_NOT_FOUND = 'Job Card not found';
/** A list page this long or shorter is answered with whole documents (the screens' pages of 10 … 100); longer ones (the dashboard's counts) with list rows */
const DETAILED = 100;
/** send-to-process-approval: the step kind's create right for the sheet's plant, as the platform's POST /admin/process-steps */
const STEP_CREATE_RIGHT = "the step kind's own create right for the sheet's company and plant: printingPlate_create, dieDrawing_create … (as POST /admin/process-steps)";

type Body = Record<string, unknown>;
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
  // The current screens' pending is every status before complete (M1: released, in production, produced too)
  pending: [...JOB_CARD_RUNNING], open: ['open'], released: ['released'], in_production: ['in_production'], produced: ['produced'], complete: ['complete'], completed: ['complete'],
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

  /** The sheet's Gang Job not cancelled, a draft too (linked to the sheet only once it is sent) */
  private async gangOf(ctx: Ctx, sheetId: string) {
    const [g] = await ctx.tx.select({ id: gangJobs.id, number: documents.number, status: documents.status }).from(gangJobs).innerJoin(documents, eq(documents.id, gangJobs.id))
      .where(and(eq(gangJobs.sheetId, sheetId), ne(documents.status, 'cancelled'))).orderBy(desc(gangJobs.createdAt)).limit(1);
    return g ? { ...g, number: g.number ?? '' } : null;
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
      // The sheet's Gang Job (several products on it), and what its process steps ask and where each stands
      gangJob: await this.gangOf(ctx, sheetId),
      processSteps: steps ? steps.needs.filter((n) => n.needed).map((n) => ({
        kind: n.kind, label: n.label,
        steps: steps.steps.filter((x) => x.kind === n.kind && x.status !== 'cancelled').map((x) => ({ id: x.id, number: x.number, status: x.status })),
      })) : [],
    });
  }

  protected async cardDoc(ctx: Ctx, cardId: string) {
    const c = await this.cards.get(ctx, cardId) as unknown as PlatformCard;
    const options = await optionNames(ctx, c.process.sobs.flatMap((s) => [...s.front.laminationIds, ...s.back.laminationIds, ...s.front.coatingIds, ...s.back.coatingIds,
      (s.finishing.bindingId as string | null) ?? null, (s.finishing.pestingId as string | null) ?? null]));
    const mrs = await this.mrs.ofJob(ctx, cardId);
    // Its demand's step (owner 2026-11-11): draft (its MR not made yet), then its MR's
    const [demand] = await ctx.tx.select({ status: documents.status }).from(jobMaterialDemands).innerJoin(documents, eq(documents.id, jobMaterialDemands.id)).where(eq(jobMaterialDemands.cardId, cardId)).limit(1);
    return oldJobCard(c, {
      demandStatus: demand?.status ?? null,
      paper: (await paperFacts(ctx, [c.paperItemId])).get(c.paperItemId) ?? null,
      orders: await orderNames(ctx, c.rows.map((r) => r.orderId)),
      options,
      mrs: mrs.map((m) => ({ id: m.id, number: m.number ?? '', status: m.status, mrType: m.mrType })),
    });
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
  constructor(db: DbService, docs: DocumentService, sheets: JobSheetService, cards: JobCardService, sobs: SobService, steps: ProcessStepsService, mrs: MrService, private readonly ink: InkCalculatorService, private readonly files: FilesService) {
    super(db, docs, sheets, cards, sobs, steps, mrs);
  }

  /** The paper's quality: the form names it by its Paper Type, the paper master's quality by the same name */
  private async qualityOf(ctx: Ctx, body: Body, details: Body[] | null) {
    if (!blank(body.quality)) return body.quality;
    const ref = [body.paperType, ...(Array.isArray(body.paperTypes) ? body.paperTypes : [])].map(refOf).find(isId);
    if (!ref) return details?.[0]?.paper;
    const id = await platformId(ctx.tx, paperTypes, ref, 'Paper type not found');
    const [type] = await ctx.tx.select({ name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.id, id)).limit(1);
    return type?.name;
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
      input.paperItemId = await paperByWords(ctx, { quality: await this.qualityOf(ctx, body, details), gsm: body.gsm ?? details?.[0]?.gsm, mill: body.mill, size: body.jobPaperSize });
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
      const data = got.data.length <= DETAILED
        ? await Promise.all(got.data.map((r) => this.sheetDoc(ctx, r.id)))
        : got.data.map((r) => oldJobSheetRow(r as Parameters<typeof oldJobSheetRow>[0]));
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
        sheets: (numberOf(body?.sheets, 'Sheets') ?? 0) + (numberOf(body?.wastage, 'Wastage') ?? 0), paperQuality: quality,
        readings: { front: await this.readingOf(ctx, body?.frontInkReading), back: await this.readingOf(ctx, body?.backInkReading) },
        // As the Job Card does: a spot with a designer's own name is the one Pantone the job names
        namedPantones: await platformIds(ctx.tx, items, (Array.isArray(body?.pantones) ? body.pantones : []).filter(isId), 'Ink not found'),
      });
    });
    return oldOk('Ink worked out', mongoIds(plan));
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
    const got = await readAs(this.db, who, async (ctx) => this.sheets.list(ctx, { ...await listAsked(ctx, query), status: text(query.status), card: text(query.card) }, scopeOfAny(who, [`${SHEET}_read`]), paging));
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

  /** The Job Card from a complete sheet: { jobCard, jobSheetId, jobCardNo } as the current app */
  @Post('create-job-card/:id')
  @RequirePermission(`${CARD}_create`)
  @HttpCode(200)
  async createJobCard(@Auth() who: Principal, @Param('id') id: string) {
    const out = await runAs(this.db, who, async (ctx) => {
      const sheetId = await ownedDoc(this.docs, ctx, who, id, JS, `${CARD}_create`, SHEET_NOT_FOUND);
      const card = await this.cards.generate(ctx, { jobSheetId: sheetId });
      return { jobCard: await this.cardDoc(ctx, card.id), jobSheetId: sheetId, jobCardNo: sheetId };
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
      return this.steps.makeFromSheet(ctx, { jobSheetId: sheetId, kind, drawingType: body?.drawingType });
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
  constructor(db: DbService, docs: DocumentService, sheets: JobSheetService, cards: JobCardService, sobs: SobService, steps: ProcessStepsService, mrs: MrService, private readonly release: JobReleaseService, private readonly schedule: JobScheduleService, private readonly calculations: JobCalculationService, private readonly demands: JobDemandService, private readonly availabilities: JobAvailabilityService) {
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
      const statuses = statusesAsked(query, q.filter, 'jobCardStatus', CARD_WORDS, [...JOB_CARD_RUNNING, 'complete', 'cancelled']);
      if (statuses && !statuses.length) return emptyPage(paging);
      if (statuses) ask.status = statuses.join(',');
      for (const k of ['fromDate', 'toDate']) if (textOf(query[k])) ask[k] = textOf(query[k]);
      const got = await this.cards.list(ctx, ask, scopeOfAny(who, [`${CARD}_read`]), paging);
      const data = got.data.length <= DETAILED
        ? await Promise.all(got.data.map((r) => this.cardDoc(ctx, r.id)))
        : got.data.map((r) => ({
          id: r.id, jobCardNo: { _id: r.sheetId, id: r.sheetId, jobCardNo: r.number, jobSheetNo: r.sheetNumber }, jobCardNumber: r.number, number: r.number,
          paperName: r.paperName, totalSheet: r.paperSheets, sheetQuantity: r.sheetQuantity, jobCardStatus: r.status,
          status: r.status === 'cancelled' ? 3 : 1, createdAt: r.createdAt,
        }));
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

  /** Whether it may go to the floor, and the steps it would run */
  @Get(':id/ready-check')
  @RequirePermission(`${CARD}_read`)
  async readyCheck(@Auth() who: Principal, @Param('id') id: string) {
    const check = await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND);
      return this.release.readyCheck(ctx, uuid);
    });
    return oldOk('Ready check', mongoIds(check));
  }

  @Get(':id/operations')
  @RequirePermission(`${CARD}_read`)
  async operations(@Auth() who: Principal, @Param('id') id: string) {
    const steps = await readAs(this.db, who, async (ctx) => this.release.operationsOf(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)));
    return oldOk('Job steps', mongoIds(steps));
  }

  /** The machines and shifts of the job's plant, to plan its steps with; what its plan warns of, its version and history */
  @Get(':id/plan-options')
  @RequirePermission(`${CARD}_read`)
  async planOptions(@Auth() who: Principal, @Param('id') id: string) {
    const options = await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND);
      const { warnings, version } = await this.schedule.planOf(ctx, uuid);
      return { ...await this.schedule.options(ctx, (await this.docs.get(ctx, uuid)).plantId as string), warnings, __v: version, history: await this.schedule.historyOf(ctx, uuid) };
    });
    return oldOk('Plan options', mongoIds(options));
  }

  /** A released job's step: its machine (with a reason), day and shift */
  @Patch(':id/operations/:stepId')
  @RequirePermission(`${CARD}_update`)
  async changeStep(@Auth() who: Principal, @Param('id') id: string, @Param('stepId') stepId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      const step = await platformId(ctx.tx, jobCardOperations, stepId, 'That step is not on this job');
      const change: StepChange = { reason: body?.reason };
      if (body?.machineId !== undefined) change.machineId = blank(body.machineId) ? null : await platformId(ctx.tx, machines, body.machineId, 'Machine not found');
      if (body?.plannedDay !== undefined) change.plannedDay = blank(body.plannedDay) ? null : String(body.plannedDay);
      if (body?.plannedShiftId !== undefined) change.plannedShiftId = blank(body.plannedShiftId) ? null : await platformId(ctx.tx, shifts, body.plannedShiftId, 'Shift not found');
      await assertFresh(ctx, 'job_cards', uuid, body, 'This job');
      const { warnings, version } = await this.schedule.changeStep(ctx, uuid, step, change);
      return { steps: await this.release.operationsOf(ctx, uuid), warnings, __v: version, history: await this.schedule.historyOf(ctx, uuid) };
    });
    return oldOk('Step changed', mongoIds(done));
  }

  @Post(':id/operations/order')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async reorderSteps(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      const order = await platformIds(ctx.tx, jobCardOperations, Array.isArray(body?.order) ? body.order : [], 'That step is not on this job');
      await assertFresh(ctx, 'job_cards', uuid, body, 'This job');
      const { warnings, version } = await this.schedule.reorder(ctx, uuid, order);
      return { steps: await this.release.operationsOf(ctx, uuid), warnings, __v: version, history: await this.schedule.historyOf(ctx, uuid) };
    });
    return oldOk('Step order changed', mongoIds(done));
  }

  /** The press of a job not yet released: the Job Sheet's, or chosen here for a card made without one */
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

  /** Its MR made by its Create MR (owner 2026-11-11): one MR for the Job Card, waiting on Review */
  @Post(':id/mr')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async createMr(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.demands.createMr(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND)));
    return oldOk(`${done.number} made: it waits on Review`, mongoIds(done));
  }

  /** The days of the steps with none, planned forward from a day */
  @Post(':id/operations/plan-forward')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async planForward(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      await assertFresh(ctx, 'job_cards', uuid, body, 'This job');
      const { warnings, version } = await this.schedule.autoPlan(ctx, uuid, { from: body?.from });
      return { steps: await this.release.operationsOf(ctx, uuid), warnings, __v: version, history: await this.schedule.historyOf(ctx, uuid) };
    });
    return oldOk('Steps planned', mongoIds(done));
  }

  @Post(':id/hold')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async hold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.release.hold(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND), { reason: body?.reason }));
    return oldOk('Job on hold', mongoIds(done));
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async resume(@Auth() who: Principal, @Param('id') id: string) {
    await runAs(this.db, who, async (ctx) => this.release.resume(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND)));
    return oldOk('Job resumed', null);
  }

  @Post(':id/release')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async releaseCard(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      await this.release.release(ctx, uuid, { reason: body?.reason });
      return this.release.operationsOf(ctx, uuid);
    });
    return oldOk('Job Card released', mongoIds(done));
  }

  @Post(':id/unrelease')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async unreleaseCard(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    await runAs(this.db, who, async (ctx) => this.release.unrelease(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND), { reason: body?.reason }));
    return oldOk('Job Card unreleased', null);
  }

  /** What the card's PDFs ask of each ink: none when no PDF was read */
  @Get(':id/ink')
  @RequirePermission(`${CARD}_read`)
  async ink(@Auth() who: Principal, @Param('id') id: string) {
    const plan = await readAs(this.db, who, async (ctx) => this.cards.inkOf(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)));
    return oldOk('Ink worked out', mongoIds(plan));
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

  /** A ganged card's product Job Cards; a card of one product has none: it is its product's Job Card */
  @Get(':id/products')
  @RequirePermission(`${CARD}_read`)
  async products(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Product Job Cards', await readAs(this.db, who, async (ctx) => mongoIds(await this.cards.products(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)))));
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
      if (ask === 'cancel') await this.cards.cancel(ctx, uuid, reasonOf(b) ?? '');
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
      return this.cardDoc(ctx, uuid);
    });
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
      return {
        jobCard,
        materialRequisitions: mrs.map((m) => ({ _id: m.id, id: m.id, requisitionNo: m.number, mrStatus: m.status, mrType: m.mrType, items: m.lines, purchaseOrders: [] })),
        materialIssues: [],
        materials,
        financials: {},
        progress: { steps: [{ name: 'Job Card Created', status: 'complete', date: jobCard.createdAt }], percentage: jobCard.jobCardStatus === 'complete' ? 100 : 0 },
        summary: { totalMRs: mrs.length },
      };
    });
    return oldOk('Job Card full details fetched successfully', mongoIds(out));
  }
}

const DAY_COLUMNS: XlsxColumn<Body>[] = [
  { header: 'Machine', value: 'machine' }, { header: 'Group', value: 'group' }, { header: 'Day', value: 'day', type: 'date' }, { header: 'Job', value: 'job' }, { header: 'Step', value: 'step' },
  { header: 'SOB', value: 'sobNumber' }, { header: 'Shift', value: 'shift' }, { header: 'Minutes', value: 'minutes', type: 'number' }, { header: 'On hold', value: 'onHold' }, { header: 'Delivery date', value: 'deliveryDate', type: 'date' },
];
type FloorJob = Awaited<ReturnType<JobFloorService['list']>>['data'][number];
const JOB_COLUMNS: XlsxColumn<FloorJob>[] = [
  { header: 'Job', value: 'number' }, { header: 'Customer', value: (j) => j.customers.join(', ') }, { header: 'Product', value: (j) => j.products.join(', ') }, { header: 'SOB', value: (j) => j.sobs.join(', ') },
  { header: 'Sheets From Store', value: 'paperSheets', type: 'number' }, { header: 'Good Sheets Needed', value: 'sheets', type: 'number' }, { header: 'Pieces', value: 'pieces', type: 'number' }, { header: 'Status', value: (j) => String(j.status).replace(/_/g, ' ') }, { header: 'On hold', value: 'hold' },
  { header: 'Next step', value: (j) => j.next?.label ?? '' }, { header: 'Machine', value: (j) => j.next?.machine ?? j.press ?? '' }, { header: 'Day', value: (j) => j.next?.day ?? '', type: 'date' },
  { header: 'Steps planned', value: (j) => j.steps.planned, type: 'number' }, { header: 'Steps', value: (j) => j.steps.total, type: 'number' }, { header: 'Late steps', value: (j) => j.steps.late, type: 'number' }, { header: 'Delivery date', value: 'deliveryDate', type: 'date' },
];

/** The schedule board on the screens: GET /job-schedule?from&to */
@CompatController('job-schedule')
export class CompatJobScheduleController {
  constructor(private readonly db: DbService, private readonly schedule: JobScheduleService) {}

  /** The board as a file: one row for each step on each day it runs */
  @Get('export')
  @RequirePermission(`${CARD}_read`)
  async exportBoard(@Auth() who: Principal, @Query() query: Body, @Res() res: Response) {
    const board = await readAs(this.db, who, async (ctx) => this.schedule.board(ctx, { plantId: await plantFor(ctx, who, `${CARD}_read`, query.plantId), from: textOf(query.from), to: textOf(query.to) }));
    const rows = board.machines.flatMap((m) => m.days.flatMap((d) => d.steps.map((s) => ({ machine: m.name, group: m.group, day: d.day, job: s.job, step: `${s.label}${s.side ? ` (${s.side})` : ''}`, sobNumber: s.sobNumber, shift: s.shift, minutes: s.minutes, onHold: s.onHold, deliveryDate: s.deliveryDate }))));
    await sendXlsx(res, `job-schedule-${board.from}`, DAY_COLUMNS, rows, { sheetName: 'Job schedule' });
  }

  @Post('run-order')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async runOrder(@Auth() who: Principal, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const plantId = await plantFor(ctx, who, `${CARD}_update`, body?.plantId);
      const machineId = await platformId(ctx.tx, machines, body?.machineId, 'Machine not found');
      const order = await platformIds(ctx.tx, jobCardOperations, Array.isArray(body?.order) ? body.order : [], 'That step is not on this day');
      return this.schedule.runOrder(ctx, plantId, { machineId, day: body?.day, order });
    });
    return oldOk('Run order set', mongoIds(done));
  }

  @Get()
  @RequirePermission(`${CARD}_read`)
  async board(@Auth() who: Principal, @Query() query: Body) {
    const board = await readAs(this.db, who, async (ctx) => this.schedule.board(ctx, { plantId: await plantFor(ctx, who, `${CARD}_read`, query.plantId), from: textOf(query.from), to: textOf(query.to) }));
    return oldOk('Schedule', mongoIds(board));
  }

  /** The released jobs that need a planner's eye: asked apart, so the board itself stays quick */
  @Get('attention')
  @RequirePermission(`${CARD}_read`)
  async attention(@Auth() who: Principal, @Query() query: Body) {
    const plantId = await readAs(this.db, who, (ctx) => plantFor(ctx, who, `${CARD}_read`, query.plantId));
    const jobs = await this.schedule.attention(plantId, (work) => readAs(this.db, who, work));
    return oldOk('Jobs needing attention', mongoIds(jobs));
  }
}

/** Jobs on Floor on the screens: the list first, then what the open jobs wait for */
@CompatController('job-floor')
export class CompatJobFloorController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly floor: JobFloorService) {}

  @Get()
  @RequirePermission(`${CARD}_read`)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const jobs = await readAs(this.db, who, async (ctx) => this.floor.list(ctx, { plantId: await plantFor(ctx, who, `${CARD}_read`, query.plantId), finished: query.finished === 'true', cancelled: query.cancelled === 'true', q: textOf(query.q) }, parsePaging(query)));
    return oldOk('Jobs on floor', mongoIds(jobs));
  }

  /** The plants this user may see: the page offers a choice only when there are several */
  @Get('plants')
  @RequirePermission(`${CARD}_read`)
  async plants(@Auth() who: Principal) {
    return oldOk('Plants', mongoIds(await readAs(this.db, who, (ctx) => plantsFor(ctx, who, `${CARD}_read`))));
  }

  /** The list as a file */
  @Get('export')
  @RequirePermission(`${CARD}_read`)
  async exportJobs(@Auth() who: Principal, @Query() query: Body, @Res() res: Response) {
    const finished = query.finished === 'true';
    const jobs = await readAs(this.db, who, async (ctx) => this.floor.list(ctx, { plantId: await plantFor(ctx, who, `${CARD}_read`, query.plantId), finished, q: textOf(query.q) }, EXPORT_PAGING));
    await sendXlsx(res, finished ? 'jobs-complete' : 'jobs-on-floor', JOB_COLUMNS, jobs.data, { sheetName: 'Jobs on floor' });
  }

  /** Several ready jobs released at one go, each on its own */
  @Post('release')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async releaseMany(@Auth() who: Principal, @Body() body: Body) {
    const idOf = async (ctx: Ctx, id: string) => {
      if (typeof id !== 'string') throw new DomainError('That is not a job', 404);
      try {
        return await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, CARD_NOT_FOUND);
      } catch (e) {
        // This job's answer, not the whole call's
        if (e instanceof CompatError) throw new DomainError(e.message, e.httpStatus as 404);
        throw e;
      }
    };
    const done = await this.floor.releaseMany({ ids: body?.ids, reason: body?.reason }, (work) => runAs(this.db, who, work), idOf);
    return oldOk('Jobs released', done);
  }

  @Get('signals')
  @RequirePermission(`${CARD}_read`)
  async signals(@Auth() who: Principal, @Query() query: Body) {
    const plantId = await readAs(this.db, who, (ctx) => plantFor(ctx, who, `${CARD}_read`, query.plantId));
    const signals = await this.floor.signals(plantId, (work) => readAs(this.db, who, work));
    return oldOk('Job signals', mongoIds(signals));
  }

  @Get(':id')
  @RequirePermission(`${CARD}_read`)
  async job(@Auth() who: Principal, @Param('id') id: string) {
    const job = await readAs(this.db, who, async (ctx) => this.floor.job(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, CARD_NOT_FOUND)));
    return oldOk('Job', mongoIds(job));
  }
}
