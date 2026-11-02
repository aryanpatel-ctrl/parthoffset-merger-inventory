import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission, SignedIn } from '../auth/auth.guard';
import { OPERATION_KIND_LIST, OPERATION_KINDS } from './domain/operations';
import { MaterialRuleInput, MaterialRulesService } from './material-rules.service';
import { RoutingInput, RoutingsService } from './routings.service';

/** Routings, the operations jobs run through and their material rules (manufacturing masters); a routing's own plant's right on writes */
@Controller('admin')
export class RoutingsController {
  constructor(
    private readonly db: DbService,
    private readonly routings: RoutingsService,
    private readonly materialRules: MaterialRulesService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The fixed list of operations, in the floor's order (for the machines' and routings' forms): a code list like the units, no company's data */
  @Get('operation-kinds')
  @SignedIn()
  operationKinds() {
    return ok('Operations', OPERATION_KIND_LIST.map((code) => ({ code, ...OPERATION_KINDS[code] })));
  }

  @Get('routings')
  @RequirePermission('routing_read')
  async list(@Auth() who: Principal, @Query() query: { plantId?: string; categoryId?: string; productId?: string; status?: string; page?: string; limit?: string }) {
    return ok('Routings', await this.run(who, (ctx) => this.routings.list(ctx, query)));
  }

  /** The routing a job takes: its product's own, else its category's, at its plant (null when none) */
  @Get('routings/for-job')
  @RequirePermission('routing_read')
  async forJob(@Auth() who: Principal, @Query() query: { plantId: string; categoryId: string; productId?: string }) {
    return ok('Routing', await this.run(who, (ctx) => this.routings.forJob(ctx, query)));
  }

  @Get('routings/:id')
  @RequirePermission('routing_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Routing', await this.run(who, (ctx) => this.routings.get(ctx, id)));
  }

  @Post('routings')
  @RequirePermission('routing_create')
  async create(@Auth() who: Principal, @Body() body: RoutingInput) {
    return ok('Routing created', await this.run(who, (ctx) => this.routings.create(ctx, who, body || {})));
  }

  @Patch('routings/:id')
  @RequirePermission('routing_update')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: RoutingInput) {
    return ok('Routing updated', await this.run(who, (ctx) => this.routings.update(ctx, who, id, body || {})));
  }

  @Post('routings/:id/status')
  @RequirePermission('routing_update')
  async status(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status: number; reason?: string }) {
    return ok('Routing status changed', await this.run(who, (ctx) => this.routings.setStatus(ctx, who, id, Number(body?.status), body?.reason)));
  }

  @Get('material-rules')
  @RequirePermission('materialRule_read')
  async listRules(@Auth() who: Principal, @Query() query: { operation?: string; status?: string }) {
    return ok('Material rules', await this.run(who, (ctx) => this.materialRules.list(ctx, query)));
  }

  @Get('material-rules/:id')
  @RequirePermission('materialRule_read')
  async getRule(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Material rule', await this.run(who, (ctx) => this.materialRules.get(ctx, id)));
  }

  @Post('material-rules')
  @RequirePermission('materialRule_create')
  async createRule(@Auth() who: Principal, @Body() body: MaterialRuleInput) {
    return ok('Material rule created', await this.run(who, (ctx) => this.materialRules.create(ctx, body || {})));
  }

  @Patch('material-rules/:id')
  @RequirePermission('materialRule_update')
  async updateRule(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: MaterialRuleInput) {
    return ok('Material rule updated', await this.run(who, (ctx) => this.materialRules.update(ctx, id, body || {})));
  }

  @Post('material-rules/:id/status')
  @RequirePermission('materialRule_update')
  async ruleStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status: number; reason?: string }) {
    return ok('Material rule status changed', await this.run(who, (ctx) => this.materialRules.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }
}
