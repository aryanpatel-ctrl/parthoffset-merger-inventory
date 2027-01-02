import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { documents, items, plants, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { FgDecisionService } from '../../../modules/manufacturing/fg-decision.service';
import { FG_DECISION, QC_RIGHT } from '../../../modules/manufacturing/manufacturing-types';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'jobcardgenerate_read';
const NOT_FOUND = 'Decision not found';
type Body = Record<string, unknown> | undefined;

/** Finished goods in quarantine (owner 2026-12-26: a customer's returns, Final QC's rejects): good again, rework or scrap, decided by QC */
@CompatController('fg-quarantine')
export class CompatFgDecisionController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly fg: FgDecisionService) {}

  /** ?tab= decide (the pieces to decide), rework (at rework), done (decided, cancelled); a page of it, each tab's count, the scrap reasons */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    return oldOk('Finished goods in quarantine', mongoIds(await readAs(this.db, who, async (ctx) => {
      const plantIds = (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const { q, statuses } = listAsk(query, 'tab');
      const { page, limit, offset } = oldPaging(query, 25);
      const lots = (await this.fg.lots(ctx, plantIds)).filter((l) => l.left > 0).map((l) => ({ ...l, id: `${l.orderId}-${l.itemId}-${l.batch}` }));
      const made = await this.fg.list(ctx, plantIds);
      const of = { decide: lots, rework: made.filter((d) => d.status === 'rework'), done: made.filter((d) => d.status !== 'rework') };
      const want = (q ?? '').trim().toLowerCase();
      const rows = (of[(statuses[0] || textOf(query.tab) || 'decide') as keyof typeof of] ?? lots as object[])
        .filter((r) => !want || ['number', 'orderNumber', 'productName', 'clientName', 'batch'].some((k) => String((r as Record<string, unknown>)[k] ?? '').toLowerCase().includes(want)));
      return {
        data: rows.slice(offset, offset + limit), pagination: { page, limit, total: rows.length, totalPages: Math.max(1, Math.ceil(rows.length / limit)) },
        counts: { decide: lots.length, rework: of.rework.length, done: of.done.length }, reasons: await this.fg.reasons(ctx), useAsIsOk: await this.fg.customerOkAsked(ctx, plantIds),
      };
    })));
  }

  /** Decided { orderId, itemId, storageLocationId, batch, good?, rework?, scrap?, reason? (scrap), note? } */
  @Post()
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async decide(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const storageLocationId = await platformId(ctx.tx, storageLocations, body?.storageLocationId, 'Location not found');
      const [at] = await ctx.tx.select({ plantId: plants.id, companyId: plants.companyId }).from(storageLocations).innerJoin(plants, eq(plants.id, storageLocations.plantId)).where(eq(storageLocations.id, storageLocationId)).limit(1);
      assertCan(who, QC_RIGHT, at, 'decide on finished goods at this plant');
      return this.fg.decide(ctx, {
        orderId: await platformId(ctx.tx, documents, body?.orderId, 'Order not found'), itemId: await platformId(ctx.tx, items, body?.itemId, 'Item not found'), storageLocationId,
        batch: textOf(body?.batch), good: body?.good, useAsIs: body?.useAsIs, concession: body?.concession, customerBy: body?.customerBy, customerOn: body?.customerOn, rework: body?.rework, scrap: body?.scrap, reason: body?.reason, note: body?.note,
      });
    });
    return oldOk(`${out.number}: decided`, mongoIds(out));
  }

  /** The rework's result { good, scrap, reason? (scrap), note? } */
  @Post(':id/reworked')
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async reworked(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.fg.reworked(ctx, await ownedDoc(this.docs, ctx, who, id, FG_DECISION, QC_RIGHT, NOT_FOUND), { good: body?.good, scrap: body?.scrap, reason: body?.reason, note: body?.note }));
    return oldOk(`${out.number}: rework done`, mongoIds(out));
  }

  /** Cancelled { reason } */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.fg.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, FG_DECISION, QC_RIGHT, NOT_FOUND), body?.reason));
    return oldOk(`${out.number} cancelled`, mongoIds(out));
  }
}
