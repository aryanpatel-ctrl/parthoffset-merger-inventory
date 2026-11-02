import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { CategoriesService, CategoryInput } from './categories.service';
import { ClientInput, ClientsService } from './clients.service';
import { OrderModesService } from './order-modes.service';
import { PaperTypeInput, PaperTypesService } from './paper-types.service';
import { ProductInput, ProductsService, ProductUpdate } from './products.service';

type ListQuery = { q?: string; status?: string; page?: string; limit?: string };
type StatusBody = { status: number; reason?: string };
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** The order flow's masters: paper types, categories, order modes, clients and products (tenant-wide) */
@Controller('admin')
export class OrderMastersController {
  constructor(
    private readonly db: DbService,
    private readonly paperTypes: PaperTypesService,
    private readonly categories: CategoriesService,
    private readonly orderModes: OrderModesService,
    private readonly clients: ClientsService,
    private readonly products: ProductsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  // Paper types

  @Get('paper-types')
  @RequirePermission('paperType_read')
  async listPaperTypes(@Auth() who: Principal, @Query() query: ListQuery) {
    return ok('Paper types', await this.run(who, (ctx) => this.paperTypes.list(ctx, query)));
  }

  @Get('paper-types/:id')
  @RequirePermission('paperType_read')
  async getPaperType(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Paper type', await this.run(who, (ctx) => this.paperTypes.get(ctx, id)));
  }

  @Post('paper-types')
  @RequirePermission('paperType_create')
  async createPaperType(@Auth() who: Principal, @Body() body: PaperTypeInput) {
    return ok('Paper type created', await this.run(who, (ctx) => this.paperTypes.create(ctx, body || {})));
  }

  @Patch('paper-types/:id')
  @RequirePermission('paperType_update')
  async updatePaperType(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: PaperTypeInput & { reason?: string }) {
    return ok('Paper type updated', await this.run(who, (ctx) => this.paperTypes.update(ctx, id, body || {})));
  }

  @Post('paper-types/:id/status')
  @RequirePermission('paperType_update')
  async paperTypeStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StatusBody) {
    return ok('Paper type status changed', await this.run(who, (ctx) => this.paperTypes.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  // Categories

  @Get('categories')
  @RequirePermission('category_read')
  async listCategories(@Auth() who: Principal, @Query() query: ListQuery & { paperTypeId?: string }) {
    return ok('Categories', await this.run(who, (ctx) => this.categories.list(ctx, query)));
  }

  @Get('categories/:id')
  @RequirePermission('category_read')
  async getCategory(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Category', await this.run(who, (ctx) => this.categories.get(ctx, id)));
  }

  @Post('categories')
  @RequirePermission('category_create')
  async createCategory(@Auth() who: Principal, @Body() body: CategoryInput) {
    return ok('Category created', await this.run(who, (ctx) => this.categories.create(ctx, body || {})));
  }

  @Patch('categories/:id')
  @RequirePermission('category_update')
  async updateCategory(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: CategoryInput & { reason?: string }) {
    return ok('Category updated', await this.run(who, (ctx) => this.categories.update(ctx, id, body || {})));
  }

  @Post('categories/:id/status')
  @RequirePermission('category_update')
  async categoryStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StatusBody) {
    return ok('Category status changed', await this.run(who, (ctx) => this.categories.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  // Order modes

  @Get('order-modes')
  @RequirePermission('orderMode_read')
  async listOrderModes(@Auth() who: Principal, @Query() query: ListQuery) {
    return ok('Order modes', await this.run(who, (ctx) => this.orderModes.list(ctx, query)));
  }

  @Post('order-modes/standard')
  @RequirePermission('orderMode_create')
  async addStandardOrderModes(@Auth() who: Principal) {
    return ok('Standard order modes added', await this.run(who, (ctx) => this.orderModes.addStandard(ctx)));
  }

  @Get('order-modes/:id')
  @RequirePermission('orderMode_read')
  async getOrderMode(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Order mode', await this.run(who, (ctx) => this.orderModes.get(ctx, id)));
  }

  @Post('order-modes')
  @RequirePermission('orderMode_create')
  async createOrderMode(@Auth() who: Principal, @Body() body: { name?: string }) {
    return ok('Order mode created', await this.run(who, (ctx) => this.orderModes.create(ctx, body || {})));
  }

  @Patch('order-modes/:id')
  @RequirePermission('orderMode_update')
  async updateOrderMode(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { name?: string; reason?: string }) {
    return ok('Order mode updated', await this.run(who, (ctx) => this.orderModes.update(ctx, id, body || {})));
  }

  @Post('order-modes/:id/status')
  @RequirePermission('orderMode_update')
  async orderModeStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StatusBody) {
    return ok('Order mode status changed', await this.run(who, (ctx) => this.orderModes.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  // Clients

  @Get('clients')
  @RequirePermission('client_read')
  async listClients(@Auth() who: Principal, @Query() query: ListQuery) {
    return ok('Clients', await this.run(who, (ctx) => this.clients.list(ctx, query)));
  }

  /** Other active clients with this GSTIN or email (the form warns while typing) */
  @Get('clients/duplicates')
  @RequirePermission('client_read')
  async clientDuplicates(@Auth() who: Principal, @Query() query: { gstin?: string; email?: string; exceptId?: string }) {
    return ok('Duplicates', { warnings: await this.run(who, (ctx) => this.clients.duplicates(ctx, { gstin: query.gstin, email: query.email, exceptId: isUuid(query.exceptId) ? query.exceptId : null })) });
  }

  @Get('clients/next-code')
  @RequirePermission('client_create')
  async nextClientCode(@Auth() who: Principal) {
    return ok('Next client code', { code: await this.run(who, (ctx) => this.clients.nextCode(ctx)) });
  }

  @Get('clients/:id')
  @RequirePermission('client_read')
  async getClient(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Client', await this.run(who, (ctx) => this.clients.get(ctx, id)));
  }

  @Post('clients')
  @RequirePermission('client_create')
  async createClient(@Auth() who: Principal, @Body() body: ClientInput) {
    return ok('Client created', await this.run(who, (ctx) => this.clients.create(ctx, body || {})));
  }

  @Patch('clients/:id')
  @RequirePermission('client_update')
  async updateClient(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ClientInput & { reason?: string }) {
    return ok('Client updated', await this.run(who, (ctx) => this.clients.update(ctx, id, body || {})));
  }

  @Post('clients/:id/status')
  @RequirePermission('client_update')
  async clientStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StatusBody) {
    return ok('Client status changed', await this.run(who, (ctx) => this.clients.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  // Products

  @Get('products')
  @RequirePermission('product_read')
  async listProducts(@Auth() who: Principal, @Query() query: ListQuery & { clientId?: string; categoryId?: string }) {
    return ok('Products', await this.run(who, (ctx) => this.products.list(ctx, query)));
  }

  @Get('products/next-code')
  @RequirePermission('product_create')
  async nextProductCode(@Auth() who: Principal, @Query('categoryId') categoryId?: string) {
    return ok('Next product code', { code: await this.run(who, (ctx) => this.products.nextCode(ctx, categoryId)) });
  }

  @Get('products/rate-gsm-history')
  @RequirePermission('product_read')
  async productRateHistory(@Auth() who: Principal, @Query() query: { productId?: string; page?: string; limit?: string }) {
    return ok('Product rate and GSM history', await this.run(who, (ctx) => this.products.rateHistory(ctx, query)));
  }

  @Get('products/:id')
  @RequirePermission('product_read')
  async getProduct(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Product', await this.run(who, (ctx) => this.products.get(ctx, id)));
  }

  @Post('products')
  @RequirePermission('product_create')
  async createProduct(@Auth() who: Principal, @Body() body: ProductInput) {
    return ok('Product created', await this.run(who, (ctx) => this.products.create(ctx, body || {})));
  }

  @Patch('products/:id')
  @RequirePermission('product_update')
  async updateProduct(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ProductUpdate) {
    // Over HTTP a change is always made in the product master; the order flow calls the service with its own origin
    return ok('Product updated', await this.run(who, (ctx) => this.products.update(ctx, id, body || {})));
  }

  /** The product's finished goods item, made now when it has none yet (decision 6: one per product) */
  @Post('products/:id/finished-item')
  @RequirePermission('product_update')
  async finishedItem(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Finished goods item', await this.run(who, (ctx) => this.products.finishedItem(ctx, id)));
  }

  @Post('products/:id/status')
  @RequirePermission('product_update')
  async productStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StatusBody) {
    return ok('Product status changed', await this.run(who, (ctx) => this.products.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }
}
