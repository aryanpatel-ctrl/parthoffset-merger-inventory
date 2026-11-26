import { Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { Ctx } from '../../db/db.service';
import { operationRequirements, operationTypes } from '../../db/schema';
import { ALWAYS_ON, BUILT_IN_CATALOGUE, calculatedMaterial, CUSTOM_STAGES, CustomStage, isBuiltInKind, NEEDED_MATERIALS, NEEDED_TOOLS, neededMaterialLabel, neededToolLabel, OperationCatalogue, OperationDef, operationKindOf } from './domain/operations';

export interface OperationTypeInput { label?: unknown; stage?: unknown; perSide?: unknown; usesMaterial?: unknown; reason?: string }

const TYPE = 'OPERATION_TYPE';
const STAGE_WORDS: Record<CustomStage, string> = { sheet: 'On the sheet (before die-cut / cutting)', piece: 'On the pieces (after die-cut / cutting)' };

/** A code made from its name: "Window patching" → window_patching (never a built-in one's) */
export const operationCodeOf = (label: string): string => {
  const code = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(code)) throw new DomainError('A process type\'s name starts with a letter (e.g. Window patching)', 422);
  if (isBuiltInKind(code)) throw new DomainError(`${label} is a built-in process type already: use it as it is`, 409);
  return code;
};

const stageOf = (value: unknown): CustomStage => {
  if (typeof value === 'string' && (CUSTOM_STAGES as readonly string[]).includes(value)) return value as CustomStage;
  throw new DomainError('Where it runs: on the sheet (sheet) or on the pieces (piece)', 422);
};
const flagOf = (value: unknown, what: string, before = false): boolean => {
  if (value === undefined) return before;
  if (typeof value !== 'boolean') throw new DomainError(`${what} is true or false`, 422);
  return value;
};

/**
 * Process types (owner 2026-11-17: a new process without a developer; ERPNext: Operation). The 16 built-in ones are
 * the platform's (their SOB fields switch them on); the factory adds its own here: a name, where it runs (on the sheet
 * or on the pieces), per printed side or not, and whether it takes a material. Its code comes from its name and never
 * changes (routings, machines, SOBs and Operation Cards keep it); made inactive, never deleted. catalogue() is the
 * list every rule reads (OperationCatalogue)
 */
@Injectable()
export class OperationTypesService {
  constructor(private readonly audit: AuditService) {}

  /** The tenant's process types: the built-in ones and its own (inactive ones too, for the jobs that have them) */
  async catalogue(ctx: Ctx): Promise<OperationCatalogue> {
    const rows = await ctx.tx.select({ code: operationTypes.code, label: operationTypes.label, stage: operationTypes.stage, perSide: operationTypes.perSide, usesMaterial: operationTypes.usesMaterial, status: operationTypes.status })
      .from(operationTypes).orderBy(asc(operationTypes.label));
    const needs = await ctx.tx.select({ code: operationRequirements.code, materials: operationRequirements.materialTypes, tools: operationRequirements.tools, inProcessCheck: operationRequirements.inProcessCheck, label: operationRequirements.label, active: operationRequirements.active }).from(operationRequirements);
    return new OperationCatalogue(rows.map((r) => ({ code: r.code, label: r.label, stage: r.stage as CustomStage, perSide: r.perSide, usesMaterial: r.usesMaterial, active: r.status === 1 })), needs);
  }

  /**
   * What a process needs before it can start (the Process Master, owner 2026-11-19): its material types and its tools,
   * a list of each (empty: it needs none). Saved as one row per process the factory changed; the Job Card's reminder
   * (it takes a material) follows from it
   */
  async setNeeds(ctx: Ctx, code: string, input: { materials?: unknown; tools?: unknown; inProcessCheck?: unknown; reason?: string }) {
    const kinds = await this.catalogue(ctx);
    const op = operationKindOf(code, kinds, { forNew: false });
    const before = kinds.def(op);
    const listOf = <T extends string>(value: unknown, allowed: readonly T[], what: string, label: (t: string) => string, was: readonly T[]): T[] => {
      if (value === undefined) return [...was];
      if (!Array.isArray(value)) throw new DomainError(`${what} is a list`, 422);
      const wrong = value.find((v) => !(allowed as readonly unknown[]).includes(v));
      if (wrong !== undefined) throw new DomainError(`${what}: one of ${allowed.map(label).join(', ')} (not ${String(wrong)})`, 422);
      return allowed.filter((a) => value.includes(a));
    };
    const materials = listOf(input.materials, NEEDED_MATERIALS, 'The materials a process needs', neededMaterialLabel, before.materials);
    const tools = listOf(input.tools, Object.keys(NEEDED_TOOLS) as (keyof typeof NEEDED_TOOLS)[], 'The tools a process needs', neededToolLabel, before.tools);
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
    if (input.inProcessCheck !== undefined && typeof input.inProcessCheck !== 'boolean') throw new DomainError('In-process check required is yes or no', 422);
    const inProcessCheck = input.inProcessCheck === undefined ? before.inProcessCheck : input.inProcessCheck;
    if (same(materials, before.materials) && same(tools, before.tools) && inProcessCheck === before.inProcessCheck) return;
    const [row] = await ctx.tx.insert(operationRequirements).values({ tenantId: ctx.tenantId, code: op, materialTypes: materials, tools, inProcessCheck, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [operationRequirements.tenantId, operationRequirements.code], set: { materialTypes: materials, tools, inProcessCheck, updatedBy: ctx.userId, updatedAt: new Date() } })
      .returning({ id: operationRequirements.id });
    if (!before.builtIn) await ctx.tx.update(operationTypes).set({ usesMaterial: materials.some((m) => !calculatedMaterial(op, m)), updatedAt: new Date() }).where(eq(operationTypes.code, op));
    await this.audit.record(ctx, {
      docType: 'OPERATION_NEEDS', docId: row.id, action: 'update', reason: optionalText(input.reason, 'Reason'),
      changes: [
        ...(same(materials, before.materials) ? [] : [{ field: `${before.label}: materials`, from: before.materials.map(neededMaterialLabel), to: materials.map(neededMaterialLabel) }]),
        ...(same(tools, before.tools) ? [] : [{ field: `${before.label}: tools`, from: before.tools.map(neededToolLabel), to: tools.map(neededToolLabel) }]),
        ...(inProcessCheck === before.inProcessCheck ? [] : [{ field: `${before.label}: in-process check required`, from: before.inProcessCheck ? 'Yes' : 'No', to: inProcessCheck ? 'Yes' : 'No' }]),
      ],
    });
  }

  private async assertFree(ctx: Ctx, label: string, code: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ label: operationTypes.label }).from(operationTypes)
      .where(and(sql`(lower(${operationTypes.label}) = lower(${label}) or ${operationTypes.code} = ${code})`, exceptId ? ne(operationTypes.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`A process type ${other.label} already exists`, 409);
    // A built-in one under the factory's name (Cutting) is taken too
    const builtIn = (await this.catalogue(ctx)).list().find((d) => d.builtIn && d.label.toLowerCase() === label.toLowerCase());
    if (builtIn) throw new DomainError(`A process ${builtIn.label} already exists (built in)`, 409);
  }

  /**
   * A built-in process as the factory keeps it (owner 2026-11-26: "use this one process list"): its name in the
   * factory's words (Cutting for Sheeting; blank: the platform's) and whether it is on the list. Off the list it is not
   * used for new work: a SOB can't ask it, a die-cut with emboss runs as the die-cut and the emboss, and stripping is
   * left out; jobs that have it keep it. The ones the flow can't do without stay on (ALWAYS_ON). Kept with its needs
   */
  async setBuiltIn(ctx: Ctx, code: string, input: { label?: unknown; active?: unknown; reason?: string }) {
    const kinds = await this.catalogue(ctx);
    const op = operationKindOf(code, kinds, { forNew: false });
    const before = kinds.def(op);
    if (!before.builtIn) throw new DomainError(`${before.label} is the factory's own: change it in its basics`, 422);
    const platform = BUILT_IN_CATALOGUE.def(op);
    const blank = input.label === null || (typeof input.label === 'string' && !input.label.trim());
    const label = input.label === undefined ? before.label : blank ? platform.label : masterName(input.label, 'A process\'s name', 60);
    const active = flagOf(input.active, 'On the list', before.active);
    if (!active && op in ALWAYS_ON) throw new DomainError(`${before.label} stays on the list: ${ALWAYS_ON[op as keyof typeof ALWAYS_ON]}`, 422);
    if (label.toLowerCase() !== before.label.toLowerCase()) {
      const taken = kinds.list().find((d) => d.code !== op && d.label.toLowerCase() === label.toLowerCase());
      if (taken) throw new DomainError(`A process ${taken.label} already exists`, 409);
    }
    if (label === before.label && active === before.active) return;
    const own = label === platform.label ? null : label;
    const [row] = await ctx.tx.insert(operationRequirements).values({ tenantId: ctx.tenantId, code: op, materialTypes: [...before.materials], tools: [...before.tools], inProcessCheck: before.inProcessCheck, label: own, active, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [operationRequirements.tenantId, operationRequirements.code], set: { label: own, active, updatedBy: ctx.userId, updatedAt: new Date() } })
      .returning({ id: operationRequirements.id });
    await this.audit.record(ctx, {
      docType: 'OPERATION_NEEDS', docId: row.id, action: 'update', reason: optionalText(input.reason, 'Reason'),
      changes: [
        ...(label === before.label ? [] : [{ field: `${platform.label}: name`, from: before.label, to: label }]),
        ...(active === before.active ? [] : [{ field: `${label}: on the list`, from: before.active ? 'Yes' : 'No', to: active ? 'Yes' : 'No' }]),
      ],
    });
  }

  async create(ctx: Ctx, input: OperationTypeInput) {
    const label = masterName(input.label, 'A process type', 60);
    const code = operationCodeOf(label);
    const stage = stageOf(input.stage);
    const perSide = flagOf(input.perSide, 'Per printed side');
    if (perSide && stage !== 'sheet') throw new DomainError('Only an operation on the sheet runs per printed side', 422);
    const usesMaterial = flagOf(input.usesMaterial, 'Takes a material');
    await this.assertFree(ctx, label, code);
    const [row] = await ctx.tx.insert(operationTypes).values({ tenantId: ctx.tenantId, code, label, stage, perSide, usesMaterial, createdBy: ctx.userId }).returning({ id: operationTypes.id });
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'label', from: null, to: label }, { field: 'stage', from: null, to: stage }] });
    return this.get(ctx, row.id);
  }

  /** Its name, per side and material; its code and stage stay (routings and jobs keep them: make a new one instead) */
  async update(ctx: Ctx, id: string, input: OperationTypeInput) {
    const before = await this.get(ctx, id);
    if (input.stage !== undefined && stageOf(input.stage) !== before.stage) throw new DomainError('Where a process type runs stays (its routings and jobs keep it): make a new one, and make this one inactive', 422);
    const label = input.label === undefined ? before.label : masterName(input.label, 'A process type', 60);
    if (label.toLowerCase() !== before.label.toLowerCase()) await this.assertFree(ctx, label, before.code, id);
    const perSide = flagOf(input.perSide, 'Per printed side', before.perSide);
    if (perSide && before.stage !== 'sheet') throw new DomainError('Only an operation on the sheet runs per printed side', 422);
    const after = { label, perSide, usesMaterial: flagOf(input.usesMaterial, 'Takes a material', before.usesMaterial) };
    const changes = diff(before, { ...before, ...after }, ['label', 'perSide', 'usesMaterial']);
    if (!changes.length) return before;
    await ctx.tx.update(operationTypes).set({ ...after, updatedAt: new Date() }).where(eq(operationTypes.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(operationTypes).set({ status: to, updatedAt: new Date() }).where(eq(operationTypes.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(operationTypes).where(eq(operationTypes.id, id)).limit(1);
    if (!r) throw new DomainError('Process type not found', 404);
    const { tenantId: _t, createdBy: _c, ...rest } = r;
    return { ...rest, stage: r.stage as CustomStage, stageLabel: STAGE_WORDS[r.stage as CustomStage], builtIn: false };
  }

  /**
   * Every process type, the built-in ones (read only) and the factory's own, in the floor's order: `statuses` (the
   * list's tab: 1, 0), `q` its name or code. A built-in one is active unless the Process Master took it off the list
   */
  async list(ctx: Ctx, query: { statuses?: number[]; q?: string | null } = {}) {
    const own = await ctx.tx.select().from(operationTypes);
    const byCode = new Map(own.map((r) => [r.code, r]));
    const q = (textOf(query.q) ?? '').toLowerCase();
    return (await this.catalogue(ctx)).list().map((d: OperationDef) => {
      const row = byCode.get(d.code);
      return {
        id: row?.id ?? null, code: d.code, label: d.label, stage: d.stage, stageLabel: d.builtIn ? builtInStage(d) : STAGE_WORDS[d.stage as CustomStage],
        perSide: d.perSide, usesMaterial: d.usesMaterial, builtIn: d.builtIn, askedWhen: d.askedWhen, status: d.active ? 1 : 0, updatedAt: row?.updatedAt ?? null,
      };
    }).filter((t) => (!query.statuses?.length || query.statuses.includes(t.status)) && (!q || t.label.toLowerCase().includes(q) || t.code.includes(q)));
  }
}

const builtInStage = (d: OperationDef) => ({ cut: 'Paper cut into printing sheets', sheet: 'On the sheet', convert: 'Sheets made into pieces', piece: 'On the pieces', pack: 'Packing' }[d.stage]);
