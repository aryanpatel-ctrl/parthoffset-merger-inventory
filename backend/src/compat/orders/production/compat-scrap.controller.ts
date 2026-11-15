import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DomainError } from '../../../core/domain-error';
import { DbService } from '../../../db/db.service';
import { items } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { ScrapService, SCS } from '../../../modules/manufacturing/scrap.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';

const READ = 'jobcardgenerate_read';
const SELL = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;

/**
 * The scrap yard (scrap as stock; ERPNext: the scrap warehouse): what is in it, the receipts that brought it, its sales;
 * a Scrap Sale made and cancelled. Read with jobcardgenerate_read, sold with jobcardgenerate_update
 */
@CompatController('scrap')
export class CompatScrapController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly scrap: ScrapService) {}

  @Get()
  @RequirePermission(READ)
  async yard(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      return { ...(await this.scrap.yard(ctx, plantIds)), plantId: plantIds[0] ?? null };
    });
    return oldOk('Scrap yard', mongoIds(out));
  }

  /** A Scrap Sale: { plantId?, buyer, saleDate?, vehicleNo?, note?, lines: [{ itemId, quantity, rate }] } */
  @Post('sales')
  @HttpCode(201)
  @RequirePermission(SELL)
  async sell(@Auth() who: Principal, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const plantId = body?.plantId ? await plantFor(ctx, who, SELL, body.plantId) : (await plantsFor(ctx, who, SELL))[0]?.id;
      if (!plantId) throw new DomainError('You may sell scrap at no plant', 403);
      const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : [];
      return this.scrap.sell(ctx, {
        plantId, buyer: textOf(body?.buyer), saleDate: textOf(body?.saleDate) || null, vehicleNo: textOf(body?.vehicleNo) || null, note: textOf(body?.note) || null,
        lines: await Promise.all(lines.map(async (l) => ({ itemId: await platformId(ctx.tx, items, l.itemId, 'Item not found'), quantity: Number(l.quantity), rate: Number(l.rate) }))),
      });
    });
    return oldOk(`${done.number}: sold to ${done.buyer}`, mongoIds(done));
  }

  @Get('sales/:id')
  @RequirePermission(READ)
  async sale(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Scrap Sale', mongoIds(await readAs(this.db, who, async (ctx) => this.scrap.get(ctx, await ownedDoc(this.docs, ctx, who, id, SCS, READ, 'Scrap Sale not found')))));
  }

  @Post('sales/:id/cancel')
  @HttpCode(200)
  @RequirePermission(SELL)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.scrap.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, SCS, SELL, 'Scrap Sale not found'), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
