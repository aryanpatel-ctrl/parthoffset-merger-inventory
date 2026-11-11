import { Body, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { and, asc, eq, ilike, or } from 'drizzle-orm';
import type { Response } from 'express';
import { likeText } from '../../../common/like';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { items, materialRules, processOptions } from '../../../db/schema';
import { sendXlsx, XlsxColumn } from '../../../integration/excel/xlsx';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { NORM_BASES, OPTION_KIND_OF } from '../../../modules/masters/domain/material-norms';
import { OPERATION_KIND_LIST, OPERATION_KINDS } from '../../../modules/masters/domain/operations';
import { MaterialRulesService } from '../../../modules/masters/material-rules.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { idIn, optionalIdIn, read, run } from '../../inventory/shared';

type Row = Record<string, unknown>;
const NOT_FOUND = 'Not found (removed in the meantime?). Reload the page.';
const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
const FOUND = 30;
const RULE_READ = 'materialRule_read';
const RULE_CREATE = 'materialRule_create';
const RULE_UPDATE = 'materialRule_update';
const RULE_APPROVE = 'materialRule_approve';

const bases = () => Object.entries(NORM_BASES).map(([code, label]) => ({ code, label }));
const operations = () => OPERATION_KIND_LIST.map((code) => ({ code, label: OPERATION_KINDS[code].label, optionKind: OPTION_KIND_OF[code] ?? null }));
/** Bought items for a form's picker: first matches only, the masters run to thousands */
const itemsFound = (tx: Parameters<Parameters<typeof read>[2]>[0]['tx'], search: unknown) => {
  const q = text(search)?.trim();
  return tx.select({ id: items.id, code: items.code, name: items.name, uom: items.stockUom, itemType: items.itemType }).from(items)
    .where(and(eq(items.status, 1), q ? or(ilike(items.name, likeText(q)), ilike(items.code, likeText(q))) : undefined)).orderBy(asc(items.name)).limit(FOUND);
};

type RuleRow = Awaited<ReturnType<MaterialRulesService['list']>>[number];
const RULE_SHEET: XlsxColumn<RuleRow>[] = [
  { header: 'Operation', value: 'operationLabel' }, { header: 'Option', value: 'optionName' }, { header: 'Item Code', value: 'itemCode' }, { header: 'Item Name', value: 'itemName' }, { header: 'Basis', value: 'basisLabel' },
  { header: 'Quantity', value: 'quantity' }, { header: 'Per', value: 'ratePer' }, { header: 'Unit', value: 'uom' }, { header: 'Waste %', value: 'wastePct' }, { header: 'State', value: 'approvalStatus' }, { header: 'From', value: 'effectiveFrom' }, { header: 'To', value: 'effectiveTo' }, { header: 'Notes', value: 'notes' },
];

/**
 * The Material Rules screen (phase 2): what an operation uses and how much. A draft is read by no job; approving it starts it
 * and closes the version before it. Rights: materialRule_read, _create, _update, _approve
 */
@CompatController('inventory/material-rules')
export class CompatMaterialRulesController {
  constructor(private readonly db: DbService, private readonly rules: MaterialRulesService) {}

  @Get('options')
  @RequirePermission(RULE_READ)
  async options(@Auth() who: Principal, @Query('search') search?: string) {
    return oldOk('Material rule options', await read(this.db, who, async (ctx) => mongoIds({
      operations: operations(), bases: bases(), items: await itemsFound(ctx.tx, search),
      options: await ctx.tx.select({ id: processOptions.id, name: processOptions.name, kind: processOptions.kind }).from(processOptions).where(eq(processOptions.status, 1)).orderBy(asc(processOptions.name)),
    })));
  }

  /** ?operation, search; status=all: every version, closed and inactive ones too */
  @Get()
  @RequirePermission(RULE_READ)
  async list(@Auth() who: Principal, @Query('operation') operation?: string, @Query('search') search?: string, @Query('status') status?: string) {
    return oldOk('Material rules', await read(this.db, who, async (ctx) => mongoIds(await this.rules.list(ctx, { operation, search, status }))));
  }

  @Get('export')
  @RequirePermission(RULE_READ)
  async export(@Auth() who: Principal, @Res() res: Response) {
    const rows = await read(this.db, who, (ctx) => this.rules.list(ctx, {}));
    await sendXlsx(res, 'MaterialRules.xlsx', RULE_SHEET, rows, { sheetName: 'Material rules' });
  }

  private input = async (ctx: Parameters<Parameters<typeof run>[2]>[0], body: Row) => ({
    operation: text(body?.operation), processOptionId: body?.processOptionId === undefined ? undefined : await optionalIdIn(ctx.tx, processOptions, body.processOptionId, 'Option not found'),
    itemId: body?.itemId === undefined ? undefined : await idIn(ctx.tx, items, body.itemId, 'Item not found'), basis: text(body?.basis), quantity: body?.quantity as number, ratePer: body?.ratePer, uom: text(body?.uom), wastePct: body?.wastePct, effectiveFrom: body?.effectiveFrom,
    notes: body?.notes === undefined ? undefined : text(body.notes) ?? null, reason: text(body?.reason),
  });

  @Post()
  @RequirePermission(RULE_CREATE)
  async create(@Auth() who: Principal, @Body() body: Row) {
    return oldOk('Material rule saved', await run(this.db, who, async (ctx) => mongoIds(await this.rules.create(ctx, await this.input(ctx, body)))));
  }

  /** A draft where it stands; an approved rule's figures in a new draft, the rule in force unchanged until that is approved */
  @Put(':id')
  @RequirePermission(RULE_UPDATE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Material rule saved', await run(this.db, who, async (ctx) => mongoIds(await this.rules.update(ctx, await platformId(ctx.tx, materialRules, id, NOT_FOUND), await this.input(ctx, body)))));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission(RULE_APPROVE)
  async approve(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Material rule approved', await run(this.db, who, async (ctx) => mongoIds(await this.rules.approve(ctx, await platformId(ctx.tx, materialRules, id, NOT_FOUND)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission(RULE_UPDATE)
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Material rule status changed', await run(this.db, who, async (ctx) => mongoIds(await this.rules.setStatus(ctx, await platformId(ctx.tx, materialRules, id, NOT_FOUND), Number(body?.status), text(body?.reason)))));
  }
}
