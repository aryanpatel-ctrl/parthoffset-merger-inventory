import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { companyToday } from '../../../common/company-today';
import { Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { companies, qcInstruments } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { QcInstrumentsService } from '../../../modules/masters/qc-instruments.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { pageOfRows } from '../../inventory/stock/master-list-ask';
import { listAsk } from '../production/list-ask';
import { readAs, runAs } from '../orders-shared';

type Body = Record<string, unknown>;
const NOT_FOUND = 'Instrument not found';

/**
 * Master › QC Instruments (owner 2027-01-01): what QC reads with, each with its calibration dates. The Job Sheet style
 * list (?filter= on instrumentStatus), add, change, make inactive / active. Rights: as the QC templates
 * (jobcardgenerate_read; changed with jobcardgenerate_update)
 */
@CompatController('qc-instruments')
export class CompatQcInstrumentsController {
  constructor(private readonly db: DbService, private readonly instruments: QcInstrumentsService) {}

  private async today(ctx: Ctx) {
    const [c] = await ctx.tx.select({ id: companies.id }).from(companies).limit(1);
    return companyToday(ctx, c?.id ?? ctx.tenantId);
  }

  @Get()
  @RequirePermission('jobcardgenerate_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = listAsk(query, 'instrumentStatus');
    return oldOk('QC instruments', await readAs(this.db, who, async (ctx) => {
      const q = ask.q?.toLowerCase();
      const rows = (await this.instruments.list(ctx, await this.today(ctx))).filter((r) => (!ask.statuses.length || ask.statuses.includes(r.state)) && (!q || [r.code, r.name, r.certificateNo].some((x) => String(x ?? '').toLowerCase().includes(q))));
      return query.page !== undefined ? pageOfRows(mongoIds(rows), query) : mongoIds(rows);
    }));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('jobcardgenerate_update')
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await runAs(this.db, who, (ctx) => this.instruments.create(ctx, body ?? {}));
    return oldOk(`${made.name} added`, mongoIds(made));
  }

  @Put(':id')
  @RequirePermission('jobcardgenerate_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const saved = await runAs(this.db, who, async (ctx) => this.instruments.update(ctx, await platformId(ctx.tx, qcInstruments, id, NOT_FOUND), body ?? {}));
    return oldOk(`${saved.name} saved`, mongoIds(saved));
  }

  /** { status: 1 / 0, reason? } */
  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('jobcardgenerate_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const active = body?.status === 1 || body?.status === '1';
    const done = await runAs(this.db, who, async (ctx) => this.instruments.setStatus(ctx, await platformId(ctx.tx, qcInstruments, id, NOT_FOUND), active, typeof body?.reason === 'string' ? body.reason : undefined));
    return oldOk(`${done.name} is ${active ? 'active' : 'inactive'}`, mongoIds(done));
  }
}
