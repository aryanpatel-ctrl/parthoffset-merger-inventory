import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { operationCards } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { OPC } from '../../../modules/manufacturing/production-job.service';
import { WipTransferService, WTR } from '../../../modules/manufacturing/wip-transfer.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';

const READ = 'jobcardgenerate_read';
const MOVE = 'jobcardgenerate_update';
const NOT_FOUND = 'WIP Transfer not found';
type Body = Record<string, unknown> | undefined;

/**
 * WIP Transfers (owner 2026-12-14, the final flow): a step's accepted output sent to the next step (Transfer: In
 * Transit) and taken in there (Receive). Read with jobcardgenerate_read; sent, received and cancelled with
 * jobcardgenerate_update, at the job's plant
 */
@CompatController('wip-transfers')
export class CompatWipTransfersController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly transfers: WipTransferService) {}

  /** ?status= in_transit, received, cancelled (or the list layout's tab on wtrStatus), ?q=, paging */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const { page, limit } = oldPaging(query, 25);
      const ask = listAsk(query, 'wtrStatus');
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      return this.transfers.list(ctx, { plantIds, statuses: ask.statuses.length ? ask.statuses : ask.status ? [ask.status] : null, q: ask.q, page, limit });
    });
    return oldOk('WIP Transfers', mongoIds(out));
  }

  /** What a step may send on now: its next steps, how much, and why nothing when nothing */
  @Get('opc/:opcId/form')
  @RequirePermission(READ)
  async form(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('WIP Transfer form', mongoIds(await readAs(this.db, who, async (ctx) => this.transfers.form(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, READ, 'Operation Card not found')))));
  }

  /** A step's transfers, in and out */
  @Get('opc/:opcId')
  @RequirePermission(READ)
  async ofStep(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('WIP Transfers', mongoIds(await readAs(this.db, who, async (ctx) => this.transfers.ofStep(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, READ, 'Operation Card not found')))));
  }

  /** Transfer: { toOpcId (one next step only: that one), quantity (none: all it may send), note } */
  @Post('opc/:opcId')
  @HttpCode(201)
  @RequirePermission(MOVE)
  async transfer(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.transfers.transfer(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, MOVE, 'Operation Card not found'), {
      toOpcId: body?.toOpcId ? await platformId(ctx.tx, operationCards, body.toOpcId, 'Operation Card not found') : null,
      quantity: body?.quantity, note: textOf(body?.note) || null,
    }));
    return oldOk(`${done.number}: ${done.quantity} ${done.unit} in transit to ${done.to?.label ?? 'the next step'}`, mongoIds(done));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('WIP Transfer', mongoIds(await readAs(this.db, who, async (ctx) => this.transfers.get(ctx, await ownedDoc(this.docs, ctx, who, id, WTR, READ, NOT_FOUND)))));
  }

  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission(MOVE)
  async receive(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.transfers.receive(ctx, await ownedDoc(this.docs, ctx, who, id, WTR, MOVE, NOT_FOUND)));
    return oldOk(`${done.number}: ${done.quantity} ${done.unit} received at ${done.to?.label ?? 'the next step'}`, mongoIds(done));
  }

  /** { reason } */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(MOVE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.transfers.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, WTR, MOVE, NOT_FOUND), textOf(body?.reason) ?? ''));
    return oldOk(`${done.number} cancelled: the pieces stay at ${done.from?.label ?? 'the step that sent them'}`, mongoIds(done));
  }
}
