import { SettingsService } from '../../core/settings/settings.service';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { addDays, localToday } from '../../common/local-dates';
import { roundTo } from '../../common/numbers';
import { Ctx } from '../../db/db.service';
import { companies, documents, items, materialRequisitions, mrpProposals, mrpRuns, plants, users } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { ITEM_TYPES } from '../masters/domain/item-types';
import { unitsOf } from '../masters/unit-views';
import { DEFAULT_LEAD_DAYS, DEFAULT_LEAD_TIME_DAYS } from '../stock/domain/reorder-rules';
import { JOB_DEMAND, ReservationService, USABLE_KINDS } from '../stock/reservation.service';
import { MR_RESERVING } from '../stock/domain/mr-rules';
import { MrService, PRQ } from '../stock/mr.service';
import { PlanningPolicyService } from '../stock/planning-policy.service';
import { ProcurementHooks } from '../stock/procurement-hooks';
import { ProjectedStockService } from '../stock/projected-stock.service';
import { ReorderService } from '../stock/reorder.service';
import { StoragePolicyService } from '../stock/storage-policy.service';
import { ACTION_WORDS, BucketSize, bucketView, Need, planMaterial, Proposal, ProposalAction, RowFigures } from './domain/mrp-rules';

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/**
 * The nightly MRP run (BUILD-PLAN Phase 4, 2026-12-01): on by default, and it only PROPOSES. Buying automation stays parked
 * (owner 2026-11-11): the run makes no requisition, no RFQ and no PO; a planner turns a Buy into a Purchase Requisition
 */
export const NIGHTLY_MRP = 'planning.nightly_mrp';

/** The screen's filters (ERPNext's Material Requirements Planning report): the need-date window, an item, a plant, an item type */
export interface MrpFilters { fromDate?: string | null; toDate?: string | null; itemId?: string | null; plantId?: string | null; itemType?: string | null }

/**
 * MRP (final flow stage 12): reads what jobs still need, usable stock and everything coming, and recommends. It changes no
 * demand, moves no stock and buys nothing. A buy proposal becomes a Purchase Requisition (PRQ) once a planner says so: its lines
 * go through one approval, then to RFQ and PO as any line does. Time-phased since 2026-12-01: one row per need date (the job
 * MR's Required By), netted in date order, as ERPNext's Material Requirements Planning report, without its bugs (mrp-rules)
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
    private readonly settings: SettingsService,
  ) {}

  /**
   * A full run for a company: what nobody acted on is replaced, and each material gets its decisions, one row per need date.
   * addSafetyStock (ERPNext's "Add Safety Stock", on by default): the policy's safety stock kept back, once per material
   */
  async run(ctx: Ctx, input: { companyId: string; kind?: 'manual' | 'nightly'; addSafetyStock?: boolean }) {
    const { companyId } = input;
    const addSafetyStock = input.addSafetyStock !== false;
    // A supplier's days when no policy says (its setting, owner 2026-11-22: was a typed 7)
    const leadDays = (await this.settings.get<number>(ctx, DEFAULT_LEAD_DAYS, { companyId })).value ?? DEFAULT_LEAD_TIME_DAYS;
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mrp:${ctx.tenantId}:${companyId}`}, 0))`);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!company) throw new DomainError('Company not found', 404);
    const today = localToday(company.timeZone);
    const asked = await ctx.tx.execute<{ item_id: string; required_by: string | null }>(sql`
      select l.item_id, min(m.required_by)::text as required_by from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id
      where m.company_id = ${companyId} and ${JOB_DEMAND} and d.status in ${MR_RESERVING} and l.decision = 'approved' group by l.item_id`);
    // A Job Card's MR still waiting for its review (owner 2026-11-11) is a need from the moment it is made: what it asks
    // beyond what was approved counts here (ERPNext's Ad-hoc Qty), though no stock is held for it until it is approved
    const reviewing = await ctx.tx.execute<{ item_id: string; plant_id: string; required_by: string | null; q: string }>(sql`
      select l.item_id, m.plant_id, m.required_by::text as required_by,
        sum(greatest(l.quantity - coalesce(case when l.decision = 'approved' then l.approved_qty end, 0), 0)) as q
      from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id
      where m.company_id = ${companyId} and m.system_demand and d.status in ('pending_approval', 'sent_back') and l.decision <> 'rejected'
      group by l.item_id, m.plant_id, m.required_by`);
    const waitingReview = (itemId: string, plantId?: string) => reviewing.rows.filter((r) => r.item_id === itemId && (!plantId || r.plant_id === plantId)).reduce((t, r) => t + Number(r.q), 0);
    for (const r of reviewing.rows) {
      if (!(Number(r.q) > 0)) continue;
      const had = asked.rows.find((a) => a.item_id === r.item_id);
      if (!had) asked.rows.push({ item_id: r.item_id, required_by: r.required_by });
      else if (r.required_by && (!had.required_by || r.required_by < had.required_by)) had.required_by = r.required_by;
    }
    const { rows: below } = await this.reorder.low(ctx, 'all', { companyId });
    const low = below.filter((r) => r.reorderLevel > 0);
    const itemIds = [...new Set([...asked.rows.map((r) => r.item_id), ...low.map((r) => r.itemId)])];
    await ctx.tx.update(mrpProposals).set({ status: 'superseded' }).where(and(eq(mrpProposals.companyId, companyId), eq(mrpProposals.status, 'open')));
    const [run] = await ctx.tx.insert(mrpRuns).values({ tenantId: ctx.tenantId, companyId, kind: input.kind ?? 'manual', materials: itemIds.length, addSafetyStock, ranBy: ctx.userId }).returning();
    if (!itemIds.length) return this.latest(ctx, companyId);

    const plantIds = (await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.companyId, companyId)).orderBy(asc(plants.code))).map((p) => p.id);
    const projections = await this.projected.projectedFor(ctx, companyId, itemIds);
    const allocations = await this.reservations.allocations(ctx, itemIds, plantIds);
    // Each MR's need date: a job MR line is needed by its MR's Required By
    const mrIds = [...new Set([...[...projections.values()].flatMap((p) => p.docs.wanted.map((d) => d.docId)), ...[...allocations.values()].flatMap((a) => a.demands.map((d) => d.mrId))])];
    const needDate = new Map(mrIds.length ? (await ctx.tx.select({ id: materialRequisitions.id, requiredBy: materialRequisitions.requiredBy }).from(materialRequisitions).where(inArray(materialRequisitions.id, mrIds))).map((m) => [m.id, m.requiredBy ?? null]) : []);
    // What each job line's own RFQs and POs already bring: the rest of its shortage is what a Buy is for (owner 2026-11-17)
    const demandLines = [...allocations.values()].flatMap((a) => a.demands.map((d) => d.lineId));
    const [lineInRfq, lineOnOrder] = [await this.procurement.inRfq(ctx, demandLines), await this.procurement.onOrder(ctx, demandLines)];
    /** The job lines short at the plant that a Buy for that need date is for, in the holds' order */
    const coversAt = (itemId: string, plantId: string, date: string | null) => {
      const a = allocations.get(`${itemId}|${plantId}`);
      return (a?.demands ?? []).filter((d) => (needDate.get(d.mrId) ?? null) === date)
        .map((d) => ({ lineId: d.lineId, quantity: roundTo(d.quantity - (a?.reserved.get(d.lineId) ?? 0) - (lineInRfq.get(d.lineId) ?? 0) - (lineOnOrder.get(d.lineId) ?? 0), 3) }))
        .filter((c) => c.quantity > 0);
    };
    const orders = await this.procurement.onOrderOfItems(ctx, companyId, itemIds);
    const lots = await this.reservations.lotsOf(ctx, companyId, itemIds);
    const rows = await ctx.tx.select({ id: items.id, itemType: items.itemType, stockUom: items.stockUom }).from(items).where(inArray(items.id, itemIds));
    const policies = await this.policies.forItems(ctx, companyId, rows);
    const units = await unitsOf(ctx);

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
      // The needs by date: approved job lines by their MR's Required By, and job MRs still in their Review (Ad-hoc Qty)
      const needs: Need[] = [
        ...p.docs.wanted.map((w) => ({ date: needDate.get(w.docId) ?? null, quantity: w.qty, adhoc: 0 })),
        ...reviewing.rows.filter((r) => r.item_id === row.id && Number(r.q) > 0).map((r) => ({ date: r.required_by, quantity: 0, adhoc: Number(r.q) })),
      ];
      const safetyStock = addSafetyStock ? (policy?.safetyStock ?? 0) : 0;
      const leadTimeDays = policy?.leadTimeDays ?? leadDays;
      const decisions: Proposal[] = planMaterial({
        onHand: p.onHand, wanted: p.wanted + waitingReview(row.id), plantWanted: wantedAt(plantId), plantOnHand, otherPlants: usable.filter((l) => l.plantId !== plantId).reduce((t, l) => t + l.quantity, 0),
        issuePlace: issueAt ? { name: issueAt[0]?.locationName ?? 'Its issue place', quantity: issueAt.reduce((t, l) => t + l.quantity, 0), otherPlaces: here.filter((l) => l.locationId !== place?.issueLocationId).map((l) => ({ name: l.locationName, quantity: l.quantity })) } : null,
        coming, awaiting: pending, safetyStock, moq: policy?.moq ?? null, packMultiple: policy?.packMultiple ?? null, decimals: units.decimals(row.stockUom),
        requiredBy: asked.rows.find((r) => r.item_id === row.id)?.required_by ?? null, leadTimeDays, bufferDays: policy?.bufferDays ?? 0, today, needs,
      });
      // Nothing a job needs, only below its level: the reorder list's suggestion stands, ordered now and needed in its lead time (a reorder point)
      const levelled = low.find((l) => l.itemId === row.id);
      if (levelled && !decisions.some((d) => ['buy', 'wait_supply', 'wait_approval'].includes(d.action))) {
        const lead = leadTimeDays + (policy?.bufferDays ?? 0);
        const figures: RowFigures = { demandQty: 0, adhocQty: 0, plannedQty: 0, inHandQty: 0, poOrderedQty: 0, safetyStock, requiredQty: levelled.suggestedQty, minOrderQty: policy?.moq ?? 0, leadTimeDays: lead };
        decisions.splice(0, decisions.length, ...decisions.filter((d) => d.action !== 'covered'), { action: 'buy', quantity: levelled.suggestedQty, shortage: levelled.suggestedQty, fromPlace: null, requiredBy: addDays(today, lead), orderBy: today, why: `At or below its reorder level ${levelled.reorderLevel}`, supply: [], figures });
      }
      for (const d of decisions) {
        const f = d.figures;
        await ctx.tx.insert(mrpProposals).values({
          tenantId: ctx.tenantId, companyId, plantId, runId: run.id, itemId: row.id, action: d.action, quantity: String(d.quantity), shortage: String(d.shortage), uom: row.stockUom, fromPlace: d.fromPlace,
          requiredBy: d.requiredBy, orderBy: d.orderBy, why: d.why, demand: p.docs.wanted.filter((x) => d.action === 'transfer' || (needDate.get(x.docId) ?? null) === d.requiredBy).map((x) => ({ number: x.number, quantity: x.qty })), supply: d.supply as unknown as Record<string, unknown>[],
          // The job lines short at its plant that a Buy is for, in the holds' order (owner 2026-11-17, decision 3)
          covers: d.action === 'buy' ? coversAt(row.id, plantId, d.requiredBy) : [],
          demandQty: String(f.demandQty), adhocQty: String(f.adhocQty), plannedQty: String(f.plannedQty), inHandQty: String(f.inHandQty), poOrderedQty: String(f.poOrderedQty),
          safetyStock: String(f.safetyStock), requiredQty: String(f.requiredQty), minOrderQty: String(f.minOrderQty), leadTimeDays: f.leadTimeDays,
        });
      }
    }
    return this.latest(ctx, companyId);
  }

  /**
   * The nightly run (BUILD-PLAN Phase 4): once a day per company (its own day), when the setting planning.nightly_mrp is on
   * (the default). It proposes only: nothing is requisitioned, sent for RFQ or ordered. True when it ran
   */
  async nightly(ctx: Ctx, companyId: string, now = new Date()): Promise<boolean> {
    if ((await this.settings.get<boolean>(ctx, NIGHTLY_MRP, { companyId })).value !== true) return false;
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!company) return false;
    const today = localToday(company.timeZone, now);
    const [done] = await ctx.tx.select({ id: mrpRuns.id }).from(mrpRuns)
      .where(and(eq(mrpRuns.companyId, companyId), eq(mrpRuns.kind, 'nightly'), sql`(${mrpRuns.ranAt} at time zone ${company.timeZone})::date = ${today}::date`)).limit(1);
    if (done) return false;
    await this.run(ctx, { companyId, kind: 'nightly' });
    return true;
  }

  /** The companies a nightly run looks at */
  async companies(ctx: Ctx) {
    return (await ctx.tx.select({ id: companies.id }).from(companies)).map((c) => c.id);
  }

  /**
   * The latest run and what it recommends, by material then need date (ERPNext's Material Requirements Planning report),
   * filtered by the need-date window, an item, a plant (Warehouse) and an item type (Type of Material); with the choices the
   * filters offer and whether each row's Release Date has already passed
   */
  async latest(ctx: Ctx, companyId: string, filters: MrpFilters = {}) {
    const [run] = await ctx.tx.select().from(mrpRuns).where(eq(mrpRuns.companyId, companyId)).orderBy(desc(mrpRuns.ranAt)).limit(1);
    const options = { plants: await ctx.tx.select({ id: plants.id, code: plants.code, name: plants.name }).from(plants).where(eq(plants.companyId, companyId)).orderBy(asc(plants.code)) };
    if (!run) return { run: null, proposals: [], options: { ...options, items: [], itemTypes: [] } };
    const [{ timeZone }] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    const today = localToday(timeZone);
    const windowed = filters.fromDate || filters.toDate
      ? and(filters.fromDate ? gte(mrpProposals.requiredBy, filters.fromDate) : undefined, filters.toDate ? lte(mrpProposals.requiredBy, filters.toDate) : undefined)
      : undefined;
    const list = await ctx.tx.select({ p: mrpProposals, itemCode: items.code, itemName: items.name, itemType: items.itemType, plantName: plants.name, prqNumber: documents.number }).from(mrpProposals)
      .innerJoin(items, eq(items.id, mrpProposals.itemId)).innerJoin(plants, eq(plants.id, mrpProposals.plantId)).leftJoin(documents, eq(documents.id, mrpProposals.prqId))
      .where(and(eq(mrpProposals.runId, run.id), windowed, filters.itemId ? eq(mrpProposals.itemId, filters.itemId) : undefined, filters.plantId ? eq(mrpProposals.plantId, filters.plantId) : undefined, filters.itemType ? eq(items.itemType, filters.itemType) : undefined))
      .orderBy(asc(items.name), sql`${mrpProposals.requiredBy} asc nulls last`);
    const rank: ProposalAction[] = ['transfer', 'covered', 'wait_supply', 'expedite', 'wait_approval', 'buy'];
    const proposals = list.map(({ p, ...x }) => ({
      ...x, ...p, quantity: num(p.quantity), shortage: num(p.shortage), actionLabel: ACTION_WORDS[p.action as ProposalAction],
      demandQty: num(p.demandQty), adhocQty: num(p.adhocQty), plannedQty: num(p.plannedQty), inHandQty: num(p.inHandQty), poOrderedQty: num(p.poOrderedQty), safetyStock: num(p.safetyStock), requiredQty: num(p.requiredQty), minOrderQty: num(p.minOrderQty),
      itemTypeLabel: ITEM_TYPES[x.itemType as keyof typeof ITEM_TYPES]?.label ?? x.itemType,
      // ERPNext comments its red Release Date out: here a release date already passed is said
      releaseLate: !!p.orderBy && p.orderBy < today && p.action === 'buy' && p.status === 'open',
    })).sort((a, b) => a.itemName.localeCompare(b.itemName) || (a.requiredBy ?? '9999').localeCompare(b.requiredBy ?? '9999') || rank.indexOf(a.action as ProposalAction) - rank.indexOf(b.action as ProposalAction));
    const all = await ctx.tx.selectDistinct({ id: items.id, code: items.code, name: items.name, itemType: items.itemType }).from(mrpProposals).innerJoin(items, eq(items.id, mrpProposals.itemId)).where(eq(mrpProposals.runId, run.id)).orderBy(asc(items.name));
    return {
      run, proposals,
      options: { ...options, items: all.map((i) => ({ id: i.id, code: i.code, name: i.name })), itemTypes: [...new Set(all.map((i) => i.itemType))].map((t) => ({ value: t, label: ITEM_TYPES[t as keyof typeof ITEM_TYPES]?.label ?? t })) },
    };
  }

  /**
   * ERPNext's bucket view: each material's Required Qty summed per Daily, Weekly or Monthly bucket from the From Date to the
   * To Date, by its Delivery Date (need date) or its Release Date. Rows dismissed or superseded are left out
   */
  async buckets(ctx: Ctx, companyId: string, filters: MrpFilters & { basis?: 'delivery_date' | 'release_date'; size?: BucketSize }) {
    const [{ timeZone }] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    const today = localToday(timeZone);
    // ERPNext's defaults: today + 7 days to today + 3 months
    const from = filters.fromDate || addDays(today, 7);
    const to = filters.toDate || addDays(today, 91);
    const { proposals } = await this.latest(ctx, companyId, { ...filters, fromDate: null, toDate: null });
    const rows = proposals.filter((p) => ['open', 'requisitioned'].includes(p.status)).map((p) => ({
      itemId: p.itemId, itemCode: p.itemCode, itemName: p.itemName, uom: p.uom, requiredQty: p.requiredQty, date: filters.basis === 'release_date' ? p.orderBy : p.requiredBy,
    }));
    return { from, to, size: filters.size ?? 'monthly', basis: filters.basis ?? 'delivery_date', ...bucketView(rows, from, to, filters.size ?? 'monthly') };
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

  /** The requesting department: the one given, else the department of the person making it (none if they have none) */
  private async departmentFor(ctx: Ctx, given?: string | null) {
    if (given) return given;
    if (!ctx.userId) return null;
    const [me] = await ctx.tx.select({ departmentId: users.departmentId }).from(users).where(eq(users.id, ctx.userId)).limit(1);
    return me?.departmentId ?? null;
  }

  /**
   * ERPNext's "Make Purchase / Work Order", here "Make Purchase Requisition": the Buy rows ticked, of one plant, become one
   * requisition (one line per material, the rows of each summed; Required By the earliest date still ahead), sent for its
   * approval or kept as a draft to send later. A proposal is advice: this is the request to buy. A draft already asks it, so
   * the next run asks nothing more for it. Rows ticked that are not a Buy (already covered) are left as they are; ticked
   * with no Buy at all, nothing is made (ERPNext's message). Returns the requisition, for the screen to open (ERPNext returns
   * nothing and routes nowhere)
   */
  async requisition(ctx: Ctx, actor: Principal, ids: string[], options: { submit?: boolean; departmentId?: string | null } = {}) {
    if (!Array.isArray(ids) || !ids.length) throw new DomainError('Please select a row to create orders', 422);
    // One requisition per proposal, also when it is asked twice at once (a double click, two buyers) or while a run
    // replaces the proposals: the company's planning lock, then the proposals themselves locked and read again
    const [first] = await ctx.tx.select({ companyId: mrpProposals.companyId }).from(mrpProposals).where(inArray(mrpProposals.id, ids)).limit(1);
    if (first) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mrp:${ctx.tenantId}:${first.companyId}`}, 0))`);
    const ticked = await ctx.tx.select().from(mrpProposals).where(inArray(mrpProposals.id, ids)).for('update');
    if (ticked.length !== ids.length) throw new DomainError('A proposal was replaced in the meantime: run planning again', 409);
    const notOpen = ticked.find((p) => p.status !== 'open');
    if (notOpen) throw new DomainError(`A proposal is already ${notOpen.status}: run planning again`, 409);
    const list = ticked.filter((p) => p.action === 'buy');
    if (!list.length) throw new DomainError('Nothing to order, the selected rows are already covered by stock or existing orders', 422);
    if (new Set(list.map((p) => p.plantId)).size > 1) throw new DomainError('A requisition is for one plant: tick one plant\'s proposals', 422);
    const [{ timeZone }] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, list[0].companyId));
    const today = localToday(timeZone);
    const dates = list.flatMap((p) => (p.requiredBy && p.requiredBy >= today ? [p.requiredBy] : []));
    // One line per material (an MR has an item once): its rows' quantities summed, in date order
    const byItem = new Map<string, typeof list>();
    for (const p of [...list].sort((a, b) => (a.requiredBy ?? '9999').localeCompare(b.requiredBy ?? '9999'))) byItem.set(p.itemId, [...(byItem.get(p.itemId) ?? []), p]);
    const prq = await this.mrs.create(ctx, {
      mrType: 'advance', purposeCategory: 'mrp', purpose: `From MRP: ${list.map((p) => p.why).join('; ').slice(0, 400)}`, plantId: list[0].plantId, requiredBy: dates.sort()[0] ?? null,
      lines: [...byItem.values()].map((rows) => ({ itemId: rows[0].itemId, quantity: roundTo(rows.reduce((t, p) => t + num(p.quantity), 0), 3), uom: rows[0].uom })), departmentId: await this.departmentFor(ctx, options.departmentId),
    }, actor, { docType: PRQ });
    // Its lines pegged to the job lines each proposal was for (owner 2026-11-17, decision 3): what it receives is theirs
    await this.mrs.pegSupply(ctx, [...byItem.values()].flatMap((rows) => {
      const line = prq.lines.find((l) => l.itemId === rows[0].itemId);
      return line ? rows.flatMap((p) => p.covers ?? []).map((c, seq) => ({ supplyLineId: line.id, demandLineId: c.lineId, seq, quantity: Number(c.quantity) })) : [];
    }));
    if (options.submit !== false) await this.mrs.submit(ctx, prq.id);
    const taken = await ctx.tx.update(mrpProposals).set({ status: 'requisitioned', prqId: prq.id, decidedBy: ctx.userId, decidedAt: new Date() })
      .where(and(inArray(mrpProposals.id, list.map((p) => p.id)), eq(mrpProposals.status, 'open'))).returning({ id: mrpProposals.id });
    if (taken.length !== list.length) throw new DomainError('A proposal was asked for in the meantime: run planning again', 409);
    return this.mrs.get(ctx, prq.id);
  }

  /** Buying for stock with no job behind it: a requisition with its reason, needing the same approval */
  async stockRequisition(ctx: Ctx, actor: Principal, input: { plantId: string; reason?: unknown; requiredBy?: string | null; departmentId?: string | null; lines: { itemId: string; quantity: number; uom?: string }[] }) {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason) throw new DomainError('Why is it bought for stock? A reason is needed', 422);
    const prq = await this.mrs.create(ctx, { mrType: 'advance', purposeCategory: 'mrp', purpose: reason.slice(0, 500), plantId: input.plantId, requiredBy: input.requiredBy ?? null, lines: input.lines, departmentId: await this.departmentFor(ctx, input.departmentId) }, actor, { docType: PRQ });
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

