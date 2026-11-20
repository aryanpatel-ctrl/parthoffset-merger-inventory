import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { floorPeople, machines, operationCards, reasons, shifts } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DowntimeInput, DowntimeService, DTE } from '../../../modules/manufacturing/downtime.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { dateRangeOf } from '../../../common/list-filters';
import { sendXlsx, XlsxColumn } from '../../../integration/excel/xlsx';

type DowntimeRow = Awaited<ReturnType<DowntimeService['list']>>['data'][number];
/** The Downtime Entries list's columns in its Excel file (times in the plant's own) */
const DOWNTIME_SHEET: XlsxColumn<DowntimeRow>[] = [
  { header: 'Entry', value: 'number' }, { header: 'Status', value: 'status' }, { header: 'Machine', value: 'machineName' }, { header: 'Reason', value: 'reason' },
  { header: 'From', value: 'from' }, { header: 'To', value: 'to' }, { header: 'Minutes', value: 'minutes' }, { header: 'Operator', value: 'operatorName' }, { header: 'Operation Card', value: 'opcNumber' },
];
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';

const READ = 'jobcardgenerate_read';
const ENTER = 'jobcardgenerate_update';
const NOT_FOUND = 'Downtime Entry not found';
type Body = Record<string, unknown> | undefined;
type Tx = Parameters<typeof platformId>[0];

/**
 * Downtime Entries (backend/docs/manufacturing-erp-flow.md F9; ERPNext: Downtime Entry and Downtime Analysis): a
 * machine stopped from–to and why. Read with jobcardgenerate_read, entered, ended and cancelled with
 * jobcardgenerate_update, at the machine's plant
 */
@CompatController('downtime-entries')
export class CompatDowntimeController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly downtime: DowntimeService) {}

  private async plantIdsOf(ctx: Parameters<Parameters<typeof readAs>[2]>[0], who: Principal, query: Record<string, unknown>) {
    return query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
  }

  /** The body's fields, the old ids made the platform's (a field left out stays as it is) */
  private async input(tx: Tx, body: Body): Promise<DowntimeInput> {
    const id = async (v: unknown, table: Parameters<typeof platformId>[1], what: string) => (v === undefined ? undefined : textOf(v) ? platformId(tx, table, v, `${what} not found`) : null);
    return {
      machineId: (await id(body?.machineId, machines, 'Machine')) ?? undefined, reasonId: (await id(body?.reasonId, reasons, 'Reason')) ?? undefined,
      operatorId: await id(body?.operatorId, floorPeople, 'Operator'), shiftId: await id(body?.shiftId, shifts, 'Shift'), opcId: await id(body?.opcId, operationCards, 'Operation Card'),
      from: body?.from === undefined ? undefined : textOf(body.from), to: body?.to === undefined ? undefined : textOf(body.to) || null,
      note: body?.note === undefined ? undefined : textOf(body.note) || null,
    };
  }

  /**
   * ?status= running, ended, cancelled (none: every live one), ?machineId=, ?q=, paging; or the Job Sheet style list's
   * words (owner 2026-11-17: its tab's statuses on downtimeStatus, its ?search=)
   */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const { page, limit } = oldPaging(query, 25);
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      return this.downtime.list(ctx, { plantIds: await this.plantIdsOf(ctx, who, query), ...listAsk(query, 'downtimeStatus'), machineId, page, limit, range: dateRangeOf(query) });
    });
    return oldOk('Downtime Entries', mongoIds(out));
  }

  /** The list as an Excel file: the same tab, machine, search, dates and sort, every row */
  @Get('export')
  @RequirePermission(READ)
  async export(@Auth() who: Principal, @Query() query: Record<string, unknown>, @Res() res: Response) {
    const rows = await readAs(this.db, who, async (ctx) => {
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      return (await this.downtime.list(ctx, { plantIds: await this.plantIdsOf(ctx, who, query), ...listAsk(query, 'downtimeStatus'), machineId, range: dateRangeOf(query), all: true })).data;
    });
    await sendXlsx(res, 'DowntimeEntries.xlsx', DOWNTIME_SHEET, rows, { sheetName: 'Downtime' });
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      return (await this.downtime.list(ctx, { plantIds: await this.plantIdsOf(ctx, who, query), machineId, q: textOf(query.q), limit: 1, range: dateRangeOf(query) })).counts;
    });
    return oldOk('Downtime Entry counts', out);
  }

  /** Downtime Analysis: ?from=&to= (local dates; none: the last 7 days), ?machineId=, ?plantId= */
  @Get('analysis')
  @RequirePermission(READ)
  async analysis(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      return this.downtime.analysis(ctx, { plantIds: await this.plantIdsOf(ctx, who, query), from: textOf(query.from), to: textOf(query.to), machineId });
    });
    return oldOk('Downtime Analysis', mongoIds(out));
  }

  /** What a new entry offers: ?plantId= (none: the first plant the user may enter at) */
  @Get('form')
  @RequirePermission(ENTER)
  async form(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantId = query.plantId ? await plantFor(ctx, who, ENTER, query.plantId) : (await plantsFor(ctx, who, ENTER))[0]?.id;
      if (!plantId) return null;
      return { plantId, ...(await this.downtime.form(ctx, plantId)) };
    });
    return oldOk('Downtime form', mongoIds(out));
  }

  /** A new entry: { plantId, machineId, reasonId, from, to?, operatorId?, shiftId?, opcId?, note? } */
  @Post()
  @HttpCode(201)
  @RequirePermission(ENTER)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const plantId = await plantFor(ctx, who, ENTER, body?.plantId);
      return this.downtime.create(ctx, { ...(await this.input(ctx.tx, body)), plantId });
    });
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Get(':id')
  @RequirePermission(READ)
  async entry(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Downtime Entry', mongoIds(await readAs(this.db, who, async (ctx) => this.downtime.get(ctx, await ownedDoc(this.docs, ctx, who, id, DTE, READ, NOT_FOUND)))));
  }

  /** Edited: the fields sent; { reason } for its history */
  @Post(':id')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.downtime.update(ctx, await ownedDoc(this.docs, ctx, who, id, DTE, ENTER, NOT_FOUND), { ...(await this.input(ctx.tx, body)), reason: textOf(body?.reason) || null }));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  /** The machine runs again: { to } (none: now) */
  @Post(':id/end')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async end(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.downtime.end(ctx, await ownedDoc(this.docs, ctx, who, id, DTE, ENTER, NOT_FOUND), { to: textOf(body?.to) || null }));
    return oldOk(`${done.number} ended: ${done.minutes} minutes`, mongoIds(done));
  }

  /** Cancelled: { reason } */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.downtime.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, DTE, ENTER, NOT_FOUND), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
