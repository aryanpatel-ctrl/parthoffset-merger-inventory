import { Injectable } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { addDays, localToday } from '../../common/local-dates';
import { roundTo } from '../../common/numbers';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { companies, items } from '../../db/schema';
import { MR_OPEN } from '../stock/domain/mr-rules';
import { DEFAULT_LEAD_DAYS, DEFAULT_LEAD_TIME_DAYS } from '../stock/domain/reorder-rules';
import { PlanningPolicyService } from '../stock/planning-policy.service';
import { ProcurementHooks } from '../stock/procurement-hooks';
import { ProjectedStockService } from '../stock/projected-stock.service';
import { JOB_DEMAND, ReservationService } from '../stock/reservation.service';
import { allot, netRequiredQty } from './domain/material-figures';

/** ERPNext's Production Plan options for raw materials (settings, its defaults: projected on, safety off, MOQ off, delivery date) */
export const MR_CONSIDER_PROJECTED_QTY = 'production.mr_consider_projected_qty';
export const MR_INCLUDE_SAFETY_STOCK = 'production.mr_include_safety_stock';
export const MR_CONSIDER_MOQ = 'production.mr_consider_moq';
export const MR_REQUIRED_BY = 'production.mr_required_by';

/** The Production Planning Report's "Based On" (ERPNext: Sales Order / Material Request / Work Order) and "Order By" */
export type PlanBasis = 'work_order' | 'sales_order' | 'material_request';
export type PlanOrderBy = 'delivery_date' | 'required_date';
export interface PlanReportFilters { basedOn?: PlanBasis; docnames?: string[]; plantId?: string | null; orderBy?: PlanOrderBy }

/** A job's line still asking stock: approved (what is still to issue) or still in its Review (what it asks) */
type JobLine = { job_id: string; line_id: string; mr_id: string; item_id: string; code: string; name: string; uom: string; item_type: string; plant_id: string; decision: string; need: string };

/** A job closed for good asks nothing more */
const DONE = ['completed', 'closed', 'cancelled'];

/**
 * The job's material plan (BUILD-PLAN Phase 4, 2026-12-01; no BOM: a job's materials are its MR lines, made from its Job
 * Sheet paper, its PDF ink and what is typed on its Job Card): the raw-material figures per job (ERPNext's Material Request
 * Plan Item, with its options as settings) and the Production Planning Report (ERPNext's, without its bugs: the stock of the
 * whole plant is read, not one default warehouse; Arrival Quantity is every open PO line, not one)
 */
@Injectable()
export class MaterialPlanService {
  constructor(
    private readonly settings: SettingsService,
    private readonly projected: ProjectedStockService,
    private readonly reservations: ReservationService,
    private readonly procurement: ProcurementHooks,
    private readonly policies: PlanningPolicyService,
  ) {}

  private async lines(ctx: Ctx, companyId: string, where: { jobIds?: string[]; mrIds?: string[]; orderIds?: string[]; plantId?: string | null }) {
    const jobs = where.jobIds ? (where.jobIds.length ? sql`and m.job_doc_id in ${where.jobIds}` : sql`and false`) : sql``;
    const mrs = where.mrIds ? (where.mrIds.length ? sql`and m.job_doc_id in (select x.job_doc_id from material_requisitions x where x.id in ${where.mrIds})` : sql`and false`) : sql``;
    const orders = where.orderIds ? (where.orderIds.length ? sql`and m.job_doc_id in (select r.card_id from job_card_rows r where r.order_id in ${where.orderIds})` : sql`and false`) : sql``;
    const plant = where.plantId ? sql`and m.plant_id = ${where.plantId}` : sql``;
    return (await ctx.tx.execute<JobLine>(sql`
      select m.job_doc_id as job_id, l.id as line_id, m.id as mr_id, l.item_id, i.code, i.name, i.stock_uom as uom, i.item_type, m.plant_id, l.decision,
        case when l.decision = 'approved' then greatest(coalesce(l.approved_qty, l.quantity) - l.issued_qty, 0) else l.quantity end as need
      from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id join documents jd on jd.id = m.job_doc_id join items i on i.id = l.item_id
      where m.company_id = ${companyId} and ${JOB_DEMAND} and d.status in ${MR_OPEN} and l.decision <> 'rejected' and jd.status not in ${DONE}
        ${jobs} ${mrs} ${orders} ${plant}
      order by m.job_doc_id, i.name`)).rows;
  }

  private async companyOf(ctx: Ctx, jobDocId: string) {
    const res = await ctx.tx.execute<{ company_id: string; plant_id: string }>(sql`select company_id, plant_id from documents where id = ${jobDocId}`);
    if (!res.rows[0]) throw new DomainError('Work Order not found', 404);
    return { companyId: res.rows[0].company_id, plantId: res.rows[0].plant_id };
  }

  /**
   * A job's raw-material figures (ERPNext's Production Plan "Material Request Plan Item"): per material its Reqd Qty, Qty In
   * Stock, Projected Qty (the rest of the company's), Reserved Qty for Production, Ordered Qty, Requested Qty, Safety Stock,
   * Minimum Order Quantity, Stock Reserved Qty (what this job holds), the net Required Qty and Required By with the settings
   */
  async ofJob(ctx: Ctx, jobDocId: string) {
    const { companyId, plantId } = await this.companyOf(ctx, jobDocId);
    const scope = { companyId, plantId };
    const options = {
      considerProjectedQty: (await this.settings.get<boolean>(ctx, MR_CONSIDER_PROJECTED_QTY, scope)).value,
      includeSafetyStock: (await this.settings.get<boolean>(ctx, MR_INCLUDE_SAFETY_STOCK, scope)).value,
      considerMoq: (await this.settings.get<boolean>(ctx, MR_CONSIDER_MOQ, scope)).value,
      requiredBy: (await this.settings.get<'delivery_date' | 'lead_time'>(ctx, MR_REQUIRED_BY, scope)).value,
    };
    const lines = await this.lines(ctx, companyId, { jobIds: [jobDocId] });
    const itemIds = [...new Set(lines.map((l) => l.item_id))];
    if (!itemIds.length) return { options, rows: [] };
    const mrIds = [...new Set(lines.map((l) => l.mr_id))];
    const projections = await this.projected.projectedFor(ctx, companyId, itemIds, { excludeMrIds: mrIds });
    const allocations = await this.reservations.allocations(ctx, itemIds, [...new Set(lines.map((l) => l.plant_id))]);
    const policies = await this.policies.forItems(ctx, companyId, lines.map((l) => ({ id: l.item_id, itemType: l.item_type })));
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    const today = localToday(company.timeZone);
    const leadDays = (await this.settings.get<number>(ctx, DEFAULT_LEAD_DAYS, { companyId })).value ?? DEFAULT_LEAD_TIME_DAYS;
    const due = (await ctx.tx.execute<{ d: string | null }>(sql`select min(m.required_by)::text as d from material_requisitions m where m.id in ${mrIds}`)).rows[0]?.d ?? null;
    const rows = itemIds.map((itemId) => {
      const mine = lines.filter((l) => l.item_id === itemId);
      const p = projections.get(itemId);
      const policy = policies.get(itemId);
      const reqdQty = roundTo(mine.reduce((t, l) => t + Number(l.need), 0), 3);
      const held = roundTo(mine.reduce((t, l) => t + (allocations.get(`${itemId}|${l.plant_id}`)?.reserved.get(l.line_id) ?? 0), 0), 3);
      const safetyStock = policy?.safetyStock ?? 0;
      const moq = policy?.moq ?? 0;
      const projectedQty = p?.projected ?? 0;
      return {
        itemId, itemCode: mine[0].code, itemName: mine[0].name, uom: mine[0].uom, reqdQty, qtyInStock: p?.onHand ?? 0, projectedQty, reservedQtyForProduction: p?.wanted ?? 0,
        orderedQty: roundTo((p?.onOrder ?? 0) + (p?.inRfq ?? 0), 3), requestedQty: p?.requested ?? 0, safetyStock, minOrderQty: moq, stockReservedQty: held,
        requiredQty: netRequiredQty({ reqdQty, projectedQty, safetyStock, moq }, options),
        requiredBy: options.requiredBy === 'lead_time' ? addDays(today, policy?.leadTimeDays ?? leadDays) : due,
      };
    }).sort((a, b) => a.itemName.localeCompare(b.itemName));
    return { options, rows };
  }

  /**
   * ERPNext's Production Planning Report: the jobs (Based On: Work Order = a job; Sales Order = the jobs of these orders;
   * Material Request = the jobs of these MRs), each with its order figures, then each raw material with its Required Qty,
   * Allotted Qty (what it holds, then free stock in the report's order), Expected Arrival Date and Arrival Quantity (every
   * open PO of the material, summed). Ordered by delivery date or required date. `short` names a row ERPNext shows red
   */
  async report(ctx: Ctx, companyId: string, f: PlanReportFilters = {}) {
    const basedOn = f.basedOn ?? 'work_order';
    const names = f.docnames?.length ? f.docnames : undefined;
    const lines = await this.lines(ctx, companyId, {
      plantId: f.plantId, jobIds: basedOn === 'work_order' ? names : undefined, mrIds: basedOn === 'material_request' ? names : undefined, orderIds: basedOn === 'sales_order' ? names : undefined,
    });
    const jobIds = [...new Set(lines.map((l) => l.job_id))];
    if (!jobIds.length) return { basedOn, orderBy: f.orderBy ?? 'delivery_date', jobs: [] };
    const heads = (await ctx.tx.execute<{ id: string; number: string | null; status: string; plant_id: string; plant: string; products: string | null; order_qty: string | null; delivery: string | null; required: string | null; received: string }>(sql`
      select jd.id, jd.number, jd.status, jd.plant_id, pl.name as plant,
        (select string_agg(distinct r.product_name, ', ') from job_card_rows r where r.card_id = jd.id) as products,
        (select sum(r.production_qty) from job_card_rows r where r.card_id = jd.id) as order_qty,
        (select to_char(min(o.order_date + o.etc_days), 'YYYY-MM-DD') from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = jd.id) as delivery,
        (select min(m.required_by)::text from material_requisitions m where m.job_doc_id = jd.id) as required,
        (select coalesce(sum(pl2.quantity), 0) from production_receipts pr join documents prd on prd.id = pr.id and prd.status <> 'cancelled' join production_receipt_lines pl2 on pl2.receipt_id = pr.id where pr.card_id = jd.id and pr.rework_card_id is null) as received
      from documents jd join plants pl on pl.id = jd.plant_id where jd.id in ${jobIds}`)).rows;
    const dateOf = (h: (typeof heads)[number]) => (f.orderBy === 'required_date' ? h.required : (h.delivery ?? h.required));
    heads.sort((a, b) => (dateOf(a) ?? '9999').localeCompare(dateOf(b) ?? '9999') || (a.number ?? '').localeCompare(b.number ?? ''));
    const itemIds = [...new Set(lines.map((l) => l.item_id))];
    const plantIds = [...new Set(lines.map((l) => l.plant_id))];
    const allocations = await this.reservations.allocations(ctx, itemIds, plantIds);
    const free = new Map([...allocations].map(([k, a]) => [k, a.free]));
    const orders = await this.procurement.onOrderOfItems(ctx, companyId, itemIds);
    const arrival = new Map(itemIds.map((id) => {
      const open = orders.filter((o) => o.itemId === id && o.q > 0);
      const dates = open.flatMap((o) => (o.expectedOn ? [o.expectedOn] : [])).sort();
      return [id, { quantity: roundTo(open.reduce((t, o) => t + o.q, 0), 3), date: dates[0] ?? null }];
    }));
    const names_ = new Map((await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, itemIds))).map((i) => [i.id, i.name]));
    const jobs = heads.map((h) => {
      const mine = lines.filter((l) => l.job_id === h.id);
      const materials = [...new Set(mine.map((l) => `${l.item_id}|${l.plant_id}`))].map((key) => {
        const [itemId, plantId] = key.split('|');
        const its = mine.filter((l) => l.item_id === itemId && l.plant_id === plantId);
        const required = roundTo(its.reduce((t, l) => t + Number(l.need), 0), 3);
        const held = roundTo(its.reduce((t, l) => t + (allocations.get(key)?.reserved.get(l.line_id) ?? 0), 0), 3);
        const a = allot(required, held, free.get(key) ?? 0);
        free.set(key, a.freeLeft);
        const coming = arrival.get(itemId);
        return {
          itemId, rawMaterialCode: its[0].code, rawMaterialName: names_.get(itemId) ?? its[0].name, uom: its[0].uom, warehouse: heads.find((x) => x.plant_id === plantId)?.plant ?? h.plant,
          requiredQty: required, heldQty: held, allottedQty: a.allotted, expectedArrivalDate: coming?.date ?? null, arrivalQuantity: coming?.quantity ?? 0, short: a.allotted < required,
        };
      });
      return {
        id: h.id, number: h.number, status: h.status, itemName: h.products, warehouse: h.plant, orderQty: Number(h.order_qty ?? 0), available: Number(h.received),
        deliveryDate: h.delivery, requiredDate: h.required, short: materials.some((m) => m.short), materials,
      };
    });
    return { basedOn, orderBy: f.orderBy ?? 'delivery_date', jobs };
  }
}
