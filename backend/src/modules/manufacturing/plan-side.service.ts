import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { roundTo } from '../../common/numbers';
import { ItemsService } from '../masters/items.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { JobCardService } from '../production/job-card.service';
import { JobSheetService } from '../production/job-sheet.service';
import { CARD_IN_PROCESS, DEMAND_REQUESTED, percentProduced, PLAN_INDICATORS, planStatusOf, progressTitle, rowQuantities, summaryLines } from '../production/domain/plan-status';
import { orderStatusWord } from '../sales/domain/holds';
import { MrService } from '../stock/mr.service';
import { PlanningPolicyService } from '../stock/planning-policy.service';
import { ProjectedStockService } from '../stock/projected-stock.service';
import { ReservationService } from '../stock/reservation.service';
import { StoragePolicyService } from '../stock/storage-policy.service';
import { MaterialFigures, requiredMaterialRow, requiredMaterialsCsv, RequiredOptions } from './domain/required-materials';
import { JobReservation, jobReservation, lineReservation } from '../stock/domain/reservation-status';

/** The Job Cards whose rows count as ordered (ERPNext: Work Orders submitted, not Closed) */
const ORDERED = [...CARD_IN_PROCESS, 'completed'];
const q3 = (n: number) => roundTo(n, 3);
/** The unit an order's pieces are counted in (the delivery challan's) */
const PIECES = 'PCS';

type CardRow = { id: string; number: string; status: string; created_at: Date; planned_start_date: Date | null; planned_end_date: Date | null };

/**
 * The Job Sheet / Gang Job as ERPNext's Production Plan (production planning Phase 3; spec A, map-A WP2–WP6, WP9, WP11,
 * WP12): its plan status, totals and progress, its Sales Orders, each row's Planned / Ordered / Produced / Pending Qty,
 * its connections (Work Order = its Job Card, Material Request, Subcontract = job work challans, Reserved Stock), the
 * Production Plan Summary report and the Download Required Materials file. All worked out on read from the documents
 * themselves (nothing copied onto the sheet, so nothing drifts).
 */
@Injectable()
export class PlanSideService {
  constructor(
    private readonly sheets: JobSheetService,
    private readonly cards: JobCardService,
    private readonly mrs: MrService,
    private readonly items: ItemsService,
    private readonly opTypes: OperationTypesService,
    private readonly projected: ProjectedStockService,
    private readonly reservations: ReservationService,
    private readonly policies: PlanningPolicyService,
    private readonly storage: StoragePolicyService,
  ) {}

  /** The sheet's Job Cards not cancelled, the latest first (one live card per sheet; older ones stay in the flow) */
  private async cardsOf(ctx: Ctx, sheetId: string): Promise<CardRow[]> {
    return (await ctx.tx.execute<CardRow>(sql`
      select jc.id, d.number, d.status, d.created_at, jc.planned_start_date, jc.planned_end_date
      from job_cards jc join documents d on d.id = jc.id where jc.sheet_id = ${sheetId} and d.status <> 'cancelled'
      order by d.created_at desc, jc.id`)).rows;
  }

  /**
   * Pieces received per card and order (Production Receipts not cancelled; a rework receipt takes back pieces already
   * counted, so it is left out). A card the move brought finished has no receipt: its rows' production is what it made
   */
  private async producedOf(ctx: Ctx, cardIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!cardIds.length) return out;
    const received = (await ctx.tx.execute<{ card_id: string; order_id: string; qty: string }>(sql`
      select r.card_id, l.order_id, sum(l.quantity) as qty from production_receipts r join documents rd on rd.id = r.id and rd.status <> 'cancelled'
      join production_receipt_lines l on l.receipt_id = r.id where r.card_id in ${cardIds} and r.rework_card_id is null group by r.card_id, l.order_id`)).rows;
    for (const r of received) out.set(`${r.card_id}|${r.order_id}`, q3(Number(r.qty)));
    const moved = (await ctx.tx.execute<{ card_id: string; order_id: string; qty: number }>(sql`
      select r.card_id, r.order_id, sum(r.production_qty)::int as qty from job_card_rows r join documents d on d.id = r.card_id
      where r.card_id in ${cardIds} and d.status = 'completed' and not exists (select 1 from production_receipts p where p.card_id = r.card_id)
      group by r.card_id, r.order_id`)).rows;
    for (const r of moved) out.set(`${r.card_id}|${r.order_id}`, Number(r.qty));
    return out;
  }

  /** Each card's rows' production per order (what it is made to produce) */
  private async cardQtyOf(ctx: Ctx, cardIds: string[]): Promise<Map<string, number>> {
    if (!cardIds.length) return new Map();
    const rows = (await ctx.tx.execute<{ card_id: string; order_id: string; qty: number }>(sql`
      select card_id, order_id, sum(production_qty)::int as qty from job_card_rows where card_id in ${cardIds} group by card_id, order_id`)).rows;
    return new Map(rows.map((r) => [`${r.card_id}|${r.order_id}`, Number(r.qty)]));
  }

  /** The orders' Sales Order facts: date, customer, delivery date (order date + its days to deliver), ERPNext's status word */
  private async salesOrdersOf(ctx: Ctx, orderIds: string[]) {
    if (!orderIds.length) return [];
    const rows = (await ctx.tx.execute<{ id: string; number: string; status: string; order_date: string; delivery_date: string; customer: string; per_delivered: string; held_at: Date | null }>(sql`
      select o.id, d.number, d.status, to_char(o.order_date, 'YYYY-MM-DD') as order_date, to_char(o.order_date + o.etc_days, 'YYYY-MM-DD') as delivery_date,
        c.name as customer, o.per_delivered, o.held_at
      from orders_received o join documents d on d.id = o.id join clients c on c.id = o.client_id where o.id in ${orderIds}`)).rows;
    return orderIds.flatMap((id) => {
      const r = rows.find((x) => x.id === id);
      return r ? [{
        orderId: r.id, salesOrder: r.number, salesOrderDate: r.order_date, customer: r.customer, deliveryDate: r.delivery_date,
        status: orderStatusWord(r.status, Number(r.per_delivered), r.held_at),
      }] : [];
    });
  }

  /** The Job Sheet's plan side: what its page shows beside the sheet itself */
  async plan(ctx: Ctx, sheetId: string) {
    const sheet = await this.sheets.get(ctx, sheetId);
    const cards = await this.cardsOf(ctx, sheetId);
    const card = cards[0] ?? null;
    const ids = cards.map((c) => c.id);
    const produced = await this.producedOf(ctx, ids);
    const cardQty = await this.cardQtyOf(ctx, ids);
    const requested = card ? (await ctx.tx.execute(sql`
      select 1 from job_material_demands j join documents d on d.id = j.id where j.card_id = ${card.id} and d.status in ${[...DEMAND_REQUESTED]} limit 1`)).rows.length > 0 : false;
    const orderIds = [...new Set(sheet.rows.map((r) => r.orderId))];
    const rows = sheet.rows.map((r) => {
      const made = ids.reduce((t, id) => t + (produced.get(`${id}|${r.orderId}`) ?? 0), 0);
      // Ordered: on its card sent to production and not closed (ERPNext's ordered_qty on the plan row)
      const ordered = card && ORDERED.includes(card.status) ? cardQty.get(`${card.id}|${r.orderId}`) ?? 0 : 0;
      return {
        rowId: r.id, lineNo: r.lineNo, orderId: r.orderId, orderNumber: r.orderNumber, productName: r.productName, artworkNumber: r.artworkNumber, uom: PIECES,
        ...rowQuantities(sheet.status === 'cancelled' ? 0 : r.productionQty, ordered, q3(made)),
      };
    });
    const totalPlannedQty = rows.reduce((t, r) => t + r.plannedQty, 0);
    const totalProducedQty = q3(rows.reduce((t, r) => t + r.producedQty, 0));
    const status = planStatusOf({ sheetStatus: sheet.status, cardStatus: card?.status ?? null, materialRequested: requested, produced: totalProducedQty });
    const mrs = card ? (await this.mrs.ofJob(ctx, card.id)).filter((m) => m.status !== 'cancelled') : [];
    const challans = ids.length ? (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
      select c.id, d.number, d.status from job_work_challans c join documents d on d.id = c.id where c.card_id in ${ids} and d.status <> 'cancelled' order by c.created_at`)).rows : [];
    return {
      sheetId, number: sheet.number, status, indicator: PLAN_INDICATORS[status], postingDate: sheet.postingDate, revision: sheet.revision,
      // ERPNext's Reserve Stock: a job's stock is held when its MR is approved (owner: one MR per Job Card through Review)
      reserveStock: 'On approval of its MR',
      totalPlannedQty, totalProducedQty, percentProduced: percentProduced(totalPlannedQty, totalProducedQty),
      progressTitle: progressTitle(rows.map((r) => ({ item: r.productName, produced: r.producedQty }))),
      // Its Work Order's planned dates (Production Planning books them)
      plannedStartDate: card?.planned_start_date ?? null, plannedEndDate: card?.planned_end_date ?? null,
      workOrder: card ? { id: card.id, number: card.number, status: card.status } : null,
      salesOrders: await this.salesOrdersOf(ctx, orderIds),
      rows,
      connections: {
        workOrders: cards.map((c) => ({ id: c.id, number: c.number, status: c.status })),
        materialRequests: mrs.map((m) => ({ id: m.id, number: m.number, status: m.status })),
        subcontract: challans,
        reservedStock: card ? await this.reservedOf(ctx, card.id, sheet.plantId) : [],
      },
    };
  }

  /**
   * ERPNext's Reserved Stock of the plan: what the job's approved MR lines hold now, line by line (derived from the holds
   * queue, as every hold is)
   */
  async reservedOf(ctx: Ctx, cardId: string, plantId: string) {
    const mrs = (await this.mrs.ofJob(ctx, cardId)).filter((m) => m.status !== 'cancelled');
    const lines = mrs.flatMap((m) => m.lines.filter((l) => l.decision === 'approved').map((l) => ({ ...l, mrId: m.id, mrNumber: m.number })));
    if (!lines.length) return [];
    const itemIds = [...new Set(lines.map((l) => l.itemId))];
    const alloc = await this.reservations.allocations(ctx, itemIds, [plantId]);
    const names = new Map((await ctx.tx.execute<{ id: string; code: string; name: string; stock_uom: string }>(sql`select id, code, name, stock_uom from items where id in ${itemIds}`)).rows.map((r) => [r.id, r]));
    return lines.flatMap((l) => {
      const held = q3(alloc.get(`${l.itemId}|${plantId}`)?.reserved.get(l.id) ?? 0);
      const item = names.get(l.itemId);
      return held > 0 ? [{ mrId: l.mrId, mrNumber: l.mrNumber, lineId: l.id, itemId: l.itemId, itemCode: item?.code ?? '', itemName: item?.name ?? '', stockUom: item?.stock_uom ?? l.uom, reservedQty: held }] : [];
    });
  }

  /**
   * ERPNext's Work Order › Stock Reservation: each approved job MR line's word (Reserved, Partially Reserved, Not Reserved,
   * Unreserved, Partially Delivered, Delivered) with what it still needs and holds, and the job's word (Stock Reserved /
   * Stock Partially Reserved, none when nothing is held; a line holding nothing makes it partial, unlike ERPNext's bug 19)
   */
  async reservationOf(ctx: Ctx, cardId: string, plantId: string) {
    const mrs = (await this.mrs.ofJob(ctx, cardId)).filter((m) => m.status !== 'cancelled');
    const lines = mrs.flatMap((m) => m.lines.map((l) => ({ ...l, mrId: m.id, mrNumber: m.number, mrStatus: m.status })));
    if (!lines.length) return { status: null as JobReservation, lines: [] };
    const itemIds = [...new Set(lines.map((l) => l.itemId))];
    const alloc = await this.reservations.allocations(ctx, itemIds, [plantId]);
    const released = new Set((await ctx.tx.execute<{ id: string }>(sql`select id from mr_lines where id in ${lines.map((l) => l.id)} and hold_released_at is not null`)).rows.map((r) => r.id));
    const names = new Map((await ctx.tx.execute<{ id: string; name: string }>(sql`select id, name from items where id in ${itemIds}`)).rows.map((r) => [r.id, r.name]));
    const rows = lines.map((l) => {
      const reserved = q3(alloc.get(`${l.itemId}|${plantId}`)?.reserved.get(l.id) ?? 0);
      const issued = q3(Number(l.issuedQty ?? 0));
      const toIssue = q3(Math.max(0, (l.decision === 'approved' ? l.approvedQty ?? l.quantity : l.quantity) - issued));
      return {
        mrId: l.mrId, mrNumber: l.mrNumber, lineId: l.id, itemId: l.itemId, itemName: names.get(l.itemId) ?? '', uom: l.uom, toIssue, issued, reserved,
        released: released.has(l.id), approved: l.decision === 'approved',
        status: lineReservation({ mrStatus: l.mrStatus, decision: l.decision, toIssue, issued, reserved, released: released.has(l.id), open: !['closed', 'cancelled'].includes(l.mrStatus) }),
      };
    });
    return { status: jobReservation(rows.filter((r) => r.approved).map((r) => ({ need: r.toIssue, reserved: r.reserved }))), lines: rows };
  }

  /**
   * Planned / Ordered / Produced / Pending Qty per order (ERPNext: the Sales Order Item's production_plan_qty,
   * work_order_qty, produced): planned on the Job Sheets not cancelled, ordered on its Job Cards sent to production and
   * not closed, produced as the pieces received (production planning bug 5: counted only completed cards before)
   */
  async orderFigures(ctx: Ctx, orderIds: string[]) {
    const out = new Map<string, ReturnType<typeof rowQuantities>>();
    if (!orderIds.length) return out;
    const planned = new Map((await ctx.tx.execute<{ order_id: string; qty: number }>(sql`
      select r.order_id, sum(r.production_qty)::int as qty from job_sheet_rows r join documents d on d.id = r.sheet_id
      where r.order_id in ${orderIds} and d.status <> 'cancelled' group by r.order_id`)).rows.map((r) => [r.order_id, Number(r.qty)]));
    const ordered = await this.cards.productionOf(ctx, orderIds);
    const cardIds = (await ctx.tx.execute<{ card_id: string }>(sql`
      select distinct r.card_id from job_card_rows r join documents d on d.id = r.card_id where r.order_id in ${orderIds} and d.status <> 'cancelled'`)).rows.map((r) => r.card_id);
    const produced = await this.producedOf(ctx, cardIds);
    for (const id of orderIds) {
      let made = 0;
      for (const [key, q] of produced) if (key.endsWith(`|${id}`)) made += q;
      out.set(id, rowQuantities(planned.get(id) ?? 0, ordered.get(id)?.total ?? 0, q3(made)));
    }
    return out;
  }

  /**
   * ERPNext's Production Plan Summary (production_plan_summary.py) for one Job Sheet, complete (ERPNext: a submitted
   * plan): per product its Job Card line(s) with order, produced and pending qty, its total line, then indented the steps
   * that make it (Operation Cards, Step instead of BOM Level) and its job work challans. A product with nothing made yet
   * shows all of it pending (ERPNext's bug B9 showed 0); a document made of nothing yet is listed with its whole qty pending
   */
  async summary(ctx: Ctx, sheetId: string) {
    const sheet = await this.sheets.get(ctx, sheetId);
    if (sheet.status !== 'complete') throw new DomainError(`The Production Plan Summary is of a complete Job Sheet: ${sheet.number} is ${sheet.status}`, 409);
    const kinds = await this.opTypes.catalogue(ctx);
    const cards = await this.cardsOf(ctx, sheetId);
    const ids = cards.map((c) => c.id);
    const produced = await this.producedOf(ctx, ids);
    const products = new Map((await ctx.tx.execute<{ order_id: string; code: string; name: string }>(sql`
      select o.id as order_id, p.code, p.name from orders_received o join products p on p.id = o.product_id where o.id in ${[...new Set(sheet.rows.map((r) => r.orderId))]}`)).rows.map((r) => [r.order_id, r]));
    const steps = ids.length ? (await ctx.tx.execute<{ id: string; card_id: string; number: string; seq: number; operation: string; side: string | null; sob_id: string | null; unit_out: string; planned_out: string; good: string }>(sql`
      select o.id, o.card_id, d.number, o.seq, o.operation, o.side, o.sob_id, o.unit_out, o.planned_out,
        coalesce((select sum(e.good) from operation_card_rows e where e.card_id = o.id and e.reversed_at is null), 0) as good
      from operation_cards o join documents d on d.id = o.id join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null
      where o.card_id in ${ids} and d.status <> 'cancelled' order by o.seq`)).rows : [];
    const challans = ids.length ? (await ctx.tx.execute<{ id: string; opc_id: string; number: string; pieces: string | null; back: string }>(sql`
      select c.id, c.opc_id, d.number, c.pieces,
        coalesce((select sum(coalesce(i.accepted, i.received, 0)) from job_work_inwards i where i.challan_id = c.id), 0) as back
      from job_work_challans c join documents d on d.id = c.id where c.card_id in ${ids} and d.status not in ('cancelled', 'draft') and c.kind = 'send' order by c.created_at`)).rows : [];
    const data = [];
    for (const r of sheet.rows) {
      const product = products.get(r.orderId);
      const head = { item: product?.code ?? '', itemName: product?.name ?? r.productName, salesOrder: r.orderNumber };
      const docs = cards.slice().reverse().map((c) => ({
        documentType: 'Job Card', documentName: c.number,
        produced: produced.get(`${c.id}|${r.orderId}`) ?? 0,
      }));
      const { lines, total } = summaryLines(r.productionQty, docs);
      for (const l of lines) data.push({ indent: 0, ...head, ...l, step: null as string | null, uom: PIECES, total: false });
      data.push({ indent: 0, ...head, documentType: null, documentName: null, step: null, uom: PIECES, total: true, ...total });
      for (const s of steps.filter((x) => x.sob_id === null || x.sob_id === r.sobId)) {
        const plannedOut = q3(Number(s.planned_out));
        const good = q3(Number(s.good));
        data.push({
          indent: 1, ...head, documentType: 'Operation Card', documentName: s.number, step: `${s.seq}. ${[kinds.label(s.operation), s.side].filter(Boolean).join(' · ')}`,
          orderQty: plannedOut, producedQty: good, pendingQty: q3(Math.max(0, plannedOut - good)), uom: s.unit_out, total: false,
        });
        for (const c of challans.filter((x) => x.opc_id === s.id)) {
          const sent = q3(Number(c.pieces ?? 0));
          const back = q3(Number(c.back));
          data.push({ indent: 2, ...head, documentType: 'Job Work Challan', documentName: c.number, step: `${s.seq}. job work`, orderQty: sent, producedQty: back, pendingQty: q3(Math.max(0, sent - back)), uom: s.unit_out, total: false });
        }
      }
    }
    return { jobSheetId: sheetId, number: sheet.number, data };
  }

  /**
   * Download Required Materials (ERPNext: download_raw_materials): the job's material (its Job Card's material list, in
   * each item's stock unit) against the stock of the warehouses chosen (a group: its racks and bins too; none: each
   * item's issue place at the plant), what is on order and requested, what other jobs need, the safety stock, and the
   * net Required Qty. Needs the sheet's Job Card: the material is worked out on it
   */
  async requiredMaterials(ctx: Ctx, sheetId: string, input: { warehouseIds?: string[]; considerProjected?: boolean; includeSafetyStock?: boolean }) {
    const sheet = await this.sheets.get(ctx, sheetId);
    const card = (await this.cardsOf(ctx, sheetId))[0];
    if (!card) throw new DomainError(`${sheet.number} has no Job Card yet: its material is worked out on its Job Card. Create the Job Card first`, 409);
    const options: RequiredOptions = { considerProjected: input.considerProjected !== false, includeSafetyStock: input.includeSafetyStock === true };
    const list = await this.cards.materialList(ctx, card.id);
    const need = new Map<string, number>();
    for (const l of list.lines) need.set(l.itemId, (need.get(l.itemId) ?? 0) + await this.items.toStockUnits(ctx, l.itemId, l.quantity, l.uom));
    const itemIds = [...need.keys()];
    const chosen = [...new Set(input.warehouseIds ?? [])];
    const places = chosen.length ? (await ctx.tx.execute<{ id: string; name: string; plant_id: string; ok: boolean }>(sql`
      select id, name, plant_id, status = 1 as ok from storage_locations where id in ${chosen}`)).rows : [];
    if (places.length !== chosen.length || places.some((p) => p.plant_id !== sheet.plantId)) throw new DomainError('Choose warehouses of the Job Sheet\'s plant', 422);
    // A group warehouse counts with everything under it (ERPNext: a parent warehouse and its children)
    const under = chosen.length ? (await ctx.tx.execute<{ id: string }>(sql`
      with recursive t(id) as (select id from storage_locations where id in ${chosen} union select l.id from storage_locations l join t on l.parent_id = t.id)
      select id from t`)).rows.map((r) => r.id) : [];
    const items = (await ctx.tx.execute<{ id: string; code: string; name: string; description: string | null; stock_uom: string; item_type: string }>(sql`
      select id, code, name, description, stock_uom, item_type from items where id in ${itemIds.length ? itemIds : [sheetId]}`)).rows;
    const projections = await this.projected.projectedFor(ctx, sheet.companyId, itemIds, { excludeMrId: (await this.mrs.ofJob(ctx, card.id)).find((m) => m.mrType === 'job')?.id ?? null });
    const rows: MaterialFigures[] = [];
    for (const itemId of itemIds) {
      const item = items.find((x) => x.id === itemId);
      if (!item) continue;
      let placeIds = under;
      let placeNames = places.map((p) => p.name);
      if (!chosen.length) {
        const issue = (await this.storage.of(ctx, { plantId: sheet.plantId, item: { id: itemId, itemType: item.item_type } })).issueLocationId;
        placeIds = issue ? [issue] : [];
        placeNames = issue ? (await ctx.tx.execute<{ name: string }>(sql`select name from storage_locations where id = ${issue}`)).rows.map((r) => r.name) : [];
      }
      const actual = placeIds.length ? Number((await ctx.tx.execute<{ q: string }>(sql`
        select coalesce(sum(quantity), 0) as q from stock_balances where item_id = ${itemId} and storage_location_id in ${placeIds} and stock_type = 'unrestricted'`)).rows[0].q) : 0;
      const p = projections.get(itemId);
      const policy = await this.policies.of(ctx, { companyId: sheet.companyId, plantId: sheet.plantId, item: { id: itemId, itemType: item.item_type } });
      rows.push({
        itemCode: item.code, itemName: item.name, description: item.description, stockUom: item.stock_uom, warehouses: placeNames,
        reqdQty: q3(need.get(itemId) ?? 0), actualQty: q3(actual), orderedQty: q3(p?.onOrder ?? 0), requestedQty: q3((p?.inRfq ?? 0) + (p?.requested ?? 0)),
        reservedQty: q3(p?.wanted ?? 0), safetyStock: q3(Number(policy.safetyStock ?? 0)),
      });
    }
    return { number: sheet.number, jobCard: card.number, options, rows: rows.map((r) => requiredMaterialRow(r, options)), csv: requiredMaterialsCsv(rows, options) };
  }
}
