import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { assertCan, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { clients, documents, products, suppliers, tools } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { TOOL_KINDS, ToolAction, ToolKind, toolKindOf, toolRight } from '../../../modules/masters/domain/production-masters';
import { TOOL_OF_PATH } from '../../orders/masters/master-shapes';
import { ToolInput, ToolsService } from '../../../modules/masters/tools.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { collectPages, mongoIds } from '../../compat-shapes';
import { optionalIdIn, read, run } from '../shared';
import { listAsk } from '../../orders/production/list-ask';

const NOT_FOUND = 'Tool not found';
const KINDS = Object.keys(TOOL_KINDS) as ToolKind[];
/** The kinds with a master screen of their own (Offset Die, Emboss Block, Foils Block): written here with their own right too */
const OWN_SCREEN_KINDS: readonly ToolKind[] = Object.values(TOOL_OF_PATH);

/** A die or block is changed here only by who may change it on its own screen (one right per master) */
const assertKindRight = (who: Principal, kind: ToolKind, action: ToolAction) => {
  if (OWN_SCREEN_KINDS.includes(kind)) assertCan(who, toolRight(kind, action), undefined, `${action === 'create' ? 'add' : 'change'} ${TOOL_KINDS[kind].label.toLowerCase()}s`);
};

/**
 * The Tools page (Manufacturing › Setup, owner 2026-11-19: the Tool master, "die, plate, emboss block …"), on
 * ToolsService: every kind in one list, a tab per kind and one for the inactive ones; one form for every kind. The
 * machines' rights (it stands beside the Machine master); the kinds' own old screens stay behind their rights
 */
@CompatController('inventory/tools')
export class CompatToolsController {
  constructor(private readonly db: DbService, private readonly toolsSvc: ToolsService) {}

  private values = async (ctx: Ctx, body: Record<string, unknown>): Promise<ToolInput> => {
    const blankOr = async (key: string, table: typeof clients | typeof products | typeof suppliers, missing: string) => (body?.[key] === undefined ? undefined : await optionalIdIn(ctx.tx, table, body[key], missing));
    return {
      kind: body?.kind as string | undefined,
      code: body?.code as string | undefined,
      name: body?.name as string | undefined,
      clientId: await blankOr('clientId', clients, 'Client not found'),
      productId: await blankOr('productId', products, 'Product not found'),
      supplierId: await blankOr('supplierId', suppliers, 'Vendor not found'),
      artworkNumber: body?.artworkNumber as string | null | undefined,
      ups: body?.ups === '' ? null : body?.ups as number | null | undefined,
      dieType: body?.dieType as string | null | undefined,
      dieTypeId: body?.dieTypeId === '' ? null : body?.dieTypeId as string | null | undefined,
      reference: body?.reference as string | null | undefined,
      remark: body?.remark as string | null | undefined,
      reason: body?.reason as string | undefined,
    };
  };

  /** The step each tool was made by, by its number */
  private async madeBy(ctx: Ctx, rows: { sourceStepId: string | null }[]) {
    const ids = [...new Set(rows.map((r) => r.sourceStepId).filter((x): x is string => !!x))];
    const docs = ids.length ? await ctx.tx.select({ id: documents.id, label: documents.number }).from(documents).where(inArray(documents.id, ids)) : [];
    return new Map(docs.map((d) => [d.id, d.label]));
  }

  @Get('options')
  @RequirePermission('machine_read')
  async options() {
    return oldOk('Tool kinds', { kinds: KINDS.map((k) => ({ value: k, label: TOOL_KINDS[k].label })) });
  }

  /**
   * The Job Sheet style list's words: its tab as ?filter= on toolTab (a kind's code: its active tools; inactive: every
   * kind's inactive ones), ?search= (code, name or design number)
   */
  @Get()
  @RequirePermission('machine_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = listAsk(query, 'toolTab');
    const tabs = ask.statuses;
    const inactive = tabs.includes('inactive');
    const kinds = KINDS.filter((k) => !tabs.length || tabs.includes(k) || (inactive && tabs.length === 1));
    return oldOk('Tools', await read(this.db, who, async (ctx) => {
      const page = await collectPages(query as { page?: string; limit?: string }, (p, limit) => this.toolsSvc.list(ctx, { kinds, q: ask.q ?? undefined, status: inactive && tabs.length === 1 ? '0' : tabs.length ? '1' : 'all', page: String(p), limit: String(limit) }));
      const made = await this.madeBy(ctx, page.data);
      return mongoIds({ ...page, data: page.data.map((t) => ({ ...t, kindLabel: TOOL_KINDS[t.kind as ToolKind].label, madeBy: t.sourceStepId ? made.get(t.sourceStepId) ?? null : null, toolTab: t.status === 1 ? t.kind : 'inactive' })) });
    }));
  }

  @Get(':id')
  @RequirePermission('machine_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Tool', await read(this.db, who, async (ctx) => {
      const t = await this.toolsSvc.get(ctx, await platformId(ctx.tx, tools, id, NOT_FOUND));
      return mongoIds({ ...t, madeBy: t.sourceStepId ? (await this.madeBy(ctx, [t])).get(t.sourceStepId) ?? null : null });
    }));
  }

  @Post()
  @RequirePermission('machine_create')
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Tool added', await run(this.db, who, async (ctx) => {
      const input = await this.values(ctx, body || {});
      assertKindRight(who, toolKindOf(input.kind), 'create');
      return mongoIds(await this.toolsSvc.create(ctx, input));
    }));
  }

  /** The tool's own kind, its right checked (a die or block: its own screen's right too) */
  private async owned(ctx: Ctx, who: Principal, id: string) {
    const toolId = await platformId(ctx.tx, tools, id, NOT_FOUND);
    assertKindRight(who, (await this.toolsSvc.get(ctx, toolId)).kind, 'update');
    return toolId;
  }

  @Put(':id')
  @RequirePermission('machine_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Tool saved', await run(this.db, who, async (ctx) => mongoIds(await this.toolsSvc.update(ctx, await this.owned(ctx, who, id), await this.values(ctx, body || {})))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('machine_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: { status?: unknown; reason?: string }) {
    return oldOk('Tool status changed', await run(this.db, who, async (ctx) => mongoIds(await this.toolsSvc.setStatus(ctx, await this.owned(ctx, who, id), Number(body?.status), body?.reason))));
  }
}
