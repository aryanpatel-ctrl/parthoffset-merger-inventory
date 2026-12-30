import { Body, Delete, Get, HttpCode, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { and, asc, eq, ilike, or } from 'drizzle-orm';
import type { Response } from 'express';
import { likeText } from '../../../common/like';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { items, materialPlanningPolicies, plants, suppliers } from '../../../db/schema';
import { readXlsxRows, sendXlsx, XlsxColumn } from '../../../integration/excel/xlsx';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { SHEET } from '../../../modules/stock/domain/planning-policy-sheet';
import { PlanningPolicyService } from '../../../modules/stock/planning-policy.service';
import { companiesWith, STOCK_READ, STOCK_UPDATE } from '../../../modules/stock/reorder.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { defaultOrg, optionalIdIn, read, run } from '../shared';

const FOUND = 30;
const MAX_FILE = { limits: { fileSize: 10 * 1024 * 1024 } };
type PolicyRow = Awaited<ReturnType<PlanningPolicyService['list']>>[number];
/** The sheet: what the list shows, with codes; a row in force gives no start date, so a change uploaded back starts today */
const COLUMNS: XlsxColumn<PolicyRow>[] = [
  { header: SHEET.itemCode, value: 'itemCode' }, { header: SHEET.itemName, value: 'itemName' }, { header: SHEET.itemType, value: 'itemType' }, { header: SHEET.plantCode, value: 'plantCode' }, { header: SHEET.buyingType, value: 'buyingType' },
  { header: SHEET.reorderPoint, value: 'reorderPoint' }, { header: SHEET.reorderQty, value: 'reorderQty' }, { header: SHEET.maxStock, value: 'maxStock' }, { header: SHEET.lotSizing, value: 'lotSizing' }, { header: SHEET.reviewMethod, value: 'reviewMethod' }, { header: SHEET.reviewDays, value: 'reviewDays' }, { header: SHEET.safetyStock, value: 'safetyStock' }, { header: SHEET.leadTimeDays, value: 'leadTimeDays' }, { header: SHEET.bufferDays, value: 'bufferDays' }, { header: SHEET.moq, value: 'moq' },
  { header: SHEET.packMultiple, value: 'packMultiple' }, { header: SHEET.supplierCode, value: 'preferredSupplierCode' }, { header: SHEET.autoRequisition, value: 'autoRequisition' },
  { header: SHEET.effectiveFrom, value: (r) => (r.state === 'waiting' ? r.effectiveFrom : null) }, { header: SHEET.effectiveTo, value: 'effectiveTo' },
];
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const figure = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));

/**
 * The Planning Policy screen (owner 2026-11-06): how an item or a whole item type is planned and bought, at a plant or
 * the whole company, from a date. A policy is for the default company, as a reorder level is. Rights: stock_read to
 * read, stock_update to change, per plant (the service's check)
 */
@CompatController('inventory/planning-policies')
export class CompatPlanningPoliciesController {
  constructor(private readonly db: DbService, private readonly policies: PlanningPolicyService) {}

  /** ?search, history=1: closed and removed rows too; ?page, limit: a page of them (total: all); with the plants to choose from */
  @Get()
  @RequirePermission(STOCK_READ)
  async list(@Auth() who: Principal, @Query('search') search?: string, @Query('history') history?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    return oldOk('Planning policies', await read(this.db, who, async (ctx) => {
      const rows = await this.policies.list(ctx, companiesWith(who, [STOCK_READ]), { search: text(search), history: history === '1' });
      const list = await ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.name));
      const size = Math.trunc(Number(limit)) || 0;
      if (size < 1) return mongoIds({ data: rows, plants: list });
      const from = (Math.max(1, Math.trunc(Number(page)) || 1) - 1) * size;
      return mongoIds({ data: rows.slice(from, from + size), total: rows.length, plants: list });
    }));
  }

  /** The policies as an Excel sheet: the file to fill in, or to change and upload back */
  @Get('export')
  @RequirePermission(STOCK_READ)
  async export(@Auth() who: Principal, @Res() res: Response) {
    const rows = await read(this.db, who, (ctx) => this.policies.list(ctx, companiesWith(who, [STOCK_READ])));
    await sendXlsx(res, 'PlanningPolicies.xlsx', COLUMNS, rows, { sheetName: 'Planning policies' });
  }

  /** The sheet uploaded back: all of it or none of it (the service refuses the file, naming each bad row) */
  @Post('import')
  @HttpCode(200)
  @RequirePermission(STOCK_UPDATE)
  @UseInterceptors(FileInterceptor('file', MAX_FILE))
  async import(@Auth() who: Principal, @UploadedFile() file: { buffer: Buffer } | undefined) {
    if (!file) throw new CompatError(400, 'Choose the Excel file');
    const rows = await readXlsxRows(file.buffer);
    const done = await run(this.db, who, async (ctx) => this.policies.importRows(ctx, who, (await defaultOrg(ctx)).companyId, rows));
    return oldOk(`${done.saved} saved, ${done.skipped} unchanged`, done);
  }

  /** ?itemType, search: the bought items a policy can be for, first matches only (the masters run to thousands) */
  @Get('items')
  @RequirePermission([STOCK_READ, 'supplier_read'])
  async items(@Auth() who: Principal, @Query('itemType') itemType?: string, @Query('search') search?: string) {
    return oldOk('Items', await read(this.db, who, async (ctx) => {
      const q = text(search).trim();
      const rows = await ctx.tx.select({ id: items.id, code: items.code, name: items.name, uom: items.stockUom }).from(items)
        .where(and(eq(items.status, 1), eq(items.hasVariants, false), eq(items.itemType, text(itemType)), q ? or(ilike(items.name, likeText(q)), ilike(items.code, likeText(q))) : undefined)).orderBy(asc(items.name)).limit(FOUND);
      return mongoIds(rows);
    }));
  }

  /** A policy from its start date: the first of its kind, a correction on that row's start day, or a new version */
  @Post()
  @RequirePermission(STOCK_UPDATE)
  async save(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Planning policy saved', await run(this.db, who, async (ctx) => {
      const { companyId } = await defaultOrg(ctx);
      return mongoIds(await this.policies.save(ctx, who, {
        companyId, plantId: await optionalIdIn(ctx.tx, plants, body?.plantId || null, 'Plant not found'), itemId: await optionalIdIn(ctx.tx, items, body?.itemId || null, 'Item not found'), itemType: text(body?.itemType) || null,
        buyingType: body?.buyingType, reorderPoint: figure(body?.reorderPoint), reorderQty: figure(body?.reorderQty), maxStock: figure(body?.maxStock), lotSizing: body?.lotSizing, reviewMethod: body?.reviewMethod, reviewDays: figure(body?.reviewDays), safetyStock: figure(body?.safetyStock), leadTimeDays: figure(body?.leadTimeDays), bufferDays: figure(body?.bufferDays), moq: figure(body?.moq), packMultiple: figure(body?.packMultiple),
        preferredSupplierId: await optionalIdIn(ctx.tx, suppliers, body?.preferredSupplierId || null, 'Supplier not found'), autoRequisition: body?.autoRequisition === true, effectiveFrom: body?.effectiveFrom, effectiveTo: body?.effectiveTo,
      }));
    }));
  }

  @Delete(':id')
  @RequirePermission(STOCK_UPDATE)
  async remove(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Planning policy removed', await run(this.db, who, async (ctx) => {
      await this.policies.remove(ctx, who, await platformId(ctx.tx, materialPlanningPolicies, id, 'Policy not found (removed in the meantime?). Reload the page.'));
      return null;
    }));
  }
}
