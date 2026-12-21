import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { jobWorkChallans, reasons } from '../../../db/schema';
import { PQC } from '../../../modules/manufacturing/process-quality.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { RJN, RejectionNoteService } from '../../../modules/manufacturing/rejection-note.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';

const READ = 'jobcardgenerate_read';
const WRITE = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;
const numberOrNull = (v: unknown) => (v === undefined ? undefined : v === null || v === '' ? null : Number(v));

/**
 * Rejection Notes (owner 2026-12-04: QC judges, a note decides rework / scrap / waste), read with jobcardgenerate_read,
 * made and decided with jobcardgenerate_update:
 *   GET  /rejection-note                        the list (rjnStatus tabs)
 *   GET  /rejection-note/waiting                rejected pieces waiting for a decision (no note, or a draft one)
 *   POST /rejection-note/from-inward/:challanId/:inwardNo   Create Rejection Note: a draft
 *   POST /rejection-note/from-check/:checkId    Create Rejection Note of an in-process check's rejected (owner 2026-12-13)
 *   POST /rejection-note/from-check/:checkId/rework   Start rework: its rework bucket straight to a rework card (owner 2026-12-15)
 *   GET  /rejection-note/:id · PUT /:id { rework, scrap, waste, reasonId, note } (a draft)
 *   POST /rejection-note/:id/submit · POST /:id/cancel { reason }
 */
@CompatController('rejection-note')
export class CompatRejectionNotesController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly notes: RejectionNoteService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const ask = listAsk(query, 'rjnStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.notes.list(ctx, { plantIds, statuses: ask.statuses.length ? ask.statuses : ask.status ? [ask.status] : undefined, q: ask.q, page, limit });
    });
    return oldOk('Rejection Notes', mongoIds(out));
  }

  @Get('waiting')
  @RequirePermission(READ)
  async waiting(@Auth() who: Principal) {
    return oldOk('Rejected pieces waiting for a decision', mongoIds(await readAs(this.db, who, async (ctx) => this.notes.waiting(ctx, (await plantsFor(ctx, who, READ)).map((p) => p.id)))));
  }

  @Post('from-inward/:challanId/:inwardNo')
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Param('challanId') challanId: string, @Param('inwardNo') inwardNo: string) {
    const done = await runAs(this.db, who, async (ctx) => this.notes.create(ctx, await platformId(ctx.tx, jobWorkChallans, challanId, 'Send to Subcontractor not found'), Number(inwardNo)));
    return oldOk(`${done.number}: a draft Rejection Note`, mongoIds(done));
  }

  @Post('from-check/:checkId')
  @RequirePermission(WRITE)
  async createForCheck(@Auth() who: Principal, @Param('checkId') checkId: string) {
    const done = await runAs(this.db, who, async (ctx) => this.notes.createForCheck(ctx, await ownedDoc(this.docs, ctx, who, checkId, PQC, WRITE, 'In-process check not found')));
    return oldOk(`${done.number}: a draft Rejection Note`, mongoIds(done));
  }

  /** Start rework (owner 2026-12-15): an in-process check's rework bucket straight to a rework card at its step */
  @Post('from-check/:checkId/rework')
  @RequirePermission(WRITE)
  async startRework(@Auth() who: Principal, @Param('checkId') checkId: string) {
    const done = await runAs(this.db, who, async (ctx) => this.notes.startRework(ctx, await ownedDoc(this.docs, ctx, who, checkId, PQC, WRITE, 'In-process check not found')));
    return oldOk(`${done.correctiveNumber}: rework of ${done.rework} ${done.unit} at ${done.opcNumber}`, mongoIds({ ...done, _id: done.correctiveId }));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Rejection Note', mongoIds(await readAs(this.db, who, async (ctx) => this.notes.get(ctx, await ownedDoc(this.docs, ctx, who, id, RJN, READ, 'Rejection Note not found')))));
  }

  private owned(ctx: Ctx, who: Principal, id: string) { return ownedDoc(this.docs, ctx, who, id, RJN, WRITE, 'Rejection Note not found'); }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.notes.update(ctx, await this.owned(ctx, who, id), {
      rework: numberOrNull(body?.rework), scrap: numberOrNull(body?.scrap), waste: numberOrNull(body?.waste),
      reasonId: body?.reasonId === undefined ? undefined : textOf(body?.reasonId) ? await platformId(ctx.tx, reasons, body?.reasonId, 'Waste reason not found') : null,
      reasonCode: textOf(body?.reasonCode) || null,
      note: body?.note === undefined ? undefined : textOf(body?.note),
    }));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.notes.submit(ctx, await this.owned(ctx, who, id)));
    return oldOk(done.reworkChallanNumber ? `${done.number} submitted: rework on draft ${done.reworkChallanNumber}` : `${done.number} submitted`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.notes.cancel(ctx, await this.owned(ctx, who, id), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
