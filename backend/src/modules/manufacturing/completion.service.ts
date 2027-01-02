import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import {
  documents, jobSheetRows, ordersReceived, products, workOrderOperations, workOrderReceiptLines, workOrderReceipts, workOrders,
} from '../../db/schema';
import { activeReasonsOf, reasonByCode } from '../masters/reason-views';
import { ItemsService } from '../masters/items.service';
import { companyToday } from '../../common/company-today';
import { QcInstrumentsService } from '../masters/qc-instruments.service';
import { QcCheckListService } from '../masters/qc-check-list.service';
import { markPoints, TemplatePoint } from './domain/in-process-qc-rules';
import { MrService } from '../stock/mr.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { FG_RECEIPT, FINAL_QC, WORK_ORDER } from './manufacturing-types';
import { splitByUps } from './domain/sheet-flow-rules';
import { lineAdjustmentsOf, openJobWorkOf } from './shop-floor-reads';
import { FloorMaterialService } from './floor-material.service';
import { ShopFloorService } from './shop-floor.service';
import { WorkOrderService } from './work-order.service';

export interface ReceiveInput { quantity?: unknown; /** Each sales order's pieces (owner 2026-12-28: one may be received before the others) */ orders?: { orderId?: unknown; quantity?: unknown }[]; postingDate?: string | null }
export interface StopInput { reason?: unknown; note?: unknown }
export interface FinalQcInput { lines?: { lineNo?: unknown; accepted?: unknown; rejected?: unknown; reason?: unknown; /** Its check list's points, each marked */ points?: { parameter?: unknown; value?: unknown }[] }[]; note?: unknown }

const textOf = (v: unknown, what: string, max = 500): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};
const wholeOf = (v: unknown, what: string): number => {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0) throw new DomainError(`${what} is a whole number, 0 or more`, 422);
  return n;
};

/**
 * Finished goods and the end of a work order (manufacturing step 13; ERPNext: the Work Order's Manufacture entry, its
 * Quality Inspection, Completed and Closed; SAP: goods receipt 101 to the order, the usage decision, TECO / CLSD):
 * - Receive (FGR-YYYY-####, any number of times): pieces its last operation gave on (QC accepted under lot QC, else good)
 *   and not received yet, into the plant's finished goods store as its orders' stock (sales order stock, batch = the work
 *   order's number), split over the Job Sheet's rows by UPS; quality stock waiting for Final QC (setting), else usable;
 *   valued at the job's material used so far less what earlier receipts took. Cancelled with why while untouched.
 * - Final QC: each order's pieces accepted (usable: dispatch takes them) or rejected (to quarantine, blocked, with why).
 * - Complete: every operation done, every piece received, no job work open, nothing asked or disputed, no draft issue
 *   slip, nothing unused in its work in process (returned first); fewer pieces than the target say why. Its MR is closed
 *   (what was not issued is not needed: its holds go to the next job).
 * - Close: every receipt decided by Final QC. Nothing changes after.
 * - Stop (owner 2026-12-26: a customer cancels a job half made): a released or running one with material issued, ended
 *   where it is, with a reason: the material not used goes back to the store, what lies between the operations is
 *   scrapped (kept on it), its runs, tools and places on the board are given up, its MR closes. Pieces already finished
 *   are received first; it is closed at once when none of them waits for Final QC.
 */
@Injectable()
export class CompletionService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly floor: ShopFloorService,
    private readonly ledger: StockLedgerService,
    private readonly items: ItemsService,
    private readonly mrs: MrService,
    private readonly settings: SettingsService,
    private readonly workOrders: WorkOrderService,
    private readonly material: FloorMaterialService,
    private readonly lists: QcCheckListService,
    private readonly instruments: QcInstrumentsService,
  ) {}

  private async lock(ctx: Ctx, woId: string) {
    const [d] = (await ctx.tx.execute<{ id: string; doc_type: string }>(sql`select id, doc_type from documents where id = ${woId} for update`)).rows;
    if (!d || d.doc_type !== WORK_ORDER) throw new DomainError('Work order not found', 404);
  }

  /** Its receipts not cancelled, with their lines */
  private async receiptsOf(ctx: Ctx, woId: string) {
    const rows = await ctx.tx.select({ r: workOrderReceipts, number: documents.number, status: documents.status }).from(workOrderReceipts)
      .innerJoin(documents, eq(documents.id, workOrderReceipts.id)).where(eq(workOrderReceipts.woId, woId)).orderBy(asc(workOrderReceipts.createdAt));
    const lines = rows.length ? await ctx.tx.select({ l: workOrderReceiptLines, orderNumber: documents.number }).from(workOrderReceiptLines)
      .leftJoin(documents, eq(documents.id, workOrderReceiptLines.orderId)).where(inArray(workOrderReceiptLines.receiptId, rows.map((r) => r.r.id))).orderBy(asc(workOrderReceiptLines.lineNo)) : [];
    return rows.map((r) => ({
      id: r.r.id, number: this.docs.labelOf(FG_RECEIPT, r.number), status: r.status, quantity: r.r.quantity, postingDate: r.r.postingDate, waitsQc: r.r.waitsQc,
      qcAt: r.r.qcAt, qcNote: r.r.qcNote, createdAt: r.r.createdAt,
      lines: lines.filter((l) => l.l.receiptId === r.r.id).map((l) => ({
        lineNo: l.l.lineNo, orderId: l.l.orderId, orderNumber: l.orderNumber, itemId: l.l.itemId, batch: l.l.batch, quantity: l.l.quantity,
        accepted: l.l.accepted, rejected: l.l.rejected, rejectReason: l.l.rejectReason,
        qcTemplate: l.l.qcTemplateName ? `${l.l.qcTemplateName} v${l.l.qcTemplateVersion}` : null, qcPoints: l.l.qcPoints,
      })),
    }));
  }

  /**
   * The check points Final QC marks for each order's pieces (owner 2027-01-01): the final check list of its product's
   * category, else the one for every category (Master › QC Check Lists). None: only counted, as before
   */
  private async finalTemplates(ctx: Ctx, woId: string, orderIds: string[]) {
    const out = new Map<string, { id: string; name: string; version: number; points: TemplatePoint[] }>();
    if (!orderIds.length) return out;
    const rows = await ctx.tx.select({ orderId: ordersReceived.id, categoryId: products.categoryId }).from(ordersReceived).leftJoin(products, eq(products.id, ordersReceived.productId)).where(inArray(ordersReceived.id, orderIds));
    const ops = (await ctx.tx.select({ operation: workOrderOperations.operation }).from(workOrderOperations).where(eq(workOrderOperations.woId, woId))).map((o) => o.operation as string);
    for (const r of rows) {
      const list = await this.lists.listFor(ctx, { stage: 'final', categoryIds: [r.categoryId] });
      const points = (list?.parameters ?? []).filter((p) => !p.whenOperations?.length || p.whenOperations.some((w) => ops.includes(w)));
      if (!list || !points.length) continue;
      out.set(r.orderId, { id: list.id, name: list.name, version: list.version, points: points.map((p) => ({
        parameter: p.parameter, numeric: p.numeric, min: p.min ?? null, max: p.max ?? null, expected: p.expected ?? null, unit: p.unit ?? null,
        ...(p.target != null ? { target: p.target } : {}), ...(p.instrument ? { instrument: p.instrument } : {}), ...(p.instrumentId ? { instrumentId: p.instrumentId } : {}), ...((p.samples ?? 1) > 1 ? { samples: p.samples } : {}),
      })) });
    }
    return out;
  }

  /** The Job Sheet's rows (an order each, its UPS) with their product's finished goods item */
  private async rowsOf(ctx: Ctx, sheetId: string) {
    const rows = await ctx.tx.select({ lineNo: jobSheetRows.lineNo, orderId: jobSheetRows.orderId, ups: jobSheetRows.ups, productionQty: jobSheetRows.productionQty, productId: products.id, productName: products.name, productStatus: products.status })
      .from(jobSheetRows).innerJoin(ordersReceived, eq(ordersReceived.id, jobSheetRows.orderId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .where(eq(jobSheetRows.sheetId, sheetId)).orderBy(asc(jobSheetRows.lineNo));
    return rows;
  }

  /** The job's material used so far, valued (its consumption, the floor items used at its steps, at its job workers) */
  private async usedValue(ctx: Ctx, woId: string) {
    const [r] = (await ctx.tx.execute<{ v: string | null }>(sql`
      select -coalesce(sum(m.value), 0) as v from stock_movements m join material_documents d on d.id = m.material_doc_id
      where d.reference_doc_id = ${woId} and m.movement_type in ('used_by_job', 'issue', 'used_at_job_worker')`)).rows;
    return Math.max(0, Number(r?.v ?? 0));
  }

  /** The work order's end as its page shows it: what may be received, its receipts, the reconciliation and each button's why */
  async view(ctx: Ctx, woId: string) {
    const { view, last, orders: ends } = await this.floor.finalOutput(ctx, woId);
    const receipts = await this.receiptsOf(ctx, woId);
    const live = receipts.filter((r) => r.status !== 'cancelled');
    const received = live.reduce((t, r) => t + r.quantity, 0);
    // Each sales order by itself after Blanking (owner 2026-12-28): what it gave on, less what is received of it
    const orders = ends?.map((o) => {
      const got = live.reduce((t, r) => t + r.lines.filter((l) => l.orderId === o.orderId).reduce((s, l) => s + l.quantity, 0), 0);
      return { ...o, received: got, available: Math.max(0, o.forward - got), short: Math.max(0, o.quantity - got) };
    }) ?? null;
    const forward = orders ? orders.reduce((t, o) => t + o.forward, 0) : last.length ? Math.min(...last.map((o) => o.forward)) : 0;
    const available = orders ? orders.reduce((t, o) => t + o.available, 0) : Math.max(0, Math.floor(forward) - received);
    const finalQc = (await this.settings.get<boolean>(ctx, FINAL_QC, { plantId: view.plantId })).value !== false;
    const waitingQc = live.filter((r) => r.status === 'posted' && r.waitsQc);
    const accepted = live.reduce((t, r) => t + r.lines.reduce((s, l) => s + (l.accepted ?? (r.waitsQc ? 0 : l.quantity)), 0), 0);
    const rejected = live.reduce((t, r) => t + r.lines.reduce((s, l) => s + (l.rejected ?? 0), 0), 0);
    const templates = await this.finalTemplates(ctx, woId, [...new Set(waitingQc.flatMap((r) => r.lines.map((l) => l.orderId)))]);
    const reconciliation = await this.reconciliation(ctx, view);
    const done = view.operations.every((o) => o.state === 'Done');
    const status = view.status;
    const receiveWhy = !['running', 'completed'].includes(status) ? (status === 'closed' ? 'It is closed' : 'Once it runs on the shop floor')
      : status === 'completed' ? 'It is completed' : available <= 0 ? (last.some((o) => o.waitingQc > 0) ? `Nothing more is ready: ${last.map((o) => `${o.label} has ${o.waitingQc} waiting for QC`).join(', ')}` : 'Nothing more is ready from its last operation') : null;
    return {
      lastOperations: last, orders, forward, received, available, finalQc, accepted, rejected, waitingQc: waitingQc.reduce((t, r) => t + r.quantity, 0),
      target: view.targetQty, reconciliation, receiveWhy, forecast: await this.floor.forecast(ctx, woId),
      // Each line waiting for Final QC with the check points asked of it
      receipts: receipts.map((r) => ({ ...r, lines: r.lines.map((l) => ({ ...l, template: r.status === 'posted' && r.waitsQc ? templates.get(l.orderId) ?? null : null })) })),
      // Short by QC's scrap (owner 2026-12-26): what is still to settle, the make-up work orders, Make up / Close short's why
      shortage: await this.workOrders.shortage(ctx, woId),
      stop: await this.stopOf(ctx, view, { available, waitingLast: last.reduce((t, o) => t + o.waitingQc, 0), reconciliation }),
      completeWhy: status !== 'running' ? (status === 'completed' || status === 'closed' ? `It is ${status} already` : 'Once it runs on the shop floor') : (await this.completeWhy(ctx, view, { done, available, received, sorting: orders?.filter((o) => o.waitingSorting > 0) ?? [] })).join('\n') || null,
      closeWhy: status !== 'completed' ? (status === 'closed' ? 'It is closed already' : 'Once it is completed') : waitingQc.length ? `Final QC first: ${waitingQc.map((r) => r.number).join(', ')}` : null,
    };
  }

  /**
   * Stop job as its page shows it: null when it does not apply (nothing issued yet: it is cancelled; made already), else
   * why it can't be stopped now, the material that goes back, what is scrapped, and the reasons
   */
  private async stopOf(ctx: Ctx, view: Awaited<ReturnType<ShopFloorService['finalOutput']>>['view'], f: { available: number; waitingLast: number; reconciliation: Awaited<ReturnType<CompletionService['reconciliation']>> }) {
    if (!['released', 'running'].includes(view.status) || !(view.operations.some((o) => o.run) || view.mr?.lines.some((l) => l.issuedQty > 0))) return null;
    const out: string[] = [];
    if (f.available > 0) out.push(`${f.available} pieces are ready and not received: receive them first`);
    if (f.waitingLast > 0) out.push(`${f.waitingLast} finished pieces wait for QC: check them first`);
    out.push(...await this.openWork(ctx, view));
    for (const o of view.operations) if (o.run?.countDue) out.push(`${o.label}: count what was made before it stopped`);
    // Its store material not used, a line's own (two lines may ask the same item)
    const left = new Map<string, number>();
    const material = (view.mr?.lines ?? []).filter((l) => !l.atFloor).flatMap((l) => {
      const r = f.reconciliation.find((x) => x.mrLineId === l.id);
      if (!r) return [];
      const there = left.get(l.itemId) ?? r.inWip;
      const quantity = roundTo(Math.max(0, Math.min(there, l.issuedQty - r.used - r.lost)), 3);
      left.set(l.itemId, roundTo(there - quantity, 3));
      return quantity > 0 ? [{ mrLineId: l.id, seq: l.stepSeq, itemName: l.itemName, quantity, uom: l.uom }] : [];
    });
    return { why: out.join('\n') || null, material, scrap: await this.floor.leftBetween(ctx, view.id), reasons: await activeReasonsOf(ctx, 'job_stop') };
  }

  /** What is still open around its operations: job work out or drafted, issue slips, asks, a handover difference */
  private async openWork(ctx: Ctx, view: Awaited<ReturnType<ShopFloorService['finalOutput']>>['view']) {
    const out: string[] = [];
    for (const o of view.operations) {
      const jw = await openJobWorkOf(ctx, view.id, o.seq);
      if (jw.length) out.push(`${jw.map((j) => j.number ?? 'A draft job work order').join(', ')} still open (${o.label})`);
      const drafts = o.issueRequests.filter((r) => r.status === 'draft');
      if (drafts.length) out.push(`${drafts.map((r) => r.number).join(', ')} still a draft (${o.label}): the store issues or cancels it`);
    }
    const asked = (await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from work_order_extras where wo_id = ${view.id} and status = 'asked'`)).rows[0].n;
    if (asked) out.push(`${asked} extra material ask${asked === 1 ? '' : 's'} still wait${asked === 1 ? 's' : ''} for approval`);
    const disputed = (await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from work_order_handovers where wo_id = ${view.id} and status = 'open'`)).rows[0].n;
    if (disputed) out.push('A shift handover difference is still open');
    return out;
  }

  /** What still keeps a running work order from completing, in words (each its own line) */
  private async completeWhy(ctx: Ctx, view: Awaited<ReturnType<ShopFloorService['finalOutput']>>['view'], f: { done: boolean; available: number; received: number; sorting: { sobNumber: string | null; waitingSorting: number }[] }) {
    const out: string[] = [];
    const open = view.operations.filter((o) => o.state !== 'Done');
    if (open.length) out.push(`Finish ${open.map((o) => `${o.seq} ${o.label}`).join(', ')} first`);
    for (const o of f.sorting) out.push(`${o.sobNumber ?? 'A sales order'}: ${o.waitingSorting} Sorting pieces are not checked yet`);
    if (f.available > 0) out.push(`${f.available} pieces are ready and not received: receive them first`);
    out.push(...await this.openWork(ctx, view));
    // QC's scrap (owner 2026-12-26): made up by a make-up work order or closed short with a reason first
    const short = await this.workOrders.shortage(ctx, view.id);
    if (short.lines.length) out.push(`${short.pieces} ${short.unit} short by QC scrap (${short.lines.map((l) => `${l.scrap} ${l.unit} at ${l.seq} ${l.label}`).join(', ')}): make it up or close it short first`);
    const unused = (await ctx.tx.execute<{ name: string; q: string; uom: string }>(sql`
      select i.name, sum(b.quantity) as q, i.stock_uom as uom from stock_balances b join storage_locations l on l.id = b.storage_location_id join items i on i.id = b.item_id
      where b.special_stock = 'job' and b.special_ref = ${view.id} and b.quantity > 0 and l.kind in ('wip', 'vendor') group by i.name, i.stock_uom`)).rows;
    if (unused.length) out.push(`Still in its work in process: ${unused.map((u) => `${u.name} ${roundTo(Number(u.q), 3)} ${u.uom}`).join(', ')}: return it (Return unused) first`);
    return out;
  }

  /**
   * Issued against used, per material (PDF page 26 step 04: 3,805 issued = 3,755 consumed + 50 returned): planned, extra,
   * issued (store material into its work in process; floor items used at its steps), used by its entries, lost at a
   * handover, back to the store, still in its work in process or at a job worker; the difference should be 0
   */
  private async reconciliation(ctx: Ctx, view: Awaited<ReturnType<ShopFloorService['finalOutput']>>['view']) {
    if (!view.mr) return [];
    const used = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select m.mr_line_id, sum(m.quantity) as q from work_order_output_materials m join work_order_outputs o on o.id = m.output_id
      where o.wo_id = ${view.id} and o.cancelled_at is null and m.source <> 'vendor' group by m.mr_line_id`);
    // (What a job worker used is on its receipts too, source vendor: it is counted once, below, from its stock movements)
    const returned = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(r.quantity) as q from material_issue_returns r join material_issue_lines l on l.id = r.line_id
      where l.mr_line_id in ${view.mr.lines.map((l) => l.id)} and r.cancelled_at is null group by l.mr_line_id`);
    const held = await ctx.tx.execute<{ item_id: string; kind: string; q: string }>(sql`
      select b.item_id, l.kind, sum(b.quantity) as q from stock_balances b join storage_locations l on l.id = b.storage_location_id
      where b.special_stock = 'job' and b.special_ref = ${view.id} and l.kind in ('wip', 'vendor') group by b.item_id, l.kind`);
    const outside = await ctx.tx.execute<{ item_id: string; q: string }>(sql`
      select item_id, -sum(quantity) as q from stock_movements where movement_type = 'used_at_job_worker' and special_stock = 'job' and special_ref = ${view.id} group by item_id`);
    const adjust = await lineAdjustmentsOf(ctx, view.id);
    const of = (rows: { mr_line_id: string; q: string }[], id: string) => roundTo(Number(rows.find((r) => r.mr_line_id === id)?.q ?? 0), 3);
    return view.mr.lines.map((l) => {
      const at = (kind: string) => roundTo(Number(held.rows.find((h) => h.item_id === l.itemId && h.kind === kind)?.q ?? 0), 3);
      const u = of(used.rows, l.id);
      const lost = adjust.get(l.id)?.lost ?? 0;
      const back = of(returned.rows, l.id);
      const inWip = l.atFloor ? 0 : at('wip');
      // At a job worker on its job work orders (store material out of work in process; a floor item off the floor, issued
      // on its line as it went)
      const atJobWorker = at('vendor');
      // Used at a job worker: on its job work orders' receipts (used_at_job_worker)
      const usedOutside = roundTo(Number(outside.rows.find((o) => o.item_id === l.itemId)?.q ?? 0), 3);
      // The MR line's issued figure is net of what came back; issued here is everything that went out for it
      return {
        mrLineId: l.id, itemName: l.itemName, uom: l.uom, atFloor: l.atFloor, stepSeq: l.stepSeq, planned: l.planned, extra: l.extra,
        issued: roundTo(l.issuedQty + back, 3), used: u, usedAtJobWorker: usedOutside, lost, returned: back, inWip, atJobWorker,
        difference: roundTo(l.issuedQty - u - usedOutside - lost - inWip - atJobWorker, 3),
      };
    });
  }

  /** Received (PDF / ERPNext: the Manufacture entry): pieces its last operation gave on, into finished goods for its orders */
  async receive(ctx: Ctx, woId: string, input: ReceiveInput) {
    await this.lock(ctx, woId);
    const { view } = await this.floor.finalOutput(ctx, woId);
    const v = await this.view(ctx, woId);
    if (v.receiveWhy) throw new DomainError(`${view.number}: ${v.receiveWhy}`, 409);
    const asked = v.orders && Array.isArray(input.orders) ? input.orders : null;
    for (const a of asked ?? []) if (!v.orders?.some((o) => o.orderId === a?.orderId)) throw new DomainError('A sales order given is not on this job', 422);
    const named = asked && v.orders ? v.orders.map((o) => {
      const q = wholeOf(asked.find((a) => a.orderId === o.orderId)?.quantity, `${o.sobNumber ?? 'A sales order'}: the pieces received`);
      if (q > o.available) throw new DomainError(`${o.sobNumber ?? 'A sales order'}: only ${o.available} pieces are ready and not received yet (${q} given)`, 422);
      return q;
    }) : null;
    const quantity = named ? named.reduce((t, q) => t + q, 0) : input.quantity === undefined || input.quantity === null || input.quantity === '' ? v.available : wholeOf(input.quantity, 'The pieces received');
    if (quantity <= 0) throw new DomainError('Give the pieces received', 422);
    if (quantity > v.available) throw new DomainError(`Only ${v.available} pieces are ready from ${v.lastOperations.map((o) => o.label).join(', ')} and not received yet (${quantity} given)`, 422);
    const postingDate = await this.ledger.checkPostingDate(ctx, { companyId: view.companyId, plantIds: [view.plantId] }, input.postingDate ?? null);
    const rows = await this.rowsOf(ctx, view.jobSheetId);
    if (!rows.length) throw new DomainError(`${view.jobSheetNumber} has no order on it`, 409);
    // What each row was given before, so the shares follow the UPS over every receipt
    const before = rows.map((r) => v.receipts.filter((x) => x.status !== 'cancelled').reduce((t, x) => t + x.lines.filter((l) => l.orderId === r.orderId).reduce((s, l) => s + l.quantity, 0), 0));
    // Each order its own pieces: as named, else what each has ready, one after the other
    let rest = quantity;
    const own = v.orders?.map((o, i) => { const q = named ? named[i] : Math.min(rest, o.available); rest -= named ? 0 : q; return { orderId: o.orderId, q }; });
    // (an order on two rows of the sheet: all on its first)
    const shares = own ? rows.map((r, i) => (rows.findIndex((x) => x.orderId === r.orderId) === i ? own.find((o) => o.orderId === r.orderId)?.q ?? 0 : 0)) : splitByUps(rows, before, quantity);
    const waitsQc = v.finalQc;
    const { fg } = await this.org.manufacturingPlaces(ctx, view.plantId);
    // Valued at the job's material used so far less what its earlier receipts took (no cost shown: stock needs a value)
    const value = await this.usedValue(ctx, woId);
    const [{ taken }] = (await ctx.tx.execute<{ taken: string }>(sql`
      select coalesce(sum(m.value), 0) as taken from stock_movements m join work_order_receipts r on r.material_doc_id = m.material_doc_id
      join documents d on d.id = r.id where r.wo_id = ${woId} and d.status <> 'cancelled'`)).rows;
    const rate = roundTo(Math.max(0, value - Number(taken)) / quantity, 6);
    const lines: { lineNo: number; orderId: string; itemId: string; batch: string; quantity: number }[] = [];
    for (const [i, r] of rows.entries()) {
      if (shares[i] <= 0) continue;
      const item = await this.items.finishedFor(ctx, { id: r.productId, name: r.productName, status: r.productStatus });
      const same = lines.find((l) => l.orderId === r.orderId && l.itemId === item.id);
      if (same) same.quantity += shares[i];
      else lines.push({ lineNo: lines.length + 1, orderId: r.orderId, itemId: item.id, batch: view.number as string, quantity: shares[i] });
    }
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: FG_RECEIPT, companyId: view.companyId, plantId: view.plantId, from: { id: woId, relation: 'received_as' } });
    const label = (await this.docs.get(ctx, id)).label;
    const posted = await this.ledger.post(ctx, {
      postingDate, reference: { docId: woId }, idempotencyKey: `FGR:${id}`, reason: `${label}: ${view.number} finished goods${waitsQc ? ' (waiting for Final QC)' : ''}`,
      lines: lines.map((l) => ({
        movementType: 'production_receipt', itemId: l.itemId, storageLocationId: fg.id, batch: l.batch, stockType: waitsQc ? 'quality' : 'unrestricted',
        specialStock: 'order', specialRef: l.orderId, quantity: l.quantity, rate,
      })) as never,
    }, { fromDocument: true });
    await ctx.tx.insert(workOrderReceipts).values({
      id, tenantId: ctx.tenantId, plantId: view.plantId, woId, seq: v.lastOperations[0].seq, quantity, postingDate, rate: String(rate), waitsQc, materialDocId: posted.id, createdBy: ctx.userId,
    });
    await ctx.tx.insert(workOrderReceiptLines).values(lines.map((l) => ({ tenantId: ctx.tenantId, receiptId: id, ...l })));
    // Not waiting for QC: it is decided as it comes in (accepted whole)
    if (!waitsQc) {
      await ctx.tx.update(workOrderReceiptLines).set({ accepted: sql`${workOrderReceiptLines.quantity}`, rejected: 0 }).where(eq(workOrderReceiptLines.receiptId, id));
      await this.docs.transition(ctx, { id, action: 'check', reason: 'Final QC is not asked (setting)' });
    }
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: 'finished goods', from: String(v.received), to: String(v.received + quantity) }], reason: label });
    return this.view(ctx, woId);
  }

  private async receiptRow(ctx: Ctx, woId: string, id: string) {
    const [r] = await ctx.tx.select().from(workOrderReceipts).where(eq(workOrderReceipts.id, id)).limit(1);
    if (!r || r.woId !== woId) throw new DomainError('Finished goods receipt not found', 404);
    await this.lock(ctx, woId);
    const doc = await this.docs.get(ctx, id);
    return { r, doc };
  }

  /** Final QC of a receipt: each order's pieces accepted (usable) or rejected (to quarantine, blocked) with why */
  async finalQc(ctx: Ctx, woId: string, id: string, input: FinalQcInput) {
    const { r, doc } = await this.receiptRow(ctx, woId, id);
    if (doc.status !== 'posted') throw new DomainError(`${doc.label} is ${doc.status}: its Final QC is done`, 409);
    const lines = await ctx.tx.select().from(workOrderReceiptLines).where(eq(workOrderReceiptLines.receiptId, id)).orderBy(asc(workOrderReceiptLines.lineNo));
    const given = Array.isArray(input.lines) ? input.lines : [];
    const decided = [];
    const templates = await this.finalTemplates(ctx, woId, [...new Set(lines.map((l) => l.orderId))]);
    const late = await this.instruments.overdueWhy(ctx, [...templates.values()].flatMap((t) => t.points), await companyToday(ctx, doc.companyId), { plantId: r.plantId });
    if (late) throw new DomainError(late, 409);
    for (const l of lines) {
      const g = given.find((x) => Number(x?.lineNo) === l.lineNo);
      if (!g) throw new DomainError(`Line ${l.lineNo}: give what was accepted and rejected`, 422);
      const accepted = wholeOf(g.accepted, `Line ${l.lineNo}: accepted`);
      const rejected = wholeOf(g.rejected, `Line ${l.lineNo}: rejected`);
      if (accepted + rejected !== l.quantity) throw new DomainError(`Line ${l.lineNo}: accepted and rejected add up to its ${l.quantity} pieces (${accepted + rejected} given)`, 422);
      const reason = textOf(g.reason, 'The reason');
      if (rejected > 0 && (reason ?? '').length < MIN_REASON) throw new DomainError(`Line ${l.lineNo}: why are ${rejected} rejected? (at least ${MIN_REASON} characters)`, 422);
      // Its check points: every one marked; one failed, nothing of the line is accepted
      const template = templates.get(l.orderId);
      const marked = template ? markPoints(template.points, Array.isArray(g.points) ? g.points as { parameter?: unknown; value?: unknown }[] : []) : null;
      if (marked?.missing.length) throw new DomainError(`Line ${l.lineNo}: mark every check point: ${marked.missing.join(', ')}`, 422);
      if (marked?.result === 'rejected' && accepted > 0) throw new DomainError(`Line ${l.lineNo}: ${marked.marks.filter((m) => !m.pass).map((m) => m.parameter).join(', ')} failed: nothing can be accepted (reject the pieces; what is used as is is decided on Rejected Goods)`, 422);
      decided.push({ l, accepted, rejected, reason: rejected > 0 ? reason : null, qc: template && marked ? { qcTemplateName: template.name, qcTemplateVersion: template.version, qcPoints: marked.marks } : {} });
    }
    const { fg } = await this.org.manufacturingPlaces(ctx, r.plantId);
    const quarantine = decided.some((d) => d.rejected > 0) ? await this.org.quarantineOf(ctx, r.plantId) : null;
    if (decided.some((d) => d.rejected > 0) && !quarantine) throw new DomainError('The plant has no quarantine location for rejected pieces: set one up first (Master › Storage Locations, kind Quarantine)', 409);
    const legs = decided.flatMap((d) => [
      ...(d.accepted > 0 ? [{ movementType: 'fg_qc', itemId: d.l.itemId, storageLocationId: fg.id, batch: d.l.batch, stockType: 'quality', specialStock: 'order', specialRef: d.l.orderId, quantity: d.accepted, toStorageLocationId: fg.id, toStockType: 'unrestricted', toSpecialStock: 'order', toSpecialRef: d.l.orderId }] : []),
      ...(d.rejected > 0 ? [{ movementType: 'fg_qc', itemId: d.l.itemId, storageLocationId: fg.id, batch: d.l.batch, stockType: 'quality', specialStock: 'order', specialRef: d.l.orderId, quantity: d.rejected, toStorageLocationId: (quarantine as { id: string }).id, toStockType: 'blocked', toSpecialStock: 'order', toSpecialRef: d.l.orderId }] : []),
    ]);
    const note = textOf(input.note, 'The note');
    const posted = await this.ledger.post(ctx, { reference: { docId: woId }, idempotencyKey: `FGR:${id}:qc`, reason: `${doc.label}: Final QC${note ? `: ${note}` : ''}`, lines: legs as never }, { fromDocument: true });
    for (const d of decided) await ctx.tx.update(workOrderReceiptLines).set({ accepted: d.accepted, rejected: d.rejected, rejectReason: d.reason, ...d.qc }).where(eq(workOrderReceiptLines.id, d.l.id));
    await ctx.tx.update(workOrderReceipts).set({ qcDocId: posted.id, qcAt: new Date(), qcBy: ctx.userId, qcNote: note }).where(eq(workOrderReceipts.id, id));
    await this.docs.transition(ctx, { id, action: 'check' });
    return this.view(ctx, woId);
  }

  /** A receipt cancelled with why while it waits for its Final QC (its posting reversed: refused once that stock moved) */
  async cancelReceipt(ctx: Ctx, woId: string, id: string, reason: unknown) {
    const why = textOf(reason, 'The reason') ?? '';
    if (why.length < MIN_REASON) throw new DomainError(`Why is it cancelled? (at least ${MIN_REASON} characters)`, 422);
    const { r, doc } = await this.receiptRow(ctx, woId, id);
    if (doc.status !== 'posted' || !r.waitsQc) throw new DomainError(`${doc.label} is ${doc.status === 'posted' ? 'usable already' : doc.status}: only a receipt waiting for its Final QC is cancelled`, 409);
    const wo = await this.docs.get(ctx, woId);
    if (wo.status !== 'running') throw new DomainError(`${wo.label} is ${wo.status}: its receipts stay`, 409);
    const reversal = await this.ledger.reverse(ctx, r.materialDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    await ctx.tx.update(workOrderReceipts).set({ reversalDocId: (reversal as { id: string }).id }).where(eq(workOrderReceipts.id, id));
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.view(ctx, woId);
  }

  /** Completed (every check passed); fewer pieces than the target say why. Its MR closes: what was not issued is not needed */
  async complete(ctx: Ctx, woId: string, input: { note?: unknown }) {
    await this.lock(ctx, woId);
    const v = await this.view(ctx, woId);
    if (v.completeWhy) throw new DomainError(v.completeWhy.split('\n').join('; '), 409);
    const note = textOf(input.note, 'The note');
    // Every sales order its own quantity: one short is said, whatever the others made extra
    const short = v.orders?.filter((o) => o.short > 0) ?? [];
    if (v.orders ? short.length > 0 : v.received < v.target) {
      if ((note ?? '').length < MIN_REASON) throw new DomainError(`${short.length > 0 ? short.map((o) => `${o.sobNumber ?? o.productName}: ${o.received} of ${o.quantity}`).join('; ') : `${v.received} of ${v.target}`} pieces were made: say why it is completed short (at least ${MIN_REASON} characters)`, 422);
    }
    const wo = await this.docs.get(ctx, woId);
    await ctx.tx.update(workOrders).set({ completedAt: new Date(), completedBy: ctx.userId, completeNote: note, updatedAt: new Date() }).where(eq(workOrders.id, woId));
    await this.docs.transition(ctx, { id: woId, action: 'complete', reason: note ?? undefined });
    const { view } = await this.floor.finalOutput(ctx, woId);
    if (view.mr && view.mr.status === 'approved') await this.mrs.close(ctx, view.mr.id, `${wo.label} completed: what was not issued is not needed`);
    return this.view(ctx, woId);
  }

  /** Stopped for good (owner 2026-12-26), with a reason (Master › Reasons › Job stopped): as the class says */
  async stop(ctx: Ctx, woId: string, input: StopInput) {
    await this.lock(ctx, woId);
    const v = await this.view(ctx, woId);
    const wo = await this.docs.get(ctx, woId);
    if (!v.stop) throw new DomainError(['completed', 'closed', 'cancelled'].includes(wo.status) ? `${wo.label} is ${wo.status} already` : `Nothing is issued to ${wo.label} yet: cancel it`, 409);
    if (v.stop.why) throw new DomainError(v.stop.why.split('\n').join('; '), 409);
    const r = await reasonByCode(ctx, 'job_stop', typeof input.reason === 'string' ? input.reason : null);
    if (!r) throw new DomainError('Why is the job stopped? Choose a reason (Master › Reasons › Job stopped)', 422);
    if (!r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons)`, 422);
    const note = textOf(input.note, 'The note', 400);
    if (r.needsNote && !note) throw new DomainError(`"${r.label}" needs a note: say what happened`, 422);
    const why = `${r.label}${note ? `: ${note}` : ''}`;
    for (const m of v.stop.material) {
      await this.material.returnUnused(ctx, woId, m.seq as number, { lines: [{ mrLineId: m.mrLineId, quantity: m.quantity, returnTo: 'stock', reason: `Job stopped: ${why}`.slice(0, 500) }] });
    }
    const at = new Date();
    await this.floor.endAll(ctx, woId, `Job stopped: ${why}`, at);
    await ctx.tx.update(workOrders).set({
      stoppedAt: at, stoppedBy: ctx.userId, stopReasonId: r.id, stopNote: note, stopScrap: v.stop.scrap, completedAt: at, completedBy: ctx.userId, updatedAt: new Date(),
    }).where(eq(workOrders.id, woId));
    await this.docs.transition(ctx, { id: woId, action: 'stop', reason: `Job stopped: ${why}` });
    const { view } = await this.floor.finalOutput(ctx, woId);
    if (view.mr && view.mr.status === 'approved') await this.mrs.close(ctx, view.mr.id, `${wo.label} stopped: what was not issued is not needed`);
    // Nothing of it waits for Final QC: there is nothing left to do on it
    return (await this.view(ctx, woId)).closeWhy ? this.view(ctx, woId) : this.close(ctx, woId);
  }

  /** Closed once every receipt is decided by Final QC */
  async close(ctx: Ctx, woId: string) {
    await this.lock(ctx, woId);
    const v = await this.view(ctx, woId);
    if (v.closeWhy) throw new DomainError(v.closeWhy, 409);
    await ctx.tx.update(workOrders).set({ closedAt: new Date(), closedBy: ctx.userId, updatedAt: new Date() }).where(and(eq(workOrders.id, woId), isNull(workOrders.closedAt)));
    await this.docs.transition(ctx, { id: woId, action: 'close' });
    return this.view(ctx, woId);
  }
}
