import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { companies, plants, storageLocations } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../domain-error';
import { LOCATION_KIND_LIST, LOCATION_KINDS } from './location-kinds';
import { normaliseGstin, stateCodeOf } from '../tax/gstin';

const CODE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;

const checkCode = (code: string, what: string) => {
  if (!CODE.test(code)) throw new DomainError(`${what} code: capital letters, digits, - or _, up to 20 characters ("${code}")`, 422);
};
/** A duplicate code (unique index) as a clear refusal */
const uniqueOr = async <T>(work: Promise<T>, message: string): Promise<T> => {
  try {
    return await work;
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string }).cause?.code || (e as { code?: string }).code;
    if (code === '23505') throw new DomainError(message, 409);
    throw e;
  }
};

/**
 * Organisation levels: companies (legal entities) → plants → storage locations. Created with their change document;
 * the GSTIN's first two digits give the company's state.
 */
@Injectable()
export class OrgService {
  constructor(private readonly audit: AuditService) {}

  async createCompany(ctx: Ctx, input: { code: string; name: string; legalName?: string; gstin?: string; timeZone?: string; fyStartMonth?: number }) {
    checkCode(input.code, 'Company');
    const gstin = input.gstin?.trim() ? normaliseGstin(input.gstin) : null;
    if (input.fyStartMonth !== undefined && !(Number.isInteger(input.fyStartMonth) && input.fyStartMonth >= 1 && input.fyStartMonth <= 12)) {
      throw new DomainError('The financial year start month is 1 to 12', 422);
    }
    if (input.timeZone) {
      try { new Intl.DateTimeFormat('en', { timeZone: input.timeZone }); } catch { throw new DomainError(`Unknown time zone ${input.timeZone}`, 422); }
    }
    const [row] = await uniqueOr(ctx.tx.insert(companies).values({
      tenantId: ctx.tenantId, code: input.code, name: input.name.trim(), legalName: input.legalName?.trim() || null, gstin,
      stateCode: gstin ? stateCodeOf(gstin) : null, ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      ...(input.fyStartMonth ? { fyStartMonth: input.fyStartMonth } : {}),
    }).returning(), `A company with code ${input.code} already exists`);
    await this.audit.record(ctx, { docType: 'COMPANY', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: row.code }, { field: 'name', from: null, to: row.name }] });
    return row;
  }

  async createPlant(ctx: Ctx, input: { companyId: string; code: string; name: string; address?: string }) {
    checkCode(input.code, 'Plant');
    const [company] = await ctx.tx.select({ id: companies.id }).from(companies).where(eq(companies.id, input.companyId)).limit(1);
    if (!company) throw new DomainError('Company not found', 404);
    const [row] = await uniqueOr(ctx.tx.insert(plants).values({ tenantId: ctx.tenantId, companyId: input.companyId, code: input.code, name: input.name.trim(), address: input.address?.trim() || null }).returning(),
      `A plant with code ${input.code} already exists`);
    await this.audit.record(ctx, { docType: 'PLANT', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: row.code }, { field: 'companyId', from: null, to: row.companyId }] });
    return row;
  }

  /**
   * A storage location of a plant (kinds: core/org/location-kinds). A job worker's place (vendor) names its supplier
   * (the masters check it is a job worker); one work in process per plant, one place per job worker and plant
   */
  async createStorageLocation(ctx: Ctx, input: { plantId: string; code: string; name: string; kind?: string; supplierId?: string | null }) {
    checkCode(input.code, 'Storage location');
    const kind = input.kind || 'store';
    if (!(LOCATION_KIND_LIST as string[]).includes(kind)) throw new DomainError(`Storage location kind is one of: ${LOCATION_KIND_LIST.join(', ')}`, 422);
    if ((kind === 'vendor') !== !!input.supplierId) throw new DomainError(kind === 'vendor' ? 'A job worker\'s place names its supplier' : 'Only a job worker\'s place (vendor) names a supplier', 422);
    const [plant] = await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.id, input.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    if (kind === 'wip' || kind === 'vendor') {
      const [other] = await ctx.tx.select({ code: storageLocations.code }).from(storageLocations).where(and(
        eq(storageLocations.plantId, plant.id), eq(storageLocations.kind, kind), eq(storageLocations.status, 1),
        kind === 'vendor' ? eq(storageLocations.supplierId, input.supplierId as string) : undefined,
      )).limit(1);
      if (other) throw new DomainError(`This plant already has its ${kind === 'wip' ? 'work in process' : 'place for that job worker'} (${other.code})`, 409);
    }
    const [row] = await uniqueOr(ctx.tx.insert(storageLocations).values({
      tenantId: ctx.tenantId, plantId: input.plantId, code: input.code, name: input.name.trim(), kind, supplierId: input.supplierId ?? null,
    }).returning(), `This plant already has a storage location ${input.code}`);
    await this.audit.record(ctx, { docType: 'STORAGE_LOCATION', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: row.code }, { field: 'plantId', from: null, to: row.plantId }] });
    return row;
  }

  /** A free code for a place made by the platform: the one wanted, else with -2, -3 … */
  private async freeCode(ctx: Ctx, plantId: string, wanted: string) {
    const used = new Set((await ctx.tx.select({ code: storageLocations.code }).from(storageLocations).where(eq(storageLocations.plantId, plantId))).map((r) => r.code));
    const base = wanted.replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'LOC';
    for (let n = 1; n < 100; n += 1) { const code = n === 1 ? base : `${base}-${n}`; if (!used.has(code)) return code; }
    throw new DomainError(`No free storage location code like ${base}`, 409);
  }

  /** The plant's work in process (one per plant), made the first time a manufacturing document needs it */
  async wipOf(ctx: Ctx, plantId: string) {
    const [found] = await ctx.tx.select().from(storageLocations).where(and(eq(storageLocations.plantId, plantId), eq(storageLocations.kind, 'wip'), eq(storageLocations.status, 1))).limit(1);
    if (found) return found;
    return this.createStorageLocation(ctx, { plantId, code: await this.freeCode(ctx, plantId, 'WIP'), name: LOCATION_KINDS.wip, kind: 'wip' });
  }

  /** A job worker's place at the plant (one per job worker and plant), made the first time it is needed */
  async vendorPlaceOf(ctx: Ctx, plantId: string, supplier: { id: string; code: string; name: string }) {
    const [found] = await ctx.tx.select().from(storageLocations).where(and(
      eq(storageLocations.plantId, plantId), eq(storageLocations.kind, 'vendor'), eq(storageLocations.supplierId, supplier.id), eq(storageLocations.status, 1),
    )).limit(1);
    if (found) return found;
    return this.createStorageLocation(ctx, { plantId, code: await this.freeCode(ctx, plantId, `JW-${supplier.code.toUpperCase()}`), name: `${supplier.name} (job work)`, kind: 'vendor', supplierId: supplier.id });
  }

  /** Companies with their plants and storage locations */
  async structure(ctx: Ctx) {
    const [cs, ps, ls] = await Promise.all([
      ctx.tx.select().from(companies).orderBy(asc(companies.code)),
      ctx.tx.select().from(plants).orderBy(asc(plants.code)),
      ctx.tx.select().from(storageLocations).orderBy(asc(storageLocations.code)),
    ]);
    return cs.map((c) => ({
      ...c,
      plants: ps.filter((p) => p.companyId === c.id).map((p) => ({ ...p, storageLocations: ls.filter((l) => l.plantId === p.id) })),
    }));
  }
}
