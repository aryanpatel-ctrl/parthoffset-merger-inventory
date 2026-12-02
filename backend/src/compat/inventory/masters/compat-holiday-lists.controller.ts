import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { holidayLists, users } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { HolidayInput, HolidayListsService } from '../../../modules/masters/holiday-lists.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read, run } from '../shared';
import { masterListAsk, pageOfRows } from '../stock/master-list-ask';

type Body = Record<string, unknown>;
const reasonOf = (body: Body) => (typeof body?.reason === 'string' ? body.reason : undefined);

/**
 * Master › Holiday List (ERPNext: Holiday List; 0234), on HolidayListsService: the Job Sheet style list (?filter= on
 * listStatus), one with its holidays, who names it and its history, add, change (name, dates, weekly off, its holidays
 * all at once), Add Weekly Holidays, make inactive / active. The Holiday List box of a machine, a plant or a company:
 * GET options (the active ones; whoever edits machines or the organisation). Rights: holidayList_read, _create, _update
 */
@CompatController('inventory/holiday-lists')
export class CompatHolidayListsController {
  constructor(private readonly db: DbService, private readonly lists: HolidayListsService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, holidayLists, id, 'Holiday List not found (removed in the meantime?). Reload the page.'); }
  private input(body: Body) {
    return {
      holidayListName: body?.holidayListName, fromDate: body?.fromDate, toDate: body?.toDate, weeklyOff: body?.weeklyOff, isHalfDay: body?.isHalfDay,
      holidays: Array.isArray(body?.holidays) ? body.holidays as HolidayInput[] : undefined, reason: reasonOf(body),
    };
  }

  @Get()
  @RequirePermission('holidayList_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'listStatus');
    return oldOk('Holiday Lists', await read(this.db, who, async (ctx) => {
      const rows = mongoIds(await this.lists.list(ctx, { statuses: ask.statuses, q: ask.q }));
      return ask.layout ? pageOfRows(rows, query) : rows;
    }));
  }

  @Get('options')
  @RequirePermission(['holidayList_read', 'machine_read', 'machine_create', 'machine_update', 'org_manage'])
  async options(@Auth() who: Principal) { return oldOk('Holiday Lists', await read(this.db, who, async (ctx) => mongoIds(await this.lists.options(ctx)))); }

  @Get(':id')
  @RequirePermission('holidayList_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Holiday List', await read(this.db, who, async (ctx) => {
      const row = await this.lists.get(ctx, await this.idOf(ctx, id));
      const changes = await this.audit.history(ctx, row.id);
      const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
      const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
      return mongoIds({ ...row, usedBy: await this.lists.usedBy(ctx, row.id), history: changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at })) });
    }));
  }

  @Post()
  @RequirePermission('holidayList_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await run(this.db, who, async (ctx) => mongoIds(await this.lists.create(ctx, this.input(body))));
    return oldOk(`Holiday List ${made.holidayListName} added: ${made.totalHolidays} holiday${Number(made.totalHolidays) === 1 ? '' : 's'}`, made);
  }

  @Put(':id')
  @RequirePermission('holidayList_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const saved = await run(this.db, who, async (ctx) => mongoIds(await this.lists.update(ctx, await this.idOf(ctx, id), this.input(body))));
    return oldOk(`Holiday List ${saved.holidayListName} saved: ${saved.totalHolidays} holiday${Number(saved.totalHolidays) === 1 ? '' : 's'}`, saved);
  }

  /** ERPNext's Add to Holidays: every { weeklyOff } between From Date and To Date */
  @Post(':id/weekly-holidays')
  @HttpCode(200)
  @RequirePermission('holidayList_update')
  async weekly(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await run(this.db, who, async (ctx) => mongoIds(await this.lists.addWeeklyHolidays(ctx, await this.idOf(ctx, id), { weeklyOff: body?.weeklyOff, isHalfDay: body?.isHalfDay, reason: reasonOf(body) })));
    return oldOk(done.added ? `${done.added} ${done.weeklyOff}${done.added === 1 ? '' : 's'} added to ${done.holidayListName}` : `Every ${done.weeklyOff} is already a holiday of ${done.holidayListName}`, done);
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('holidayList_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Holiday List status changed', await run(this.db, who, async (ctx) => mongoIds(await this.lists.setStatus(ctx, await this.idOf(ctx, id), Number(body?.status), reasonOf(body)))));
  }
}
