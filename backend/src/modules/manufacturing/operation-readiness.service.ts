import { FloorTopUpService } from '../stock/floor-top-up.service';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { documents, jobCardSubmissions, operationCards, tools } from '../../db/schema';
import { SettingsService } from '../../core/settings/settings.service';
import { isKeptTool, neededMaterialLabel, neededToolLabel, OperationKind } from '../masters/domain/operations';
import { OperationTypesService } from '../masters/operation-types.service';
import { STEP_KINDS, StepKind } from '../process-steps/domain/process-step-rules';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { materialStepOf } from '../production/domain/plan-steps';
import { JobCardService } from '../production/job-card.service';
import { PlanningPolicyService } from '../stock/planning-policy.service';

/** The setting (owner 2026-11-19): an operation starts when its own materials and tools are ready (off: the job's whole material first) */
export const START_EACH_OPERATION = 'manufacturing.start_each_operation';

/** A plate, die or block step that is finished or reused */
const CLOSED_STEP = ['done', 'approved', 'reused'];

/** One step of the job, planned or carded: `key` names it back (an Operation Card's id, or its planned seq) */
/** outside: done at a job worker, who brings what the process works with (owner 2026-11-26: the laminator's film) */
export interface ReadyStep { key: string; seq: number; operation: OperationKind; toolSteps: string[]; outside?: boolean; toolIds?: string[] }
export interface Readiness {
  ready: boolean;
  /** What it waits for, in words ("Cyan (C): in the store, not issued yet") */
  waiting: string[];
  /** Its materials short in the store (not held, not issued), by item: what makes the job short for it */
  shortItems: string[];
  /** A material type the Process Master says it needs with none of it on the job: said (Planning, the submit), never waited for */
  missing: string[];
}

/**
 * When a job's operation may start (owner 2026-11-19: "the paper is in the store and the ink is still coming: let the
 * cutting run"). Each operation needs its own material and tools, as the Process Master says, not the whole job's:
 *   - each material line of the job goes to its process (materialStepOf): the paper to the first that takes paper, the
 *     inks to printing, a typed line to the process chosen for it, else the first that takes its type;
 *   - a store material is ready once some of it is issued to the job (its work in process); a floor material (ink,
 *     glue bought for stock: used at the step) once the job holds it or has used some;
 *   - a material type the process needs with nothing of it on the job is said (a planning gap: Planning and the
 *     submit show it), and not waited for: what is on the job is what the floor can wait for;
 *   - a tool is ready once its Process Approval step is done, approved or reused (a step the job doesn't ask is none).
 * Paper the step before gave is never waited for: only the first step that takes paper takes it from the store.
 */
@Injectable()
export class OperationReadinessService {
  constructor(
    private readonly settings: SettingsService,
    private readonly cards: JobCardService,
    private readonly opTypes: OperationTypesService,
    private readonly processSteps: ProcessStepsService,
    private readonly policies: PlanningPolicyService,
    private readonly floorSupply: FloorTopUpService,
  ) {}

  /** Whether the plant starts each operation on its own needs (the setting; on unless the owner turns it off) */
  async eachOperation(ctx: Ctx, at: { companyId: string; plantId: string }) {
    return (await this.settings.get<boolean>(ctx, START_EACH_OPERATION, at)).value !== false;
  }

  /**
   * The readiness of a job's Operation Cards (its open submission's plan, not a rework card), by card id: only the ones
   * not started yet are asked (a started one has what it needs)
   */
  async forCards(ctx: Ctx, cardId: string): Promise<Map<string, Readiness>> {
    const rows = await ctx.tx.select({ id: operationCards.id, seq: operationCards.seq, operation: operationCards.operation, toolSteps: operationCards.toolSteps, outside: operationCards.outside, toolIds: operationCards.toolIds, status: documents.status })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .innerJoin(jobCardSubmissions, eq(jobCardSubmissions.id, operationCards.submissionId))
      .where(and(eq(operationCards.cardId, cardId), eq(operationCards.kind, 'step'), inArray(documents.status, ['open', 'work_in_progress', 'on_hold', 'completed'])));
    const all = await this.of(ctx, cardId, rows.map((r) => ({ key: r.id, seq: r.seq, operation: r.operation, toolSteps: r.toolSteps, outside: r.outside, toolIds: r.toolIds })));
    return new Map([...all].filter(([id]) => rows.find((r) => r.id === id)?.status === 'open'));
  }

  /**
   * Which of the job's steps uses each of its items (owner 2026-11-23: the glue is the pasting's, never the printing's),
   * as readiness gives each material line to its process (materialStepOf) over the job's live steps; an item no step
   * takes has none
   */
  async stepsOfItems(ctx: Ctx, cardId: string): Promise<Map<string, Set<string>>> {
    const kinds = await this.opTypes.catalogue(ctx);
    const steps = (await ctx.tx.execute<{ operation: string }>(sql`
      select o.operation from operation_cards o join documents d on d.id = o.id join job_card_submissions s on s.id = o.submission_id
      where o.card_id = ${cardId} and o.kind = 'step' and s.withdrawn_at is null and d.status <> 'cancelled' order by o.seq`)).rows;
    const operations = [...new Set(steps.map((s) => s.operation))];
    const list = await this.cards.materialList(ctx, cardId);
    const out = new Map<string, Set<string>>();
    for (const l of list.lines.filter((x) => !x.inactive)) {
      const set = out.get(l.itemId) ?? new Set<string>();
      const step = materialStepOf(l, operations, kinds);
      if (step) set.add(step);
      out.set(l.itemId, set);
    }
    return out;
  }

  /** Each step's readiness, by its key */
  async of(ctx: Ctx, cardId: string, steps: ReadyStep[]): Promise<Map<string, Readiness>> {
    const kinds = await this.opTypes.catalogue(ctx);
    const card = await this.cards.get(ctx, cardId);
    const list = await this.cards.materialList(ctx, cardId);
    const { materials } = await this.cards.materials(ctx, cardId);
    const floor = await this.policies.boughtForStock(ctx, [...new Set(list.lines.map((l) => l.itemId))], [card.plantId]);
    // Where its floor items stand (owner 2026-11-23): a floor item is used on the Production Floor, so it is ready there only
    const atFloor = await this.floorSupply.floorFigures(ctx, card.plantId, [...floor]);
    const sheet = await this.processSteps.ofSheet(ctx, card.sheetId);
    const ordered = [...steps].sort((a, b) => a.seq - b.seq);
    const operations = [...new Set(ordered.map((s) => s.operation))];

    const lineState = (itemId: string, name: string) => {
      const m = materials.find((x) => x.itemId === itemId);
      // With any other paper taken instead of it (owner 2026-11-23): what that gives counts too
      const alike = materials.filter((x) => x.itemId === itemId || x.insteadOf === itemId);
      const issued = alike.reduce((t, x) => t + x.issued, 0);
      const held = alike.reduce((t, x) => t + x.reserved, 0);
      if (floor.has(itemId)) {
        const f = atFloor.get(itemId);
        // What the job may use of it (2026-11-26, the firm holds): its own share and the free stock; none, it waits, as the
        // Work Order's check and the entry say (before: ready on another job's glue, then entered with none used)
        const mayUse = held + (m?.free ?? 0);
        if ((f?.onFloor ?? 0) > 0 && mayUse <= 0) return { text: `${name}: what the Production Floor has is held for other jobs; this job's is bought (Low stock list)`, short: true };
        if ((f?.onFloor ?? 0) > 0) return null;
        if ((f?.coming ?? 0) > 0) return { text: `${name}: on its way to the Production Floor (the store's transfer, not moved yet)`, short: false };
        if ((f?.inStore ?? 0) > 0) return { text: `${name}: in ${f?.sourceName ?? 'the store'}, not on the Production Floor yet (Ask the store)`, short: false };
        return { text: `${name}: not in stock yet${(m?.requested ?? 0) > 0 ? ' (asked on its MR)' : ''}`, short: true };
      }
      if (issued > 0) return null;
      if (held > 0) return { text: `${name}: in the store, not issued to the job yet (Issue Material)`, short: false };
      return { text: `${name}: not in stock yet${(m?.requested ?? 0) > 0 ? ' (asked on its MR)' : ''}`, short: true };
    };

    const chosenIds = [...new Set(ordered.flatMap((s) => s.toolIds ?? []))];
    const chosen = chosenIds.length ? await ctx.tx.select({ id: tools.id, kind: tools.kind }).from(tools).where(inArray(tools.id, chosenIds)) : [];
    // The kept tools the Tool master has at all (owner 2026-12-04: "not chosen" when there is none to choose said it wrong)
    const keptKinds = new Set((await ctx.tx.selectDistinct({ kind: tools.kind }).from(tools).where(eq(tools.status, 1))).map((t) => t.kind));
    const out = new Map<string, Readiness>();
    for (const s of ordered) {
      const def = kinds.def(s.operation);
      const waiting: string[] = [];
      const shortItems: string[] = [];
      const missing: string[] = [];
      const mine = list.lines.filter((l) => !l.inactive && materialStepOf(l, operations, kinds) === s.operation);
      // One line a process (owner 2026-12-04: a line per material type was noise)
      const lacks: string[] = [];
      for (const type of def.materials) {
        const ofType = mine.filter((l) => l.itemType === type);
        // Paper the step before gave: not the store's
        if (!ofType.length && type === 'paper' && materialStepOf({ itemType: 'paper', operation: null, from: 'calculated' }, operations, kinds) !== s.operation) continue;
        // At a job worker the job worker brings it (owner 2026-11-26: the laminator's film); sent from the store only when entered
        if (!ofType.length && !s.outside) lacks.push(neededMaterialLabel(type));
      }
      if (lacks.length) missing.push(`${kinds.label(s.operation)}: no ${lacks.join(' or ')} on the job (Material for this job)`);
      for (const l of mine) {
        const state = lineState(l.itemId, l.itemName);
        if (!state) continue;
        waiting.push(state.text);
        if (state.short) shortItems.push(l.itemId);
      }
      for (const need of s.toolSteps) {
        // A kept tool (owner 2026-11-26: Spot UV's film): one chosen for the step on Production Planning
        if (isKeptTool(need)) {
          if (!(s.toolIds ?? []).some((id) => chosen.some((t) => t.id === id && t.kind === need))) {
            waiting.push(keptKinds.has(need) ? `${neededToolLabel(need)}: not chosen (Production Planning, or its Operation Card once in production)` : `${neededToolLabel(need)}: none in the Tool master (add one under Master › Tools, then choose it on Production Planning)`);
          }
          continue;
        }
        const asked = sheet.needs.find((n) => n.kind === need);
        if (!asked?.needed) continue;
        const made = sheet.steps.filter((x) => x.kind === need && x.status !== 'cancelled');
        const done = asked.artworks
          ? asked.artworks.every((a) => made.some((x) => x.artworkId === a.artworkId && CLOSED_STEP.includes(x.status)))
          : made.some((x) => CLOSED_STEP.includes(x.status));
        if (!done) waiting.push(`${STEP_KINDS[need as StepKind].label}: ${made.length ? `being made (${made.map((x) => x.number).join(', ')})` : 'not made yet'}`);
      }
      out.set(s.key, { ready: waiting.length === 0, waiting: [...new Set(waiting)], shortItems: [...new Set(shortItems)], missing });
    }
    return out;
  }
}
