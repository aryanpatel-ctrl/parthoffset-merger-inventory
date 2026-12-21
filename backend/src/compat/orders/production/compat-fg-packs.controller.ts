import { Body, Get, HttpCode, Param, Post } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { fgPacks } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { FgPackService } from '../../../modules/manufacturing/fg-pack.service';
import { PRD } from '../../../modules/manufacturing/production-receipt.service';
import { platformId } from '../../compat-ids';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { ownedDoc, plantsFor, readAs, runAs, textOf } from '../orders-shared';

const READ = 'jobcardgenerate_read';
const WRITE = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;

/**
 * Pack IDs and pack holds (owner 2026-12-13): read with jobcardgenerate_read, recorded, held and released with
 * jobcardgenerate_update at the receipt's plant
 *   GET  /fg-packs/held                          the held packs of the plants
 *   GET  /fg-packs/of-receipt/:receiptId         a Production Receipt's packs
 *   POST /fg-packs/of-receipt/:receiptId         Record packs { perPack }
 *   POST /fg-packs/:id/hold { reason } · /:id/release { note }
 */
@CompatController('fg-packs')
export class CompatFgPacksController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly packs: FgPackService) {}

  private async packOf(ctx: Ctx, who: Principal, id: string) {
    const packId = await platformId(ctx.tx, fgPacks, id, 'Pack not found');
    const [p] = await ctx.tx.select({ companyId: fgPacks.companyId, plantId: fgPacks.plantId, code: fgPacks.code }).from(fgPacks).where(eq(fgPacks.id, packId)).limit(1);
    if (!p) throw new CompatError(404, 'Pack not found');
    assertCan(who, WRITE, { companyId: p.companyId, plantId: p.plantId }, `change ${p.code}`);
    return packId;
  }

  @Get('held')
  @RequirePermission(READ)
  async held(@Auth() who: Principal) {
    return oldOk('Held packs', mongoIds(await readAs(this.db, who, async (ctx) => this.packs.held(ctx, (await plantsFor(ctx, who, READ)).map((p) => p.id)))));
  }

  @Get('of-receipt/:receiptId')
  @RequirePermission(READ)
  async ofReceipt(@Auth() who: Principal, @Param('receiptId') receiptId: string) {
    return oldOk('Packs', mongoIds(await readAs(this.db, who, async (ctx) => this.packs.ofReceipt(ctx, await ownedDoc(this.docs, ctx, who, receiptId, PRD, READ, 'Production Receipt not found')))));
  }

  @Post('of-receipt/:receiptId')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async record(@Auth() who: Principal, @Param('receiptId') receiptId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.packs.record(ctx, await ownedDoc(this.docs, ctx, who, receiptId, PRD, WRITE, 'Production Receipt not found'), { perPack: Number(body?.perPack) }));
    return oldOk(`${done.count} packs recorded`, mongoIds(done));
  }

  @Post(':id/hold')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async hold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.packs.hold(ctx, await this.packOf(ctx, who, id), textOf(body?.reason)));
    return oldOk(`${done.code} held: dispatch can't take it`, mongoIds(done));
  }

  @Post(':id/release')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async release(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.packs.release(ctx, await this.packOf(ctx, who, id), body?.note === undefined ? null : String(body.note)));
    return oldOk(`${done.code} released: usable again`, mongoIds(done));
  }
}
