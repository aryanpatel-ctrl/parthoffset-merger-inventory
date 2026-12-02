import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { STOCK_ENTRY_PURPOSES, stockEntryTypes } from '../../db/schema';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';

export type StockEntryPurpose = (typeof STOCK_ENTRY_PURPOSES)[number];
/** ERPNext's words for each purpose (Stock Entry Type › Purpose), and the standard type's name */
export const PURPOSE_WORDS: Record<StockEntryPurpose, string> = {
  material_issue: 'Material Issue',
  material_receipt: 'Material Receipt',
  material_transfer: 'Material Transfer',
  material_transfer_for_manufacture: 'Material Transfer for Manufacture',
  material_consumption_for_manufacture: 'Material Consumption for Manufacture',
  manufacture: 'Manufacture',
  repack: 'Repack',
  send_to_subcontractor: 'Send to Subcontractor',
};
/**
 * Where each purpose's stock is posted (ERPNext posts every one through a Stock Entry; here the documents that already
 * do it keep doing it, under their type): the Stock Entry itself for Material Receipt, Material Issue and Repack
 */
export const PURPOSE_POSTED_BY: Record<StockEntryPurpose, string> = {
  material_issue: 'Stock Entry', material_receipt: 'Stock Entry', repack: 'Stock Entry',
  material_transfer: 'Stock Transfer (Inventory › Stock Transfer; a store → floor top-up too)',
  material_transfer_for_manufacture: 'Material Issue against a job\'s MR',
  material_consumption_for_manufacture: 'Operation Card entries (material used at a step)',
  manufacture: 'Production Receipt',
  send_to_subcontractor: 'Job Work Challan',
};
/** The purposes a Stock Entry is made for on its own */
export const OWN_ENTRY_PURPOSES: readonly StockEntryPurpose[] = ['material_receipt', 'material_issue', 'repack'];
const TYPE = 'STOCK_ENTRY_TYPE';

export const purposeOf = (value: unknown): StockEntryPurpose => {
  const v = textOf(value).toLowerCase().replace(/\s+/g, '_');
  const hit = STOCK_ENTRY_PURPOSES.find((p) => p === v || PURPOSE_WORDS[p].toLowerCase().replace(/\s+/g, '_') === v);
  if (!hit) throw new DomainError(`The purpose is one of ERPNext's: ${Object.values(PURPOSE_WORDS).join(', ')}`, 422);
  return hit;
};

export interface StockEntryTypeInput { name?: unknown; purpose?: unknown; reason?: unknown }

/**
 * Master › Stock Entry Types (ERPNext: Stock Entry Type; 0230): a name and one of ERPNext's eight purposes. The standard
 * type of each purpose (ERPNext's name) is always there (made for a new company group the first time it is needed:
 * standard_stock_entry_type, 0233), keeps its name and purpose and stays active. More types may be added for a purpose
 * ("Reel to Sheets" for Repack); a type's purpose changes only while no document has it. Made inactive, never deleted.
 * Rights at the routes: stockEntryType_read, _create, _update
 */
@Injectable()
export class StockEntryTypesService {
  constructor(private readonly audit: AuditService) {}

  /** The standard type of every purpose, made when missing */
  async ensureStandard(ctx: Ctx) {
    for (const p of STOCK_ENTRY_PURPOSES) await ctx.tx.execute(sql`select standard_stock_entry_type(${ctx.tenantId}::uuid, ${p})`);
  }

  /** The standard type of a purpose (made when missing) */
  async standardOf(ctx: Ctx, purpose: StockEntryPurpose): Promise<string> {
    const res = await ctx.tx.execute<{ id: string }>(sql`select standard_stock_entry_type(${ctx.tenantId}::uuid, ${purpose}) as id`);
    return res.rows[0].id;
  }

  /** (A read: the standard types are made by ensureStandard in a transaction that may write, e.g. before the list) */
  private async rows(ctx: Ctx, ids?: string[]) {
    const found = await ctx.tx.select({
      id: stockEntryTypes.id, name: stockEntryTypes.name, purpose: stockEntryTypes.purpose, isStandard: stockEntryTypes.isStandard, status: stockEntryTypes.status,
      createdAt: stockEntryTypes.createdAt, updatedAt: stockEntryTypes.updatedAt,
      // (the outer row named in full: a column alone would be read as the subquery's own)
      documents: sql<number>`(
        (select count(*) from stock_entries x where x.stock_entry_type_id = "stock_entry_types"."id") + (select count(*) from stock_transfers x where x.stock_entry_type_id = "stock_entry_types"."id")
        + (select count(*) from job_work_challans x where x.stock_entry_type_id = "stock_entry_types"."id") + (select count(*) from production_receipts x where x.stock_entry_type_id = "stock_entry_types"."id"))::int`,
    }).from(stockEntryTypes).where(ids ? inArray(stockEntryTypes.id, ids) : undefined)
      .orderBy(sql`${stockEntryTypes.isStandard} desc`, asc(sql`lower(${stockEntryTypes.name})`));
    return found.map((r) => ({ ...r, purposeLabel: PURPOSE_WORDS[r.purpose as StockEntryPurpose] ?? r.purpose, postedBy: PURPOSE_POSTED_BY[r.purpose as StockEntryPurpose] ?? null }));
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Stock Entry Type not found', 404);
    return row;
  }

  async list(ctx: Ctx, query: { statuses?: number[]; q?: unknown; purposes?: StockEntryPurpose[] } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx))
      .filter((r) => !query.statuses?.length || query.statuses.includes(r.status))
      .filter((r) => !query.purposes?.length || query.purposes.includes(r.purpose as StockEntryPurpose))
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.purposeLabel.toLowerCase().includes(q));
  }

  /**
   * The type a document takes: by id, an active one of the purposes allowed (a document keeps an inactive one it already
   * has); none given: the standard type of the first purpose allowed
   */
  async resolve(ctx: Ctx, id: unknown, allowed: readonly StockEntryPurpose[], keep?: string | null) {
    if (id === undefined || id === null || id === '') return this.get(ctx, await this.standardOf(ctx, allowed[0]));
    const [r] = typeof id === 'string' ? await ctx.tx.select({ id: stockEntryTypes.id }).from(stockEntryTypes).where(sql`${stockEntryTypes.id}::text = ${id}`).limit(1) : [];
    if (!r) throw new DomainError('Stock Entry Type not found in Master › Stock Entry Types', 404);
    const row = await this.get(ctx, r.id);
    if (row.status !== 1 && row.id !== keep) throw new DomainError(`Stock Entry Type ${row.name} is inactive: choose an active one`, 422);
    if (!allowed.includes(row.purpose as StockEntryPurpose)) {
      throw new DomainError(`${row.name} is a ${row.purposeLabel} type: ${PURPOSE_WORDS[row.purpose as StockEntryPurpose] ? `its stock is posted by ${row.postedBy}` : ''}; choose a type of ${allowed.map((p) => PURPOSE_WORDS[p]).join(', ')}`, 422);
    }
    return row;
  }

  private async assertFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: stockEntryTypes.id, name: stockEntryTypes.name, status: stockEntryTypes.status }).from(stockEntryTypes)
      .where(and(sql`lower(${stockEntryTypes.name}) = lower(${name})`, exceptId ? sql`${stockEntryTypes.id} <> ${exceptId}` : undefined)).limit(1);
    if (other) throw new DomainError(`Stock Entry Type ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  async create(ctx: Ctx, input: StockEntryTypeInput) {
    await this.ensureStandard(ctx);
    const name = masterName(input.name, 'A Stock Entry Type', 140);
    const purpose = purposeOf(input.purpose);
    await this.assertFree(ctx, name);
    const [row] = await ctx.tx.insert(stockEntryTypes).values({ tenantId: ctx.tenantId, name, purpose, createdBy: ctx.userId, updatedBy: ctx.userId }).returning({ id: stockEntryTypes.id });
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'create', reason: optionalText(input.reason, 'Reason'), changes: [{ field: 'name', from: null, to: name }, { field: 'purpose', from: null, to: purpose }] });
    return this.get(ctx, row.id);
  }

  /** Its name and purpose: a standard type keeps both; a purpose changes only while no document has the type */
  async update(ctx: Ctx, id: string, input: StockEntryTypeInput) {
    const before = await this.get(ctx, id);
    const after = {
      ...before,
      name: input.name === undefined ? before.name : masterName(input.name, 'A Stock Entry Type', 140),
      purpose: input.purpose === undefined ? before.purpose : purposeOf(input.purpose),
    };
    if (before.isStandard && (after.name !== before.name || after.purpose !== before.purpose)) {
      throw new DomainError(`${before.name} is the standard ${before.purposeLabel} type: it keeps its name and purpose. Add a new type instead`, 422);
    }
    if (after.purpose !== before.purpose && before.documents > 0) {
      throw new DomainError(`${before.name} is on ${before.documents} document${before.documents === 1 ? '' : 's'}: its purpose stays ${before.purposeLabel}. Add a new type for ${PURPOSE_WORDS[after.purpose as StockEntryPurpose]}`, 409);
    }
    if (after.name.toLowerCase() !== before.name.toLowerCase()) await this.assertFree(ctx, after.name, id);
    const changes = diff(before, after, ['name', 'purpose']);
    if (!changes.length) return before;
    await ctx.tx.update(stockEntryTypes).set({ name: after.name, purpose: after.purpose, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(stockEntryTypes.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Active (1) or inactive (0); a standard type stays active (the documents of its purpose take it by default) */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (before.isStandard && to === 0) throw new DomainError(`${before.name} is the standard ${before.purposeLabel} type: it stays active`, 422);
    await ctx.tx.update(stockEntryTypes).set({ status: to, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(stockEntryTypes.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }
}
