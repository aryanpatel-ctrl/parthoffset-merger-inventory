import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AuditService } from '../../../core/audit/audit.service';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { jobWorkChallanPdf } from '../../../integration/pdf/manufacturing-pdfs';
import { Principal } from '../../../core/authz/authz';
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

const READ = 'jobcardgenerate_read';
const SEND = 'jobcardgenerate_update';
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

  /**
   * A challan from an outside step: { challanDate?, dueBack?, vehicleNo?, note?, rate? (a unit of the step's good), lines: [{
   * itemId, batch, quantity, description?, source? (store: store material, with its storageLocationId) }] }
   */
  @Post('opc/:opcId')
  @HttpCode(201)
  @RequirePermission(SEND)
  async create(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, opcId, OPC, SEND, 'Operation Card not found');
      const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : [];
      return this.work.create(ctx, uuid, {
        challanDate: textOf(body?.challanDate) || null, dueBack: textOf(body?.dueBack) || null, vehicleNo: textOf(body?.vehicleNo) || null, note: textOf(body?.note) || null,
        rate: body?.rate === undefined || body?.rate === null || body?.rate === '' ? null : Number(body?.rate),
        lines: await Promise.all(lines.map(async (l) => ({
          itemId: await platformId(ctx.tx, items, l.itemId, 'Item not found'), batch: textOf(l.batch), quantity: Number(l.quantity), description: textOf(l.description) || null,
          source: textOf(l.source) === 'store' ? 'store' as const : 'wip' as const,
          storageLocationId: textOf(l.storageLocationId) ? await platformId(ctx.tx, storageLocations, l.storageLocationId, 'Store location not found') : null,
        }))),
      });
    });
    return oldOk(`${done.number}: sent to ${done.supplierName}`, mongoIds(done));
  }

  /** The challan as a PDF (GST rule 55): it travels with the goods, both parties' GSTIN, HSN and value on it */
  @Get(':id/pdf')
  @RequirePermission(READ)
  async pdf(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const file = await runAs(this.db, who, async (ctx) => {
      const ch = await this.work.get(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, READ, NOT_FOUND));
      await this.audit.printed(ctx, { docType: 'JWC', docId: ch.id, format: 'pdf' });
      return {
        name: fileNameOf(ch.number),
        content: await jobWorkChallanPdf({
          ...await headOf(ctx, this.profiles, ch.companyId), number: ch.number, challanDate: String(ch.challanDate), dueBack: ch.dueBack ? String(ch.dueBack) : null, cancelled: ch.status === 'cancelled',
          jobWorker: await supplierParty(ctx, ch.supplierId), jobNumber: ch.jobNumber, opcNumber: ch.opcNumber, operation: ch.operation, vehicleNo: ch.vehicleNo, note: ch.note,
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
        lines: lines.map((l) => ({ lineNo: Number(l.lineNo), back: Number(l.back ?? 0), used: Number(l.used ?? 0) })),
        entry: {
          good: Number(e.good ?? 0), final: e.final === true, note: textOf(e.note) || null,
          shiftId: await ref(shifts, e.shiftId, 'Shift'), machineId: await ref(machines, e.machineId, 'Machine'), operatorId: await ref(floorPeople, e.operatorId, 'Operator'),
          waste: await Promise.all(waste.map(async (w) => ({ phase: textOf(w.phase), reasonId: (await ref(reasons, w.reasonId, 'Waste reason')) ?? undefined, quantity: Number(w.quantity) }))),
          notAccountedReasonId: await ref(reasons, e.notAccountedReasonId, 'Reason'), overWasteReasonId: await ref(reasons, e.overWasteReasonId, 'Reason'),
        },
      });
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

  /** The job worker's bill: { billNo, billDate, amount (taxable), taxAmount?, note? } */
  @Post(':id/bills')
  @HttpCode(201)
  @RequirePermission(SEND)
  async addBill(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.work.addBill(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, SEND, NOT_FOUND), {
      billNo: textOf(body?.billNo), billDate: textOf(body?.billDate) || null, amount: Number(body?.amount), taxAmount: body?.taxAmount === undefined || body?.taxAmount === '' ? 0 : Number(body?.taxAmount), note: textOf(body?.note) || null,
    }));
    return oldOk(`Bill ${textOf(body?.billNo)} recorded on ${done.number}`, mongoIds(done));
  }

  @Post(':id/bills/:billNo/cancel')
  @HttpCode(200)
  @RequirePermission(SEND)
  async cancelBill(@Auth() who: Principal, @Param('id') id: string, @Param('billNo') billNo: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.work.cancelBill(ctx, await ownedDoc(this.docs, ctx, who, id, JWC, SEND, NOT_FOUND), billNo, textOf(body?.reason)));
    return oldOk(`Bill ${billNo} cancelled`, mongoIds(done));
  }
}
