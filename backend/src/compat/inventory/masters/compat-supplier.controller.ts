import { PARTY_PICKERS, pickedParties, pickerList } from './pick';
import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '../../../core/authz/authz';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { priceLists, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { SuppliersService } from '../../../modules/masters/suppliers.service';
import { CompatController, oldOk } from '../../compat-http';
import { LEGACY_ID, legacyId, platformIds } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { idIn, optionalIdIn, read, run } from '../shared';
import { byItemTypes, partyDropdown, partyPage, PartyRole } from './master-pages';
import { sql } from 'drizzle-orm';
import { DomainError } from '../../../core/domain-error';
import { OperationTypesService } from '../../../modules/masters/operation-types.service';
import { duplicateCandidates, supplierRecords } from './masters-reader';
import { consentWanted, findDuplicates, oldSupplier, statusChange, supplierInput, SupplierRecord } from './old-masters';

/** A supplier body's default Price List as the platform's id (the screens keep it as theirs) */
const withPriceList = async <T extends { defaultPriceListId?: string | null }>(ctx: Ctx, input: T): Promise<T> =>
  (input.defaultPriceListId ? { ...input, defaultPriceListId: await optionalIdIn(ctx.tx, priceLists, input.defaultPriceListId, 'Price list not found (removed in the meantime?). Reload the page.') } : input);

type Body = Record<string, unknown>;

/** The list's ?role (the Supplier screen's tabs): material (as before, and the pickers' default), tooling, job_work, or all */
const roleAsked = (v: unknown): PartyRole => {
  const r = String(v ?? '').trim().toLowerCase();
  if (r === 'all') return null;
  return r === 'tooling' || r === 'job_work' ? r : 'material';
};

/** A job worker's processes run for us and open Subcontracting Orders (the Job Workers list's, now on the Supplier screen) */
const jobWorkOf = async (ctx: Ctx, ids: string[], opTypes: OperationTypesService) => {
  if (!ids.length) return new Map<string, { processes: string[]; openOrders: number }>();
  const rows = (await ctx.tx.execute<{ id: string; ops: string[] | null; open: number }>(sql`
    select s.id,
      (select array(select distinct x from (
        select unnest(m.operation_kinds) as x from machines m where m.supplier_id = s.id and m.outside
        union select c.operation from operation_cards c where c.supplier_id = s.id) u)) as ops,
      (select count(*)::int from subcontracting_orders o join documents d on d.id = o.id where o.supplier_id = s.id and d.status not in ('cancelled', 'closed', 'completed')) as open
    from suppliers s where s.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)).rows;
  const kinds = await opTypes.catalogue(ctx);
  return new Map(rows.map((r) => [r.id, { processes: (r.ops ?? []).map((o) => (kinds.has(o) ? kinds.label(o) : o)).sort(), openOrders: Number(r.open) }]));
};

/** Job work taken off a supplier that still has open Subcontracting Orders: refused, with why */
const assertJobWorkKept = async (ctx: Ctx, id: string, before: { name: string; roles: string[] }, roles: unknown) => {
  if (!Array.isArray(roles) || !before.roles.includes('job_work') || roles.map(String).includes('job_work')) return;
  const [{ open }] = (await ctx.tx.execute<{ open: number }>(sql`
    select count(*)::int as open from subcontracting_orders o join documents d on d.id = o.id where o.supplier_id = ${id} and d.status not in ('cancelled', 'closed', 'completed')`)).rows;
  if (Number(open) > 0) throw new DomainError(`${before.name} has ${open} open Subcontracting Order${Number(open) === 1 ? '' : 's'}: finish or close ${Number(open) === 1 ? 'it' : 'them'} before taking job work off`, 422);
};

/** A supplier as the current app answers it (the whole record, who made it populated) */
export const supplierAnswer = async (ctx: Ctx, id: string, map: (r: SupplierRecord, createdBy: Parameters<typeof oldSupplier>[1]) => Record<string, unknown> = oldSupplier) => {
  const [x] = await supplierRecords(ctx, [id]);
  return map(x.record, x.createdBy);
};

/**
 * A supplier edit as the current app's PUT /:id: the fields sent (SuppliersService.update; an edit that leaves a
 * field out keeps it), the WhatsApp consent ticked or not, and a status sent (statusChange: the list's Cancel
 * { status: 3, cancelReason } and the form's Inactive deactivate with the reason, a Revoke reactivates)
 */
export const editParty = async (ctx: Ctx, svc: SuppliersService, id: string, body: Body, fields: Record<string, unknown>) => {
  const before = await svc.get(ctx, id);
  if (Object.keys(fields).length) await svc.update(ctx, id, fields);
  const consent = consentWanted(body);
  if (consent !== undefined && consent !== (before.whatsappConsent?.given === true)) await svc.setWhatsappConsent(ctx, id, consent);
  const change = statusChange(body);
  if (change && change.to !== before.status) await svc.setStatus(ctx, id, change.to, change.reason ?? undefined);
};

/**
 * The Supplier master as the current app's /admin/supplier routes (main:backend/modules/master/routes/supplier.routes.js),
 * on the platform's supplier master (suppliers with the role material). Rights: the platform's supplier_read /
 * supplier_create / supplier_update; the current app let any signed-in user read the list, /dropdown, /by-item-types,
 * /next-code and /check-duplicates: on the platform they need supplier_read (next-code: supplier_create).
 * Not as the current app: a supplier's code can't change; no delete (deactivated, status 0, with the reason).
 */
@CompatController('supplier')
export class CompatSupplierController {
  constructor(private readonly db: DbService, private readonly suppliers: SuppliersService, private readonly opTypes: OperationTypesService) {}

  /** The list; the app shell's preload with supplier_pick only: the active suppliers' names and codes (pickerList) */
  @Get()
  @RequirePermission(PARTY_PICKERS)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = pickerList(who, 'supplier_read', query);
    const page = await read(this.db, who, async (ctx) => {
      const got = await partyPage(ctx, this.suppliers, ask.query, roleAsked(query?.role), oldSupplier);
      // A job worker's processes and open orders, for the Job work tab
      const workers = got.data.filter((r) => Array.isArray(r.roles) && (r.roles as string[]).includes('job_work')).map((r) => r._id);
      const extra = ask.full && workers.length ? await jobWorkOf(ctx, await platformIds(ctx.tx, suppliers, workers, 'Supplier not found'), this.opTypes) : new Map();
      const byLegacy = new Map([...extra.entries()].map(([id, v]) => [legacyId(id), v]));
      return { ...got, data: got.data.map((r) => ({ ...r, ...(byLegacy.get(r._id as string) ?? {}) })) };
    });
    return oldOk('Suppliers fetched successfully', ask.full ? page : { ...page, data: pickedParties(who, page.data) });
  }

  @Get('dropdown')
  @RequirePermission(PARTY_PICKERS)
  async dropdown(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Suppliers fetched for dropdown', pickedParties(who, await read(this.db, who, (ctx) => partyDropdown(ctx, this.suppliers, query, 'material', oldSupplier))));
  }

  @Get('by-item-types')
  @RequirePermission(PARTY_PICKERS)
  async byItemTypes(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Suppliers fetched by item types', pickedParties(who, await read(this.db, who, (ctx) => byItemTypes(ctx, this.suppliers, query, oldSupplier))));
  }

  @Get('next-code')
  @RequirePermission('supplier_create')
  async nextCode(@Auth() who: Principal) {
    return oldOk('Next supplier ID generated successfully', { supplierCode: await read(this.db, who, (ctx) => this.suppliers.nextCode(ctx)) });
  }

  /** Same GSTIN on an active supplier = blocking; same PAN / similar name / phone / email = warning (old-masters.ts) */
  @Post('check-duplicates')
  @HttpCode(200)
  @RequirePermission('supplier_read')
  async checkDuplicates(@Auth() who: Principal, @Body() body: Body) {
    const { excludeId, ...data } = body || {};
    const result = await read(this.db, who, async (ctx) => {
      const except = typeof excludeId === 'string' && LEGACY_ID.test(excludeId) ? excludeId.toLowerCase() : null;
      const others = mongoIds(await duplicateCandidates(ctx, null)).filter((s) => s.id !== except);
      return findDuplicates(data, others);
    });
    return oldOk('Duplicate check', result);
  }

  @Post()
  @RequirePermission('supplier_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Supplier created successfully', await run(this.db, who, async (ctx) => {
      const made = await this.suppliers.create(ctx, await withPriceList(ctx, supplierInput(body || {})));
      if (consentWanted(body || {}) === true) await this.suppliers.setWhatsappConsent(ctx, made.id, true);
      return supplierAnswer(ctx, made.id);
    }));
  }

  @Get(':id')
  @RequirePermission('supplier_read')
  async get(@Auth() who: Principal, @Param('id') rawId: string) {
    return oldOk('Supplier fetched successfully', await read(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, suppliers, rawId, 'Supplier not found');
      return supplierAnswer(ctx, (await this.suppliers.get(ctx, id)).id);
    }));
  }

  @Put(':id')
  @RequirePermission('supplier_update')
  async update(@Auth() who: Principal, @Param('id') rawId: string, @Body() body: Body) {
    return oldOk('Supplier updated successfully', await run(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, suppliers, rawId, 'Supplier not found');
      await assertJobWorkKept(ctx, id, await this.suppliers.get(ctx, id), body?.roles);
      await editParty(ctx, this.suppliers, id, body || {}, await withPriceList(ctx, supplierInput(body || {})) as Record<string, unknown>);
      return supplierAnswer(ctx, id);
    }));
  }
}
