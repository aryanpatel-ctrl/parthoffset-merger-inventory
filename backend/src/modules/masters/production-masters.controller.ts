import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { can, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RightInService } from '../auth/auth.guard';
import { PROCESS_OPTION_KINDS, ProcessOptionInput, ProcessOptionKind, ProcessOptionsService } from './process-options.service';

/**
 * The right for one kind of option: the current app's own (coating_create, lamination_read …). It depends on the
 * option's kind, so the routes name none (@RightInService) and each checks it here
 */
const allow = (who: Principal, kind: string, action: 'create' | 'read' | 'update') => {
  const permission = `${kind}_${action}`;
  if (!can(who, permission)) throw new ForbiddenException(`You do not have the right to do this (${permission})`);
};

/** What the routes check (@RightInService): the option kind's right, by allow */
const KIND_RIGHT = "the option kind's own right: coating_read, lamination_create, binding_update … (allow)";

/** Production options: coatings, laminations, bindings, pestings (tenant-wide) */
@Controller('admin/process-options')
export class ProductionMastersController {
  constructor(
    private readonly db: DbService,
    private readonly options: ProcessOptionsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** ?kind=coating; without a kind, the kinds the user may read */
  @Get()
  @RightInService(KIND_RIGHT)
  async list(@Auth() who: Principal, @Query() query: { kind?: string; q?: string; status?: string; page?: string; limit?: string }) {
    if (query.kind) allow(who, query.kind, 'read');
    else if (!Object.keys(PROCESS_OPTION_KINDS).some((k) => can(who, `${k}_read`))) throw new ForbiddenException('You do not have the right to do this (coating_read)');
    const readable = Object.keys(PROCESS_OPTION_KINDS).filter((k) => can(who, `${k}_read`));
    return ok('Process options', await this.run(who, async (ctx) => {
      const page = await this.options.list(ctx, query);
      return query.kind ? page : { ...page, data: page.data.filter((r) => readable.includes(r.kind)) };
    }));
  }

  @Get(':id')
  @RightInService(KIND_RIGHT)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Process option', await this.run(who, async (ctx) => {
      const option = await this.options.get(ctx, id);
      allow(who, option.kind, 'read');
      return option;
    }));
  }

  @Post()
  @RightInService(KIND_RIGHT)
  async create(@Auth() who: Principal, @Body() body: ProcessOptionInput) {
    if (typeof body?.kind === 'string' && body.kind in PROCESS_OPTION_KINDS) allow(who, body.kind, 'create');
    return ok('Process option created', await this.run(who, (ctx) => this.options.create(ctx, body || {})));
  }

  @Patch(':id')
  @RightInService(KIND_RIGHT)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ProcessOptionInput) {
    return ok('Process option updated', await this.run(who, async (ctx) => {
      allow(who, (await this.options.get(ctx, id)).kind as ProcessOptionKind, 'update');
      return this.options.update(ctx, id, body || {});
    }));
  }

  @Post(':id/status')
  @RightInService(KIND_RIGHT)
  async setStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status: number; reason?: string }) {
    return ok('Process option status changed', await this.run(who, async (ctx) => {
      allow(who, (await this.options.get(ctx, id)).kind as ProcessOptionKind, 'update');
      return this.options.setStatus(ctx, id, Number(body?.status), body?.reason);
    }));
  }
}
