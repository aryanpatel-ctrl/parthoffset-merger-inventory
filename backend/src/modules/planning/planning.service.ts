import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { addDays, localToday } from '../../common/local-dates';
import { roundTo } from '../../common/numbers';
import { Ctx } from '../../db/db.service';
import { companies, documents, items, materialRequisitions, mrLinePegs, mrLines, mrpProposals, mrpRuns, plants, users } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { UNITS } from '../masters/domain/units';
import { DEFAULT_LEAD_TIME_DAYS } from '../stock/domain/reorder-rules';
import { JOB_DEMAND, ReservationService, USABLE_KINDS } from '../stock/reservation.service';
import { MR_RESERVING } from '../stock/domain/mr-rules';
import { MrService, PRQ } from '../stock/mr.service';
import { PlanningPolicyService } from '../stock/planning-policy.service';
import { ProcurementHooks } from '../stock/procurement-hooks';
import { ProjectedStockService } from '../stock/projected-stock.service';
import { ReorderService } from '../stock/reorder.service';
import { StoragePolicyService } from '../stock/storage-policy.service';
import { ACTION_WORDS, planMaterial, Proposal, ProposalAction } from './domain/mrp-rules';

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/**
 * MRP (final flow stage 12): reads what jobs still need, usable stock and everything coming, and recommends. It changes no
 * demand, moves no stock and buys nothing. A buy proposal becomes a Purchase Requisition (PRQ) once a planner says so: its lines
 * go through one approval, then to RFQ and PO as any line does.
 */
@Injectable()
export class PlanningService {
  constructor(
    private readonly docs: DocumentService,
    private readonly mrs: MrService,
    private readonly itemsService: ItemsService,
    private readonly projected: ProjectedStockService,
    private readonly reservations: ReservationService,
    private readonly procurement: ProcurementHooks,
    private readonly policies: PlanningPolicyService,
    private readonly storage: StoragePolicyService,
    private readonly reorder: ReorderService,
  ) {}

  /** A full run for a company: what nobody acted on is replaced, and each material gets its decisions */
  async run(ctx: Ctx, input: { companyId: string; kind?: 'manual' | 'nightly' }) {
    const { companyId } = input;
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mrp:${ctx.tenantId}:${companyId}`}, 0))`);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!company) throw new DomainError('Company not found', 404);
    const today = localToday(company.timeZone);
    const asked = await ctx.tx.execute<{ item_id: string; required_by: string | null }>(sql`
      select l.item_id, min(m.required_by)::text as required_by from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id
      where m.company_id = ${companyId} and ${JOB_DEMAND} and d.status in ${MR_RESERVING} and l.decision = 'approved' group by l.item_id`);
    // A Job Card's MR still waiting for its review (owner 2026-11-11) is a need from the moment it is made: what it asks
    // beyond what was approved counts here, though no stock is held for it until it is approved
    const reviewing = await ctx.tx.execute<{ item_id: string; plant_id: string; required_by: string | null; q: string }>(sql`
      select l.item_id, m.plant_id, min(m.required_by)::text as required_by,
        sum(greatest(l.quantity - coalesce(case when l.decision = 'approved' then l.approved_qty end, 0), 0)) as q
      from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id
      where m.company_id = ${companyId} and m.system_demand and d.status in ('pending_approval', 'sent_back') and l.decision <> 'rejected'
      group by l.item_id, m.plant_id`);
    const waitingReview = (itemId: string, plantId?: string) => reviewing.rows.filter((r) => r.item_id === itemId && (!plantId || r.plant_id === plantId)).reduce((t, r) => t + Number(r.q), 0);
    for (const r of reviewing.rows) {
      const had = asked.rows.find((a) => a.item_id === r.item_id);
      if (!had) asked.rows.push({ item_id: r.item_id, required_by: r.required_by });
      else if (r.required_by && (!had.required_by || r.required_by < had.required_by)) had.required_by = r.required_by;
    }
    const { rows: below } = await this.reorder.low(ctx, 'all', { companyId });
    const low = below.filter((r) => r.reorderLevel > 0);
    const itemIds = [...new Set([...asked.rows.map((r) => r.item_id), ...low.map((r) => r.itemId)])];
    await ctx.tx.update(mrpProposals).set({ status: 'superseded' }).where(and(eq(mrpProposals.companyId, companyId), eq(mrpProposals.status, 'open')));
    const [run] = await ctx.tx.insert(mrpRuns).values({ tenantId: ctx.tenantId, companyId, kind: input.kind ?? 'manual', materials: itemIds.length, ranBy: ctx.userId }).returning();
    if (!itemIds.length) return this.latest(ctx, companyId);

    const plantIds = (await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.companyId, companyId)).orderBy(asc(plants.code))).map((p) => p.id);
    const projections = await this.projected.projectedFor(ctx, companyId, itemIds);
    const allocations = await this.reservations.allocations(ctx, itemIds, plantIds);
    // What each job line's own RFQs and POs already bring: the rest of its shortage is what a Buy is for (owner 2026-11-17)
    const demandLines = [...allocations.values()].flatMap((a) => a.demands.map((d) => d.lineId));
    const [lineInRfq, lineOnOrder] = [await this.procurement.inRfq(ctx, demandLines), await this.procurement.onOrder(ctx, demandLines)];
    const coversAt = (itemId: string, plantId: string) => {
      const a = allocations.get(`${itemId}|${plantId}`);
      return (a?.demands ?? []).map((d) => ({ lineId: d.lineId, quantity: roundTo(d.quantity - (a?.reserved.get(d.lineId) ?? 0) - (lineInRfq.get(d.lineId) ?? 0) - (lineOnOrder.get(d.lineId) ?? 0), 3) }))
        .filter((c) => c.quantity > 0);
    };
    const orders = await this.procurement.onOrderOfItems(ctx, companyId, itemIds);
    const lots = await this.reservations.lotsOf(ctx, companyId, itemIds);
    const rows = await ctx.tx.select({ id: items.id, itemType: items.itemType, stockUom: items.stockUom }).from(items).where(inArray(items.id, itemIds));
    const policies = await this.policies.forItems(ctx, companyId, rows);

    const requestedDocs = [...new Set([...projections.values()].flatMap((x) => x.docs.requested.map((d) => d.docId)))];
    const waiting = new Set(requestedDocs.length ? (await ctx.tx.select({ id: documents.id }).from(documents).where(and(inArray(documents.id, requestedDocs), inArray(documents.status, ['draft', 'pending_approval', 'under_review'])))).map((d) => d.id) : []);
    for (const row of rows) {
      const p = projections.get(row.id);
      if (!p) continue;
      const wantedAt = (plantId: string) => (allocations.get(`${row.id}|${plantId}`)?.demands ?? []).reduce((t, d) => t + d.quantity, 0) + waitingReview(row.id, plantId);
      const plantId = [...plantIds].sort((a, b) => wantedAt(b) - wantedAt(a))[0];
      const usable = lots.filter((l) => l.itemId === row.id && !l.special && l.stockType === 'unrestricted' && l.batchOk && USABLE_KINDS.includes(l.kind));
      const here = usable.filter((l) => l.plantId === plantId);
      const plantOnHand = here.reduce((t, l) => t + l.quantity, 0);
      const policy = policies.get(row.id);
      const place = await this.storage.of(ctx, { plantId, item: row });
      const issueAt = place?.issueLocationId ? here.filter((l) => l.locationId === place.issueLocationId) : null;
      // What is asked and not approved yet is not supply (MRP-04): kept apart, so it is neither counted nor asked again
      const pending = p.docs.requested.filter((d) => waiting.has(d.docId)).map((d) => ({ number: d.number, quantity: d.qty, expectedOn: null }));
      const coming = [
        ...orders.filter((o) => o.itemId === row.id && o.q > 0).map((o) => ({ number: o.number, quantity: roundTo(o.q, 3), expectedOn: o.expectedOn ?? null })),
        ...p.docs.inRfq.map((d) => ({ number: d.number, quantity: d.qty, expectedOn: null })), ...p.docs.requested.filter((d) => !waiting.has(d.docId)).map((d) => ({ number: d.number, quantity: d.qty, expectedOn: null })),
      ];
      const decisions: Proposal[] = planMaterial({
        onHand: p.onHand, wanted: p.wanted + waitingReview(row.id), plantWanted: wantedAt(plantId), plantOnHand, otherPlants: usable.filter((l) => l.plantId !== plantId).reduce((t, l) => t + l.quantity, 0),
        issuePlace: issueAt ? { name: issueAt[0]?.locationName ?? 'Its issue place', quantity: issueAt.reduce((t, l) => t + l.quantity, 0), otherPlaces: here.filter((l) => l.locationId !== place?.issueLocationId).map((l) => ({ name: l.locationName, quantity: l.quantity })) } : null,
        coming, awaiting: pending, safetyStock: policy?.safetyStock ?? 0, moq: policy?.moq ?? null, packMultiple: policy?.packMultiple ?? null, decimals: UNITS[row.stockUom]?.decimals ?? 3,
        requiredBy: asked.rows.find((r) => r.item_id === row.id)?.required_by ?? null, leadTimeDays: policy?.leadTimeDays ?? DEFAULT_LEAD_TIME_DAYS, today,
      });
      // Nothing a job needs, only below its level: the reorder list's suggestion stands, ordered now and needed in its lead time (a reorder point)
      const levelled = low.find((l) => l.itemId === row.id);
      if (levelled && !decisions.some((d) => ['buy', 'wait_supply', 'wait_approval'].includes(d.action))) {
        decisions.splice(0, decisions.length, ...decisions.filter((d) => d.action !== 'covered'), { action: 'buy', quantity: levelled.suggestedQty, shortage: levelled.suggestedQty, fromPlace: null, requiredBy: addDays(today, policy?.leadTimeDays ?? DEFAULT_LEAD_TIME_DAYS), orderBy: today, why: `At or below its reorder level ${levelled.reorderLevel}`, supply: [] });
      }
      for (const d of decisions) {
        await ctx.tx.insert(mrpProposals).values({
          tenantId: ctx.tenantId, companyId, plantId, runId: run.id, itemId: row.id, action: d.action, quantity: String(d.quantity), shortage: String(d.shortage), uom: row.stockUom, fromPlace: d.fromPlace,
          requiredBy: d.requiredBy, orderBy: d.orderBy, why: d.why, demand: p.docs.wanted.map((x) => ({ number: x.number, quantity: x.qty })), supply: d.supply as unknown as Record<string, unknown>[],
          // The job lines short at its plant that a Buy is for, in the holds' order (owner 2026-11-17, decision 3)
          covers: d.action === 'buy' ? coversAt(row.id, plantId) : [],
        });
      }
    }
    return this.latest(ctx, companyId);
  }

  /** The latest run and what it recommends, what needs acting on first */
  async latest(ctx: Ctx, companyId: string) {
    const [run] = await ctx.tx.select().from(mrpRuns).where(eq(mrpRuns.companyId, companyId)).orderBy(desc(mrpRuns.ranAt)).limit(1);
    if (!run) return { run: null, proposals: [] };
    const list = await ctx.tx.select({ p: mrpProposals, itemCode: items.code, itemName: items.name, plantName: plants.name, prqNumber: documents.number }).from(mrpProposals)
      .innerJoin(items, eq(items.id, mrpProposals.itemId)).innerJoin(plants, eq(plants.id, mrpProposals.plantId)).leftJoin(documents, eq(documents.id, mrpProposals.prqId))
      .where(eq(mrpProposals.runId, run.id)).orderBy(asc(items.name));
    const rank: ProposalAction[] = ['expedite', 'buy', 'transfer', 'wait_approval', 'wait_supply', 'covered'];
    const proposals = list.map(({ p, ...x }) => ({ ...x, ...p, quantity: num(p.quantity), shortage: num(p.shortage), actionLabel: ACTION_WORDS[p.action as ProposalAction] })).sort((a, b) => rank.indexOf(a.action as ProposalAction) - rank.indexOf(b.action as ProposalAction));
    return { run, proposals };
  }

  /** What waits for someone in the latest run: open Buy, Expedite and Transfer proposals (the Material Planning menu's badge) */
  async waiting(ctx: Ctx, companyId: string) {
    const { proposals } = await this.latest(ctx, companyId);
    return { total: proposals.filter((p) => p.status === 'open' && ['buy', 'expedite', 'transfer'].includes(p.action)).length };
  }

  /** Not wanted: gone until a later run finds it again */
  async dismiss(ctx: Ctx, id: string) {
    const [p] = await ctx.tx.select().from(mrpProposals).where(eq(mrpProposals.id, id)).limit(1);
    if (!p) throw new DomainError('That proposal was not found: run planning again', 404);
    if (p.status !== 'open') throw new DomainError(`That proposal is ${p.status}`, 409);
    await ctx.tx.update(mrpProposals).set({ status: 'dismissed', decidedBy: ctx.userId, decidedAt: new Date() }).where(eq(mrpProposals.id, id));
    return this.latest(ctx, p.companyId);
  }

  /**
   * Buy proposals of one plant become one requisition, sent for its approval, or kept as a draft to send later. A proposal
   * is advice: this is the request to buy. A draft already asks it, so the next run asks nothing more for it
   */
  /** The requesting department: the one given, else the department of the person making it (none if they have none) */
  private async departmentFor(ctx: Ctx, given?: string | null) {
    if (given) return given;
    if (!ctx.userId) return null;
    const [me] = await ctx.tx.select({ departmentId: users.departmentId }).from(users).where(eq(users.id, ctx.userId)).limit(1);
    return me?.departmentId ?? null;
  }

  async requisition(ctx: Ctx, actor: Principal, ids: string[], options: { submit?: boolean; departmentId?: string | null } = {}) {
    if (!Array.isArray(ids) || !ids.length) throw new DomainError('Tick at least one proposal', 422);
    // One requisition per proposal, also when it is asked twice at once (a double click, two buyers) or while a run
    // replaces the proposals: the company's planning lock, then the proposals themselves locked and read again
    const [first] = await ctx.tx.select({ companyId: mrpProposals.companyId }).from(mrpProposals).where(inArray(mrpProposals.id, ids)).limit(1);
    if (first) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mrp:${ctx.tenantId}:${first.companyId}`}, 0))`);
    const list = await ctx.tx.select().from(mrpProposals).where(inArray(mrpProposals.id, ids)).for('update');
    if (list.length !== ids.length) throw new DomainError('A proposal was replaced in the meantime: run planning again', 409);
    const notOpen = list.find((p) => p.status !== 'open');
    if (notOpen) throw new DomainError(`A proposal is already ${notOpen.status}: run planning again`, 409);
    if (list.some((p) => p.action !== 'buy')) throw new DomainError('Only a Buy proposal becomes a requisition', 422);
    if (new Set(list.map((p) => p.plantId)).size > 1) throw new DomainError('A requisition is for one plant: tick one plant\'s proposals', 422);
    const [{ timeZone }] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, list[0].companyId));
    const today = localToday(timeZone);
    const dates = list.flatMap((p) => (p.requiredBy && p.requiredBy >= today ? [p.requiredBy] : []));
    const prq = await this.mrs.create(ctx, {
      mrType: 'advance', purposeCategory: 'other', purpose: `From MRP: ${list.map((p) => p.why).join('; ').slice(0, 400)}`, plantId: list[0].plantId, requiredBy: dates.sort()[0] ?? null,
      lines: list.map((p) => ({ itemId: p.itemId, quantity: num(p.quantity), uom: p.uom })), departmentId: await this.departmentFor(ctx, options.departmentId),
    }, actor, { docType: PRQ });
    // Its lines pegged to the job lines each proposal was for (owner 2026-11-17, decision 3): what it receives is theirs
    const pegs = list.flatMap((p) => {
      const line = prq.lines.find((l) => l.itemId === p.itemId);
      return line ? (p.covers ?? []).map((c, seq) => ({ tenantId: ctx.tenantId, supplyLineId: line.id, demandLineId: c.lineId, seq, quantity: String(c.quantity) })) : [];
    });
    // A job line gone since the run (its Job Card asks it no more) is left out
    const still = pegs.length ? new Set((await ctx.tx.select({ id: mrLines.id }).from(mrLines).where(inArray(mrLines.id, pegs.map((x) => x.demandLineId)))).map((r) => r.id)) : new Set<string>();
    const kept = pegs.filter((x) => still.has(x.demandLineId));
    if (kept.length) await ctx.tx.insert(mrLinePegs).values(kept).onConflictDoNothing();
    if (options.submit !== false) await this.mrs.submit(ctx, prq.id);
    const taken = await ctx.tx.update(mrpProposals).set({ status: 'requisitioned', prqId: prq.id, decidedBy: ctx.userId, decidedAt: new Date() })
      .where(and(inArray(mrpProposals.id, ids), eq(mrpProposals.status, 'open'))).returning({ id: mrpProposals.id });
    if (taken.length !== ids.length) throw new DomainError('A proposal was asked for in the meantime: run planning again', 409);
    return this.mrs.get(ctx, prq.id);
  }

  /** Buying for stock with no job behind it: a requisition with its reason, needing the same approval */
  async stockRequisition(ctx: Ctx, actor: Principal, input: { plantId: string; reason?: unknown; requiredBy?: string | null; departmentId?: string | null; lines: { itemId: string; quantity: number; uom?: string }[] }) {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason) throw new DomainError('Why is it bought for stock? A reason is needed', 422);
    const prq = await this.mrs.create(ctx, { mrType: 'advance', purposeCategory: 'other', purpose: reason.slice(0, 500), plantId: input.plantId, requiredBy: input.requiredBy ?? null, lines: input.lines, departmentId: await this.departmentFor(ctx, input.departmentId) }, actor, { docType: PRQ });
    await this.mrs.submit(ctx, prq.id);
    return this.mrs.get(ctx, prq.id);
  }

  /** The one approval. Approved, its lines go to buying at once: there is nothing more to decide before an RFQ or a PO */
  async decide(ctx: Ctx, actor: Principal, id: string, decision: 'approve' | 'reject', comment?: string) {
    const prq = await this.mrs.get(ctx, id);
    if (decision === 'reject' && !comment?.trim()) throw new DomainError('A reason is required to reject', 422);
    await this.mrs.review(ctx, actor, id, prq.lines.map((l) => ({ lineId: l.id, decision, ...(decision === 'reject' ? { reason: comment } : {}) })), comment);
    // Approved: what is still to buy goes to RFQ or PO. If stock or a purchase already covers it since, it is approved and nothing is sent
    if (decision === 'approve') {
      const left = (await this.mrs.figures(ctx, id)).some((f) => f.figures.toRfq > 0);
      if (left) await this.mrs.sendForRfq(ctx, actor, id);
    }
    return this.mrs.get(ctx, id);
  }

  /** The requisitions, newest first, each with how far its buying got */
  async requisitions(ctx: Ctx, companyId: string) {
    const rows = await ctx.tx.select({ id: materialRequisitions.id }).from(materialRequisitions).innerJoin(documents, eq(documents.id, materialRequisitions.id))
      .where(and(eq(materialRequisitions.companyId, companyId), eq(documents.docType, PRQ))).orderBy(desc(materialRequisitions.createdAt)).limit(200);
    const out = [];
    for (const r of rows) {
      const prq = await this.mrs.get(ctx, r.id);
      // How far its buying got: an approved requisition all on POs reads Ordered, not waiting to be sent
      out.push({ ...prq, buying: await this.mrs.buyingOf(ctx, prq) });
    }
    return out;
  }
}
