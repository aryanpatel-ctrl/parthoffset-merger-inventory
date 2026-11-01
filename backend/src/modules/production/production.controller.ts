import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../../core/authz/data-scope';
import { JobCardInput, JobCardListQuery, JobCardService } from './job-card.service';
import { JobSheetInput, JobSheetListQuery, JobSheetService } from './job-sheet.service';

/** The current app's rights: jobSheetPreparation_* for Job Sheets, jobcardgenerate_* for Job Cards; cancel is the _delete right */
const SHEET = 'jobSheetPreparation';
const CARD = 'jobcardgenerate';

class Base {
  constructor(protected readonly db: DbService, protected readonly docs: DocumentService) {}

  protected run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The document's company / plant must be one the caller may do `permission` for */
  protected async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const doc = await this.docs.get(ctx, id);
    assertCan(who, permission, { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
  }
}

/** Job Sheets: plan, edit, complete (every artwork approved), back to pending, cancel */
@Controller('admin/job-sheets')
export class JobSheetController extends Base {
  constructor(db: DbService, docs: DocumentService, private readonly sheets: JobSheetService) {
    super(db, docs);
  }

  @Post()
  @RequirePermission(`${SHEET}_create`)
  async create(@Auth() who: Principal, @Body() body: JobSheetInput) {
    return ok('Job Sheet saved', await this.run(who, async (ctx) => {
      const sheet = await this.sheets.create(ctx, body || {});
      assertCan(who, `${SHEET}_create`, { companyId: sheet.companyId, plantId: sheet.plantId }, 'plan Job Sheets here');
      return sheet;
    }));
  }

  /**
   * ?q, status (cancelled: the current app's Cancelled Records), fromDate / toDate (made on), paperItemId, plantId,
   * orderId, artworkId; the plants where the caller may read Job Sheets
   */
  @Get()
  @RequirePermission(`${SHEET}_read`)
  async list(@Auth() who: Principal, @Query() query: JobSheetListQuery) {
    return ok('Job Sheets', await readFor(this.db, who, (ctx) => this.sheets.list(ctx, query, scopeOfAny(who, [`${SHEET}_read`]), pagingOf(query))));
  }

  /** The list as the current app's Job Sheet download (JobSheetReport.xlsx): the same query, every row */
  @Get('export')
  @RequirePermission(`${SHEET}_read`)
  async export(@Auth() who: Principal, @Query() query: JobSheetListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.sheets.list(ctx, query, scopeOfAny(who, [`${SHEET}_read`]), EXPORT_PAGING));
    await sendListExport(res, 'jobSheet', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission(`${SHEET}_read`)
  async counts(@Auth() who: Principal, @Query() query: JobSheetListQuery) {
    return ok('Job Sheet counts', await readFor(this.db, who, (ctx) => this.sheets.counts(ctx, query || {}, scopeOfAny(who, [`${SHEET}_read`]))));
  }

  @Get(':id')
  @RequirePermission(`${SHEET}_read`)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Job Sheet', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_read`); return this.sheets.get(ctx, id); }));
  }

  /** What it came from (ArtWorks, SOBs, orders) and what was made from it (Job Card, MR …) */
  @Get(':id/flow')
  @RequirePermission(`${SHEET}_read`)
  async flowOf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_read`); return this.docs.flow(ctx, id); }));
  }

  @Patch(':id')
  @RequirePermission(`${SHEET}_update`)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: JobSheetInput) {
    return ok('Job Sheet updated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_update`); return this.sheets.update(ctx, id, body || {}); }));
  }

  @Post(':id/complete')
  @RequirePermission(`${SHEET}_update`)
  async complete(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Job Sheet completed', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_update`); return this.sheets.complete(ctx, id); }));
  }

  @Post(':id/reopen')
  @RequirePermission(`${SHEET}_update`)
  async reopen(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Job Sheet back to pending', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_update`); return this.sheets.reopen(ctx, id, body?.reason); }));
  }

  /** A cancelled Job Sheet restored (Cancelled Records): its ArtWorks and orders not cancelled, its production still pending */
  @Post(':id/restore')
  @RequirePermission(`${SHEET}_delete`)
  async restore(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Job Sheet restored', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_delete`); return this.sheets.restore(ctx, id, body?.reason); }));
  }

  @Post(':id/cancel')
  @RequirePermission(`${SHEET}_delete`)
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Job Sheet cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_delete`); return this.sheets.cancel(ctx, id, body?.reason || ''); }));
  }
}

/** Job Cards: made from a complete Job Sheet, edited, completed, cancelled, revoked; their MR and their material */
@Controller('admin/job-cards')
export class JobCardController extends Base {
  constructor(db: DbService, docs: DocumentService, private readonly cards: JobCardService) {
    super(db, docs);
  }

  @Post()
  @RequirePermission(`${CARD}_create`)
  async create(@Auth() who: Principal, @Body() body: { jobSheetId?: string; number?: string | null; notes?: string | null }) {
    return ok('Job Card made', await this.run(who, async (ctx) => {
      if (body?.jobSheetId) await this.owned(ctx, who, body.jobSheetId, `${CARD}_create`);
      return this.cards.generate(ctx, body || {});
    }));
  }

  /**
   * ?q, status (cancelled: the current app's Cancelled Records), fromDate / toDate (made on), paperItemId, plantId,
   * jobSheetId; the plants where the caller may read Job Cards
   */
  @Get()
  @RequirePermission(`${CARD}_read`)
  async list(@Auth() who: Principal, @Query() query: JobCardListQuery) {
    return ok('Job Cards', await readFor(this.db, who, (ctx) => this.cards.list(ctx, query, scopeOfAny(who, [`${CARD}_read`]), pagingOf(query))));
  }

  /** The list as the current app's Job Card download (JobCardReport.xlsx): the same query, every row */
  @Get('export')
  @RequirePermission(`${CARD}_read`)
  async export(@Auth() who: Principal, @Query() query: JobCardListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.cards.list(ctx, query, scopeOfAny(who, [`${CARD}_read`]), EXPORT_PAGING));
    await sendListExport(res, 'jobCard', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission(`${CARD}_read`)
  async counts(@Auth() who: Principal, @Query() query: JobCardListQuery) {
    return ok('Job Card counts', await readFor(this.db, who, (ctx) => this.cards.counts(ctx, query || {}, scopeOfAny(who, [`${CARD}_read`]))));
  }

  @Get(':id')
  @RequirePermission(`${CARD}_read`)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Job Card', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_read`); return this.cards.get(ctx, id); }));
  }

  @Get(':id/flow')
  @RequirePermission(`${CARD}_read`)
  async flowOf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_read`); return this.docs.flow(ctx, id); }));
  }

  /** The material it needs, live: needed, asked, issued, on hand, reserved (for it, for others), free, short */
  @Get(':id/materials')
  @RequirePermission(`${CARD}_read`)
  async materials(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Material for the Job Card', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_read`); return this.cards.materials(ctx, id); }));
  }

  /** A stock check { method: auto | manual, result (manual: stock_available | stock_shortfall), remarks }, kept with its figures */
  @Post(':id/stock-check')
  @RequirePermission(`${CARD}_update`)
  async stockCheck(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { method?: string; result?: string; remarks?: string }) {
    return ok('Stock checked', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_update`); return this.cards.checkStock(ctx, id, body || {}); }));
  }

  @Patch(':id')
  @RequirePermission(`${CARD}_update`)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: JobCardInput) {
    return ok('Job Card updated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_update`); return this.cards.update(ctx, id, body || {}); }));
  }

  @Post(':id/complete')
  @RequirePermission(`${CARD}_update`)
  async complete(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Job Card completed', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_update`); return this.cards.complete(ctx, id); }));
  }

  @Post(':id/cancel')
  @RequirePermission(`${CARD}_delete`)
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Job Card cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_delete`); return this.cards.cancel(ctx, id, body?.reason || ''); }));
  }

  /** A cancelled card back to open (the one who may cancel may take it back) */
  @Post(':id/revoke')
  @RequirePermission(`${CARD}_delete`)
  async revoke(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Job Card revoked', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_delete`); return this.cards.revoke(ctx, id, body?.reason); }));
  }

  /**
   * Its MR (draft): the card's paper sheets and 1 Kg per ink; the MR right is checked for the card's plant. The header
   * the current form gives: required by, remarks, the requesting department and the urgency (departmentId / department,
   * urgency / urgencyLevel)
   */
  @Post(':id/material-requisition')
  @RequirePermission('materialRequisition_create')
  async raiseMr(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { requiredBy?: string | null; remarks?: string | null; departmentId?: string | null; department?: string | null; urgency?: string | null; urgencyLevel?: string | null }) {
    const input = { requiredBy: body?.requiredBy, remarks: body?.remarks, departmentId: body?.departmentId !== undefined ? body.departmentId : body?.department, urgency: body?.urgency !== undefined ? body.urgency : body?.urgencyLevel };
    const made = await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_read`); return this.cards.raiseMr(ctx, who, id, input); });
    return ok(made.skipped.length ? `MR saved as draft; not asked: ${made.skipped.join('; ')}` : 'MR saved as draft', made);
  }

  /** The order increase: the card grows with its order, a supplementary MR asks the extra paper */
  @Post(':id/order-increase')
  @RequirePermission(`${CARD}_update`)
  async orderIncrease(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { orderId?: string }) {
    return ok('Job Card grown with its order', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${CARD}_update`); return this.cards.orderIncrease(ctx, who, id, body || {}); }));
  }
}
