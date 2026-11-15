import { Body, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PQC, ProcessQualityService } from '../../../modules/manufacturing/process-quality.service';
import { OPC } from '../../../modules/manufacturing/production-job.service';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { ownedDoc, readAs, runAs, textOf } from '../orders-shared';
import { readingsOf } from './compat-fg-quality.controller';

const READ = 'jobcardgenerate_read';
const CHECK = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;

/**
 * In-process quality checks (backend/docs/erpnext-gap-review.md J5; ERPNext: Quality Inspection, In Process, against a
 * Job Card): an Operation Card's check form and its checks; one check; cancelled with a reason. Read with
 * jobcardgenerate_read, made and cancelled with jobcardgenerate_update, at the card's plant
 */
@CompatController('process-quality-checks')
export class CompatProcessQualityController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly checks: ProcessQualityService) {}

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
