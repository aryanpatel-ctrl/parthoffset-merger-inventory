import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AuditService } from '../../../core/audit/audit.service';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { processQcPdf } from '../../../integration/pdf/manufacturing-pdfs';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PQC, ProcessQualityService } from '../../../modules/manufacturing/process-quality.service';
import { OPC } from '../../../modules/manufacturing/production-job.service';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { platformId } from '../../compat-ids';
import { processQcRequests } from '../../../db/schema';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from './list-ask';
import { QcRequestService } from '../../../modules/manufacturing/qc-request.service';
import { FirstPieceService } from '../../../modules/manufacturing/first-piece.service';
import { fileNameOf, headOf, sendPdf } from './manufacturing-prints';
import { readingsOf } from './compat-fg-quality.controller';

const READ = 'jobcardgenerate_read';
/** The operator asks for the first-piece check: whoever enters production */
const ENTER = 'jobcardgenerate_update';
/** A step's check decided or cancelled: its own right (owner 2026-11-22: apart from entering production) */
const CHECK = 'processQc_decide';
type Body = Record<string, unknown> | undefined;

/**
 * In-process quality checks (backend/docs/erpnext-gap-review.md J5; ERPNext: Quality Inspection, In Process, against a
 * Job Card): an Operation Card's check form and its checks; one check; cancelled with a reason. Read with
 * jobcardgenerate_read, made and cancelled with jobcardgenerate_update, at the card's plant
 */
@CompatController('process-quality-checks')
export class CompatProcessQualityController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly checks: ProcessQualityService, private readonly profiles: CompanyProfileService, private readonly audit: AuditService, private readonly qcRequests: QcRequestService, private readonly firstPiece: FirstPieceService) {}

  /**
   * IPQC Requests (owner 2026-12-14, the final flow): QC's to-do, the oldest waiting first. ?status= pending, inspected,
   * cancelled (or the list layout's tab on ipqcStatus), ?q=, paging
   */
  @Get('requests')
  @RequirePermission(READ)
  async requests(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const { page, limit } = oldPaging(query, 25);
      const ask = listAsk(query, 'ipqcStatus');
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      return this.qcRequests.list(ctx, { plantIds, statuses: ask.statuses.length ? ask.statuses : ask.status ? [ask.status] : null, q: ask.q, page, limit });
    });
    return oldOk('IPQC Requests', mongoIds(out));
  }

  /** First-piece QC (owner 2026-12-20): what QC marks on this card's first piece, and its past checks */
  @Get('opc/:opcId/first-piece')
  @RequirePermission(READ)
  async firstPieceForm(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('First piece QC', mongoIds(await readAs(this.db, who, async (ctx) => this.firstPiece.form(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, READ, 'Operation Card not found')))));
  }

  /** The operator asks QC to check the first piece */
  @Post('opc/:opcId/first-piece/request')
  @HttpCode(201)
  @RequirePermission(ENTER)
  async firstPieceRequest(@Auth() who: Principal, @Param('opcId') opcId: string) {
    const done = await runAs(this.db, who, async (ctx) => this.firstPiece.request(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, ENTER, 'Operation Card not found')));
    return oldOk('First piece QC requested: QC is told', mongoIds(done));
  }

  /** QC decides it: { checks: [{ parameter, result: pass|fail, note }], result: pass|fail (no template), note } */
  @Post('opc/:opcId/first-piece/decide')
  @HttpCode(201)
  @RequirePermission(CHECK)
  async firstPieceDecide(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.firstPiece.decide(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, CHECK, 'Operation Card not found'), {
      result: textOf(body?.result) || null, checks: readingsOf(body?.checks), note: textOf(body?.note) || null,
    }));
    return oldOk(done.status === 'passed' ? 'First piece passed: the run may go on' : 'First piece failed: the operator sets it right and asks again', mongoIds(done));
  }

  @Get('opc/:opcId/form')
  @RequirePermission(READ)
  async form(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('In-process check form', mongoIds(await readAs(this.db, who, async (ctx) => this.checks.form(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, READ, 'Operation Card not found')))));
  }

  /** { inspectionDate, sampleSize, checks: [{ parameter, readings, value, manual, result, note }], note, accepted, rejected } */
  @Post('opc/:opcId')
  @HttpCode(201)
  @RequirePermission(CHECK)
  async decide(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.checks.decide(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, CHECK, 'Operation Card not found'), {
      // Counts only, a whole card: pass or fail as said
      result: textOf(body?.result) || null,
      inspectionDate: textOf(body?.inspectionDate) || null, sampleSize: body?.sampleSize === undefined || body?.sampleSize === null || body?.sampleSize === '' ? null : Number(body?.sampleSize),
      checks: readingsOf(body?.checks), note: textOf(body?.note) || null,
      // QC by quantity (owner 2026-12-13): of what is still to inspect, how many accepted and rejected
      accepted: body?.accepted === undefined || body?.accepted === '' ? null : (body?.accepted as number | string | null),
      rejected: body?.rejected === undefined || body?.rejected === '' ? null : (body?.rejected as number | string | null),
      // Quality Hold (owner 2026-12-14): a count put aside with its reason
      onHold: body?.onHold === undefined || body?.onHold === '' ? null : (body?.onHold as number | string | null), holdReason: textOf(body?.holdReason) || null,
      // The final flow (owner 2026-12-14): the fourth bucket, and the IPQC Request decided (none: the oldest waiting)
      rework: body?.rework === undefined || body?.rework === '' ? null : (body?.rework as number | string | null),
      requestId: body?.requestId ? await platformId(ctx.tx, processQcRequests, body.requestId, 'IPQC Request not found') : null,
    }));
    const parts = done.accepted === null ? [done.result] : [`${done.accepted} accepted`, ...(done.rejected ? [`${done.rejected} rejected`] : []), ...(done.rework ? [`${done.rework} to rework`] : []), ...(done.onHold ? [`${done.onHold} on hold`] : [])];
    return oldOk(`${done.number}: ${parts.join(', ')}${done.unit && done.accepted !== null ? ` ${done.unit}` : ''}`, mongoIds(done));
  }

  /** Decide hold: { accepted, rejected, note, inspectionDate } — a check of the pieces another check put on hold */
  @Post(':id/decide-hold')
  @HttpCode(201)
  @RequirePermission(CHECK)
  async decideHold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.checks.decideHold(ctx, await ownedDoc(this.docs, ctx, who, id, PQC, CHECK, 'In-process check not found'), {
      accepted: body?.accepted === undefined || body?.accepted === '' ? null : (body?.accepted as number | string | null),
      rejected: body?.rejected === undefined || body?.rejected === '' ? null : (body?.rejected as number | string | null),
      note: textOf(body?.note) || null, inspectionDate: textOf(body?.inspectionDate) || null,
    }));
    return oldOk(`${done.decidesHoldOf?.number ?? 'The'} hold decided on ${done.number}: ${done.accepted} accepted, ${done.rejected} rejected`, mongoIds(done));
  }

  /** The check as a PDF: its readings and result */
  @Get(':id/pdf')
  @RequirePermission(READ)
  async pdf(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const file = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, PQC, READ, 'In-process check not found');
      const q = await this.checks.get(ctx, uuid);
      await this.audit.printed(ctx, { docType: PQC, docId: uuid, format: 'pdf' });
      return {
        name: fileNameOf(q.number ?? 'check'),
        content: await processQcPdf({
          ...await headOf(ctx, this.profiles, (await this.docs.get(ctx, uuid)).companyId), number: q.number ?? '', inspectionDate: String(q.inspectionDate), cancelled: q.status === 'cancelled', rejected: q.result === 'rejected',
          inspector: q.inspector, sampleSize: q.sampleSize === null ? null : Number(q.sampleSize), note: q.note, opcNumber: q.opc.number, operation: null, jobNumber: q.job.number, checkListName: q.checkListName, checks: q.checks ?? [],
        }),
      };
    });
    sendPdf(res, file.name, file.content);
  }

  @Get(':id')
  @RequirePermission(READ)
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('In-process check', mongoIds(await readAs(this.db, who, async (ctx) => this.checks.get(ctx, await ownedDoc(this.docs, ctx, who, id, PQC, READ, 'In-process check not found')))));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(CHECK)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.checks.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, PQC, CHECK, 'In-process check not found'), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
