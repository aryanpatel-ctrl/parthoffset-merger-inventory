import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { items, jobWorkChallans, reasons, suppliers, tools } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { OPC } from '../../../modules/manufacturing/production-job.service';
import { ReceiptInput, SCO, SCR, SubcontractingService } from '../../../modules/manufacturing/subcontracting.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';

const READ = 'jobcardgenerate_read';
const WRITE = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;
const numberOrNull = (v: unknown) => (v === undefined ? undefined : v === null || v === '' ? null : Number(v));
const text = (v: unknown) => (v === undefined ? undefined : v === null ? null : String(v));

/** A receipt's body in the platform's ids */
const receiptInput = async (ctx: Ctx, b: Body): Promise<ReceiptInput> => ({
  postingDate: text(b?.postingDate), supplierDocNo: text(b?.supplierDocNo), vehicleNo: text(b?.vehicleNo), remarks: text(b?.remarks),
  isFinal: b?.isFinal === undefined ? undefined : !!b.isFinal,
  items: Array.isArray(b?.items) ? await Promise.all((b.items as Record<string, unknown>[]).map(async (x) => ({
    challanId: await platformId(ctx.tx, jobWorkChallans, x.challanId, 'Send to Subcontractor not found'),
    receivedQty: numberOrNull(x.receivedQty), acceptedQty: numberOrNull(x.acceptedQty), rejectedQty: numberOrNull(x.rejectedQty), shortQty: numberOrNull(x.shortQty),
    rejectedAs: (textOf(x.rejectedAs) || null) as 'rework' | 'waste' | null, rejectionReason: text(x.rejectionReason),
    wasteReasonId: textOf(x.wasteReasonId) ? await platformId(ctx.tx, reasons, x.wasteReasonId, 'Waste reason not found') : null,
    lines: Array.isArray(x.lines) ? (x.lines as Record<string, unknown>[]).map((l) => ({ lineNo: Number(l.lineNo), back: Number(l.back ?? 0), used: Number(l.used ?? 0) })) : null,
  }))) : undefined,
});

/**
 * Subcontracting as ERPNext, without a BOM (owner 2026-12-02): read with jobcardgenerate_read, made and moved on with
 * jobcardgenerate_update, at the plant (as job work):
 *   GET  /subcontracting-order                     the list (the Job Sheet style list's words, its tab's statuses on scoStatus)
 *   GET  /subcontracting-order/of-step/:opcId      a step's orders
 *   POST /subcontracting-order/from-step/:opcId    a draft for an outside step: { qty?, rate?, transactionDate?, scheduleDate?, note? }
 *   GET  /subcontracting-order/outward-form/:opcId what the Outward popup shows (owner 2026-12-03)
 *   POST /subcontracting-order/outward/:opcId      Outward to a job worker, its draft order made: { supplierId, qty?, rate?, scheduleDate?, note? }
 *   GET  /subcontracting-order/:id · PUT /subcontracting-order/:id (a draft)
 *   POST /subcontracting-order/:id/submit · /close { reason } · /reopen · /cancel { reason }
 *   POST /subcontracting-order/:id/transfer         Transfer Material: a draft Send to Subcontractor { pieces?, challanDate?, dueBack?, vehicleNo?, note? }
 *   POST /subcontracting-order/:id/receipt          a draft Subcontracting Receipt (every challan still out)
 *   GET  /subcontracting-receipt · GET /:id · PUT /:id (a draft) · POST /:id/submit · POST /:id/cancel { reason }
 */
@CompatController('subcontracting-order')
export class CompatSubcontractingOrderController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly sc: SubcontractingService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const ask = listAsk(query, 'scoStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.sc.list(ctx, { plantIds, statuses: ask.statuses.length ? ask.statuses : ask.status ? [ask.status] : undefined, q: ask.q, page, limit });
    });
    return oldOk('Subcontracting Orders', mongoIds(out));
  }

  @Get('of-step/:opcId')
  @RequirePermission(READ)
  async ofStep(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('The step\'s Subcontracting Orders', mongoIds(await readAs(this.db, who, async (ctx) => this.sc.ofStep(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, READ, 'Operation Card not found')))));
  }

  @Post('from-step/:opcId')
  @HttpCode(201)
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.sc.create(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, WRITE, 'Operation Card not found'), {
      qty: numberOrNull(body?.qty), rate: numberOrNull(body?.rate), transactionDate: text(body?.transactionDate), scheduleDate: text(body?.scheduleDate), note: text(body?.note),
    }));
    return oldOk(`${made.number} saved`, mongoIds(made));
  }

  /** Owner 2026-12-03: the Outward popup's figures (its job workers, the pieces, what goes with them) */
  @Get('outward-form/:opcId')
  @RequirePermission(WRITE)
  async outwardForm(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('Outward', mongoIds(await readAs(this.db, who, async (ctx) => this.sc.outwardForm(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, WRITE, 'Operation Card not found')))));
  }

  /** Owner 2026-12-03: Outward to a job worker of the list, its draft order made: { supplierId, qty?, rate?, scheduleDate?, note? } */
  @Post('outward/:opcId')
  @HttpCode(201)
  @RequirePermission(WRITE)
  async outward(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.sc.outward(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, WRITE, 'Operation Card not found'), {
      supplierId: textOf(body?.supplierId) ? await platformId(ctx.tx, suppliers, body?.supplierId, 'Job worker not found') : null,
      qty: numberOrNull(body?.qty), rate: numberOrNull(body?.rate), transactionDate: text(body?.transactionDate), scheduleDate: text(body?.scheduleDate), note: text(body?.note),
    }));
    return oldOk(`${made.number} saved`, mongoIds(made));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Subcontracting Order', mongoIds(await readAs(this.db, who, async (ctx) => this.sc.get(ctx, await ownedDoc(this.docs, ctx, who, id, SCO, READ, 'Subcontracting Order not found')))));
  }

  private owned(ctx: Ctx, who: Principal, id: string) { return ownedDoc(this.docs, ctx, who, id, SCO, WRITE, 'Subcontracting Order not found'); }

  /** What goes with the work: { lines: [{ kind: tool | inventory | reference, toolId?, itemId?, name?, quantity?, note? }] } */
  @Put(':id/goes-with')
  @RequirePermission(WRITE)
  async goesWith(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const lines = Array.isArray(body?.lines) ? body.lines as Record<string, unknown>[] : [];
      const own = [];
      for (const l of lines) {
        own.push({
          ...l,
          toolId: l.kind === 'tool' && l.toolId ? await platformId(ctx.tx, tools, l.toolId, 'Tool not found') : null,
          itemId: l.kind === 'inventory' && l.itemId ? await platformId(ctx.tx, items, l.itemId, 'Item not found') : null,
        });
      }
      return this.sc.setGoesWith(ctx, await this.owned(ctx, who, id), own);
    });
    return oldOk(`${done.number}: what goes with it is saved`, mongoIds(done));
  }

  /** Tools back from the job worker: { toolIds } */
  @Post(':id/tools-returned')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async toolsReturned(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const ids = [];
      for (const t of (Array.isArray(body?.toolIds) ? body.toolIds : []) as unknown[]) ids.push(await platformId(ctx.tx, tools, t, 'Tool not found'));
      return this.sc.toolsReturned(ctx, await this.owned(ctx, who, id), ids);
    });
    return oldOk(`${done.number}: tools marked returned`, mongoIds(done));
  }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.update(ctx, await this.owned(ctx, who, id), {
      qty: numberOrNull(body?.qty), rate: numberOrNull(body?.rate), transactionDate: text(body?.transactionDate), scheduleDate: text(body?.scheduleDate), note: text(body?.note),
    }));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.submit(ctx, await this.owned(ctx, who, id)));
    return oldOk(`${done.number} is open`, mongoIds(done));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async close(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.close(ctx, await this.owned(ctx, who, id), textOf(body?.reason)));
    return oldOk(`${done.number} is closed`, mongoIds(done));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async reopen(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.reopen(ctx, await this.owned(ctx, who, id)));
    return oldOk(`${done.number} is re-opened`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.cancel(ctx, await this.owned(ctx, who, id), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }

  @Post(':id/transfer')
  @HttpCode(201)
  @RequirePermission(WRITE)
  async transfer(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.sc.transfer(ctx, await this.owned(ctx, who, id), {
      pieces: numberOrNull(body?.pieces), challanDate: text(body?.challanDate), dueBack: text(body?.dueBack), vehicleNo: text(body?.vehicleNo), note: text(body?.note),
    }));
    return oldOk(`${made.number}: a draft Send to Subcontractor`, mongoIds(made));
  }

  @Post(':id/receipt')
  @HttpCode(201)
  @RequirePermission(WRITE)
  async receipt(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.sc.newReceipt(ctx, await this.owned(ctx, who, id), await receiptInput(ctx, body)));
    return oldOk(`${made.number}: a draft Subcontracting Receipt`, mongoIds(made));
  }
}

@CompatController('subcontracting-receipt')
export class CompatSubcontractingReceiptController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly sc: SubcontractingService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const ask = listAsk(query, 'scrStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.sc.receipts(ctx, { plantIds, statuses: ask.statuses.length ? ask.statuses : ask.status ? [ask.status] : undefined, q: ask.q, page, limit });
    });
    return oldOk('Subcontracting Receipts', mongoIds(out));
  }

  /** Job work waiting for its Quality check (owner 2026-12-04): the QC person's list */
  @Get('waiting-qc')
  @RequirePermission(READ)
  async waitingQc(@Auth() who: Principal) {
    return oldOk('Job work waiting for QC', mongoIds(await readAs(this.db, who, async (ctx) => this.sc.waitingQc(ctx, (await plantsFor(ctx, who, READ)).map((p) => p.id)))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Subcontracting Receipt', mongoIds(await readAs(this.db, who, async (ctx) => this.sc.receipt(ctx, await ownedDoc(this.docs, ctx, who, id, SCR, READ, 'Subcontracting Receipt not found')))));
  }

  private owned(ctx: Ctx, who: Principal, id: string) { return ownedDoc(this.docs, ctx, who, id, SCR, WRITE, 'Subcontracting Receipt not found'); }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.updateReceipt(ctx, await this.owned(ctx, who, id), await receiptInput(ctx, body)));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.submitReceipt(ctx, await this.owned(ctx, who, id)));
    return oldOk(`${done.number} submitted`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.sc.cancelReceipt(ctx, await this.owned(ctx, who, id), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
