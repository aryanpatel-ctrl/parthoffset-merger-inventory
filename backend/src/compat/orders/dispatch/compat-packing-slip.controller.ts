import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal, scopesFor } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { dispatchLines } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DSP } from '../../../modules/dispatch/dispatch.service';
import { PAC, PackingSlipInput, PackingSlipService } from '../../../modules/dispatch/packing-slip.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'dispatch_read';
const WRITE = 'dispatch_create';
const NOT_FOUND = 'Packing Slip not found';
type Body = Record<string, unknown> | undefined;

const numberOrNull = (v: unknown) => (v === undefined ? undefined : v === null || v === '' ? null : Number(v));

/**
 * Packing Slips (ERPNext: Packing Slip, owner 2026-12-02), read with dispatch_read, made, changed, submitted and
 * cancelled with dispatch_create, at the dispatch's plant:
 *   GET  /packing-slip                      the list (the Job Sheet style list's ?search=, its tab's statuses, paging; ?dispatchId=)
 *   GET  /packing-slip/:id                  one slip
 *   POST /packing-slip/from-dispatch/:id    a draft from a dispatch: every line not packed yet (or the items given)
 *   PUT  /packing-slip/:id                  a draft changed: { fromCaseNo, toCaseNo, grossWeightPkg, items: [{ lineId, qty, netWeight, description }] }
 *   POST /packing-slip/:id/submit           submitted
 *   POST /packing-slip/:id/cancel           cancelled: { reason }
 */
@CompatController('packing-slip')
export class CompatPackingSlipController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly slips: PackingSlipService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const ask = listAsk(query, 'slipStatus');
      const { page, limit } = oldPaging(query, 25);
      const dispatchId = textOf(query.dispatchId) ? await ownedDoc(this.docs, ctx, who, query.dispatchId, DSP, READ, 'Dispatch not found') : undefined;
      return this.slips.list(ctx, { q: ask.q ?? undefined, status: ask.statuses.length ? ask.statuses.join(',') : ask.status || undefined, dispatchId, page: String(page), limit: String(limit) }, scopesFor(who, READ));
    });
    return oldOk('Packing Slips', mongoIds(out));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Packing Slip', mongoIds(await readAs(this.db, who, async (ctx) => this.slips.get(ctx, await ownedDoc(this.docs, ctx, who, id, PAC, READ, NOT_FOUND)))));
  }

  /** The body's slip, its lines in the platform's ids */
  private async input(ctx: Ctx, body: Body): Promise<PackingSlipInput> {
    const items = Array.isArray(body?.items)
      ? await Promise.all((body.items as Record<string, unknown>[]).map(async (x) => ({
        lineId: await platformId(ctx.tx, dispatchLines, x.lineId, 'Dispatch line not found'), qty: Number(x.qty), netWeight: numberOrNull(x.netWeight) ?? null, description: textOf(x.description) || null,
      })))
      : undefined;
    return { fromCaseNo: numberOrNull(body?.fromCaseNo), toCaseNo: numberOrNull(body?.toCaseNo), grossWeightPkg: numberOrNull(body?.grossWeightPkg), items };
  }

  @Post('from-dispatch/:dispatchId')
  @HttpCode(201)
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Param('dispatchId') dispatchId: string, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.slips.create(ctx, await ownedDoc(this.docs, ctx, who, dispatchId, DSP, WRITE, 'Dispatch not found'), await this.input(ctx, body)));
    return oldOk(`${made.number}: packages ${made.fromCaseNo} to ${made.toCaseNo} of ${made.dispatch.number}`, mongoIds(made));
  }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.slips.update(ctx, await ownedDoc(this.docs, ctx, who, id, PAC, WRITE, NOT_FOUND), await this.input(ctx, body)));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.slips.submit(ctx, await ownedDoc(this.docs, ctx, who, id, PAC, WRITE, NOT_FOUND)));
    return oldOk(`${done.number} submitted`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.slips.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, PAC, WRITE, NOT_FOUND), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
