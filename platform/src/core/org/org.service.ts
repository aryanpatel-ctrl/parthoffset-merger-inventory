import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { companies, plants, storageLocations } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../domain-error';

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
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
    const gstin = input.gstin?.trim().toUpperCase() || null;
    if (gstin && !GSTIN.test(gstin)) throw new DomainError(`Not a valid GSTIN: ${gstin}`, 422);
    if (input.fyStartMonth !== undefined && !(Number.isInteger(input.fyStartMonth) && input.fyStartMonth >= 1 && input.fyStartMonth <= 12)) {
      throw new DomainError('The financial year start month is 1 to 12', 422);
    }
    if (input.timeZone) {
      try { new Intl.DateTimeFormat('en', { timeZone: input.timeZone }); } catch { throw new DomainError(`Unknown time zone ${input.timeZone}`, 422); }
    }
    const [row] = await uniqueOr(ctx.tx.insert(companies).values({
      tenantId: ctx.tenantId, code: input.code, name: input.name.trim(), legalName: input.legalName?.trim() || null, gstin,
      stateCode: gstin ? gstin.slice(0, 2) : null, ...(input.timeZone ? { timeZone: input.timeZone } : {}),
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

  async createStorageLocation(ctx: Ctx, input: { plantId: string; code: string; name: string; kind?: string }) {
    checkCode(input.code, 'Storage location');
    const kinds = ['store', 'quarantine', 'production', 'scrap', 'transit'];
    const kind = input.kind || 'store';
    if (!kinds.includes(kind)) throw new DomainError(`Storage location kind is one of: ${kinds.join(', ')}`, 422);
    const [plant] = await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.id, input.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    const [row] = await uniqueOr(ctx.tx.insert(storageLocations).values({ tenantId: ctx.tenantId, plantId: input.plantId, code: input.code, name: input.name.trim(), kind }).returning(),
      `This plant already has a storage location ${input.code}`);
    await this.audit.record(ctx, { docType: 'STORAGE_LOCATION', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: row.code }, { field: 'plantId', from: null, to: row.plantId }] });
    return row;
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
