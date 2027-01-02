import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { categories, clients, products, qcInstruments, qcCheckLists } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { CheckListInput, QcCheckListService } from '../../../modules/masters/qc-check-list.service';
import { platformId, platformIds } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'jobcardgenerate_read';
const CHANGE = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;

/**
 * QC Check Lists (backend/docs/erpnext-gap-review.md Q1, J5; ERPNext: Quality Inspection Template): the lists, the form's
 * choices (categories, operations), one list; made, changed, taken off and back. Read with jobcardgenerate_read, changed
 * with jobcardgenerate_update
 */
@CompatController('qc-check-lists')
export class CompatQcCheckListsController {
  constructor(private readonly db: DbService, private readonly lists: QcCheckListService) {}

  private async input(ctx: Parameters<Parameters<typeof runAs>[2]>[0], body: Body): Promise<CheckListInput> {
    const asked = [...new Set((Array.isArray(body?.parameters) ? body?.parameters as Record<string, unknown>[] : []).map((p) => p?.instrumentId).filter(Boolean).map(String))];
    const ids = asked.length ? await platformIds(ctx.tx, qcInstruments, asked, 'Instrument not found') : [];
    const instruments = new Map(asked.map((a, i) => [a, ids[i]]));
    return {
      name: textOf(body?.name), stage: textOf(body?.stage) || 'final', operation: textOf(body?.operation) || null,
      categoryIds: Array.isArray(body?.categoryIds) ? await platformIds(ctx.tx, categories, body?.categoryIds as unknown[], 'Category not found') : [],
      // For named products or customers alone (0368)
      productIds: Array.isArray(body?.productIds) ? await platformIds(ctx.tx, products, body?.productIds as unknown[], 'Product not found') : [],
      clientIds: Array.isArray(body?.clientIds) ? await platformIds(ctx.tx, clients, body?.clientIds as unknown[], 'Customer not found') : [],
      parameters: Array.isArray(body?.parameters) ? (body?.parameters as Record<string, unknown>[]).map((p) => ({
        parameter: textOf(p.parameter), numeric: p.numeric === true || p.numeric === 'true', min: p.min as number | null, max: p.max as number | null, target: p.target as number | null, samples: p.samples as number | null, instrument: textOf(p.instrument) || null, instrumentId: p.instrumentId ? instruments.get(String(p.instrumentId)) ?? String(p.instrumentId) : null, expected: textOf(p.expected) || null, unit: textOf(p.unit) || null,
        // Asked only of a job with one of these steps (none: every job)
        whenOperations: Array.isArray(p.whenOperations) ? (p.whenOperations as unknown[]).map(String) : [],
      })) : [],
    };
  }

  /**
   * The lists: ?stage=, ?all=true (taken off too), as an array. Asked with ?page= / ?limit= (owner 2026-11-17: the Job
   * Sheet style list): its words (?search=, its tab as ?filter= on listStatus, ?sort=), one page as { data, pagination }
   */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    if (query.page !== undefined || query.limit !== undefined) {
      const { page, limit } = oldPaging(query, 25);
      const { statuses, q, sort } = listAsk(query, 'listStatus');
      return oldOk('QC check lists', mongoIds(await readAs(this.db, who, (ctx) => this.lists.page(ctx, { statuses, q, sort, page, limit }))));
    }
    return oldOk('QC check lists', mongoIds(await readAs(this.db, who, (ctx) => this.lists.list(ctx, { stage: textOf(query.stage) || null, all: query.all === 'true' }))));
  }

  @Get('form')
  @RequirePermission(READ)
  async form(@Auth() who: Principal) {
    return oldOk('QC check list form', mongoIds(await readAs(this.db, who, (ctx) => this.lists.form(ctx))));
  }

  /** The products (?kind=product) or customers (?kind=client) a list may be for: ?q= a word of the name or code */
  @Get('pick')
  @RequirePermission(READ)
  async pick(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    return oldOk('Choices', mongoIds(await readAs(this.db, who, (ctx) => this.lists.pick(ctx, query.kind === 'client' ? 'client' : 'product', textOf(query.q) || null))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('QC check list', mongoIds(await readAs(this.db, who, async (ctx) => this.lists.get(ctx, await platformId(ctx.tx, qcCheckLists, id, 'QC check list not found')))));
  }

  /** { name, stage: final | in_process, operation (in-process), categoryIds, productIds / clientIds (in-process: for those alone), parameters: [{ parameter, numeric, min, max, target, samples, instrument, expected, unit }] } */
  @Post()
  @HttpCode(201)
  @RequirePermission(CHANGE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.lists.create(ctx, await this.input(ctx, body)));
    return oldOk(`${done.name} saved`, mongoIds(done));
  }

  @Post(':id')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.lists.update(ctx, await platformId(ctx.tx, qcCheckLists, id, 'QC check list not found'), await this.input(ctx, body)));
    return oldOk(`${done.name} saved`, mongoIds(done));
  }

  /** Taken off (no check uses it any more) or back: { active } */
  @Post(':id/active')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async active(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const active = body?.active === true || body?.active === 'true';
    const done = await runAs(this.db, who, async (ctx) => this.lists.setActive(ctx, await platformId(ctx.tx, qcCheckLists, id, 'QC check list not found'), active));
    return oldOk(active ? `${done.name} is in use again` : `${done.name} is taken off`, mongoIds(done));
  }
}
