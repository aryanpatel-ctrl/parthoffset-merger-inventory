import { sql } from 'drizzle-orm';
import { Body, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AuditService } from '../../../core/audit/audit.service';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { jobWorkChallanPdf } from '../../../integration/pdf/manufacturing-pdfs';
import { can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { floorPeople, items, machines, reasons, shifts, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { JobWorkService, JWC } from '../../../modules/manufacturing/job-work.service';
import { OPC } from '../../../modules/manufacturing/production-job.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';
import { fileNameOf, headOf, sendPdf, supplierParty } from './manufacturing-prints';
import { readingsOf } from './compat-fg-quality.controller';

const READ = 'jobcardgenerate_read';
const SEND = 'jobcardgenerate_update';
/** Return QC is QC's work (owner 2026-12-15): who decides in-process QC may do it without entering production */
const QC = 'processQc_decide';
const NOT_FOUND = 'Job Work Challan not found';
type Body = Record<string, unknown> | undefined;

/**
 * Job work (backend/docs/manufacturing-erp-flow.md section 5; GST Rule 55): the challans of the plants, what an outside
 * step may send, a challan made, its page, its inwards and their cancel, its cancel. Read with jobcardgenerate_read,
 * sent and received with jobcardgenerate_update, at the plant
 */
@CompatController('job-work')
export class CompatJobWorkController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly work: JobWorkService, private readonly profiles: CompanyProfileService, private readonly audit: AuditService) {}

  /**
   * ?status= out (at the job worker), sent, partly_received, received, cancelled (none: all), ?q=, ?plantId=, paging; or the
   * Job Sheet style list's words (owner 2026-11-17: its tab's statuses on challanStatus, its ?search=, a column's ?sort=)
   */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const { page, limit } = oldPaging(query, 25);
      return this.work.list(ctx, { plantIds, ...listAsk(query, 'challanStatus'), page, limit });
    });
    return oldOk('Job Work Challans', mongoIds(out));
  }

  /** What the outside step may send: its job's lots in its work in process, its job worker, the dates */
  @Get('form/:opcId')
  @RequirePermission(SEND)
  async form(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('Job work form', mongoIds(await readAs(this.db, who, async (ctx) => this.work.form(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, SEND, 'Operation Card not found')))));
  }

  /** A challan's lines in the platform's ids */
  private async linesIn(ctx: Parameters<Parameters<typeof runAs>[2]>[0], raw: unknown) {
    if (!Array.isArray(raw)) return undefined;
    return Promise.all((raw as Record<string, unknown>[]).map(async (l) => ({
      itemId: await platformId(ctx.tx, items, l.itemId, 'Item not found'), batch: textOf(l.batch), quantity: Number(l.quantity), description: textOf(l.description) || null,
      source: textOf(l.source) === 'store' ? 'store' as const : 'wip' as const,
      storageLocationId: textOf(l.storageLocationId) ? await platformId(ctx.tx, storageLocations, l.storageLocationId, 'Store location not found') : null,
    })));
  }

  private headIn(body: Body) {
    return {
      challanDate: textOf(body?.challanDate) || null, dueBack: textOf(body?.dueBack) || null, vehicleNo: textOf(body?.vehicleNo) || null, note: textOf(body?.note) || null,
      rate: body?.rate === undefined || body?.rate === null || body?.rate === '' ? null : Number(body?.rate),
      pieces: body?.pieces === undefined || body?.pieces === null || body?.pieces === '' ? null : Number(body?.pieces),
    };
  }

  /**
   * Send to job worker (owner 2026-11-26): a DRAFT challan from an outside step, nothing moves until its Submit:
   * { pieces? (the step's pieces going; none: all it may send), challanDate?, dueBack?, vehicleNo?, note?, lines? (none:
   * worked out from the pieces) }. ?send=1 sends it at once (the earlier one-step challan)
   */
  /** Complete on an Outward step (owner 2026-12-03): what came back, { good, waste, final }; its time from the transfer */
  @Post('opc/:opcId/complete')
  @HttpCode(200)
  @RequirePermission(SEND)
  async completeOutward(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.work.completeOutward(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, SEND, 'Operation Card not found'), {
      good: Number(body?.good ?? 0), waste: Number(body?.waste ?? 0), final: !!body?.final,
    }));
    return oldOk(`${done.number}: what came back is entered`, mongoIds(done));
  }

  @Post('opc/:opcId')
  @HttpCode(201)
  @RequirePermission(SEND)
  async create(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body, @Query('send') send?: string) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, opcId, OPC, SEND, 'Operation Card not found');
      const input = { ...this.headIn(body), lines: await this.linesIn(ctx, body?.lines) };
      return send === '1' ? this.work.create(ctx, uuid, input) : this.work.draft(ctx, uuid, input);
    });
    return oldOk(done.status === 'draft' ? `${done.number}: draft made, Submit sends it to ${done.supplierName}` : `${done.number}: sent to ${done.supplierName}`, mongoIds(done));
  }

  /** The lines a number of the step's pieces carry (the draft form's) */
  @Get('form/:opcId/lines')
  @RequirePermission(READ)
  async linesFor(@Auth() who: Principal, @Param('opcId') opcId: string, @Query('pieces') pieces: string) {
    return oldOk('Lines', mongoIds(await readAs(this.db, who, async (ctx) => this.work.linesFor(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, READ, 'Operation Card not found'), Number(pieces) || 0))));
  }

  /** A draft changed: the same fields as making it */
  @Put(':id')
  @RequirePermission(SEND)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JWC, SEND, NOT_FOUND);
      const h = this.headIn(body);
      return this.work.updateDraft(ctx, uuid, {
        ...(body?.challanDate !== undefined ? { challanDate: h.challanDate } : {}), ...(body?.dueBack !== undefined ? { dueBack: h.dueBack } : {}),
        ...(body?.vehicleNo !== undefined ? { vehicleNo: h.vehicleNo } : {}), ...(body?.note !== undefined ? { note: h.note } : {}),
        ...(body?.pieces !== undefined ? { pieces: h.pieces } : {}), lines: await this.linesIn(ctx, body?.lines),
      });
    });
    return oldOk(`${done.number}: draft saved`, mongoIds(done));
  }

  /** Submit: the draft's goods go to the job worker */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(SEND)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.work.submit(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, SEND, NOT_FOUND)));
    return oldOk(`${done.number}: sent to ${done.supplierName}`, mongoIds(done));
  }

  /** An inward's QC: { accepted, rejected, rejectedAs (rework | waste), reason, checks (the QC template's marks), wasteReasonId?, final?, notAccountedReasonId?, overWasteReasonId? } */
  @Post(':id/inwards/:inwardNo/qc')
  @HttpCode(200)
  @RequirePermission([SEND, QC])
  async qc(@Auth() who: Principal, @Param('id') id: string, @Param('inwardNo') inwardNo: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JWC, can(who, SEND) ? SEND : QC, NOT_FOUND);
      const ref = async (v: unknown, what: string) => (textOf(v) ? platformId(ctx.tx, reasons, v, `${what} not found`) : null);
      return this.work.qc(ctx, uuid, Number(inwardNo), {
        accepted: body?.accepted === undefined || body?.accepted === '' ? undefined : Number(body?.accepted), rejected: body?.rejected === undefined || body?.rejected === '' ? undefined : Number(body?.rejected),
        rejectedAs: textOf(body?.rejectedAs) === 'waste' ? 'waste' : textOf(body?.rejectedAs) === 'rework' ? 'rework' : 'hold', reason: textOf(body?.reason) || null, final: body?.final === true,
        wasteReasonId: await ref(body?.wasteReasonId, 'Waste reason'), notAccountedReasonId: await ref(body?.notAccountedReasonId, 'Reason'), overWasteReasonId: await ref(body?.overWasteReasonId, 'Reason'),
        // Return QC (owner 2026-12-14): each parameter of the process's QC template marked Pass or Defect
        marks: readingsOf(body?.checks), inspected: true,
      });
    });
    const w = done.inwards.find((x) => x.inwardNo === Number(inwardNo));
    return oldOk(w?.rework ? `QC saved: ${w.rejected} back to ${done.supplierName} on draft ${w.rework.number}` : w?.rejectedAs === 'hold' ? `QC saved: ${w.rejected} rejected wait for a Rejection Note` : 'QC saved', mongoIds(done));
  }

  /** The challan as a PDF (GST rule 55): it travels with the goods, both parties' GSTIN, HSN and value on it */
  @Get(':id/pdf')
  @RequirePermission(READ)
  async pdf(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const file = await runAs(this.db, who, async (ctx) => {
      const ch = await this.work.get(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, READ, NOT_FOUND));
      await this.audit.printed(ctx, { docType: 'JWC', docId: ch.id, format: 'pdf' });
      // What its Subcontracting Order says goes with the work besides the lines (owner 2026-12-04): tools and reference
      // samples, so the job worker signs for them (its store material is on the challan's own lines)
      const alsoSent = ch.subcontractingOrderId ? (await ctx.tx.execute<{ kind: string; name: string; quantity: string | null; uom: string | null }>(sql`
        select e->>'kind' as kind, e->>'name' as name, e->>'quantity' as quantity, e->>'uom' as uom
        from subcontracting_orders s cross join jsonb_array_elements(s.goes_with) e where s.id = ${ch.subcontractingOrderId} and e->>'kind' in ('tool', 'reference')`)).rows : [];
      const also = alsoSent.length ? `Also sent, to be returned: ${alsoSent.map((x) => `${x.kind === 'tool' ? 'Tool' : 'Reference sample'} ${x.name}${x.quantity ? ` (${x.quantity} ${x.uom ?? 'Nos'})` : ''}`).join('; ')}` : '';
      return {
        name: fileNameOf(ch.number),
        content: await jobWorkChallanPdf({
          ...await headOf(ctx, this.profiles, ch.companyId), number: ch.number, challanDate: String(ch.challanDate), dueBack: ch.dueBack ? String(ch.dueBack) : null, cancelled: ch.status === 'cancelled',
          jobWorker: await supplierParty(ctx, ch.supplierId), jobNumber: ch.jobNumber, opcNumber: ch.opcNumber, operation: ch.operation, vehicleNo: ch.vehicleNo,
          // What physically goes, in the step's own unit (owner 2026-11-26: the printed sheets, not the paper issued)
          note: [ch.pieces !== null ? `${ch.kind === 'rework' ? 'For rework: ' : ''}${ch.pieces.toLocaleString('en-IN')} ${ch.unitIn} of the job's work for ${ch.operation}` : '', ch.note ?? '', also].filter(Boolean).join('. ') || null,
          lines: ch.lines.map((l) => ({ description: l.description ?? '', itemName: l.itemName, hsn: l.hsn, batch: l.batch, quantity: l.quantity, uom: l.uom, value: l.value })),
        }),
      };
    });
    sendPdf(res, file.name, file.content);
  }

  @Get(':id')
  @RequirePermission(READ)
  async challan(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job Work Challan', mongoIds(await readAs(this.db, who, async (ctx) => this.work.get(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, READ, NOT_FOUND)))));
  }

  /** An inward: { inwardDate?, supplierDocNo?, lines: [{ lineNo, back, used }], entry: the outside step's entry (good, waste, final …) } */
  @Post(':id/inwards')
  @HttpCode(200)
  @RequirePermission(SEND)
  async inward(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JWC, SEND, NOT_FOUND);
      const e = (body?.entry ?? {}) as Record<string, unknown>;
      const ref = async <T extends Parameters<typeof platformId>[1]>(table: T, v: unknown, what: string) => (textOf(v) ? platformId(ctx.tx, table, v, `${what} not found`) : null);
      const waste = Array.isArray(e.waste) ? e.waste as Record<string, unknown>[] : [];
      const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : [];
      return this.work.inward(ctx, uuid, {
        inwardDate: textOf(body?.inwardDate) || null, supplierDocNo: textOf(body?.supplierDocNo) || null,
        received: body?.received === undefined || body?.received === null || body?.received === '' ? null : Number(body?.received),
        lines: lines.map((l) => ({ lineNo: Number(l.lineNo), back: Number(l.back ?? 0), used: Number(l.used ?? 0) })),
        // Owner 2026-11-26: an inward waits for its QC; an entry given (the earlier one-step inward) accepts it at once
        entry: body?.entry === undefined || body?.entry === null ? undefined : {
          good: Number(e.good ?? 0), final: e.final === true, note: textOf(e.note) || null,
          shiftId: await ref(shifts, e.shiftId, 'Shift'), machineId: await ref(machines, e.machineId, 'Machine'), operatorId: await ref(floorPeople, e.operatorId, 'Operator'),
          waste: await Promise.all(waste.map(async (w) => ({ phase: textOf(w.phase), reasonId: (await ref(reasons, w.reasonId, 'Waste reason')) ?? undefined, quantity: Number(w.quantity) }))),
          notAccountedReasonId: await ref(reasons, e.notAccountedReasonId, 'Reason'), overWasteReasonId: await ref(reasons, e.overWasteReasonId, 'Reason'),
        },
      }, { once: true });
    });
    return oldOk(`${done.number}: inward recorded`, mongoIds(done));
  }

  /** An inward cancelled: { reason } */
  @Post(':id/inwards/:inwardNo/cancel')
  @HttpCode(200)
  @RequirePermission(SEND)
  async cancelInward(@Auth() who: Principal, @Param('id') id: string, @Param('inwardNo') inwardNo: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.work.cancelInward(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, SEND, NOT_FOUND), Number(inwardNo), textOf(body?.reason)));
    return oldOk(`${done.number}: inward ${inwardNo} cancelled`, mongoIds(done));
  }

  /** The challan cancelled: { reason } */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(SEND)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.work.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, SEND, NOT_FOUND), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
