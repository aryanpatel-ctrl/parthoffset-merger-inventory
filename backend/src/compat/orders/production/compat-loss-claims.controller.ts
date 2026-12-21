import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { jobWorkChallans } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { LCL, LossClaimService } from '../../../modules/manufacturing/loss-claim.service';
import { SCR } from '../../../modules/manufacturing/subcontracting.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';

const READ = 'jobcardgenerate_read';
const WRITE = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;

/**
 * Job worker Loss Claims (owner 2026-12-13): read with jobcardgenerate_read, made and decided with jobcardgenerate_update
 *   GET  /loss-claim                                   the list (lclStatus tabs)
 *   GET  /loss-claim/of-receipt/:receiptId             a receipt's rows lost and their claims
 *   POST /loss-claim/from-receipt/:receiptId/:challanId Create Loss Claim: a draft of that row's Short
 *   GET  /loss-claim/:id · PUT /:id { quantity, note } (a draft)
 *   POST /loss-claim/:id/submit · /:id/settle { outcome, note } · /:id/cancel { reason }
 */
@CompatController('loss-claim')
export class CompatLossClaimsController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly claims: LossClaimService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const ask = listAsk(query, 'lclStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.claims.list(ctx, { plantIds, statuses: ask.statuses.length ? ask.statuses : ask.status ? [ask.status] : undefined, q: ask.q, page, limit });
    });
    return oldOk('Loss Claims', mongoIds(out));
  }

  @Get('of-receipt/:receiptId')
  @RequirePermission(READ)
  async ofReceipt(@Auth() who: Principal, @Param('receiptId') receiptId: string) {
    return oldOk('Lost on the receipt', mongoIds(await readAs(this.db, who, async (ctx) => this.claims.ofReceipt(ctx, await ownedDoc(this.docs, ctx, who, receiptId, SCR, READ, 'Subcontracting Receipt not found')))));
  }

  @Post('from-receipt/:receiptId/:challanId')
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Param('receiptId') receiptId: string, @Param('challanId') challanId: string) {
    const done = await runAs(this.db, who, async (ctx) => this.claims.create(ctx, await ownedDoc(this.docs, ctx, who, receiptId, SCR, WRITE, 'Subcontracting Receipt not found'),
      await platformId(ctx.tx, jobWorkChallans, challanId, 'Send to Subcontractor not found')));
    return oldOk(`${done.number}: a draft Loss Claim`, mongoIds(done));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Loss Claim', mongoIds(await readAs(this.db, who, async (ctx) => this.claims.get(ctx, await ownedDoc(this.docs, ctx, who, id, LCL, READ, 'Loss Claim not found')))));
  }

  private owned(ctx: Ctx, who: Principal, id: string) { return ownedDoc(this.docs, ctx, who, id, LCL, WRITE, 'Loss Claim not found'); }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.claims.update(ctx, await this.owned(ctx, who, id), {
      quantity: body?.quantity === undefined || body?.quantity === '' ? undefined : body?.quantity, note: body?.note === undefined ? undefined : textOf(body?.note),
    }));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.claims.submit(ctx, await this.owned(ctx, who, id)));
    return oldOk(`${done.number} submitted: sent to ${done.supplierName}`, mongoIds(done));
  }

  @Post(':id/settle')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async settle(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.claims.settle(ctx, await this.owned(ctx, who, id), { outcome: textOf(body?.outcome), note: textOf(body?.note) }));
    return oldOk(`${done.number} settled: ${done.outcomeLabel}`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.claims.cancel(ctx, await this.owned(ctx, who, id), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
