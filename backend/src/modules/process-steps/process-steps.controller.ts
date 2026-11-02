import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING, Paging, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, can, Principal, scopesFor } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, Public, RequirePermission, RightInService } from '../auth/auth.guard';
import { DataScope, scopeOfAny } from '../../core/authz/data-scope';
import { toolRight } from '../masters/domain/production-masters';
import { idOf } from '../../common/fields';
import { EXPORT_SHEET_OF_KIND, STEP_KINDS, StepKind, stepKindOf, stepRight } from './domain/process-step-rules';
import { ProcessStepLinksService, ResponseInput } from './process-step-links.service';
import { ProcessStepListQuery, ProcessStepsService, ReviewInput, SendInput, StepEditInput, ToolRegistration } from './process-steps.service';

type Action = 'create' | 'read' | 'update' | 'delete';

/** A step's routes name no right: it is the step kind's, for the sheet's plant, checked here (owned, docOwned) */
const KIND_RIGHT = "the step kind's own right for the sheet's company and plant: printingPlate_update, dieDrawing_delete … (owned)";
/** Every record's history and every document's flow, for the whole tenant (the users admin's Audit Logs right) */
const AUDIT_READ = 'audit_read';

/**
 * Process steps: made from a Job Sheet per kind, listed, seen (rounds, links, responses, the designer's decisions,
 * flow), edited, sent to the vendor, marked done, a die drawing decided by the designer, a tool reused or registered,
 * cancelled and reinstated. Each kind under the current app's own rights (printingPlate_*, coatingPlate_*,
 * dieDrawing_*, foils_*, emboss_*; cancel and reinstate the _delete right), for the sheet's plant.
 */
@Controller('admin/process-steps')
export class ProcessStepsController {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly steps: ProcessStepsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The step's kind's right for its sheet's company / plant */
  private async owned(ctx: Ctx, who: Principal, id: string, action: Action) {
    const { kind, doc } = await this.steps.head(ctx, id);
    assertCan(who, stepRight(kind, action), { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
    return kind;
  }

  /** A document's company / plant must be one the caller may do `permission` for */
  private async docOwned(ctx: Ctx, who: Principal, id: string, permission: string, what: string) {
    const doc = await this.docs.get(ctx, id);
    assertCan(who, permission, { companyId: doc.companyId, plantId: doc.plantId }, what);
  }

  /**
   * "Send to process approval" for one kind (the current app's processType: printing-plate, die-drawing … or ours); a
   * die drawing's type (drawingType: auto, the default, or manual)
   */
  @Post()
  @RightInService(KIND_RIGHT)
  async create(@Auth() who: Principal, @Body() body: { jobSheetId?: string; kind?: string; processType?: string; drawingType?: string }) {
    const kind = stepKindOf(body?.kind ?? body?.processType);
    const made = await this.run(who, async (ctx) => {
      await this.docOwned(ctx, who, idOf(body?.jobSheetId, 'Job Sheet'), stepRight(kind, 'create'), `make ${STEP_KINDS[kind].label.toLowerCase()} steps here`);
      return this.steps.makeFromSheet(ctx, { ...body, kind });
    });
    const message = `${made.steps.length > 1 ? `${made.steps.length} process steps` : 'Process step'} made`;
    return ok(made.notes.length ? `${message}; ${made.notes.join('; ')}` : message, made);
  }

  /** The kinds asked (?kind= one, else every kind the user may read), each within the plants where its read right is held */
  private kindsOf(who: Principal, query: ProcessStepListQuery) {
    const readable = (Object.keys(STEP_KINDS) as StepKind[]).filter((k) => can(who, stepRight(k, 'read')));
    const kinds = query.kind ? [stepKindOf(query.kind)] : readable;
    const missing = kinds.find((k) => !readable.includes(k)) ?? (kinds.length ? null : 'printing_plate');
    if (missing) throw new ForbiddenException(`You do not have the right to do this (${stepRight(missing as StepKind, 'read')})`);
    const scopes = Object.fromEntries(kinds.map((k) => [k, scopeOfAny(who, [stepRight(k, 'read')])])) as Partial<Record<StepKind, DataScope>>;
    return { kinds, scopes };
  }

  /** The list of the kinds asked, each within the plants where its read right is held */
  private listOf(who: Principal, query: ProcessStepListQuery, paging: Paging) {
    const { kinds, scopes } = this.kindsOf(who, query);
    return { kinds, run: () => readFor(this.db, who, (ctx) => this.steps.list(ctx, { ...query, kinds, scopes }, paging)) };
  }

  /**
   * The kinds the user may read (?kind= for one): ?q, status (cancelled: the current app's Cancelled Records),
   * fromDate / toDate (made on), sentFrom / sentTo (first sent: the Die Drawing report's sending date), jobSheetId,
   * supplierId, artworkId, orderId, plantId
   */
  @Get()
  @RightInService(KIND_RIGHT)
  async list(@Auth() who: Principal, @Query() query: ProcessStepListQuery) {
    return ok('Process steps', await this.listOf(who, query, pagingOf(query)).run());
  }

  /**
   * The list as an Excel file (the same query, every row): one kind as the current app's download of its report
   * (FoilsReport.xlsx, DieDrawingReport.xlsx …), several kinds as one sheet of steps
   */
  @Get('export')
  @RightInService(KIND_RIGHT)
  async export(@Auth() who: Principal, @Query() query: ProcessStepListQuery, @Res() res: Response) {
    const { kinds, run } = this.listOf(who, query, EXPORT_PAGING);
    const sheet = kinds.length === 1 ? EXPORT_SHEET_OF_KIND[kinds[0]] : 'processSteps';
    await sendListExport(res, sheet, (await run()).data);
  }

  /** The list's tab counts per status (the current app's /counts): the same kinds, query and plants; each tab as the list gives it */
  @Get('counts')
  @RightInService(KIND_RIGHT)
  async counts(@Auth() who: Principal, @Query() query: ProcessStepListQuery) {
    const { kinds, scopes } = this.kindsOf(who, query || {});
    return ok('Process step counts', await readFor(this.db, who, (ctx) => this.steps.counts(ctx, { ...(query || {}), kinds, scopes })));
  }

  /** A Job Sheet's steps and the kinds it needs (with the sheet's read right) */
  @Get('by-sheet/:sheetId')
  @RequirePermission('jobSheetPreparation_read')
  async bySheet(@Auth() who: Principal, @Param('sheetId', ParseUUIDPipe) sheetId: string) {
    return ok('Process steps of the Job Sheet', await this.run(who, async (ctx) => {
      await this.docOwned(ctx, who, sheetId, 'jobSheetPreparation_read', 'see this Job Sheet');
      return this.steps.ofSheet(ctx, sheetId);
    }));
  }

  /** A Job Card's steps: its sheet's, shown with it (they never hold the card up) */
  @Get('by-card/:cardId')
  @RequirePermission('jobcardgenerate_read')
  async byCard(@Auth() who: Principal, @Param('cardId', ParseUUIDPipe) cardId: string) {
    return ok('Process steps of the Job Card', await this.run(who, async (ctx) => {
      await this.docOwned(ctx, who, cardId, 'jobcardgenerate_read', 'see this Job Card');
      return this.steps.ofCard(ctx, cardId);
    }));
  }

  @Get(':id')
  @RightInService(KIND_RIGHT)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Process step', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'read'); return this.steps.get(ctx, id); }));
  }

  /**
   * Its flow: the kind's read right for the sheet's plant, or audit_read for the whole tenant (owner decision
   * 2026-10-31: the auditor follows any document's flow, here as at GET /admin/documents/:id/flow)
   */
  @Get(':id/flow')
  @RightInService(`${KIND_RIGHT}, or audit_read for the whole tenant`)
  async flowOf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => {
      if (scopesFor(who, AUDIT_READ) === 'all') await this.steps.head(ctx, id);
      else await this.owned(ctx, who, id, 'read');
      return this.docs.flow(ctx, id);
    }));
  }

  @Patch(':id')
  @RightInService(KIND_RIGHT)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StepEditInput) {
    return ok('Process step updated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'update'); return this.steps.update(ctx, id, body || {}); }));
  }

  /** Send to the vendor (the current app's send-plate) */
  @Post(':id/send')
  @RightInService(KIND_RIGHT)
  async send(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: SendInput) {
    return ok('Sent to the vendor', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'update'); return this.steps.send(ctx, id, body || {}); }));
  }

  @Post(':id/done')
  @RightInService(KIND_RIGHT)
  async done(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { note?: string | null }) {
    return ok('Process step done', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'update'); return this.steps.markDone(ctx, id, body || {}); }));
  }

  /** A die drawing: Approved / Need Corrections / Rejected, after the vendor's response */
  @Post(':id/designer-action')
  @RightInService(KIND_RIGHT)
  async review(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReviewInput) {
    return ok('Designer\'s decision saved', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'update'); return this.steps.review(ctx, id, body || {}); }));
  }

  @Post(':id/reuse')
  @RightInService(KIND_RIGHT)
  async reuse(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { toolId?: string; reason?: string | null }) {
    return ok('Tool reused', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'update'); return this.steps.reuse(ctx, id, body || {}); }));
  }

  @Post(':id/make-new')
  @RightInService(KIND_RIGHT)
  async makeNew(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string | null }) {
    return ok('A new tool will be made', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'update'); return this.steps.makeNew(ctx, id, body?.reason); }));
  }

  /** The tool the step made, into the tool master (the step's update right and the tool kind's create right) */
  @Post(':id/register-tool')
  @RightInService(KIND_RIGHT)
  async registerTool(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ToolRegistration) {
    return ok('Tool registered', await this.run(who, async (ctx) => {
      const kind = await this.owned(ctx, who, id, 'update');
      const toolKind = STEP_KINDS[kind].tool;
      if (toolKind && !can(who, toolRight(toolKind, 'create'))) throw new ForbiddenException(`You do not have the right to do this (${toolRight(toolKind, 'create')})`);
      return this.steps.registerTool(ctx, id, body || {});
    }));
  }

  @Post(':id/cancel')
  @RightInService(KIND_RIGHT)
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Process step cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'delete'); return this.steps.cancel(ctx, id, body?.reason || ''); }));
  }

  /** A foils or emboss draft thrown away: pending again (the one who may cancel may do it) */
  @Post(':id/discard-draft')
  @RightInService(KIND_RIGHT)
  async discardDraft(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Draft thrown away', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'delete'); return this.steps.discardDraft(ctx, id, body?.reason || ''); }));
  }

  /** A cancelled step back to pending (the one who may cancel may take it back) */
  @Post(':id/reinstate')
  @RightInService(KIND_RIGHT)
  async reinstate(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string | null }) {
    return ok('Process step reinstated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'delete'); return this.steps.reinstate(ctx, id, body?.reason); }));
  }
}

/** The vendor's tracking page (no sign-in: the link is the key) */
@Controller('api/public/process-step')
export class PublicProcessStepController {
  constructor(private readonly links: ProcessStepLinksService) {}

  @Public()
  @Get(':company/:token')
  async view(@Param('company') company: string, @Param('token') token: string) {
    return ok('Process step', await this.links.view(company, token));
  }

  @Public()
  @Post(':company/:token/response')
  @HttpCode(200)
  async respond(@Param('company') company: string, @Param('token') token: string, @Body() body: ResponseInput) {
    return ok('Response sent', await this.links.respond(company, token, body || {}));
  }
}
