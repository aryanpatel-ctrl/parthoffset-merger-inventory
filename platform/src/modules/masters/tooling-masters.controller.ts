import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { can, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission, RightInService } from '../auth/auth.guard';
import { TOOL_KINDS, ToolKind, toolKindOf } from './domain/production-masters';
import { MachineInput, MachinesService } from './machines.service';
import { ToolInput, ToolsService } from './tools.service';

type Action = 'create' | 'read' | 'update';

/** The right for one kind of tool: the current app's own (offsetDie_create, embossBlock_read, foilsBlock_update …) */
export const toolRight = (kind: ToolKind, action: Action) => `${TOOL_KINDS[kind].right}_${action}`;

const allow = (who: Principal, kind: ToolKind, action: Action) => {
  const permission = toolRight(kind, action);
  if (!can(who, permission)) throw new ForbiddenException(`You do not have the right to do this (${permission})`);
};

type ListQuery = { q?: string; status?: string; page?: string; limit?: string };

/** The tools' routes name no right: it is the tool kind's, checked here by allow */
const KIND_RIGHT = "the tool kind's own right: offsetDie_read, embossBlock_create, foilsBlock_update … (allow)";

/** Machines and reusable tools (tenant-wide masters) */
@Controller('admin')
export class ToolingMastersController {
  constructor(
    private readonly db: DbService,
    private readonly machines: MachinesService,
    private readonly tools: ToolsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('machines')
  @RequirePermission('machine_read')
  async listMachines(@Auth() who: Principal, @Query() query: ListQuery & { machineType?: string }) {
    return ok('Machines', await this.run(who, (ctx) => this.machines.list(ctx, query)));
  }

  @Get('machines/:id')
  @RequirePermission('machine_read')
  async getMachine(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Machine', await this.run(who, (ctx) => this.machines.get(ctx, id)));
  }

  @Post('machines')
  @RequirePermission('machine_create')
  async createMachine(@Auth() who: Principal, @Body() body: MachineInput) {
    return ok('Machine created', await this.run(who, (ctx) => this.machines.create(ctx, body || {})));
  }

  @Patch('machines/:id')
  @RequirePermission('machine_update')
  async updateMachine(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: MachineInput) {
    return ok('Machine updated', await this.run(who, (ctx) => this.machines.update(ctx, id, body || {})));
  }

  @Post('machines/:id/status')
  @RequirePermission('machine_update')
  async machineStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status: number; reason?: string }) {
    return ok('Machine status changed', await this.run(who, (ctx) => this.machines.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  /** ?kind=offset_die; without a kind, the kinds the user may read */
  @Get('tools')
  @RightInService(KIND_RIGHT)
  async listTools(@Auth() who: Principal, @Query() query: ListQuery & { kind?: string; clientId?: string; productId?: string }) {
    if (query.kind) allow(who, toolKindOf(query.kind), 'read');
    const readable = (Object.keys(TOOL_KINDS) as ToolKind[]).filter((k) => can(who, toolRight(k, 'read')));
    if (!readable.length) throw new ForbiddenException(`You do not have the right to do this (${toolRight('offset_die', 'read')})`);
    return ok('Tools', await this.run(who, (ctx) => this.tools.list(ctx, { ...query, kinds: readable })));
  }

  @Get('tools/:id')
  @RightInService(KIND_RIGHT)
  async getTool(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Tool', await this.run(who, async (ctx) => {
      const tool = await this.tools.get(ctx, id);
      allow(who, tool.kind, 'read');
      return tool;
    }));
  }

  @Post('tools')
  @RightInService(KIND_RIGHT)
  async createTool(@Auth() who: Principal, @Body() body: ToolInput) {
    allow(who, toolKindOf(body?.kind), 'create');
    return ok('Tool created', await this.run(who, (ctx) => this.tools.create(ctx, body || {})));
  }

  @Patch('tools/:id')
  @RightInService(KIND_RIGHT)
  async updateTool(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ToolInput) {
    return ok('Tool updated', await this.run(who, async (ctx) => {
      allow(who, (await this.tools.get(ctx, id)).kind, 'update');
      return this.tools.update(ctx, id, body || {});
    }));
  }

  @Post('tools/:id/status')
  @RightInService(KIND_RIGHT)
  async toolStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status: number; reason?: string }) {
    return ok('Tool status changed', await this.run(who, async (ctx) => {
      allow(who, (await this.tools.get(ctx, id)).kind, 'update');
      return this.tools.setStatus(ctx, id, Number(body?.status), body?.reason);
    }));
  }
}
