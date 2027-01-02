import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import type { ProgressDifference, ProgressProvider } from '../../core/progress/progress-queue.service';
import { Ctx } from '../../db/db.service';
import { qualified } from '../../db/sql-helpers';
import { localToday } from '../../common/local-dates';
import { roundTo } from '../../common/numbers';
import { ItemsService } from '../masters/items.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import type { VendorStockDoc, VendorStockSource } from '../stock/vendor-stock-hooks';
import { companies, documents, plants, processStepQc, processStepRounds, processSteps, stockMovements, storageLocations, suppliers, users, vendorToolStockMoves } from '../../db/schema';
import { extraPiecesOf, isRepeat, piecesOf, STEP_KINDS, StepKind, VENDOR_STOCK, vendorStockKindOf } from './domain/process-step-rules';

/** Statuses in which a step's pieces are not being made: not sent yet, a tool reused, cancelled */
const NOT_MADE = ['pending', 'draft', 'reused', 'cancelled'];
const MOVE_WORDS = { added: 'Added', counted: 'Count put right', used: 'Used', returned: 'Back to our stock', taken_back: 'Taken back' } as const;

/**
 * Our stock kept at tooling vendors (owner 2026-12-26: 500 blank plates at the plate vendor; a job of 4 leaves 496; a
 * plate rejected at QC is remade from the vendor's own when it is its mistake, from ours when it is ours: 495). Kept per
 * vendor and kind as signed moves. A step's use is worked out from the step as it stands (its pieces once sent, its
 * extra plates not the vendor's mistake, its remakes of our mistake) and the difference posted, so a send, a change, a
 * QC, a cancel or a Received taken back each leave the count right. A vendor with nothing of ours added for a kind keeps
 * no count of ours for it: its steps use the vendor's own. So do the pieces asked for before ours were there (sent, an
 * extra, a remake): they stay the vendor's own when they come in later. Each move is posted in the stock ledger too, at
 * the vendor's own place, before its transaction commits (0375, the progress queue: no change of the count can miss it)
 */
@Injectable()
export class VendorStockService implements VendorStockSource, ProgressProvider {
  constructor(private readonly audit: AuditService, private readonly org: OrgService, private readonly items: ItemsService, private readonly ledger: StockLedgerService) {}

  private async supplier(ctx: Ctx, id: unknown) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError('Choose the vendor', 422);
    const [v] = await ctx.tx.select({ id: suppliers.id, name: suppliers.name, status: suppliers.status, roles: suppliers.roles }).from(suppliers).where(eq(suppliers.id, id)).limit(1);
    if (!v) throw new DomainError('Vendor not found', 404);
    return v;
  }

  // ------------------------------------------------------------------ the documents that put stock there (VendorStockHooks)

  async vendor(ctx: Ctx, id: unknown, current?: string | null) {
    const v = await this.supplier(ctx, id);
    if (v.id === current) return v;
    if (v.status !== 1) throw new DomainError(`${v.name} is inactive: nothing is sent to them`, 422);
    if (!v.roles.includes('tooling')) throw new DomainError(`${v.name} is not a tooling vendor (Master › Supplier)`, 422);
    return v;
  }

  async add(ctx: Ctx, doc: VendorStockDoc, to: { supplierId: string; kind: StepKind }, quantity: number, note: string, value: number) {
    const q = roundTo(quantity, 3);
    if (!Number.isInteger(q) || q < 1) throw new DomainError(`${doc.number}: ${VENDOR_STOCK[to.kind].label.toLowerCase()} are counted in whole pieces, not ${q}`, 422);
    await this.lock(ctx, to.supplierId, to.kind);
    await ctx.tx.insert(vendorToolStockMoves).values({ tenantId: ctx.tenantId, supplierId: to.supplierId, kind: to.kind, quantity: q, what: 'added', docId: doc.id, note: note.slice(0, 500), value: String(roundTo(Math.max(0, value), 4)), createdBy: ctx.userId });
  }

  async takeBack(ctx: Ctx, doc: VendorStockDoc, why: string) {
    const put = await ctx.tx.select({ supplierId: vendorToolStockMoves.supplierId, kind: vendorToolStockMoves.kind, name: suppliers.name, q: sql<number>`sum(${vendorToolStockMoves.quantity})::int` })
      .from(vendorToolStockMoves).innerJoin(suppliers, eq(suppliers.id, vendorToolStockMoves.supplierId)).where(eq(vendorToolStockMoves.docId, doc.id))
      .groupBy(vendorToolStockMoves.supplierId, vendorToolStockMoves.kind, suppliers.name).orderBy(vendorToolStockMoves.supplierId, vendorToolStockMoves.kind);
    for (const p of put) {
      const q = Number(p.q);
      if (q <= 0) continue;
      const kind = p.kind as StepKind;
      await this.lock(ctx, p.supplierId, kind);
      const { balance } = await this.balance(ctx, p.supplierId, kind);
      if (balance < q) throw new DomainError(`${doc.number} can't be cancelled: ${p.name} has ${balance} of its ${q} ${VENDOR_STOCK[kind].label.toLowerCase()} left`, 409);
      await ctx.tx.insert(vendorToolStockMoves).values({ tenantId: ctx.tenantId, supplierId: p.supplierId, kind, quantity: -q, what: 'taken_back', docId: doc.id, note: why.slice(0, 500), createdBy: ctx.userId });
    }
  }

  /** One change at a time to a vendor's count of a kind (till the end of the transaction): never used and taken back at once */
  private lock(ctx: Ctx, supplierId: string, kind: StepKind) {
    return ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`vendor-stock:${ctx.tenantId}:${supplierId}:${kind}`}, 0))`);
  }

  // ------------------------------------------------------------------ the stock ledger (0375)

  /** These vendors' moves not in the stock ledger yet, posted in the order they were made (the progress queue calls it) */
  async refresh(ctx: Ctx, supplierIds: string[]) {
    for (const supplierId of [...supplierIds].sort()) {
      const kinds = await ctx.tx.selectDistinct({ kind: vendorToolStockMoves.kind }).from(vendorToolStockMoves)
        .where(and(eq(vendorToolStockMoves.supplierId, supplierId), isNull(vendorToolStockMoves.postedDocId))).orderBy(vendorToolStockMoves.kind);
      for (const { kind } of kinds) await this.post(ctx, supplierId, kind as StepKind);
    }
  }

  /** The vendors with a move the ledger does not show (made before 0375) */
  async differences(ctx: Ctx): Promise<ProgressDifference[]> {
    const rows = await ctx.tx.select({ id: vendorToolStockMoves.supplierId, name: suppliers.name, n: sql<number>`count(*)::int` }).from(vendorToolStockMoves)
      .innerJoin(suppliers, eq(suppliers.id, vendorToolStockMoves.supplierId)).where(isNull(vendorToolStockMoves.postedDocId)).groupBy(vendorToolStockMoves.supplierId, suppliers.name);
    return rows.map((r) => ({ kind: 'vendor_stock', id: r.id, label: `Our blanks at ${r.name}`, field: 'moves not in the stock ledger', stored: r.n, worked: 0 }));
  }

  private async post(ctx: Ctx, supplierId: string, kind: StepKind) {
    await this.lock(ctx, supplierId, kind);
    // Made in one transaction, they have one time: what comes in goes first, so the count never passes below 0
    const moves = await ctx.tx.select().from(vendorToolStockMoves)
      .where(and(eq(vendorToolStockMoves.supplierId, supplierId), eq(vendorToolStockMoves.kind, kind), isNull(vendorToolStockMoves.postedDocId)))
      .orderBy(asc(vendorToolStockMoves.createdAt), desc(vendorToolStockMoves.quantity), asc(vendorToolStockMoves.id));
    if (!moves.length) return;
    const itemId = await this.items.systemItem(ctx, `blank_${kind}`, `${VENDOR_STOCK[kind].label} at tooling vendors`, 'Nos');
    const placeId = await this.placeOf(ctx, supplierId, itemId);
    for (const m of moves) {
      const rate = m.quantity < 0 ? undefined : await this.rateOf(ctx, m, itemId, placeId);
      const posted = await this.ledger.post(ctx, {
        reference: m.docId ?? m.stepId ? { docId: (m.docId ?? m.stepId) as string } : undefined, idempotencyKey: `VTS:${m.id}`, reason: m.note ?? MOVE_WORDS[m.what as keyof typeof MOVE_WORDS],
        lines: [{ movementType: m.quantity > 0 ? 'blank_in' : 'blank_out', itemId, storageLocationId: placeId, stockType: 'unrestricted', quantity: Math.abs(m.quantity), ...(rate === undefined ? {} : { rate }) }],
      }, { fromDocument: true });
      await ctx.tx.update(vendorToolStockMoves).set({ postedDocId: posted.id }).where(eq(vendorToolStockMoves.id, m.id));
    }
  }

  /** What a piece coming into the count is worth: as it left our stock; given back by a step, as it was used; else as those there (none: nothing) */
  private async rateOf(ctx: Ctx, m: typeof vendorToolStockMoves.$inferSelect, itemId: string, placeId: string): Promise<number | undefined> {
    if (m.value !== null) return Number(m.value) / m.quantity;
    if (m.stepId) {
      const [used] = await ctx.tx.select({ q: sql<string>`coalesce(-sum(${stockMovements.quantity}), 0)`, v: sql<string>`coalesce(-sum(${stockMovements.value}), 0)` }).from(vendorToolStockMoves)
        .innerJoin(stockMovements, eq(stockMovements.materialDocId, vendorToolStockMoves.postedDocId)).where(and(eq(vendorToolStockMoves.stepId, m.stepId), eq(vendorToolStockMoves.what, 'used')));
      if (Number(used?.q) > 0) return Number(used.v) / Number(used.q);
    }
    const [there] = await ctx.tx.select({ q: sql<string>`coalesce(sum(${stockMovements.quantity}), 0)` }).from(stockMovements).where(and(eq(stockMovements.itemId, itemId), eq(stockMovements.storageLocationId, placeId)));
    return Number(there?.q) > 0 ? undefined : 0;
  }

  /** The vendor's own place our blanks of this kind lie in: where they already are, else at the first plant (a vendor's count is one, for every plant) */
  private async placeOf(ctx: Ctx, supplierId: string, itemId: string): Promise<string> {
    const [was] = await ctx.tx.select({ id: storageLocations.id }).from(stockMovements).innerJoin(storageLocations, eq(storageLocations.id, stockMovements.storageLocationId))
      .where(and(eq(stockMovements.itemId, itemId), eq(storageLocations.supplierId, supplierId), eq(storageLocations.status, 1))).orderBy(desc(stockMovements.createdAt)).limit(1);
    if (was) return was.id;
    const [plant] = await ctx.tx.select({ id: plants.id }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.status, 1)).orderBy(asc(companies.code), asc(plants.code)).limit(1);
    if (!plant) throw new DomainError('No active plant: our blanks at a vendor need one', 422);
    const [v] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
    return (await this.org.vendorPlaceOf(ctx, plant.id, v)).id;
  }

  // ------------------------------------------------------------------ the count

  /**
   * Our count at a vendor for a kind: whether one is kept, and what is there. Kept once stock was put there or counted;
   * a send since taken back leaves none
   */
  async balance(ctx: Ctx, supplierId: string, kind: StepKind) {
    const [r] = await ctx.tx.select({
      tracked: sql<boolean>`coalesce(bool_or(${vendorToolStockMoves.what} = 'counted'), false) or coalesce(sum(${vendorToolStockMoves.quantity}) filter (where ${vendorToolStockMoves.what} in ('added', 'taken_back')), 0) > 0`,
      balance: sql<number>`coalesce(sum(${vendorToolStockMoves.quantity}), 0)::int`,
    }).from(vendorToolStockMoves).where(and(eq(vendorToolStockMoves.supplierId, supplierId), eq(vendorToolStockMoves.kind, kind)));
    return { tracked: !!r?.tracked, balance: Number(r?.balance ?? 0) };
  }

  /** What one step stands at: its vendor's count for its kind and what the step has taken from it */
  async ofStep(ctx: Ctx, step: { id: string; kind: StepKind; supplierId: string | null }) {
    const [used] = await ctx.tx.select({ q: sql<number>`coalesce(-sum(${vendorToolStockMoves.quantity}), 0)::int` }).from(vendorToolStockMoves).where(eq(vendorToolStockMoves.stepId, step.id));
    if (!step.supplierId) return { label: VENDOR_STOCK[step.kind].label, tracked: false, balance: 0, usedHere: Number(used?.q ?? 0), supplierName: null };
    const [v] = await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, step.supplierId)).limit(1);
    return { label: VENDOR_STOCK[step.kind].label, ...(await this.balance(ctx, step.supplierId, step.kind)), usedHere: Number(used?.q ?? 0), supplierName: v?.name ?? null };
  }

  /**
   * A step's use of our stock put right (after its send, a change, a QC, a cancel, a Received taken back): what it
   * should have taken from its vendor now against what it has, the difference posted as used or returned. An entry's
   * other step uses nothing of its own (the entry's first step makes the block). More than the vendor has of ours is
   * refused: add it first. `askedNow`: received by phone without a send, so its pieces were asked for now
   */
  async syncStep(ctx: Ctx, stepId: string, { askedNow = false } = {}) {
    const [row] = await ctx.tx.select({ id: processSteps.id, kind: processSteps.kind, supplierId: processSteps.supplierId, details: processSteps.details, groupId: processSteps.groupId, status: documents.status, number: documents.number, timeZone: companies.timeZone })
      .from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id)).innerJoin(companies, eq(companies.id, processSteps.companyId)).where(eq(processSteps.id, stepId)).limit(1);
    if (!row) return;
    const kind = row.kind as StepKind;
    const member = !!row.groupId && row.groupId !== row.id;
    const made = !member && !isRepeat(row.details) && !NOT_MADE.includes(row.status);
    const had = await ctx.tx.select({ supplierId: vendorToolStockMoves.supplierId, q: sql<number>`sum(${vendorToolStockMoves.quantity})::int` }).from(vendorToolStockMoves)
      .where(eq(vendorToolStockMoves.stepId, stepId)).groupBy(vendorToolStockMoves.supplierId);
    const oursAt = await this.oursAt(ctx, row.supplierId, kind);
    const sentAt = await this.askedAt(ctx, stepId);
    const baseOurs = sentAt ? oursAt((at) => at <= sentAt) : askedNow || had.some((h) => Number(h.q) < 0);
    const qcs = await ctx.tx.select({ rejected: processStepQc.rejected, fault: processStepQc.fault, decidedAt: processStepQc.decidedAt }).from(processStepQc)
      .where(and(eq(processStepQc.stepId, stepId), sql`${processStepQc.cancelledAt} is null`));
    const remakes = qcs.filter((q) => q.fault === 'ours' && oursAt((at) => at <= q.decidedAt)).reduce((t, q) => t + q.rejected, 0);
    const parts = made ? { base: baseOurs ? piecesOf(row.details) : 0, extras: extraPiecesOf(row.details, (day) => !day || oursAt((at) => localToday(row.timeZone, at) <= day)), remakes } : { base: 0, extras: 0, remakes: 0 };
    const want = parts.base + parts.extras + parts.remakes;
    // What it is made of, said on each move (4 plates + 1 extra + 1 remade, our mistake)
    const piece = VENDOR_STOCK[kind].piece;
    const madeOf = [(parts.base || want === 0) && `${parts.base} ${piece}${parts.base === 1 ? '' : 's'}`, parts.extras && `${parts.extras} extra`, parts.remakes && `${parts.remakes} remade (our mistake)`].filter(Boolean).join(' + ');
    const target = row.supplierId && want > 0 && (await this.balance(ctx, row.supplierId, kind)).tracked ? row.supplierId : null;
    const vendors = new Set([...had.map((h) => h.supplierId), ...(target ? [target] : [])]);
    const label = VENDOR_STOCK[kind].label.toLowerCase();
    for (const supplierId of vendors) {
      const now = Number(had.find((h) => h.supplierId === supplierId)?.q ?? 0);
      const delta = (supplierId === target ? -want : 0) - now;
      if (!delta) continue;
      if (delta < 0) {
        await this.lock(ctx, supplierId, kind);
        const { balance } = await this.balance(ctx, supplierId, kind);
        if (balance + delta < 0) {
          const [v] = await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
          throw new DomainError(`Our ${label} at ${v?.name ?? 'the vendor'}: ${balance} left, ${-delta} more needed for ${row.number}. Add them on Process Approval › Stock at vendors first`, 409);
        }
      }
      const note = delta < 0
        ? `${row.number}: ${-delta} used${now ? ` more, ${want} in all` : ''} (${madeOf})`
        : `${row.number}: ${delta} not used (${row.status === 'cancelled' ? 'cancelled' : supplierId !== target ? 'went to another vendor' : want ? `now ${madeOf}` : 'taken back'})`;
      await ctx.tx.insert(vendorToolStockMoves).values({ tenantId: ctx.tenantId, supplierId, kind, quantity: delta, what: delta < 0 ? 'used' : 'returned', stepId, note, createdBy: ctx.userId });
    }
  }

  /** Whether we kept a count of ours at the vendor at a time (`until` takes the moves up to it), as `balance` says it for now */
  private async oursAt(ctx: Ctx, supplierId: string | null, kind: StepKind) {
    const put = supplierId ? await ctx.tx.select({ what: vendorToolStockMoves.what, quantity: vendorToolStockMoves.quantity, at: vendorToolStockMoves.createdAt }).from(vendorToolStockMoves)
      .where(and(eq(vendorToolStockMoves.supplierId, supplierId), eq(vendorToolStockMoves.kind, kind), inArray(vendorToolStockMoves.what, ['added', 'taken_back', 'counted']))) : [];
    return (until: (at: Date) => boolean) => {
      const then = put.filter((m) => until(m.at));
      return then.some((m) => m.what === 'counted') || then.reduce((n, m) => n + (m.what === 'counted' ? 0 : m.quantity), 0) > 0;
    };
  }

  /** When a step's pieces were asked of the vendor: its latest send, not a round that only remakes what QC rejected; null: never sent */
  private async askedAt(ctx: Ctx, stepId: string): Promise<Date | null> {
    const [r] = await ctx.tx.select({ at: processStepRounds.sentAt }).from(processStepRounds)
      .where(and(eq(processStepRounds.stepId, stepId), sql`not exists (select 1 from ${processStepQc} c where c.step_id = ${stepId} and c.rejected > 0 and c.round_no = ${qualified(processStepRounds.roundNo)} - 1)`))
      .orderBy(desc(processStepRounds.roundNo)).limit(1);
    return r?.at ?? null;
  }

  /** Every vendor and kind with a count of ours: what is there, the last move */
  async list(ctx: Ctx, query: { supplierId?: string; kind?: string } = {}) {
    const rows = await ctx.tx.select({
      supplierId: vendorToolStockMoves.supplierId, supplierName: suppliers.name, supplierCode: suppliers.code, kind: vendorToolStockMoves.kind,
      balance: sql<number>`sum(${vendorToolStockMoves.quantity})::int`, added: sql<number>`coalesce(sum(${vendorToolStockMoves.quantity}) filter (where ${vendorToolStockMoves.what} in ('added', 'taken_back')), 0)::int`,
      used: sql<number>`coalesce(-sum(${vendorToolStockMoves.quantity}) filter (where ${vendorToolStockMoves.what} in ('used', 'returned')), 0)::int`,
      lastAt: sql<Date>`max(${vendorToolStockMoves.createdAt})`,
    }).from(vendorToolStockMoves).innerJoin(suppliers, eq(suppliers.id, vendorToolStockMoves.supplierId))
      .where(and(query.supplierId ? eq(vendorToolStockMoves.supplierId, query.supplierId) : undefined, query.kind ? eq(vendorToolStockMoves.kind, vendorStockKindOf(query.kind)) : undefined))
      .groupBy(vendorToolStockMoves.supplierId, suppliers.name, suppliers.code, vendorToolStockMoves.kind)
      .orderBy(suppliers.name, vendorToolStockMoves.kind);
    return rows.map((r) => ({ ...r, kindLabel: STEP_KINDS[r.kind as StepKind].label, stockLabel: VENDOR_STOCK[r.kind as StepKind].label, balance: Number(r.balance), added: Number(r.added), used: Number(r.used) }));
  }

  /** One vendor's moves of a kind, the latest first, each with its step and who */
  async history(ctx: Ctx, supplierId: string, kind: unknown) {
    const k = vendorStockKindOf(kind);
    const v = await this.supplier(ctx, supplierId);
    const moves = await ctx.tx.select({
      id: vendorToolStockMoves.id, quantity: vendorToolStockMoves.quantity, what: vendorToolStockMoves.what, note: vendorToolStockMoves.note, createdAt: vendorToolStockMoves.createdAt,
      stepId: vendorToolStockMoves.stepId, stepNumber: documents.number, docType: documents.docType, docId: vendorToolStockMoves.docId, byName: users.name,
    }).from(vendorToolStockMoves).leftJoin(documents, sql`${documents.id} = coalesce(${vendorToolStockMoves.stepId}, ${vendorToolStockMoves.docId})`).leftJoin(users, eq(users.id, vendorToolStockMoves.createdBy))
      .where(and(eq(vendorToolStockMoves.supplierId, v.id), eq(vendorToolStockMoves.kind, k))).orderBy(desc(vendorToolStockMoves.createdAt), desc(vendorToolStockMoves.id));
    return { supplierId: v.id, supplierName: v.name, kind: k, kindLabel: STEP_KINDS[k].label, stockLabel: VENDOR_STOCK[k].label, ...(await this.balance(ctx, v.id, k)), moves: moves.map((m) => ({ ...m, word: MOVE_WORDS[m.what as keyof typeof MOVE_WORDS] })) };
  }

  /** Stock of ours already at a vendor, typed in (what goes there now: a stock transfer or a PO delivered there): how many, a note */
  async addByHand(ctx: Ctx, input: { supplierId?: unknown; kind?: unknown; quantity?: unknown; note?: unknown }) {
    const kind = vendorStockKindOf(input.kind);
    const v = await this.supplier(ctx, input.supplierId);
    const quantity = Number(input.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) throw new DomainError('How many: a whole number from 1 to 100000', 422);
    const note = this.noteOf(input.note, false);
    await ctx.tx.insert(vendorToolStockMoves).values({ tenantId: ctx.tenantId, supplierId: v.id, kind, quantity, what: 'added', note, createdBy: ctx.userId });
    await this.audit.record(ctx, { docType: 'SUPPLIER', docId: v.id, action: 'update', changes: [{ field: `our ${VENDOR_STOCK[kind].label.toLowerCase()} at the vendor`, from: null, to: `+${quantity}` }], reason: note ?? undefined });
    return this.history(ctx, v.id, kind);
  }

  /** The count put right (counted at the vendor): what is there now, and why it differs */
  async count(ctx: Ctx, input: { supplierId?: unknown; kind?: unknown; count?: unknown; note?: unknown }) {
    const kind = vendorStockKindOf(input.kind);
    const v = await this.supplier(ctx, input.supplierId);
    const count = Number(input.count);
    if (!Number.isInteger(count) || count < 0 || count > 100000) throw new DomainError('What is there now: a whole number from 0 to 100000', 422);
    const note = this.noteOf(input.note, true);
    await this.lock(ctx, v.id, kind);
    const { balance } = await this.balance(ctx, v.id, kind);
    if (count === balance) throw new DomainError(`The count is ${balance} already`, 409);
    await ctx.tx.insert(vendorToolStockMoves).values({ tenantId: ctx.tenantId, supplierId: v.id, kind, quantity: count - balance, what: 'counted', note, createdBy: ctx.userId });
    await this.audit.record(ctx, { docType: 'SUPPLIER', docId: v.id, action: 'update', changes: [{ field: `our ${VENDOR_STOCK[kind].label.toLowerCase()} at the vendor`, from: balance, to: count }], reason: note ?? undefined });
    return this.history(ctx, v.id, kind);
  }

  private noteOf(v: unknown, required: boolean) {
    const note = typeof v === 'string' ? v.trim() || null : null;
    if (required && (!note || note.length < 5)) throw new DomainError('Why does the count differ? Say it (at least 5 characters)', 422);
    if (note && note.length > 500) throw new DomainError('The note is at most 500 characters', 422);
    return note;
  }

  /** The vendors a stock can be added for: tooling suppliers */
  async vendors(ctx: Ctx) {
    return ctx.tx.select({ id: suppliers.id, name: suppliers.name, code: suppliers.code }).from(suppliers)
      .where(and(eq(suppliers.status, 1), sql`${suppliers.roles} @> array['tooling']::text[]`)).orderBy(suppliers.name);
  }
}
