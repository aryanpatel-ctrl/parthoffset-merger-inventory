import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal, scopesFor } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { operationStandards, plants } from '../../db/schema';
import { idOf, optionalText, textOf } from '../../common/fields';
import { OPERATION_KINDS, operationKindOf, OperationKind } from './domain/operations';
import { STANDARD_FIGURES, StandardFigure, standardFiguresOf, StandardRow, StandardSource, standardSourceOf } from './domain/standard-values';
import { OperationTypesService } from './operation-types.service';

export interface OperationStandardInput {
  /** None: every plant's */
  plantId?: string | null;
  operation?: string;
  speedPerHour?: number | string | null;
  makeReadyMinutes?: number | string | null;
  makeReadyWaste?: number | string | null;
  runningWastePct?: number | string | null;
  /** factory (the default) or estimate */
  source?: string;
  notes?: string | null;
  reason?: string;
}

const num = (v: string | number | null) => (v === null ? null : Number(v));

/**
 * Standard values per operation (SAP: standard values; D365: operation relations for all items, or for a site): an
 * operation's speed, make-ready time and waste, and running waste, for every plant or one plant; a machine's own figure
 * comes first (domain/standard-values resolveFigures). One active row per operation and plant: setting it again edits
 * that row (its change document says from and to). Every plant's row needs the right for the whole tenant, a plant's
 * the plant's.
 */
@Injectable()
export class OperationStandardsService {
  constructor(private readonly audit: AuditService, private readonly opTypes: OperationTypesService) {}

  private async plantOf(ctx: Ctx, given: unknown) {
    if (given === undefined || given === null || given === '') return null;
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, name: plants.name }).from(plants)
      .where(and(eq(plants.id, idOf(given, 'plant')), eq(plants.status, 1))).limit(1);
    if (!p) throw new DomainError('Plant not found (or not active)', 404);
    return p;
  }

  private assertRight(actor: Principal, plant: { id: string; companyId: string } | null) {
    if (plant) return assertCan(actor, 'operationStandard_update', { companyId: plant.companyId, plantId: plant.id }, 'set standard values here');
    if (scopesFor(actor, 'operationStandard_update') !== 'all') {
      throw new DomainError('You do not have the right to set every plant\'s standard values (operationStandard_update for the whole tenant)', 403);
    }
  }

  /** Sets an operation's figures for every plant or one plant: a new row, or the active one edited */
  async set(ctx: Ctx, actor: Principal, input: OperationStandardInput) {
    const kinds = await this.opTypes.catalogue(ctx);
    const plant = await this.plantOf(ctx, input.plantId);
    this.assertRight(actor, plant);
    const operation = operationKindOf(input.operation, kinds);
    const figures = standardFiguresOf(input);
    if (STANDARD_FIGURES.every((f) => figures[f] === null)) throw new DomainError(`${kinds.label(operation)}: give at least one figure (speed, make-ready time, make-ready waste, running waste)`, 422);
    const source = standardSourceOf(input.source);
    const notes = optionalText(input.notes, 'Notes', 1000);
    const [before] = await ctx.tx.select().from(operationStandards).where(and(
      eq(operationStandards.operation, operation), plant ? eq(operationStandards.plantId, plant.id) : isNull(operationStandards.plantId), eq(operationStandards.status, 1),
    )).limit(1);
    const values = {
      speedPerHour: figures.speedPerHour, makeReadyMinutes: figures.makeReadyMinutes?.toString() ?? null, makeReadyWaste: figures.makeReadyWaste,
      runningWastePct: figures.runningWastePct?.toString() ?? null, source, notes,
    };
    if (!before) {
      const [row] = await ctx.tx.insert(operationStandards).values({ tenantId: ctx.tenantId, plantId: plant?.id ?? null, operation, ...values, createdBy: ctx.userId })
        .returning({ id: operationStandards.id });
      await this.audit.record(ctx, {
        docType: 'OPERATION_STANDARD', docId: row.id, action: 'create',
        changes: [{ field: 'figures', from: null, to: { operation, plant: plant?.name ?? 'every plant', ...figures, source } }], reason: optionalText(input.reason, 'Reason'),
      });
      return this.get(ctx, row.id);
    }
    const was = { ...this.figuresOf(before), source: before.source, notes: before.notes };
    const now = { ...figures, source, notes };
    const changes = (Object.keys(now) as (keyof typeof now)[]).filter((k) => was[k] !== now[k]).map((field) => ({ field, from: was[field], to: now[field] }));
    if (!changes.length) return this.get(ctx, before.id);
    await ctx.tx.update(operationStandards).set({ ...values, updatedAt: new Date() }).where(eq(operationStandards.id, before.id));
    await this.audit.record(ctx, { docType: 'OPERATION_STANDARD', docId: before.id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, before.id);
  }

  /** A wrong row taken off: its row stays, inactive, and a machine's own figure or the wider row reads instead */
  async remove(ctx: Ctx, actor: Principal, id: string, reason?: string) {
    const before = await this.get(ctx, id);
    if (before.status !== 1) return before;
    const [plant] = before.plantId ? await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, before.plantId)).limit(1) : [null];
    this.assertRight(actor, plant ?? null);
    await ctx.tx.update(operationStandards).set({ status: 0, updatedAt: new Date() }).where(eq(operationStandards.id, id));
    await this.audit.record(ctx, { docType: 'OPERATION_STANDARD', docId: id, action: 'delete', changes: [{ field: 'status', from: 1, to: 0 }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  private figuresOf(r: typeof operationStandards.$inferSelect): Record<StandardFigure, number | null> {
    return { speedPerHour: r.speedPerHour, makeReadyMinutes: num(r.makeReadyMinutes), makeReadyWaste: r.makeReadyWaste, runningWastePct: num(r.runningWastePct) };
  }

  async get(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const [r] = await ctx.tx.select().from(operationStandards).where(eq(operationStandards.id, id)).limit(1);
    if (!r) throw new DomainError('Standard values not found', 404);
    const kind = kinds.def(r.operation);
    const [p] = r.plantId ? await ctx.tx.select({ name: plants.name }).from(plants).where(eq(plants.id, r.plantId)) : [null];
    return {
      id: r.id, plantId: r.plantId, plantName: p?.name ?? null, operation: r.operation as OperationKind, label: kind.label,
      speedUnit: kind.unitIn === 'Pcs' ? 'pieces' : 'sheets', ...this.figuresOf(r), source: r.source as StandardSource, notes: r.notes, status: r.status, updatedAt: r.updatedAt,
    };
  }

  /**
   * Every row (every plant's, then each plant's own); with ?plantId=, every plant's and that plant's only, or with
   * everyPlant every plant's alone; in the floor's order. The active rows, or those of `statuses` (0: removed)
   */
  async list(ctx: Ctx, query: { plantId?: string; everyPlant?: boolean; statuses?: number[] }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const plantId = textOf(query.plantId) ? idOf(query.plantId, 'plant') : null;
    // `statuses` only as a list (a route passing its query on gives text): else the active rows
    const statuses = Array.isArray(query.statuses) && query.statuses.length ? query.statuses.map(Number) : [1];
    const rows = await ctx.tx.select({ id: operationStandards.id }).from(operationStandards).where(and(
      inArray(operationStandards.status, statuses),
      query.everyPlant === true ? isNull(operationStandards.plantId) : plantId ? or(isNull(operationStandards.plantId), eq(operationStandards.plantId, plantId)) : undefined,
    )).orderBy(sql`array_position(${sql.raw(`array[${kinds.codes().map((k) => `'${k.replace(/'/g, "''")}'`).join(', ')}]::text[]`)}, ${operationStandards.operation})`, sql`${operationStandards.plantId} nulls first`,
      // The active row before the ones removed, the last removed first
      sql`${operationStandards.status} desc`, sql`${operationStandards.updatedAt} desc`);
    return Promise.all(rows.map((r) => this.get(ctx, r.id)));
  }

  /** The active rows a plant's operations take (its own and every plant's), for resolveFigures */
  async forPlant(ctx: Ctx, plantId: string): Promise<StandardRow[]> {
    const rows = await ctx.tx.select().from(operationStandards).where(and(
      eq(operationStandards.status, 1), or(isNull(operationStandards.plantId), eq(operationStandards.plantId, plantId)),
    )).orderBy(asc(operationStandards.operation));
    return rows.map((r) => ({ operation: r.operation as OperationKind, plantId: r.plantId, source: r.source as StandardSource, ...this.figuresOf(r) }));
  }
}
