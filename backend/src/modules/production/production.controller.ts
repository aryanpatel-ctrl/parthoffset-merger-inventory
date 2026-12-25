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
import { JobSheetInput, JobSheetListQuery, JobSheetService } from './job-sheet.service';

/** The current app's rights: jobSheetPreparation_* for Job Sheets; cancel is the _delete right */
const SHEET = 'jobSheetPreparation';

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
  async complete(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { withoutPdfReason?: unknown }) {
    return ok('Job Sheet completed', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${SHEET}_update`); return this.sheets.complete(ctx, id, { withoutPdfReason: body?.withoutPdfReason }); }));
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
