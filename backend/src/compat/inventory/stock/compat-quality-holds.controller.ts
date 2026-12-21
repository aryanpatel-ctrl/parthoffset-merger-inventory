import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { items } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { BatchTraceService } from '../../../modules/reports/batch-trace.service';
import { HOLD_DECIDE, HOLD_PLACE, LotHoldInput, LotHoldService, QH } from '../../../modules/stock/lot-hold.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../../orders/orders-shared';
import { listAsk } from '../../orders/production/list-ask';

const READ = 'stock_read';
type Body = Record<string, unknown> | undefined;
const given = (b: Body, k: string) => (b && k in b ? (b[k] === null ? null : textOf(b[k])) : undefined);

/**
 * Quality Holds of a material lot (owner 2026-12-21, plan.txt step 25), read with stock_read, made and placed by QC
 * (grn_qc), released or rejected with qualityHold_decide:
 *   GET  /quality-hold                    the list (qhStatus tabs)
 *   POST /quality-hold { item, batch, plantId?, reason, foundAt }   Create Quality Hold: a draft
 *   GET  /quality-hold/:id                with where the lot is, the jobs it went to and what they made and dispatched
 *   PUT  /quality-hold/:id { reason, foundAt, investigation, supplierComplaint }
 *   POST /quality-hold/:id/place · /release { note } · /reject { disposition, note } · /cancel { reason }
 */
@CompatController('quality-hold')
export class CompatQualityHoldsController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly holds: LotHoldService, private readonly trace: BatchTraceService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const ask = listAsk(query, 'qhStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.holds.list(ctx, { plantIds, statuses: ask.statuses.length ? ask.statuses : ask.status ? [ask.status] : undefined, q: ask.q, page, limit });
    });
    return oldOk('Quality Holds', mongoIds(out));
  }

  @Post()
  @RequirePermission(HOLD_PLACE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.holds.create(ctx, who, {
      plantId: await plantFor(ctx, who, HOLD_PLACE, body?.plantId), itemId: await platformId(ctx.tx, items, body?.item ?? body?.itemId, 'Item not found'),
      batch: textOf(body?.batch), reason: textOf(body?.reason), foundAt: textOf(body?.foundAt) || null,
    }));
    return oldOk(`${done.number}: a draft Quality Hold`, mongoIds(done));
  }

  /** One hold, with what the lot's jobs made and where it went (the Batch Trace's) */
  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const h = await this.holds.get(ctx, await ownedDoc(this.docs, ctx, who, id, QH, READ, 'Quality Hold not found'));
      const traced = await this.trace.trace(ctx, scopeOfAny(who, [READ]), h.itemId, h.batch).catch(() => null);
      const made = (traced?.jobs ?? []).map((j) => ({
        job: j.job,
        made: j.made.map((m) => ({ itemName: m.itemName, batch: m.batch, quantity: m.quantity, order: m.order })),
        dispatched: j.dispatched.map((d) => ({ itemName: d.itemName, batch: d.batch, quantity: d.quantity, dispatch: d.dispatch, challanNo: d.challanNo, challanDate: d.challanDate, client: d.client?.name ?? null })),
      }));
      return { ...h, made };
    });
    return oldOk('Quality Hold', mongoIds(out));
  }

  private owned(ctx: Ctx, who: Principal, id: string, permission: string) { return ownedDoc(this.docs, ctx, who, id, QH, permission, 'Quality Hold not found'); }

  @Put(':id')
  @RequirePermission(HOLD_PLACE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const input: LotHoldInput = { reason: given(body, 'reason'), foundAt: given(body, 'foundAt'), investigation: given(body, 'investigation'), supplierComplaint: given(body, 'supplierComplaint') };
    const done = await runAs(this.db, who, async (ctx) => this.holds.update(ctx, who, await this.owned(ctx, who, id, HOLD_PLACE), input));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/place')
  @HttpCode(200)
  @RequirePermission(HOLD_PLACE)
  async place(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.holds.place(ctx, who, await this.owned(ctx, who, id, HOLD_PLACE)));
    return oldOk(`${done.number}: batch ${done.batch} is on hold`, mongoIds(done));
  }

  @Post(':id/release')
  @HttpCode(200)
  @RequirePermission(HOLD_DECIDE)
  async release(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.holds.release(ctx, who, await this.owned(ctx, who, id, HOLD_DECIDE), body?.note));
    return oldOk(`${done.number}: batch ${done.batch} is released`, mongoIds(done));
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission(HOLD_DECIDE)
  async reject(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.holds.reject(ctx, who, await this.owned(ctx, who, id, HOLD_DECIDE), { disposition: textOf(body?.disposition), note: body?.note }));
    return oldOk(`${done.number}: batch ${done.batch} is rejected`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(HOLD_PLACE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.holds.cancel(ctx, who, await this.owned(ctx, who, id, HOLD_PLACE), body?.reason));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
