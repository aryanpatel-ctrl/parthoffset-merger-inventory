import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { categories, items, processOptions } from '../../db/schema';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { seedStartingOptions } from './process-option-views';

export const PROCESS_OPTION_KINDS = { coating: 'Coating', lamination: 'Lamination', binding: 'Binding', pesting: 'Pesting', emboss_type: 'Emboss type', foil_type: 'Foil type', box_style: 'Box style', nvz: 'NVZ area', label_type: 'Label type', prepress_check: 'Prepress check' } as const;
/** The kinds whose option keeps a code that never changes (an ArtWork keeps its done prepress checks by it) */
const CODED_KINDS: readonly ProcessOptionKind[] = ['prepress_check'];
/** A code made from a name: "Bleed and safety" → bleed_and_safety */
const codeFromName = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'option';
export type ProcessOptionKind = keyof typeof PROCESS_OPTION_KINDS;
/** Every option kind's read right (coating_read, lamination_read …): the readers of production options */
export const OPTION_READ_RIGHTS: string[] = Object.keys(PROCESS_OPTION_KINDS).map((k) => `${k}_read`);

/** How a lamination combines (owner 2026-11-21: was a list of names in the order form): a base, a finish over a base */
export const LAMINATION_ROLES = { base: 'Base (Silver: a finish may go over it)', finish: 'Finish (over a base, or alone)' } as const;
export type LaminationRole = keyof typeof LAMINATION_ROLES;

export interface ProcessOptionInput { kind?: string; name?: string; needsPlate?: boolean; role?: string | null; categoryIds?: string[]; glueFactor?: unknown; glueItemId?: string | null; reason?: string }

/** A pasting option's glue as so many side seams (owner's master-table PDF: Side 1, Side + Bottom 2.2); null: not set */
const glueFactorOf = (kind: ProcessOptionKind, value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  if (kind !== 'pesting') throw new DomainError('Only a pasting option has a glue', 422);
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0 || n > 10) throw new DomainError('The glue is a number of side seams from 0 to 10 (0: no glue, 1: a side seam, 2.2: a crash-lock)', 422);
  return Math.round(n * 100) / 100;
};

type Row = typeof processOptions.$inferSelect;
const shape = (row: Row) => ({
  id: row.id, kind: row.kind as ProcessOptionKind, name: row.name, code: row.code, needsPlate: row.needsPlate, role: row.role as LaminationRole | null,
  glueFactor: row.glueFactor === null ? null : Number(row.glueFactor), glueItemId: row.glueItemId, categoryIds: row.categoryIds, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
});

const roleOf = (kind: ProcessOptionKind, value: unknown): LaminationRole | null => {
  if (value === null || value === undefined || value === '') return null;
  if (kind !== 'lamination') throw new DomainError('Only a lamination is a base or a finish', 422);
  if (typeof value !== 'string' || !(value in LAMINATION_ROLES)) throw new DomainError(`A lamination is a base, a finish, or on its own (not ${String(value)})`, 422);
  return value as LaminationRole;
};

const kindOf = (value: unknown): ProcessOptionKind => {
  if (typeof value !== 'string' || !(value in PROCESS_OPTION_KINDS)) throw new DomainError(`The kind is one of: ${Object.keys(PROCESS_OPTION_KINDS).join(', ')}`, 422);
  return value as ProcessOptionKind;
};

/**
 * The production options an SOB's process is chosen from: coatings, laminations, bindings, pestings, emboss types (the
 * current app's small masters, one list here). One per name within its kind. A coating may need its own coating plate
 * (the current app decided it from the name "Drip Off"; here it is said on the coating, and "Drip Off" says yes). Owner
 * 2026-11-21: the order form offers exactly these (nothing written in its code): an option may be for some categories
 * only (none: every one), and a lamination says whether it is a base or a finish over one
 */
@Injectable()
export class ProcessOptionsService {
  constructor(private readonly audit: AuditService) {}

  private async assertNameFree(ctx: Ctx, kind: ProcessOptionKind, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ name: processOptions.name, status: processOptions.status }).from(processOptions)
      .where(and(eq(processOptions.kind, kind), sql`lower(${processOptions.name}) = lower(${name})`, exceptId ? ne(processOptions.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${PROCESS_OPTION_KINDS[kind]} ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  async create(ctx: Ctx, input: ProcessOptionInput) {
    const kind = kindOf(input.kind);
    const name = masterName(input.name, `A ${PROCESS_OPTION_KINDS[kind].toLowerCase()}`);
    // A kind that was a list in the code (box style, NVZ area): a company still on its starting list gets it as its own first
    await seedStartingOptions(ctx, kind);
    await this.assertNameFree(ctx, kind, name);
    if (input.needsPlate !== undefined && kind !== 'coating') throw new DomainError('Only a coating may need its own plate', 422);
    // Said on the coating (owner 2026-11-21: never guessed from its name)
    const needsPlate = kind === 'coating' && input.needsPlate === true;
    const role = roleOf(kind, input.role);
    const categoryIds = await this.categoriesOf(ctx, input.categoryIds ?? []);
    const code = CODED_KINDS.includes(kind) ? await this.freeCode(ctx, kind, codeFromName(name)) : null;
    const glueFactor = glueFactorOf(kind, input.glueFactor);
    const glueItemId = await this.glueItemOf(ctx, kind, input.glueItemId);
    const [row] = await ctx.tx.insert(processOptions).values({ tenantId: ctx.tenantId, kind, name, code, needsPlate, role, categoryIds, glueFactor: glueFactor === null ? null : String(glueFactor), glueItemId, createdBy: ctx.userId }).returning({ id: processOptions.id });
    await this.audit.record(ctx, { docType: 'PROCESS_OPTION', docId: row.id, action: 'create', changes: [{ field: 'kind', from: null, to: kind }, { field: 'name', from: null, to: name }] });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: ProcessOptionInput) {
    const before = await this.get(ctx, id);
    if (input.kind !== undefined && input.kind !== before.kind) throw new DomainError('An option\'s kind can\'t change: make a new one', 422);
    const name = input.name === undefined ? before.name : masterName(input.name, `A ${PROCESS_OPTION_KINDS[before.kind].toLowerCase()}`);
    if (name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, before.kind, name, id);
    if (input.needsPlate !== undefined && before.kind !== 'coating') throw new DomainError('Only a coating may need its own plate', 422);
    const after = {
      ...before, name, needsPlate: input.needsPlate ?? before.needsPlate,
      role: input.role === undefined ? before.role : roleOf(before.kind, input.role),
      categoryIds: input.categoryIds === undefined ? before.categoryIds : await this.categoriesOf(ctx, input.categoryIds),
      glueFactor: input.glueFactor === undefined ? before.glueFactor : glueFactorOf(before.kind, input.glueFactor),
      glueItemId: input.glueItemId === undefined ? before.glueItemId : await this.glueItemOf(ctx, before.kind, input.glueItemId),
    };
    const changes = diff(before, after, ['name', 'needsPlate', 'role', 'categoryIds', 'glueFactor', 'glueItemId']);
    if (!changes.length) return before;
    await ctx.tx.update(processOptions).set({
      name, needsPlate: after.needsPlate, role: after.role, categoryIds: after.categoryIds,
      glueFactor: after.glueFactor === null ? null : String(after.glueFactor), glueItemId: after.glueItemId, updatedAt: new Date(),
    }).where(eq(processOptions.id, id));
    await this.audit.record(ctx, { docType: 'PROCESS_OPTION', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** The code, or the code with _2, _3 … when the kind has it already (a rename keeps the code) */
  private async freeCode(ctx: Ctx, kind: ProcessOptionKind, base: string) {
    const taken = new Set((await ctx.tx.select({ code: processOptions.code }).from(processOptions).where(eq(processOptions.kind, kind))).map((r) => r.code));
    let code = base;
    for (let n = 2; taken.has(code); n += 1) code = `${base}_${n}`;
    return code;
  }

  /** A pasting option's glue item: an active item of the Item master, not paper; null: none set */
  private async glueItemOf(ctx: Ctx, kind: ProcessOptionKind, value: unknown) {
    if (value === null || value === undefined || value === '') return null;
    if (kind !== 'pesting') throw new DomainError('Only a pasting option has a glue', 422);
    const [item] = await ctx.tx.select({ id: items.id, name: items.name, itemType: items.itemType, status: items.status }).from(items).where(eq(items.id, idOf(value, 'glue item'))).limit(1);
    if (!item) throw new DomainError('The glue item is not in the Item master', 404);
    if (item.status !== 1) throw new DomainError(`${item.name} is inactive: choose an active glue item`, 422);
    if (item.itemType === 'paper') throw new DomainError(`${item.name} is paper: choose the glue item`, 422);
    return item.id;
  }

  /** The categories an option is for: each one of the Category master's */
  private async categoriesOf(ctx: Ctx, ids: string[]) {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (!wanted.length) return [];
    const found = await ctx.tx.select({ id: categories.id }).from(categories).where(inArray(categories.id, wanted));
    if (found.length !== wanted.length) throw new DomainError('A category the option is for is not in the Category master', 404);
    return wanted;
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (to === 1) await this.assertNameFree(ctx, before.kind, before.name, id);
    await ctx.tx.update(processOptions).set({ status: to, updatedAt: new Date() }).where(eq(processOptions.id, id));
    await this.audit.record(ctx, { docType: 'PROCESS_OPTION', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(processOptions).where(eq(processOptions.id, id)).limit(1);
    if (!row) throw new DomainError('Process option not found', 404);
    const [glue] = row.glueItemId ? await ctx.tx.select({ name: items.name }).from(items).where(eq(items.id, row.glueItemId)).limit(1) : [];
    return { ...shape(row), glueItemName: glue?.name ?? null };
  }

  /** Several options by id as `get` gives each, in one read (one that is gone is left out) */
  async getMany(ctx: Ctx, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const rows = await ctx.tx.select().from(processOptions).where(inArray(processOptions.id, unique));
    return rows.map(shape);
  }

  /** Active options of a kind by id, for a document choosing them: every id must be one (refused with what is wrong) */
  async activeOfKind(ctx: Ctx, kind: ProcessOptionKind, ids: string[], what: string) {
    if (!ids.length) return [];
    const rows = await ctx.tx.select().from(processOptions).where(inArray(processOptions.id, ids));
    for (const id of ids) {
      const row = rows.find((r) => r.id === id);
      if (!row || row.kind !== kind) throw new DomainError(`${what}: ${id} is not a ${PROCESS_OPTION_KINDS[kind].toLowerCase()}`, 422);
      if (row.status !== 1) throw new DomainError(`${what}: ${row.name} is inactive`, 422);
    }
    return ids.map((id) => rows.find((r) => r.id === id) as (typeof rows)[number]);
  }

  /**
   * Options newly chosen on an order of this category (owner 2026-11-21: the server keeps to the masters, as the form
   * does): each of the kind, active, and offered for the category (an option for some categories only is refused on
   * another's order). Returns the rows, for their role
   */
  async assertOffered(ctx: Ctx, kind: ProcessOptionKind, ids: string[], categoryId: string | null, what: string) {
    const rows = await this.activeOfKind(ctx, kind, ids, what);
    for (const r of rows) {
      if (r.categoryIds.length && (!categoryId || !r.categoryIds.includes(categoryId))) {
        throw new DomainError(`${what}: ${r.name} is not offered for this order's category (Master › Process Options › ${PROCESS_OPTION_KINDS[kind]})`, 422);
      }
    }
    return rows;
  }

  /** The active options of a kind by name (any case), with what they are offered for */
  async byNames(ctx: Ctx, kind: ProcessOptionKind) {
    return ctx.tx.select({ id: processOptions.id, name: processOptions.name, categoryIds: processOptions.categoryIds, role: processOptions.role })
      .from(processOptions).where(and(eq(processOptions.kind, kind), eq(processOptions.status, 1)));
  }

  /** Which of these coatings need their own plate (inactive ones too: an SOB keeps what it chose) */
  async needingPlate(ctx: Ctx, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await ctx.tx.select({ id: processOptions.id }).from(processOptions)
      .where(and(inArray(processOptions.id, [...new Set(ids)]), eq(processOptions.kind, 'coating'), eq(processOptions.needsPlate, true)));
    return new Set(rows.map((r) => r.id));
  }

  async list(ctx: Ctx, query: { kind?: string; q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.kind ? eq(processOptions.kind, kindOf(query.kind)) : undefined,
      query.status === 'all' ? undefined : eq(processOptions.status, query.status === '0' ? 0 : 1),
      q ? ilike(processOptions.name, likeText(q)) : undefined,
    );
    const rows = await ctx.tx.select({ id: processOptions.id, kind: processOptions.kind, name: processOptions.name, needsPlate: processOptions.needsPlate, role: processOptions.role, glueFactor: processOptions.glueFactor, glueItemId: processOptions.glueItemId, glueItemName: items.name, categoryIds: processOptions.categoryIds, status: processOptions.status })
      .from(processOptions).leftJoin(items, eq(items.id, processOptions.glueItemId)).where(where).orderBy(asc(processOptions.kind), asc(processOptions.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(processOptions).where(where);
    return paged(rows.map((r) => ({ ...r, glueFactor: r.glueFactor === null ? null : Number(r.glueFactor) })), total, paging);
  }
}
