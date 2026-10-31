import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { ItemInput, ItemsService } from './items.service';
import { SupplierInput, SuppliersService } from './suppliers.service';

/** Items and suppliers (tenant-wide masters) */
@Controller('admin')
export class MastersController {
  constructor(
    private readonly db: DbService,
    private readonly items: ItemsService,
    private readonly suppliers: SuppliersService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('items')
  @RequirePermission('item_read')
  async listItems(@Auth() who: Principal, @Query() query: { type?: string; q?: string; status?: string; page?: string; limit?: string }) {
    return ok('Items', await this.run(who, (ctx) => this.items.list(ctx, query)));
  }

  /**
   * The item pickers on forms (item_pick, every role, lead decision 2026-10-31; the current app's /paper/dropdown and
   * /ink-and-chemical/dropdown were open to anyone signed in): active items' code, name, type and stock unit only, by
   * q (code or name) and type, at most 200 (limit). The full record still needs item_read
   */
  @Get('items/pick')
  @RequirePermission('item_pick')
  async pickItems(@Auth() who: Principal, @Query() query: { q?: string; type?: string; limit?: string }) {
    const page = await this.run(who, (ctx) => this.items.list(ctx, { q: query?.q, type: query?.type, status: '1', page: '1', limit: query?.limit || '50' }));
    return ok('Items', page.data.map((r) => ({ id: r.id, code: r.code, name: r.name, itemType: r.itemType, stockUom: r.stockUom })));
  }

  @Get('items/:id')
  @RequirePermission('item_read')
  async getItem(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Item', await this.run(who, (ctx) => this.items.get(ctx, id)));
  }

  @Post('items')
  @RequirePermission('item_create')
  async createItem(@Auth() who: Principal, @Body() body: ItemInput) {
    return ok('Item created', await this.run(who, (ctx) => this.items.create(ctx, body || {})));
  }

  @Patch('items/:id')
  @RequirePermission('item_update')
  async updateItem(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ItemInput) {
    return ok('Item updated', await this.run(who, (ctx) => this.items.update(ctx, id, body || {})));
  }

  @Post('items/:id/status')
  @RequirePermission('item_update')
  async itemStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status: number; reason?: string }) {
    return ok('Item status changed', await this.run(who, (ctx) => this.items.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  @Get('suppliers')
  @RequirePermission('supplier_read')
  async listSuppliers(@Auth() who: Principal, @Query() query: { q?: string; itemType?: string; role?: string; status?: string; page?: string; limit?: string }) {
    return ok('Suppliers', await this.run(who, (ctx) => this.suppliers.list(ctx, query)));
  }

  /**
   * The supplier pickers on forms (supplier_pick, every role, lead decision 2026-10-31): active suppliers' code and name
   * only, by q and itemType, at most 200 (limit). The full record still needs supplier_read
   */
  @Get('suppliers/pick')
  @RequirePermission('supplier_pick')
  async pickSuppliers(@Auth() who: Principal, @Query() query: { q?: string; itemType?: string; role?: string; limit?: string }) {
    const page = await this.run(who, (ctx) => this.suppliers.list(ctx, { q: query?.q, itemType: query?.itemType, role: query?.role, status: '1', page: '1', limit: query?.limit || '50' }));
    return ok('Suppliers', page.data.map((r) => ({ id: r.id, code: r.code, name: r.name })));
  }

  @Get('suppliers/:id')
  @RequirePermission('supplier_read')
  async getSupplier(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Supplier', await this.run(who, (ctx) => this.suppliers.get(ctx, id)));
  }

  @Post('suppliers')
  @RequirePermission('supplier_create')
  async createSupplier(@Auth() who: Principal, @Body() body: SupplierInput) {
    return ok('Supplier created', await this.run(who, (ctx) => this.suppliers.create(ctx, body || {})));
  }

  @Patch('suppliers/:id')
  @RequirePermission('supplier_update')
  async updateSupplier(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: SupplierInput) {
    return ok('Supplier updated', await this.run(who, (ctx) => this.suppliers.update(ctx, id, body || {})));
  }

  @Post('suppliers/:id/status')
  @RequirePermission('supplier_update')
  async supplierStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status: number; reason?: string }) {
    return ok('Supplier status changed', await this.run(who, (ctx) => this.suppliers.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  @Post('suppliers/:id/whatsapp-consent')
  @RequirePermission('supplier_update')
  async whatsappConsent(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { given: boolean }) {
    return ok('WhatsApp consent saved', await this.run(who, (ctx) => this.suppliers.setWhatsappConsent(ctx, id, body?.given === true)));
  }
}
