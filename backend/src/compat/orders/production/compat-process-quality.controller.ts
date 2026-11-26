import { Body, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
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
import { ownedDoc, readAs, runAs, textOf } from '../orders-shared';
import { fileNameOf, headOf, sendPdf } from './manufacturing-prints';
import { readingsOf } from './compat-fg-quality.controller';

const READ = 'jobcardgenerate_read';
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
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly checks: ProcessQualityService, private readonly profiles: CompanyProfileService, private readonly audit: AuditService) {}

  @Get('opc/:opcId/form')
  @RequirePermission(READ)
  async form(@Auth() who: Principal, @Param('opcId') opcId: string) {
    return oldOk('In-process check form', mongoIds(await readAs(this.db, who, async (ctx) => this.checks.form(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, READ, 'Operation Card not found')))));
  }

  /** { inspectionDate, sampleSize, checks: [{ parameter, readings, value, manual, result, note }], note } */
  @Post('opc/:opcId')
  @HttpCode(201)
  @RequirePermission(CHECK)
  async decide(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.checks.decide(ctx, await ownedDoc(this.docs, ctx, who, opcId, OPC, CHECK, 'Operation Card not found'), {
      inspectionDate: textOf(body?.inspectionDate) || null, sampleSize: body?.sampleSize === undefined || body?.sampleSize === '' ? null : Number(body?.sampleSize),
      checks: readingsOf(body?.checks), note: textOf(body?.note) || null,
    }));
    return oldOk(`${done.number}: ${done.result}`, mongoIds(done));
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
