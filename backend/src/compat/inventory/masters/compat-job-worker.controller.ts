import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { OperationTypesService } from '../../../modules/masters/operation-types.service';
import { SupplierInput, SuppliersService } from '../../../modules/masters/suppliers.service';
import { parsePaging, paged } from '../../../common/paging';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { listAsk } from '../../orders/production/list-ask';
import { idIn, read, run } from '../shared';

type Body = Record<string, unknown> | undefined;
const FIELDS = ['name', 'phone', 'contactName', 'gstRegistrationType', 'gstin', 'address', 'city', 'state', 'pincode', 'email'] as const;
const inputOf = (b: Body): SupplierInput => {
  const out: Record<string, unknown> = {};
  for (const k of FIELDS) if (b?.[k] !== undefined) out[k] = b[k] === null ? null : String(b[k]);
  return out as SupplierInput;
};

/**
 * Master › Job Workers (owner 2026-12-03): the job workers a step may go Outward to, their own list. Each is a supplier
 * with the job_work role underneath (its challans, orders and GST need one); added new here, or an existing supplier
 * added to the list; made inactive, never deleted. With each, the processes it ran for us (its own place's, its cards').
 * Rights: supplier_read / supplier_create / supplier_update
 *   GET  /job-worker                 the list (the Job Sheet style list's words; its tab's statuses on workerStatus)
 *   GET  /job-worker/suppliers?q=    suppliers not on the list yet (to add one)
 *   POST /job-worker                 a new one { name, phone?, contactName?, gstRegistrationType?, gstin?, address?, city?, state?, pincode?, email? }, or { supplierId } added
 *   PUT  /job-worker/:id             changed
 *   POST /job-worker/:id/status      { status: 1 | 0 }
 */
@CompatController('job-worker')
export class CompatJobWorkerController {
  constructor(private readonly db: DbService, private readonly suppliers: SuppliersService, private readonly opTypes: OperationTypesService) {}

  private async rows(ctx: Ctx, query: Record<string, unknown>) {
    const ask = listAsk(query, 'workerStatus');
    const paging = parsePaging({ page: query.page as string, limit: query.limit as string });
    const statuses = ask.statuses.length ? ask.statuses : ['active'];
    const wanted = [statuses.includes('active') ? 1 : null, statuses.includes('inactive') ? 0 : null].filter((v): v is number => v !== null);
    const q = ask.q?.trim();
    const where = sql`'job_work' = any(s.roles) and s.status in (${sql.join(wanted.map((w) => sql`${w}`), sql`, `)})
      ${q ? sql`and (s.name ilike ${`%${q}%`} or s.code ilike ${`%${q}%`} or coalesce(s.city, '') ilike ${`%${q}%`} or coalesce(s.phone, '') ilike ${`%${q}%`})` : sql``}`;
    const list = (await ctx.tx.execute<Record<string, unknown> & { id: string; ops: string[] | null }>(sql`
      select s.id, s.code, s.name, s.phone, s.contact_name as "contactName", s.gst_registration_type as "gstRegistrationType", s.gstin, s.address, s.city, s.state,
        s.pincode, s.email, s.status,
        (select array(select distinct x from (
          select unnest(m.operation_kinds) as x from machines m where m.supplier_id = s.id and m.outside
          union select c.operation from operation_cards c where c.supplier_id = s.id) u)) as ops,
        (select count(*)::int from subcontracting_orders o join documents d on d.id = o.id where o.supplier_id = s.id and d.status not in ('cancelled', 'closed', 'completed')) as "openOrders"
      from suppliers s where ${where} order by s.name limit ${paging.limit} offset ${paging.offset}`)).rows;
    const [{ total }] = (await ctx.tx.execute<{ total: number }>(sql`select count(*)::int as total from suppliers s where ${where}`)).rows;
    const kinds = await this.opTypes.catalogue(ctx);
    return paged(list.map(({ ops, ...r }) => ({ ...r, processes: (ops ?? []).map((o) => (kinds.has(o) ? kinds.label(o) : o)).sort() })), Number(total), paging);
  }

  @Get()
  @RequirePermission('supplier_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    return oldOk('Job Workers', mongoIds(await read(this.db, who, (ctx) => this.rows(ctx, query))));
  }

  @Get('suppliers')
  @RequirePermission('supplier_read')
  async others(@Auth() who: Principal, @Query('q') q?: string) {
    const out = await read(this.db, who, async (ctx) => (await ctx.tx.execute(sql`
      select id, code, name, city from suppliers where status = 1 and not ('job_work' = any(roles))
      ${q?.trim() ? sql`and (name ilike ${`%${q.trim()}%`} or code ilike ${`%${q.trim()}%`})` : sql``} order by name limit 30`)).rows);
    return oldOk('Suppliers', mongoIds(out));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('supplier_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await run(this.db, who, async (ctx) => {
      if (body?.supplierId) {
        const id = await idIn(ctx.tx, suppliers, body.supplierId, 'Supplier not found');
        const s = await this.suppliers.get(ctx, id);
        if (s.status !== 1) throw new DomainError(`${s.name} is inactive: activate it in Master › Supplier first`, 422);
        return this.suppliers.addRole(ctx, id, 'job_work');
      }
      return this.suppliers.create(ctx, { gstRegistrationType: 'unregistered', ...inputOf(body), roles: ['job_work'] });
    });
    return oldOk(`${made.name} is on the Job Workers list`, mongoIds({ id: made.id, code: made.code, name: made.name }));
  }

  @Put(':id')
  @RequirePermission('supplier_update')
  async update(@Auth() who: Principal, @Param('id') rawId: string, @Body() body: Body) {
    const done = await run(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, suppliers, rawId, 'Job worker not found');
      const before = await this.suppliers.get(ctx, id);
      if (!before.roles.includes('job_work')) throw new DomainError(`${before.name} is not on the Job Workers list`, 422);
      return this.suppliers.update(ctx, id, inputOf(body));
    });
    return oldOk(`${done.name} saved`, mongoIds({ id: done.id, code: done.code, name: done.name }));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('supplier_update')
  async status(@Auth() who: Principal, @Param('id') rawId: string, @Body() body: Body) {
    const done = await run(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, suppliers, rawId, 'Job worker not found');
      return this.suppliers.setStatus(ctx, id, Number(body?.status) === 1 ? 1 : 0, 'Job Workers list');
    });
    return oldOk(`${done.name} is ${done.status === 1 ? 'active' : 'inactive'}`, mongoIds({ id: done.id, name: done.name, status: done.status }));
  }
}
