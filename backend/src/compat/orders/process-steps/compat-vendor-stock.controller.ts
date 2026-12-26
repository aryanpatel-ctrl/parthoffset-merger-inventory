import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { VendorStockService } from '../../../modules/process-steps/vendor-stock.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { readAs, runAs } from '../orders-shared';

type Doc = Record<string, unknown>;

/**
 * Our stock kept at tooling vendors (owner 2026-12-26), Process Approval › Stock at vendors: each vendor and kind with
 * what is there (blank plates, die boards, block blanks), its moves, stock added and the count put right. The steps use
 * it at their send and when a remake is our mistake (VendorStockService)
 */
@CompatController('vendor-stock')
export class CompatVendorStockController {
  constructor(private readonly db: DbService, private readonly stock: VendorStockService) {}

  /** Read too by whoever sends stock there: the Stock Transfer and Purchase Order forms' vendors */
  @Get()
  @RequirePermission(['supplier_read', 'printingPlate_read', 'coatingPlate_read', 'dieDrawing_read', 'foils_read', 'emboss_read', 'stock_read', 'purchaseOrder_read'])
  async list(@Auth() who: Principal, @Query() query: Doc) {
    const data = await readAs(this.db, who, async (ctx) => ({
      rows: await this.stock.list(ctx, {
        supplierId: query.supplierId ? await platformId(ctx.tx, suppliers, String(query.supplierId), 'Vendor not found') : undefined,
        kind: query.kind ? String(query.kind) : undefined,
      }),
      vendors: await this.stock.vendors(ctx),
    }));
    return oldOk('Stock at vendors', mongoIds(data));
  }

  @Get(':supplierId/:kind')
  @RequirePermission(['supplier_read', 'printingPlate_read', 'coatingPlate_read', 'dieDrawing_read', 'foils_read', 'emboss_read'])
  async history(@Auth() who: Principal, @Param('supplierId') supplierId: string, @Param('kind') kind: string) {
    const data = await readAs(this.db, who, async (ctx) => this.stock.history(ctx, await platformId(ctx.tx, suppliers, supplierId, 'Vendor not found'), kind));
    return oldOk('Stock at the vendor', mongoIds(data));
  }

  /** Stock of ours put at a vendor: { supplierId, kind, quantity, note } */
  @Post('add')
  @RequirePermission('supplier_update')
  @HttpCode(200)
  async add(@Auth() who: Principal, @Body() body: Doc) {
    const b = body || {};
    const data = await runAs(this.db, who, async (ctx) => this.stock.addByHand(ctx, { ...b, supplierId: await platformId(ctx.tx, suppliers, String(b.supplierId ?? ''), 'Vendor not found') }));
    return oldOk(`${data.stockLabel} at ${data.supplierName}: ${data.balance}`, mongoIds(data));
  }

  /** The count put right: { supplierId, kind, count, note (why it differs) } */
  @Post('count')
  @RequirePermission('supplier_update')
  @HttpCode(200)
  async count(@Auth() who: Principal, @Body() body: Doc) {
    const b = body || {};
    const data = await runAs(this.db, who, async (ctx) => this.stock.count(ctx, { ...b, supplierId: await platformId(ctx.tx, suppliers, String(b.supplierId ?? ''), 'Vendor not found') }));
    return oldOk(`${data.stockLabel} at ${data.supplierName}: ${data.balance}`, mongoIds(data));
  }
}
