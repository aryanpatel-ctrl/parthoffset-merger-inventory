import { Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { Ctx } from '../../db/db.service';
import { JobWorkSend, operationRequirements, operationSubOperations, operationTypes, qcCheckLists, REUSABLE_SCOPES } from '../../db/schema';
import { EXECUTION_LABELS, EXECUTIONS, Execution, ALWAYS_ON, BUILT_IN_CATALOGUE, calculatedMaterial, CUSTOM_STAGES, CustomStage, isBuiltInKind, NEEDED_MATERIALS, NEEDED_TOOLS, neededMaterialLabel, neededToolLabel, OperationCatalogue, OperationDef, operationKindOf, OperationNeeds, STAGE_LABELS, Stage } from './domain/operations';

export interface SubOperationInput { subOperation?: unknown; timeInMins?: unknown; description?: unknown }
export interface SubOperationRow { lineNo: number; subOperation: string; label: string; timeInMins: number; description: string | null }

export interface OperationTypeInput { label?: unknown; stage?: unknown; perSide?: unknown; usesMaterial?: unknown; description?: unknown; reason?: string }

const TYPE = 'OPERATION_TYPE';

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
/** Minimum transfer quantity (owner 2026-12-21): more than 0, 3 decimals at most; empty: none (any quantity) */
const minTransferOf = (value: unknown, before: number | null): number | null => {
  if (value === undefined) return before;
  if (value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n >= 1e11) throw new DomainError('Minimum transfer quantity: a number more than 0 (empty: any quantity)', 422);
  return Math.round(n * 1000) / 1000;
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

  /**
   * The tenant's process types from the Operation master (0214): the built-in ones (what they do from code by their
   * code; their name and list place the master's) and its own (inactive ones too, for the jobs that have them), each
   * with what the factory set it needs (operation_requirements)
   */
  async catalogue(ctx: Ctx): Promise<OperationCatalogue> {
    const rows = await ctx.tx.select({ code: operationTypes.code, label: operationTypes.label, stage: operationTypes.stage, perSide: operationTypes.perSide, usesMaterial: operationTypes.usesMaterial, status: operationTypes.status, isBuiltin: operationTypes.isBuiltin })
      .from(operationTypes).orderBy(asc(operationTypes.label));
    const set = await ctx.tx.select({ code: operationRequirements.code, materials: operationRequirements.materialTypes, tools: operationRequirements.tools, inProcessCheck: operationRequirements.inProcessCheck, waitsForPrevious: operationRequirements.waitsForPrevious, isPress: operationRequirements.isPress, defaultRework: operationRequirements.defaultRework,
      qcTemplateId: operationRequirements.qcTemplateId, reworkAllowed: operationRequirements.reworkAllowed, execution: operationRequirements.execution, partialTransfer: operationRequirements.partialTransfer, firstPieceCheck: operationRequirements.firstPieceCheck, firstPieceByQc: operationRequirements.firstPieceByQc, minTransfer: operationRequirements.minTransfer }).from(operationRequirements);
    const byCode = new Map(set.map((n) => [n.code, n]));
    // A built-in row gives its name and list place; its needs are the factory's (else the platform's defaults)
    const builtIns: OperationNeeds[] = rows.filter((r) => r.isBuiltin && isBuiltInKind(r.code)).map((r) => {
      const platform = BUILT_IN_CATALOGUE.def(r.code);
      const n = byCode.get(r.code);
      return { code: r.code, materials: n?.materials ?? [...platform.materials], tools: n?.tools ?? [...platform.tools], inProcessCheck: n?.inProcessCheck ?? false, waitsForPrevious: n?.waitsForPrevious ?? false, isPress: n?.isPress ?? null, defaultRework: n?.defaultRework ?? null, label: r.label, active: r.status === 1,
        qcTemplateId: n?.qcTemplateId ?? null, reworkAllowed: n?.reworkAllowed ?? true, execution: n?.execution ?? 'ask', partialTransfer: n?.partialTransfer ?? true, firstPieceCheck: n?.firstPieceCheck ?? false, firstPieceByQc: n?.firstPieceByQc ?? false, minTransfer: n?.minTransfer == null ? null : Number(n.minTransfer) };
    });
    const needs = [...builtIns, ...set.filter((n) => !builtIns.some((b) => b.code === n.code)).map((n) => ({ ...n, minTransfer: n.minTransfer == null ? null : Number(n.minTransfer) }))];
    return new OperationCatalogue(rows.filter((r) => !r.isBuiltin).map((r) => ({ code: r.code, label: r.label, stage: r.stage as CustomStage, perSide: r.perSide, usesMaterial: r.usesMaterial, active: r.status === 1 })), needs);
  }

  /**
   * What a process needs before it can start (the Process Master, owner 2026-11-19): its material types and its tools,
   * a list of each (empty: it needs none). Saved as one row per process the factory changed; the Job Card's reminder
   * (it takes a material) follows from it
   */
  async setNeeds(ctx: Ctx, code: string, input: { materials?: unknown; tools?: unknown; inProcessCheck?: unknown; waitsForPrevious?: unknown; isPress?: unknown; defaultRework?: unknown; qcTemplateId?: unknown; reworkAllowed?: unknown; execution?: unknown; partialTransfer?: unknown; firstPieceCheck?: unknown; firstPieceByQc?: unknown; minTransfer?: unknown; reason?: string }) {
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
    if (input.waitsForPrevious !== undefined && typeof input.waitsForPrevious !== 'boolean') throw new DomainError('Waits for the step before to finish is yes or no', 422);
    const waitsForPrevious = input.waitsForPrevious === undefined ? before.waitsForPrevious : input.waitsForPrevious;
    const isPress = flagOf(input.isPress, 'The press', before.isPress);
    const defaultRework = flagOf(input.defaultRework, 'Reworks rejected finished goods', before.defaultRework);
    // Its QC (owner 2026-12-14, the final flow): the template, rework, where it runs, part batches
    const qc = await this.qcOf(ctx, op, before, input);
    const qcSame = qc.qcTemplateId === before.qcTemplateId && qc.reworkAllowed === before.reworkAllowed && qc.execution === before.execution && qc.partialTransfer === before.partialTransfer && qc.firstPieceCheck === before.firstPieceCheck && qc.firstPieceByQc === before.firstPieceByQc && qc.minTransfer === before.minTransfer;
    if (same(materials, before.materials) && same(tools, before.tools) && inProcessCheck === before.inProcessCheck && waitsForPrevious === before.waitsForPrevious && isPress === before.isPress && defaultRework === before.defaultRework && qcSame) return;
    // The flags are kept only once the factory sets them (else the platform's default stays)
    const flags = { ...(input.isPress !== undefined ? { isPress } : {}), ...(input.defaultRework !== undefined ? { defaultRework } : {}) };
    const qcSet = { qcTemplateId: qc.qcTemplateId, reworkAllowed: qc.reworkAllowed, execution: qc.execution, partialTransfer: qc.partialTransfer, firstPieceCheck: qc.firstPieceCheck, firstPieceByQc: qc.firstPieceByQc, minTransfer: qc.minTransfer === null ? null : String(qc.minTransfer) };
    const [row] = await ctx.tx.insert(operationRequirements).values({ tenantId: ctx.tenantId, code: op, materialTypes: materials, tools, inProcessCheck, waitsForPrevious, ...flags, ...qcSet, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [operationRequirements.tenantId, operationRequirements.code], set: { materialTypes: materials, tools, inProcessCheck, waitsForPrevious, ...flags, ...qcSet, updatedBy: ctx.userId, updatedAt: new Date() } })
      .returning({ id: operationRequirements.id });
    await ctx.tx.update(operationTypes).set({ usesMaterial: materials.some((m) => !calculatedMaterial(op, m)), updatedAt: new Date() }).where(eq(operationTypes.code, op));
    await this.audit.record(ctx, {
      docType: 'OPERATION_NEEDS', docId: row.id, action: 'update', reason: optionalText(input.reason, 'Reason'),
      changes: [
        ...(same(materials, before.materials) ? [] : [{ field: `${before.label}: materials`, from: before.materials.map(neededMaterialLabel), to: materials.map(neededMaterialLabel) }]),
        ...(same(tools, before.tools) ? [] : [{ field: `${before.label}: tools`, from: before.tools.map(neededToolLabel), to: tools.map(neededToolLabel) }]),
        ...(inProcessCheck === before.inProcessCheck ? [] : [{ field: `${before.label}: in-process check required`, from: before.inProcessCheck ? 'Yes' : 'No', to: inProcessCheck ? 'Yes' : 'No' }]),
        ...(waitsForPrevious === before.waitsForPrevious ? [] : [{ field: `${before.label}: waits for the step before to finish`, from: before.waitsForPrevious ? 'Yes' : 'No', to: waitsForPrevious ? 'Yes' : 'No' }]),
        ...(isPress === before.isPress ? [] : [{ field: `${before.label}: the press`, from: before.isPress ? 'Yes' : 'No', to: isPress ? 'Yes' : 'No' }]),
        ...(defaultRework === before.defaultRework ? [] : [{ field: `${before.label}: reworks rejected finished goods`, from: before.defaultRework ? 'Yes' : 'No', to: defaultRework ? 'Yes' : 'No' }]),
        ...(qc.qcTemplateId === before.qcTemplateId ? [] : [{ field: `${before.label}: QC template`, from: await this.templateName(ctx, before.qcTemplateId), to: qc.templateName }]),
        ...(qc.reworkAllowed === before.reworkAllowed ? [] : [{ field: `${before.label}: rework allowed`, from: before.reworkAllowed ? 'Yes' : 'No', to: qc.reworkAllowed ? 'Yes' : 'No' }]),
        ...(qc.execution === before.execution ? [] : [{ field: `${before.label}: runs`, from: EXECUTION_LABELS[before.execution], to: EXECUTION_LABELS[qc.execution] }]),
        ...(qc.partialTransfer === before.partialTransfer ? [] : [{ field: `${before.label}: transfer in part batches`, from: before.partialTransfer ? 'Yes' : 'No', to: qc.partialTransfer ? 'Yes' : 'No' }]),
        ...(qc.firstPieceCheck === before.firstPieceCheck ? [] : [{ field: `${before.label}: first-piece QC`, from: before.firstPieceCheck ? 'Yes' : 'No', to: qc.firstPieceCheck ? 'Yes' : 'No' }]),
        ...(qc.firstPieceByQc === before.firstPieceByQc ? [] : [{ field: `${before.label}: QC passes the operator's first sheet`, from: before.firstPieceByQc ? 'Yes' : 'No', to: qc.firstPieceByQc ? 'Yes' : 'No' }]),
        ...(qc.minTransfer === before.minTransfer ? [] : [{ field: `${before.label}: minimum transfer quantity`, from: before.minTransfer, to: qc.minTransfer }]),
      ],
    });
    // One default rework step at a time (like a default warehouse): ticking it here takes it off the one that had it
    if (defaultRework && !before.defaultRework) {
      for (const other of kinds.list().filter((d) => d.code !== op && d.defaultRework)) await this.setNeeds(ctx, other.code, { defaultRework: false, reason: `${before.label} reworks rejected finished goods now` });
    }
  }

  /**
   * A process's QC as the Process Master sets it (owner 2026-12-14, the final flow). Its QC template is an active
   * in-process check list of this very process (Master › QC Templates), or none (the check list that fits the product)
   */
  private async qcOf(ctx: Ctx, op: string, before: { label: string; qcTemplateId: string | null; reworkAllowed: boolean; execution: Execution; partialTransfer: boolean; firstPieceCheck: boolean; firstPieceByQc: boolean; minTransfer: number | null }, input: { qcTemplateId?: unknown; reworkAllowed?: unknown; execution?: unknown; partialTransfer?: unknown; firstPieceCheck?: unknown; firstPieceByQc?: unknown; minTransfer?: unknown }) {
    let qcTemplateId = before.qcTemplateId;
    let templateName: string | null = null;
    if (input.qcTemplateId !== undefined) {
      const id = textOf(input.qcTemplateId);
      qcTemplateId = id || null;
      if (qcTemplateId) {
        if (!/^[0-9a-f-]{36}$/i.test(qcTemplateId)) throw new DomainError('QC template not found', 422);
        const [list] = await ctx.tx.select({ name: qcCheckLists.name, stage: qcCheckLists.stage, operation: qcCheckLists.operation, status: qcCheckLists.status }).from(qcCheckLists).where(eq(qcCheckLists.id, qcTemplateId)).limit(1);
        if (!list) throw new DomainError('QC template not found', 422);
        // Unchanged, an inactive one may stay; a new choice is an active one of this process
        if (qcTemplateId !== before.qcTemplateId) {
          if (list.stage !== 'in_process' || list.operation !== op) throw new DomainError(`${list.name} is not a QC template of ${before.label}: choose one made for ${before.label} (Master › QC Templates)`, 422);
          if (list.status !== 1) throw new DomainError(`${list.name} is inactive`, 422);
        }
        templateName = list.name;
      }
    } else templateName = await this.templateName(ctx, qcTemplateId);
    if (input.execution !== undefined && !(EXECUTIONS as readonly unknown[]).includes(input.execution)) throw new DomainError(`Where it runs: ${EXECUTIONS.map((e) => EXECUTION_LABELS[e]).join(', ')}`, 422);
    return {
      qcTemplateId, templateName,
      reworkAllowed: flagOf(input.reworkAllowed, 'Rework allowed', before.reworkAllowed),
      execution: (input.execution ?? before.execution) as Execution,
      partialTransfer: flagOf(input.partialTransfer, 'Transfer in part batches', before.partialTransfer),
      firstPieceCheck: flagOf(input.firstPieceCheck, 'First-piece QC', before.firstPieceCheck),
      firstPieceByQc: flagOf(input.firstPieceByQc, 'QC passes the operator\'s first sheet', before.firstPieceByQc),
      minTransfer: minTransferOf(input.minTransfer, before.minTransfer),
    };
  }

  private async templateName(ctx: Ctx, id: string | null) {
    if (!id) return null;
    const [l] = await ctx.tx.select({ name: qcCheckLists.name }).from(qcCheckLists).where(eq(qcCheckLists.id, id)).limit(1);
    return l?.name ?? null;
  }

  /** ERPNext Operation's Is Corrective Operation: it may rework another step on a corrective Operation Card */
  async setCorrective(ctx: Ctx, code: string, value: unknown, reason?: string) {
    if (typeof value !== 'boolean') throw new DomainError('Is Corrective Operation is yes or no', 422);
    const kinds = await this.catalogue(ctx);
    const op = operationKindOf(code, kinds, { forNew: false });
    const [row] = await ctx.tx.select({ id: operationTypes.id, was: operationTypes.isCorrectiveOperation }).from(operationTypes).where(eq(operationTypes.code, op)).limit(1);
    if (!row) throw new DomainError(`There is no process "${code}"`, 404);
    if (row.was === value) return;
    await ctx.tx.update(operationTypes).set({ isCorrectiveOperation: value, updatedAt: new Date() }).where(eq(operationTypes.id, row.id));
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'update', changes: [{ field: 'isCorrectiveOperation', from: row.was, to: value }], reason: optionalText(reason, 'Reason') });
  }

  /** Its Make Ready may use reusable waste (owner 2027-01-01): the scrap of a process before it still good for a setting */
  async setMakeReadyReusable(ctx: Ctx, code: string, value: unknown, reason?: string) {
    if (typeof value !== 'boolean') throw new DomainError('Make Ready may use reusable waste is yes or no', 422);
    const kinds = await this.catalogue(ctx);
    const op = operationKindOf(code, kinds, { forNew: false });
    const [row] = await ctx.tx.select({ id: operationTypes.id, was: operationTypes.makeReadyReusable }).from(operationTypes).where(eq(operationTypes.code, op)).limit(1);
    if (!row) throw new DomainError(`There is no process "${code}"`, 404);
    if (row.was === value) return;
    await ctx.tx.update(operationTypes).set({ makeReadyReusable: value, updatedAt: new Date() }).where(eq(operationTypes.id, row.id));
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'update', changes: [{ field: 'makeReadyReusable', from: row.was, to: value }], reason: optionalText(reason, 'Reason') });
  }

  /** How long what it made waits (ink, varnish, glue drying) before the next process starts (owner 2027-01-01), in minutes */
  async setWait(ctx: Ctx, code: string, value: unknown, reason?: string) {
    const minutes = value === null || value === '' ? 0 : Number(value);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080) throw new DomainError('The drying time is 0 to 10,080 minutes (7 days)', 422);
    const op = operationKindOf(code, await this.catalogue(ctx), { forNew: false });
    const [row] = await ctx.tx.select({ id: operationTypes.id, was: operationTypes.waitMinutes }).from(operationTypes).where(eq(operationTypes.code, op)).limit(1);
    if (!row) throw new DomainError(`There is no process "${code}"`, 404);
    if (row.was === minutes) return;
    await ctx.tx.update(operationTypes).set({ waitMinutes: minutes, updatedAt: new Date() }).where(eq(operationTypes.id, row.id));
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'update', changes: [{ field: 'waitMinutes', from: row.was, to: minutes }], reason: optionalText(reason, 'Reason') });
  }

  /** Whose reusable waste its Make Ready may use (owner 2027-01-01): its own job's, the same product's, or any on the same sheet and board */
  async setReusableScope(ctx: Ctx, code: string, value: unknown, reason?: string) {
    const scope = REUSABLE_SCOPES.find((x) => x === value);
    if (!scope) throw new DomainError('Whose reusable waste: its own job, the same product, or any job on the same sheet and board?', 422);
    const op = operationKindOf(code, await this.catalogue(ctx), { forNew: false });
    const [row] = await ctx.tx.select({ id: operationTypes.id, was: operationTypes.reusableScope }).from(operationTypes).where(eq(operationTypes.code, op)).limit(1);
    if (!row) throw new DomainError(`There is no process "${code}"`, 404);
    if (row.was === scope) return;
    await ctx.tx.update(operationTypes).set({ reusableScope: scope, updatedAt: new Date() }).where(eq(operationTypes.id, row.id));
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'update', changes: [{ field: 'reusableScope', from: row.was, to: scope }], reason: optionalText(reason, 'Reason') });
  }

  /** Every process's Sub Operations (ERPNext: Operation › Sub Operations), by the process's code, in order */
  async subOperationsByCode(ctx: Ctx): Promise<Map<string, SubOperationRow[]>> {
    const kinds = await this.catalogue(ctx);
    const rows = await ctx.tx.select({ code: operationTypes.code, lineNo: operationSubOperations.lineNo, subOperation: operationSubOperations.subOperation, timeInMins: operationSubOperations.timeInMins, description: operationSubOperations.description })
      .from(operationSubOperations).innerJoin(operationTypes, eq(operationTypes.id, operationSubOperations.operationTypeId))
      .orderBy(asc(operationTypes.code), asc(operationSubOperations.lineNo));
    const out = new Map<string, SubOperationRow[]>();
    for (const r of rows) {
      const list = out.get(r.code) ?? [];
      list.push({ lineNo: r.lineNo, subOperation: r.subOperation, label: kinds.has(r.subOperation) ? kinds.label(r.subOperation) : r.subOperation, timeInMins: Number(r.timeInMins), description: r.description });
      out.set(r.code, list);
    }
    return out;
  }

  /**
   * A process's Sub Operations, all at once (ERPNext: Operation › Sub Operations): each another active process of the
   * master, once ("The operation {0} can not add multiple times"), never the process itself ("The operation {0} can not
   * be the sub operation"), its Operation Time 0 or more minutes. Numbered 1, 2 … as given. Operation Cards made before
   * keep theirs
   */
  async setSubOperations(ctx: Ctx, code: string, input: unknown, reason?: string) {
    if (!Array.isArray(input)) throw new DomainError('Sub Operations is a list of rows', 422);
    const kinds = await this.catalogue(ctx);
    const op = operationKindOf(code, kinds, { forNew: false });
    const [parent] = await ctx.tx.select({ id: operationTypes.id }).from(operationTypes).where(eq(operationTypes.code, op)).limit(1);
    if (!parent) throw new DomainError(`There is no process "${code}"`, 404);
    const seen = new Set<string>();
    const rows = (input as SubOperationInput[]).map((r, i) => {
      const at = `Sub Operations row ${i + 1}`;
      const sub = textOf(r?.subOperation);
      if (!sub) throw new DomainError(`${at}: choose its Operation`, 422);
      const found = kinds.list().find((d) => d.code === sub);
      if (!found) throw new DomainError(`${at}: there is no process "${sub}"`, 422);
      if (seen.has(sub)) throw new DomainError(`The operation ${found.label} can not add multiple times`, 422);
      if (sub === op) throw new DomainError(`The operation ${found.label} can not be the sub operation`, 422);
      if (!found.active) throw new DomainError(`${at}: ${found.label} is inactive`, 422);
      seen.add(sub);
      const t = r?.timeInMins === undefined || r?.timeInMins === null || r?.timeInMins === '' ? 0 : Number(r.timeInMins);
      if (!Number.isFinite(t) || t < 0 || t > 100000) throw new DomainError(`${at}: Operation Time is 0 or more minutes`, 422);
      return { subOperation: sub, timeInMins: Math.round(t * 100) / 100, description: optionalText(r?.description, `${at}: Description`, 1000) };
    });
    const before = (await this.subOperationsByCode(ctx)).get(op) ?? [];
    const name = (c: string) => (kinds.has(c) ? kinds.label(c) : c);
    const words = (x: { subOperation: string; timeInMins: number; description: string | null }) => `${name(x.subOperation)} ${x.timeInMins} min${x.description ? ` (${x.description})` : ''}`;
    if (JSON.stringify(before.map(words)) === JSON.stringify(rows.map(words))) return;
    await ctx.tx.delete(operationSubOperations).where(eq(operationSubOperations.operationTypeId, parent.id));
    if (rows.length) {
      await ctx.tx.insert(operationSubOperations).values(rows.map((r, i) => ({ tenantId: ctx.tenantId, operationTypeId: parent.id, lineNo: i + 1, subOperation: r.subOperation, timeInMins: String(r.timeInMins), description: r.description })));
    }
    await this.audit.record(ctx, { docType: TYPE, docId: parent.id, action: 'update', reason: optionalText(reason, 'Reason'), changes: [{ field: 'subOperations', from: before.map(words), to: rows.map(words) }] });
  }

  /**
   * What goes with a process's job work, all at once (owner 2026-12-26): each thing (an approved sample, a colour proof,
   * a cutting guide) how many, its unit and whether it comes back. A new job work draft of the process starts with them
   */
  async setJobWorkSends(ctx: Ctx, code: string, input: unknown, reason?: string) {
    if (!Array.isArray(input)) throw new DomainError('What goes with its job work is a list of rows', 422);
    if (input.length > 20) throw new DomainError('At most 20 things go with a process\'s job work', 422);
    const kinds = await this.catalogue(ctx);
    const op = operationKindOf(code, kinds, { forNew: false });
    const [row] = await ctx.tx.select({ id: operationTypes.id, was: operationTypes.jobWorkSends }).from(operationTypes).where(eq(operationTypes.code, op)).limit(1);
    if (!row) throw new DomainError(`There is no process "${code}"`, 404);
    const list: JobWorkSend[] = (input as Record<string, unknown>[]).map((r, i) => {
      const at = `Goes with job work row ${i + 1}`;
      const description = textOf(r?.description);
      if (!description || description.length < 2) throw new DomainError(`${at}: say what goes (at least 2 characters)`, 422);
      if (description.length > 200) throw new DomainError(`${at}: what goes in at most 200 characters`, 422);
      const quantity = r?.quantity === undefined || r?.quantity === null || r?.quantity === '' ? 1 : Number(r.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0 || Math.round(quantity * 1000) / 1000 !== quantity) throw new DomainError(`${at}: how many is a number above 0 (at most 3 decimals)`, 422);
      const unit = textOf(r?.unit) || 'Nos';
      if (unit.length > 20) throw new DomainError(`${at}: its unit in at most 20 characters`, 422);
      return { description, quantity, unit, mustReturn: r?.mustReturn === undefined || r?.mustReturn === null ? true : r.mustReturn === true || r.mustReturn === 'true' };
    });
    const words = (x: JobWorkSend) => `${x.description} ${x.quantity} ${x.unit}${x.mustReturn ? ' (comes back)' : ''}`;
    const before = (row.was ?? []).map(words);
    if (JSON.stringify(before) === JSON.stringify(list.map(words))) return;
    await ctx.tx.update(operationTypes).set({ jobWorkSends: list, updatedAt: new Date() }).where(eq(operationTypes.id, row.id));
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'update', reason: optionalText(reason, 'Reason'), changes: [{ field: 'goes with job work', from: before, to: list.map(words) }] });
  }

  private async assertFree(ctx: Ctx, label: string, code: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ label: operationTypes.label, isBuiltin: operationTypes.isBuiltin }).from(operationTypes)
      .where(and(sql`(lower(${operationTypes.label}) = lower(${label}) or ${operationTypes.code} = ${code})`, exceptId ? ne(operationTypes.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(other.isBuiltin ? `A process ${other.label} already exists (built in)` : `A process type ${other.label} already exists`, 409);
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
    // Its row of the Operation master (0214: every company has one per built-in operation)
    const [row] = await ctx.tx.update(operationTypes).set({ label, status: active ? 1 : 0, updatedAt: new Date() })
      .where(and(eq(operationTypes.code, op), eq(operationTypes.isBuiltin, true))).returning({ id: operationTypes.id });
    if (!row) throw new DomainError(`${before.label} is not in this company's Operation master: reload the Process Master`, 409);
    await this.audit.record(ctx, {
      docType: TYPE, docId: row.id, action: 'update', reason: optionalText(input.reason, 'Reason'),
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
    const description = optionalText(input.description, 'Description', 1000);
    const [row] = await ctx.tx.insert(operationTypes).values({ tenantId: ctx.tenantId, code, label, stage, perSide, usesMaterial, description, createdBy: ctx.userId }).returning({ id: operationTypes.id });
    await this.audit.record(ctx, { docType: TYPE, docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'label', from: null, to: label }, { field: 'stage', from: null, to: stage }] });
    return this.get(ctx, row.id);
  }

  /** Its name, per side and material; its code and stage stay (routings and jobs keep them: make a new one instead) */
  async update(ctx: Ctx, id: string, input: OperationTypeInput) {
    const before = await this.get(ctx, id);
    // A built-in one: only its name, as the Process Master keeps it (what it does is the platform's)
    if (before.builtIn) {
      if (input.stage !== undefined || input.perSide !== undefined || input.usesMaterial !== undefined) throw new DomainError(`${before.label} is built in: where it runs and how are the platform's; change its name or what it needs`, 422);
      if (input.label !== undefined) await this.setBuiltIn(ctx, before.code, { label: input.label, reason: input.reason });
      if (input.description !== undefined) await this.setDescription(ctx, before, input.description, input.reason);
      return this.get(ctx, id);
    }
    if (input.stage !== undefined && stageOf(input.stage) !== before.stage) throw new DomainError('Where a process type runs stays (its routings and jobs keep it): make a new one, and make this one inactive', 422);
    const label = input.label === undefined ? before.label : masterName(input.label, 'A process type', 60);
    if (label.toLowerCase() !== before.label.toLowerCase()) await this.assertFree(ctx, label, before.code, id);
    const perSide = flagOf(input.perSide, 'Per printed side', before.perSide);
    if (perSide && before.stage !== 'sheet') throw new DomainError('Only an operation on the sheet runs per printed side', 422);
    const after = { label, perSide, usesMaterial: flagOf(input.usesMaterial, 'Takes a material', before.usesMaterial), description: input.description === undefined ? before.description : optionalText(input.description, 'Description', 1000) };
    const changes = diff(before, { ...before, ...after }, ['label', 'perSide', 'usesMaterial', 'description']);
    if (!changes.length) return before;
    await ctx.tx.update(operationTypes).set({ ...after, updatedAt: new Date() }).where(eq(operationTypes.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** ERPNext Operation's description, of any operation (a built-in one's too: the factory's words) */
  private async setDescription(ctx: Ctx, before: { id: string; description: string | null }, value: unknown, reason?: string) {
    const description = optionalText(value, 'Description', 1000);
    if (description === before.description) return;
    await ctx.tx.update(operationTypes).set({ description, updatedAt: new Date() }).where(eq(operationTypes.id, before.id));
    await this.audit.record(ctx, { docType: TYPE, docId: before.id, action: 'update', changes: [{ field: 'description', from: before.description, to: description }], reason: optionalText(reason, 'Reason') });
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (before.builtIn) {
      await this.setBuiltIn(ctx, before.code, { active: to === 1, reason });
      return this.get(ctx, id);
    }
    await ctx.tx.update(operationTypes).set({ status: to, updatedAt: new Date() }).where(eq(operationTypes.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(operationTypes).where(eq(operationTypes.id, id)).limit(1);
    if (!r) throw new DomainError('Process type not found', 404);
    const { tenantId: _t, createdBy: _c, isBuiltin, ...rest } = r;
    return { ...rest, stage: r.stage as Stage, stageLabel: STAGE_LABELS[r.stage as Stage], builtIn: isBuiltin };
  }

  /**
   * Every process type of the Operation master, the built-in ones and the factory's own, in the floor's order:
   * `statuses` (the list's tab: 1, 0), `q` its name or code. A built-in one is active unless the Process Master took it
   * off the list
   */
  async list(ctx: Ctx, query: { statuses?: number[]; q?: string | null } = {}) {
    const own = await ctx.tx.select().from(operationTypes);
    const byCode = new Map(own.map((r) => [r.code, r]));
    const q = (textOf(query.q) ?? '').toLowerCase();
    return (await this.catalogue(ctx)).list().map((d: OperationDef) => {
      const row = byCode.get(d.code);
      return {
        id: row?.id ?? null, code: d.code, label: d.label, stage: d.stage, stageLabel: STAGE_LABELS[d.stage],
        perSide: d.perSide, usesMaterial: d.usesMaterial, builtIn: d.builtIn, askedWhen: d.askedWhen, status: d.active ? 1 : 0, updatedAt: row?.updatedAt ?? null,
      };
    }).filter((t) => (!query.statuses?.length || query.statuses.includes(t.status)) && (!q || t.label.toLowerCase().includes(q) || t.code.includes(q)));
  }
}
