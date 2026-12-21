import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AuditService } from '../../../core/audit/audit.service';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { fgQcPdf } from '../../../integration/pdf/manufacturing-pdfs';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { machines, reasons } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { FgQualityService, FQC } from '../../../modules/manufacturing/fg-quality.service';
import { ReworkService } from '../../../modules/manufacturing/rework.service';
import { PRD } from '../../../modules/manufacturing/production-receipt.service';
import type { QcReading, QcResult } from '../../../modules/manufacturing/domain/qc-readings';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';
import { fileNameOf, headOf, sendPdf } from './manufacturing-prints';

const READ = 'jobcardgenerate_read';
const DECIDE = 'jobcardgenerate_update';
/** The check's decision and its cancel: its own right (owner 2026-11-22: the one who makes the pieces is not the one who passes them) */
const INSPECT = 'fgQc_decide';
type Body = Record<string, unknown> | undefined;

/**
 * FG Quality Checks (backend/docs/manufacturing-erp-flow.md F6; ERPNext: Quality Inspection): the receipts waiting for
 * one, the checks made, a check's page, its usage decision and its cancel. Read with jobcardgenerate_read, decided and
 * cancelled with fgQc_decide (owner 2026-11-22: apart from production), at the plant; a rework card with jobcardgenerate_update
 */
/** Readings as the body gives them: [{ parameter, readings: [n…], value, manual, result, note }] */
export const readingsOf = (v: unknown): Partial<QcReading>[] | undefined => (Array.isArray(v) ? (v as Record<string, unknown>[]).map((c) => ({
  parameter: textOf(c.parameter), readings: Array.isArray(c.readings) ? (c.readings as unknown[]).map((x) => (x === '' || x === null || x === undefined ? null : Number(x))) : undefined,
  value: textOf(c.value) || null, manual: c.manual === true || c.manual === 'true', result: (['pass', 'fail', 'na'].includes(textOf(c.result)) ? textOf(c.result) : undefined) as QcResult | undefined, note: textOf(c.note) || null,
})) : undefined);

@CompatController('fg-quality-checks')
export class CompatFgQualityController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly checks: FgQualityService, private readonly reworks: ReworkService, private readonly profiles: CompanyProfileService, private readonly audit: AuditService) {}

  /**
   * The receipts waiting for a check, and a page of the checks made: ?q=, ?status=, ?page=, ?limit=, ?plantId=; the Job
   * Sheet style list's words too (owner 2026-11-17: ?search=, its tab as ?filter= on checkStatus, ?sort=)
   */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const { page, limit } = oldPaging(query, 25);
      return this.checks.list(ctx, { plantIds, ...listAsk(query, 'checkStatus'), page, limit });
    });
    return oldOk('FG Quality Checks', mongoIds(out));
  }

  /** What the check of a receipt offers: its products' lots, the default checks, the reject reasons */
  @Get('form/:receiptId')
  @RequirePermission(READ)
  async form(@Auth() who: Principal, @Param('receiptId') receiptId: string) {
    return oldOk('Check form', mongoIds(await readAs(this.db, who, async (ctx) => this.checks.form(ctx, await ownedDoc(this.docs, ctx, who, receiptId, PRD, READ, 'Production Receipt not found')))));
  }

  /**
   * The inspection and its decision: { inspectionDate, sampleSize, checks?: readings for every product, lines: [{ lineNo,
   * accepted, rejected, rejectReasonId, checks?: its product's readings [{ parameter, readings, value, manual, result, note }] }], note }
   */
  @Post('receipt/:receiptId')
  @HttpCode(200)
  @RequirePermission(INSPECT)
  async decide(@Auth() who: Principal, @Param('receiptId') receiptId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, receiptId, PRD, INSPECT, 'Production Receipt not found');
      const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : [];
      return this.checks.decide(ctx, uuid, {
        inspectionDate: textOf(body?.inspectionDate) || null,
        sampleSize: body?.sampleSize === undefined || body?.sampleSize === null || body?.sampleSize === '' ? null : Number(body?.sampleSize),
        checks: readingsOf(body?.checks),
        lines: await Promise.all(lines.map(async (l) => ({
          lineNo: Number(l.lineNo), accepted: l.accepted === undefined ? undefined : Number(l.accepted), rejected: l.rejected === undefined ? undefined : Number(l.rejected),
          // Four buckets (owner 2026-12-20): rework, and on hold with why
          rework: l.rework === undefined || l.rework === '' ? 0 : Number(l.rework), onHold: l.onHold === undefined || l.onHold === '' ? 0 : Number(l.onHold), holdReason: textOf(l.holdReason) || null,
          rejectReasonId: textOf(l.rejectReasonId) ? await platformId(ctx.tx, reasons, l.rejectReasonId, 'Reason not found') : null,
          checks: readingsOf(l.checks),
        }))),
        note: textOf(body?.note) || null,
      });
    });
    return oldOk(`${done.number}: ${[`${done.totals.accepted} accepted`, `${done.totals.rejected} rejected`, done.totals.rework ? `${done.totals.rework} to rework` : '', done.totals.onHold ? `${done.totals.onHold} on hold` : ''].filter(Boolean).join(', ')}`, mongoIds(done));
  }

  /** Decide hold (owner 2026-12-20): { lines: [{ lineNo, accepted, rejected, rework, rejectReasonId }], note } */
  @Post(':id/decide-hold')
  @HttpCode(200)
  @RequirePermission(INSPECT)
  async decideHold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, FQC, INSPECT, 'FG Quality Check not found');
      const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : [];
      return this.checks.decideHold(ctx, uuid, {
        lines: await Promise.all(lines.map(async (l) => ({
          lineNo: Number(l.lineNo), accepted: l.accepted === undefined || l.accepted === '' ? undefined : Number(l.accepted), rejected: Number(l.rejected || 0), rework: Number(l.rework || 0),
          rejectReasonId: textOf(l.rejectReasonId) ? await platformId(ctx.tx, reasons, l.rejectReasonId, 'Reason not found') : null,
        }))),
        note: textOf(body?.note) || null,
      });
    });
    return oldOk(`${done.number}: its pieces on hold are decided`, mongoIds(done));
  }

  /** The QC report as a PDF: each lot accepted and rejected, each product's readings */
  @Get(':id/pdf')
  @RequirePermission(READ)
  async pdf(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const file = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, FQC, READ, 'FG Quality Check not found');
      const q = await this.checks.get(ctx, uuid);
      await this.audit.printed(ctx, { docType: FQC, docId: uuid, format: 'pdf' });
      return {
        name: fileNameOf(q.number ?? 'QC'),
        content: await fgQcPdf({
          ...await headOf(ctx, this.profiles, (await this.docs.get(ctx, uuid)).companyId), number: q.number ?? '', inspectionDate: String(q.inspectionDate), cancelled: q.status === 'cancelled',
          inspector: q.inspector, sampleSize: q.sampleSize === null ? null : Number(q.sampleSize), note: q.note, receiptNumber: q.receipt.number, jobNumber: q.job.number,
          lines: q.lines.map((l) => ({ ...l, checks: l.checks ?? [] })),
        }),
      };
    });
    sendPdf(res, file.name, file.content);
  }

  @Get(':id')
  @RequirePermission(READ)
  async check(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('FG Quality Check', mongoIds(await readAs(this.db, who, async (ctx) => this.checks.get(ctx, await ownedDoc(this.docs, ctx, who, id, FQC, READ, 'FG Quality Check not found')))));
  }

  /** Cancelled: { reason } */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(INSPECT)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.checks.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, FQC, INSPECT, 'FG Quality Check not found'), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }

  /** Its rejected pieces reworked (F11): { lineNo, quantity, operation?, machineId?, note } — a rework card on the job */
  @Post(':id/rework')
  @HttpCode(201)
  @RequirePermission(DECIDE)
  async rework(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, FQC, DECIDE, 'FG Quality Check not found');
      const machineId = body?.machineId === undefined ? undefined : textOf(body.machineId) ? await platformId(ctx.tx, machines, body.machineId, 'Machine not found') : null;
      const made = await this.reworks.fgRework(ctx, uuid, { lineNo: Number(body?.lineNo ?? 1), quantity: Number(body?.quantity), operation: textOf(body?.operation) || null, machineId, note: textOf(body?.note) });
      return { id: made.id, number: (await this.docs.get(ctx, made.id)).label };
    });
    return oldOk(`${done.number}: rework card made`, mongoIds(done));
  }
}
