import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { DocumentService } from '../../core/documents/documents.service';
import { AuditService } from '../../core/audit/audit.service';

import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { addDays, localToday } from '../../common/local-dates';
import { likeText } from '../../common/like';
import type { Ctx } from '../../db/db.service';
import {
  companies, documents, items, jobWorkBills, jobWorkChallanLines, jobWorkChallans, jobWorkInwards, operationCardRows, operationCards, stockBalances, storageLocations, suppliers, type QcReading,
} from '../../db/schema';
import { STANDING_UNIT, type UnitBook } from '../masters/domain/units';
import { unitsOf } from '../masters/unit-views';
import { MrService } from '../stock/mr.service';
import { ReservationService } from '../stock/reservation.service';
import { claimOrderOf } from '../stock/domain/lot-claims';
import { SOURCE_MR_LINE, StockLedgerService } from '../stock/stock-ledger.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { ToolsService } from '../masters/tools.service';
import { EntryInput, OperationCardService } from './operation-card.service';
import { JobCardService } from '../production/job-card.service';
import { OperationReadinessService } from './operation-readiness.service';
import { QcCheckListService } from './qc-check-list.service';
import { SettingsService } from '../../core/settings/settings.service';
import { QC_COUNTS_ONLY, markAll } from './domain/qc-readings';

/** The Job Work Challan's document type (GST Rule 55 delivery challan for job work) */
export const JWC = 'JWC';
/** Inputs sent for job work come back within a year (CGST Act section 143) */
const RETURN_DAYS = 365;
const qtyText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const words = (s: string) => s.replace(/_/g, ' ');
/** A quantity in an item's unit: whole sheets and pieces (up), its decimals else (Master › Units) */
const inUnit = (v: number, uom: string, units: UnitBook, up = false) => {
  const f = 10 ** units.decimals(uom);
  return (up ? Math.ceil(v * f - 1e-9) : Math.round(v * f)) / f;
};

export interface ChallanInput {
  challanDate?: string | null; dueBack?: string | null; vehicleNo?: string | null; note?: string | null;
  /** The job worker's charge a unit of the step's good */
  rate?: number | null;
  /** source store: store material the job worker works with, from that store lot */
  lines?: { itemId?: string; batch?: string | null; quantity?: number; description?: string | null; source?: 'wip' | 'store' | null; storageLocationId?: string | null }[];
}
export interface ChallanDraftInput extends ChallanInput {
  /** The step's pieces it carries (its input unit: printed sheets, pieces); the work in process lines follow from them */
  pieces?: number | null;
}
/** received: the step's pieces that came back (they wait for their QC); entry: an inward accepted at once (no QC) */
export interface InwardInput { inwardDate?: string | null; supplierDocNo?: string | null; received?: number | null; lines?: { lineNo?: number; back?: number; used?: number }[]; entry?: EntryInput }
/** QC of an inward: accepted are the step's good; rejected go back to the job worker (rework) or are waste (with its reason) */
export interface InwardQcInput {
  accepted?: number; rejected?: number; rejectedAs?: 'rework' | 'waste' | 'hold'; reason?: string | null; wasteReasonId?: string | null; final?: boolean; notAccountedReasonId?: string | null;
  overWasteReasonId?: string | null; entryDate?: string | null;
  // Return QC (owner 2026-12-14): the inspector's marks on the process's QC template; `inspected`: a person's decision
  // (asked to mark every parameter), not a Short or a Complete booked by the system
  marks?: Partial<QcReading>[]; inspected?: boolean;
}

/**
 * Job work (backend/docs/manufacturing-erp-flow.md section 5; GST Rule 55, section 143, ITC-04; ERPNext: Subcontracting
 * Order and Receipt): an outside step's Operation Card sends the job's work in process to its job worker on a Job Work
 * Challan (`to_job_worker`: the job's still, at the job worker's place), and store material the job worker works with
 * (`supply_to_job_worker`: ERPNext's supplied items, e.g. the lamination film). Each inward brings back what came
 * (`back_from_job_worker`, into the work in process) and what was used up there (`used_at_job_worker`); of the store
 * material, what was used goes into the job's work (into its work in process, its value with it: ERPNext's consumed
 * supplied items) and the rest back to its store (`supplied_back_to_store`). An inward is that step's entry (its good and
 * waste), its good charged at the challan's rate (ERPNext: the service cost in the finished good's rate); the job
 * worker's bills go in the accounts software (owner: no purchase invoice here; bills recorded before stay readable on
 * the challan). Due back within a year; nothing of a job stays at a job worker when
 * it finishes or closes
 */
@Injectable()
export class JobWorkService {
  constructor(
    private readonly docs: DocumentService,
    private readonly org: OrgService,
    private readonly ledger: StockLedgerService,
    private readonly opcs: OperationCardService,
    private readonly mrs: MrService,
    private readonly audit: AuditService,
    private readonly reservations: ReservationService,
    private readonly opTypes: OperationTypesService,
    private readonly cards: JobCardService,
    private readonly readiness: OperationReadinessService,
    private readonly lists: QcCheckListService,
    private readonly settings: SettingsService,
    private readonly tools: ToolsService,
  ) {}

  /**
   * Return QC (owner 2026-12-14, the final flow): the outside step's process's QC template, marked Pass or Defect on each
   * parameter (counts only, as the IPQC); none when its process has no template or QC reads values
   */
  private async marksFor(ctx: Ctx, opcId: string, given: Partial<QcReading>[]) {
    const [op] = await ctx.tx.select({ operation: operationCards.operation, companyId: operationCards.companyId, plantId: operationCards.plantId }).from(operationCards).where(eq(operationCards.id, opcId)).limit(1);
    const kinds = await this.opTypes.catalogue(ctx);
    const templateId = kinds.has(op.operation) ? kinds.def(op.operation).qcTemplateId : null;
    if (!templateId) return null;
    const countsOnly = (await this.settings.get<boolean>(ctx, QC_COUNTS_ONLY, { companyId: op.companyId, plantId: op.plantId })).value !== false;
    if (!countsOnly) return null;
    const list = await this.lists.get(ctx, templateId);
    const judged = markAll(list.parameters ?? [], given);
    if (judged.error) throw new DomainError(`Return QC on ${list.name}: ${judged.error}`, 422);
    return judged.rows;
  }

  /** Who follows a challan's changes (its Subcontracting Order's status): called after a submit, cancel, inward, QC */
  private readonly followers: ((ctx: Ctx, challanId: string) => Promise<void>)[] = [];
  onChallanChanged(fn: (ctx: Ctx, challanId: string) => Promise<void>) { this.followers.push(fn); }
  private async changed(ctx: Ctx, challanId: string) { for (const f of this.followers) await f(ctx, challanId); }

  /** The job's approved MR line for an item still to issue, the one with most to go (store material goes against it) */
  private async mrLineFor(ctx: Ctx, cardId: string, itemId: string) {
    const rows = (await ctx.tx.execute<{ id: string; mr_id: string }>(sql`
      select ml.id, ml.mr_id from mr_lines ml join material_requisitions m on m.id = ml.mr_id join documents d on d.id = m.id
      where m.job_doc_id = ${cardId} and ml.item_id = ${itemId} and d.status = 'approved' and ml.decision = 'approved'`)).rows;
    let best: { id: string; mrId: string; still: number; mrNumber: string } | null = null;
    for (const r of rows) {
      const mr = await this.mrs.get(ctx, r.mr_id);
      const line = mr.lines.find((l) => l.id === r.id);
      if (line && line.stillToIssue > 0 && (!best || line.stillToIssue > best.still)) best = { id: r.id, mrId: r.mr_id, still: line.stillToIssue, mrNumber: mr.number as string };
    }
    return best;
  }

  private async opc(ctx: Ctx, opcId: string) {
    const [c] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})`, jobStatus: sql<string>`(select status from documents jd where jd.id = ${qualified(operationCards.cardId)})` })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(eq(operationCards.id, opcId)).limit(1);
    if (!c) throw new DomainError('Operation Card not found', 404);
    return c;
  }

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  private day(value: string | null | undefined, fallback: string, what: string, today: string) {
    const d = String(value || fallback).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new DomainError(`${what}: a date like ${today}`, 422);
    return d;
  }

  /** What the outside step may send: its job's lots in its work in process */
  async form(ctx: Ctx, opcId: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const c = await this.opc(ctx, opcId);
    const [supplier] = c.op.supplierId ? await ctx.tx.select({ id: suppliers.id, name: suppliers.name, gstin: suppliers.gstin }).from(suppliers).where(eq(suppliers.id, c.op.supplierId)).limit(1) : [];
    const lots = await ctx.tx.select({ itemId: stockBalances.itemId, itemName: items.name, uom: items.stockUom, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, c.op.cardId), sql`${stockBalances.quantity} > 0`)).orderBy(asc(items.name));
    // Store material it may supply: the plant's free store lots of the items the job's MRs ask
    const storeLots = (await ctx.tx.execute<{ item_id: string; item_name: string; uom: string; batch: string; storage_location_id: string; location_name: string; quantity: string }>(sql`
      select b.item_id, i.name as item_name, i.stock_uom as uom, b.batch, b.storage_location_id, l.name as location_name, b.quantity
      from stock_balances b join storage_locations l on l.id = b.storage_location_id join items i on i.id = b.item_id
      where l.plant_id = ${c.op.plantId} and l.kind in ('store', 'production') and l.status = 1 and b.special_stock = '' and b.stock_type = 'unrestricted' and b.quantity > 0
        and (b.item_id in (select ml.item_id from mr_lines ml join material_requisitions m on m.id = ml.mr_id where m.job_doc_id = ${c.op.cardId})
          -- or the store material its Subcontracting Order says goes with the work (owner 2026-12-04)
          or b.item_id in (select (e->>'itemId')::uuid from subcontracting_orders s cross join jsonb_array_elements(s.goes_with) e where s.opc_id = ${opcId} and e->>'kind' = 'inventory'))
      order by i.name, b.batch`)).rows;
    // Each item's lots in the order an issue for the job's line takes them (owner 2026-11-17): the lots bought for it
    // first, then the free ones, another job's own lots last; each says whose it is
    const ordered: (typeof storeLots[number] & { ownLot: boolean; boughtFor: string | null })[] = [];
    for (const itemId of [...new Set(storeLots.map((l) => l.item_id))]) {
      const line = await this.mrLineFor(ctx, c.op.cardId, itemId);
      const lots = storeLots.filter((l) => l.item_id === itemId);
      const claims = await this.reservations.claimsFor(ctx, itemId, c.op.plantId, line?.id ?? null);
      for (const l of claimOrderOf(lots, claims)) ordered.push({ ...l, ownLot: claims.mine.includes(l.batch), boughtFor: claims.others.get(l.batch) ?? null });
    }
    const today = await this.today(ctx, c.op.companyId);
    // The step's pieces it may send now (owner 2026-11-26): what the step before gave for it, less what is out or waiting for QC
    const may = c.op.outside ? q3(Math.max(0, (await this.opcs.get(ctx, opcId)).totals.available - (await this.busyOf(ctx, opcId)))) : 0;
    return {
      may, unitIn: c.op.unitIn,
      opc: { id: opcId, number: c.number, operation: kinds.label(c.op.operation), jobNumber: c.jobNumber, unitOut: c.op.unitOut, unitIn: c.op.unitIn }, supplier: supplier ?? null,
      today, dueBack: addDays(today, RETURN_DAYS), lots: lots.map((l) => ({ ...l, quantity: Number(l.quantity) })),
      storeLots: ordered.map((l) => ({ itemId: l.item_id, itemName: l.item_name, uom: l.uom, batch: l.batch, storageLocationId: l.storage_location_id, locationName: l.location_name, quantity: Number(l.quantity), ownLot: l.ownLot, boughtFor: l.boughtFor })),
    };
  }

  /** Paper sheets of the job a number of the step's pieces stand for (its input unit: printing sheets or pieces) */
  private async paperOf(ctx: Ctx, cardId: string, pieces: number, unit: string) {
    const card = await this.cards.get(ctx, cardId);
    const cut = Number(card.paperCut) || 1;
    const ups = card.rows.reduce((t, r) => t + Number(r.ups), 0) || 1;
    return { paperItemId: card.paperItemId, sheets: unit === STANDING_UNIT.pcs ? pieces / ups / cut : pieces / cut };
  }

  /**
   * The step's pieces not yet decided on its live challans (out, back waiting for QC, on a draft, or rejected and held
   * for a Rejection Note's decision: owner 2026-12-04)
   */
  private async busyOf(ctx: Ctx, opcId: string, except?: string) {
    const rows = (await ctx.tx.execute<{ busy: string }>(sql`
      select coalesce(sum(c.pieces - coalesce((select sum(coalesce(w.accepted, 0) + case when w.rejected_as = 'hold' and not exists (
          select 1 from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted')
        then 0 else coalesce(w.rejected, 0) end) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null), 0)), 0) as busy
      from job_work_challans c join documents d on d.id = c.id
      where c.opc_id = ${opcId} and c.pieces is not null and d.status <> 'cancelled' ${except ? sql`and c.id <> ${except}` : sql``}`)).rows;
    return q3(Number(rows[0]?.busy ?? 0));
  }

  /**
   * The lines a number of the step's pieces carry (owner 2026-11-26: what the step before gave, not the whole work in
   * process): the job's paper in its work in process for those pieces, lot by lot; the work in process of the items
   * this step uses (the lamination's film issued to the job); the store material of the job's MR lines this step uses
   * that is still to issue (the film still in the store)
   */
  async linesFor(ctx: Ctx, opcId: string, pieces: number, withMaterial = true) {
    const c = await this.opc(ctx, opcId);
    const form = await this.form(ctx, opcId);
    const { paperItemId, sheets } = await this.paperOf(ctx, c.op.cardId, pieces, c.op.unitIn);
    const out: { itemId: string; itemName?: string; uom?: string; batch: string; quantity: number; source: 'wip' | 'store'; storageLocationId?: string; description?: string | null }[] = [];
    // A sheet partly needed goes whole
    const paperUom = form.lots.find((x) => x.itemId === paperItemId)?.uom ?? STANDING_UNIT.sheets;
    let left = inUnit(sheets, paperUom, await unitsOf(ctx), true);
    for (const l of form.lots.filter((x) => x.itemId === paperItemId)) {
      if (left <= 0) break;
      const q = q3(Math.min(left, l.quantity));
      if (q > 0) out.push({ itemId: l.itemId, itemName: l.itemName, uom: l.uom, batch: l.batch, quantity: q, source: 'wip' });
      left = q3(left - q);
    }
    if (!withMaterial) return out;
    const usedHere = await this.readiness.stepsOfItems(ctx, c.op.cardId);
    const mine = (itemId: string) => usedHere.get(itemId)?.has(c.op.operation) ?? false;
    for (const l of form.lots.filter((x) => x.itemId !== paperItemId && mine(x.itemId))) out.push({ itemId: l.itemId, itemName: l.itemName, uom: l.uom, batch: l.batch, quantity: l.quantity, source: 'wip' });
    for (const itemId of [...new Set(form.storeLots.map((l) => l.itemId))].filter(mine)) {
      const line = await this.mrLineFor(ctx, c.op.cardId, itemId);
      let want = q3(line?.still ?? 0);
      for (const l of form.storeLots.filter((x) => x.itemId === itemId && !x.boughtFor)) {
        if (want <= 0) break;
        const q = q3(Math.min(want, l.quantity));
        if (q > 0) out.push({ itemId, itemName: l.itemName, uom: l.uom, batch: l.batch, quantity: q, source: 'store', storageLocationId: l.storageLocationId });
        want = q3(want - q);
      }
    }
    return out;
  }

  /**
   * Send to job worker (owner 2026-11-26): a DRAFT challan of the outside step, nothing moves yet. Its pieces (what the
   * step before gave that it may take, less what is already out or waiting for QC) and its lines (the paper for them,
   * the step's material) are worked out when not given; its Submit sends them
   */
  async draft(ctx: Ctx, opcId: string, input: ChallanDraftInput, opts: { kind?: 'send' | 'rework'; parentId?: string | null; orderId?: string | null } = {}) {
    // One at a time per step (2026-11-28, the hard run: two Send to job worker at once each drafted all the pieces, and
    // each draft then blocked the other's Submit), as an entry takes it
    await ctx.tx.execute(sql`select id from operation_cards where id = ${opcId} for update`);
    const c = await this.opc(ctx, opcId);
    if (!c.op.outside || !c.op.supplierId) throw new DomainError(`${c.number} is done in the plant: only an outside step goes to a job worker`, 422);
    if (['completed', 'cancelled'].includes(c.status)) throw new DomainError(`${c.number} is ${c.status}`, 409);
    if (c.jobStatus !== 'in_process') throw new DomainError(`${c.jobNumber} is ${words(c.jobStatus)}: its work goes out while it is in process`, 409);
    const today = await this.today(ctx, c.op.companyId);
    const challanDate = this.day(input.challanDate, today, 'The challan date', today);
    if (challanDate > today) throw new DomainError('The challan date cannot be in the future', 422);
    const dueBack = this.day(input.dueBack, addDays(challanDate, RETURN_DAYS), 'Due back', today);
    if (dueBack < challanDate) throw new DomainError('Due back is before the challan date', 422);
    if (dueBack > addDays(challanDate, RETURN_DAYS)) throw new DomainError(`Inputs sent for job work come back within a year: due back by ${addDays(challanDate, RETURN_DAYS)} at the latest`, 422);
    const rate = input.rate === undefined || input.rate === null || (input.rate as unknown) === '' ? null : Number(input.rate);
    if (rate !== null && !(Number.isFinite(rate) && rate >= 0)) throw new DomainError('The charge a unit is 0 or more', 422);
    const kind = opts.kind ?? 'send';
    let pieces: number | null = input.pieces === undefined || input.pieces === null || (input.pieces as unknown) === '' ? null : q3(Number(input.pieces));
    if (kind === 'send') {
      const may = q3((await this.opcs.get(ctx, opcId)).totals.available - (await this.busyOf(ctx, opcId)));
      if (pieces === null && !(input.lines ?? []).length) pieces = may;
      if (pieces !== null) {
        if (!(Number.isFinite(pieces) && pieces > 0)) throw new DomainError(may > 0 ? `Enter the ${c.op.unitIn} that go (up to ${qtyText(may)})` : `${c.number} has nothing to send now: the step before gave nothing more for it, or it is all out or waiting for QC`, 422);
        if (q3(pieces - may) > 0) throw new DomainError(`${c.number} may send ${qtyText(Math.max(0, may))} ${c.op.unitIn} now (what the step before gave for it, less what is out or waiting for QC)`, 422);
      }
    }
    const lines = (input.lines ?? []).length ? (input.lines ?? []).filter((l) => Number(l?.quantity) > 0).map((l) => ({ ...l, quantity: q3(Number(l.quantity)) }))
      : await this.linesFor(ctx, opcId, pieces ?? 0, kind === 'send');
    if (!lines.some((l) => l.source !== 'store')) throw new DomainError('Enter what of the job\'s work goes to the job worker', 422);
    const form = await this.form(ctx, opcId);
    for (const [i, l] of lines.entries()) {
      if (l.source === 'store') {
        const lot = form.storeLots.find((w) => w.itemId === l.itemId && w.batch === (l.batch ?? '') && w.storageLocationId === l.storageLocationId);
        if (!lot) throw new DomainError(`Line ${i + 1}: that store lot is not stock of the job's materials`, 422);
      } else if (!form.lots.some((w) => w.itemId === l.itemId && w.batch === (l.batch ?? ''))) {
        throw new DomainError(`Line ${i + 1}: ${form.lots.find((x) => x.itemId === l.itemId)?.itemName ?? 'that item'}${l.batch ? ` (${l.batch})` : ''} is not in the job's work in process`, 422);
      }
    }
    const [supplier] = await ctx.tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, c.op.supplierId)).limit(1);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: JWC, companyId: c.op.companyId, plantId: c.op.plantId, from: { id: opts.parentId ?? opcId, relation: opts.parentId ? 'rework' : 'job_work' } });
    await ctx.tx.insert(jobWorkChallans).values({
      id, tenantId: ctx.tenantId, companyId: c.op.companyId, plantId: c.op.plantId, cardId: c.op.cardId, opcId, supplierId: supplier.id, challanDate, dueBack,
      vehicleNo: input.vehicleNo?.trim().toUpperCase() || null, note: input.note?.trim() || null, rate: rate === null ? null : String(rate), createdBy: ctx.userId,
      pieces: pieces === null ? null : String(pieces), kind, parentId: opts.parentId ?? null,
      // A rework challan stays on its parent's order
      subcontractingOrderId: opts.orderId ?? (opts.parentId ? (await ctx.tx.select({ o: jobWorkChallans.subcontractingOrderId }).from(jobWorkChallans).where(eq(jobWorkChallans.id, opts.parentId)).limit(1))[0]?.o ?? null : null),
    });
    for (const [i, l] of lines.entries()) {
      await ctx.tx.insert(jobWorkChallanLines).values({
        tenantId: ctx.tenantId, challanId: id, lineNo: i + 1, itemId: String(l.itemId), batch: l.batch ?? '', quantity: String(l.quantity), description: l.description?.trim() || null,
        source: l.source === 'store' ? 'store' : 'wip', storeLocationId: l.source === 'store' ? (l.storageLocationId as string) : null,
      });
    }
    return this.get(ctx, id);
  }

  /** A draft changed (its date, vehicle, note, pieces, lines) before it is sent */
  async updateDraft(ctx: Ctx, id: string, input: ChallanDraftInput) {
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    if (ch.status !== 'draft') throw new DomainError(`${ch.number} is ${words(ch.status)}: only a draft changes`, 409);
    const today = await this.today(ctx, ch.companyId);
    const set: Partial<typeof jobWorkChallans.$inferInsert> = {};
    if (input.challanDate !== undefined) { const d = this.day(input.challanDate, today, 'The challan date', today); if (d > today) throw new DomainError('The challan date cannot be in the future', 422); set.challanDate = d; }
    if (input.dueBack !== undefined) set.dueBack = this.day(input.dueBack, ch.dueBack as string, 'Due back', today);
    if (input.vehicleNo !== undefined) set.vehicleNo = input.vehicleNo?.trim().toUpperCase() || null;
    if (input.note !== undefined) set.note = input.note?.trim() || null;
    let lines = input.lines;
    if (input.pieces !== undefined && input.pieces !== null && ch.kind === 'send') {
      const pieces = q3(Number(input.pieces));
      const may = q3((await this.opcs.get(ctx, ch.opcId)).totals.available - (await this.busyOf(ctx, ch.opcId, id)));
      if (!(pieces > 0) || q3(pieces - may) > 0) throw new DomainError(`${ch.opcNumber} may send ${qtyText(Math.max(0, may))} ${ch.unitIn} now`, 422);
      set.pieces = String(pieces);
      if (!lines) lines = await this.linesFor(ctx, ch.opcId, pieces);
    }
    if (Object.keys(set).length) await ctx.tx.update(jobWorkChallans).set(set).where(eq(jobWorkChallans.id, id));
    if (lines) {
      const asked = lines.filter((l) => Number(l?.quantity) > 0);
      if (!asked.some((l) => l.source !== 'store')) throw new DomainError('Enter what of the job\'s work goes to the job worker', 422);
      await ctx.tx.delete(jobWorkChallanLines).where(eq(jobWorkChallanLines.challanId, id));
      for (const [i, l] of asked.entries()) {
        await ctx.tx.insert(jobWorkChallanLines).values({
          tenantId: ctx.tenantId, challanId: id, lineNo: i + 1, itemId: String(l.itemId), batch: l.batch ?? '', quantity: String(q3(Number(l.quantity))), description: l.description?.trim() || null,
          source: l.source === 'store' ? 'store' : 'wip', storeLocationId: l.source === 'store' ? (l.storageLocationId as string) : null,
        });
      }
    }
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'update', text: 'changed the draft' });
    return this.get(ctx, id);
  }

  /** Submit (owner 2026-11-26): the draft's goods go to the job worker; the step's lots out of the work in process, its store material issued to the job */
  async submit(ctx: Ctx, id: string) {
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    if (ch.status !== 'draft') throw new DomainError(`${ch.number} is ${words(ch.status)}: only a draft is sent`, 409);
    const c = await this.opc(ctx, ch.opcId);
    if (['completed', 'cancelled'].includes(c.status)) throw new DomainError(`${c.number} is ${c.status}`, 409);
    if (c.jobStatus !== 'in_process') throw new DomainError(`${c.jobNumber} is ${words(c.jobStatus)}: its work goes out while it is in process`, 409);
    if (ch.kind === 'send' && ch.pieces !== null) {
      const may = q3((await this.opcs.get(ctx, ch.opcId)).totals.available - (await this.busyOf(ctx, ch.opcId, id)));
      if (q3(ch.pieces - may) > 0) throw new DomainError(`${c.number} may send ${qtyText(Math.max(0, may))} ${c.op.unitIn} now: change the draft's pieces`, 422);
    }
    const form = await this.form(ctx, ch.opcId);
    const [supplier] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, ch.supplierId)).limit(1);
    const vendor = await this.org.vendorPlaceOf(ctx, ch.plantId, supplier);
    const wipLots = await ctx.tx.select({ itemId: stockBalances.itemId, locationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, ch.cardId), sql`${stockBalances.quantity} > 0`));
    // Store material goes against the job's MR line for it (issued to the job, taking that line's hold)
    const mrLineOf = new Map<number, Awaited<ReturnType<JobWorkService['mrLineFor']>>>();
    for (const l of ch.lines) {
      if (l.source !== 'store') continue;
      const line = await this.mrLineFor(ctx, ch.cardId, l.itemId);
      if (line) {
        await this.mrs.lock(ctx, line.mrId);
        if (q3(l.quantity - line.still) > 0) throw new DomainError(`Line ${l.lineNo}: ${line.mrNumber} asks only ${line.still} more of it for the job`, 422);
      }
      mrLineOf.set(l.lineNo, line);
    }
    const legs = ch.lines.map((l) => {
      if (l.source === 'store') {
        const lot = form.storeLots.find((w) => w.itemId === l.itemId && w.batch === l.batch && w.storageLocationId === l.storeLocationId);
        if (!lot || q3(l.quantity - lot.quantity) > 0) throw new DomainError(`Line ${l.lineNo}: only ${lot?.quantity ?? 0} ${l.uom} of ${l.itemName} is in the store now`, 422);
        // Issued on the job's MR line when it has one (its issued figure follows the ledger), else the challan's line
        const mrLine = mrLineOf.get(l.lineNo);
        return {
          movementType: 'supply_to_job_worker', itemId: l.itemId, storageLocationId: lot.storageLocationId, batch: l.batch, specialStock: '' as const, quantity: l.quantity, toStorageLocationId: vendor.id, toSpecialStock: 'job' as const, toSpecialRef: ch.cardId,
          source: mrLine ? { docType: SOURCE_MR_LINE, lineId: mrLine.id } : { docType: JWC, lineId: l.id },
        };
      }
      const lot = wipLots.find((w) => w.itemId === l.itemId && w.batch === l.batch);
      if (!lot || q3(l.quantity - Number(lot.quantity)) > 0) throw new DomainError(`Line ${l.lineNo}: only ${Number(lot?.quantity ?? 0)} of ${l.itemName} is in the job's work in process now`, 422);
      return { movementType: 'to_job_worker', itemId: l.itemId, storageLocationId: lot.locationId, batch: l.batch, specialStock: 'job' as const, specialRef: ch.cardId, quantity: l.quantity, toStorageLocationId: vendor.id, toSpecialStock: 'job' as const, toSpecialRef: ch.cardId, source: { docType: JWC, lineId: l.id } };
    });
    const doc = await this.ledger.post(ctx, { postingDate: ch.challanDate as string, reference: { docId: id }, idempotencyKey: `JWC:${id}:out`, reason: `${ch.number}: ${ch.jobNumber}'s work to ${supplier.name} for ${ch.operation}`, lines: legs },
      { fromDocument: true, forMrLineIds: [...mrLineOf.values()].filter(Boolean).map((x) => (x as { id: string }).id) });
    for (const l of ch.lines) {
      const line = mrLineOf.get(l.lineNo);
      if (line) await this.mrs.takeIssueAgain(ctx, line.mrId, line.id, l.quantity);
      const value = -doc.movements.filter((m) => m.itemId === l.itemId && m.batch === l.batch && m.quantity < 0).reduce((t, m) => t + m.value, 0);
      await ctx.tx.update(jobWorkChallanLines).set({ value: String(Math.round(value * 10000) / 10000), mrLineId: line?.id ?? null }).where(and(eq(jobWorkChallanLines.challanId, id), eq(jobWorkChallanLines.lineNo, l.lineNo)));
    }
    await ctx.tx.update(jobWorkChallans).set({ materialDocId: doc.id, submittedAt: new Date() }).where(eq(jobWorkChallans.id, id));
    // The tools its order says go with the work (owner 2026-12-04: the die, the block) are at the job worker from now
    if (ch.subcontractingOrderId) {
      const goes = await ctx.tx.execute<{ id: string }>(sql`
        select distinct (e->>'toolId')::uuid as id from subcontracting_orders s cross join jsonb_array_elements(s.goes_with) e
        where s.id = ${ch.subcontractingOrderId} and e->>'kind' = 'tool' and e->>'toolId' is not null`);
      await this.tools.markOut(ctx, goes.rows.map((r) => r.id), { supplierId: ch.supplierId, orderId: ch.subcontractingOrderId });
    }
    await this.docs.transition(ctx, { id, action: 'submit' });
    await this.changed(ctx, id);
    return this.get(ctx, id);
  }

  /** A challan made and sent at once (a draft and its Submit) */
  async create(ctx: Ctx, opcId: string, input: ChallanDraftInput) {
    const d = await this.draft(ctx, opcId, input);
    return this.submit(ctx, d.id);
  }

  private async lock(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from job_work_challans where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Job Work Challan not found', 404);
  }

  /** The challan's status from what is still at the job worker: sent, partly received, received */
  private async follow(ctx: Ctx, id: string) {
    const ch = await this.get(ctx, id);
    const back = ch.lines.reduce((t, l) => t + l.back + l.used, 0);
    // Received once its goods are back and (owner 2026-11-26) all its pieces came back: a whole sheet back early is not all
    const all = ch.lines.every((l) => l.outstanding <= 0) && (ch.piecesOut === null || ch.piecesOut <= 0);
    const want = back <= 0 ? 'sent' : all ? 'received' : 'partly_received';
    if (want === ch.status) return;
    await this.docs.transition(ctx, { id, action: { sent: 'none_back', partly_received: 'part_back', received: 'all_back' }[want] as string });
  }

  /**
   * An inward from the job worker: per line what came back into the job's work in process and what was used up there,
   * never more than is still there; and the outside step's entry (its good and waste, as an entry at the desk)
   */
  async inward(ctx: Ctx, id: string, input: InwardInput, opts: { once?: boolean; lost?: boolean } = {}) {
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    if (!['sent', 'partly_received'].includes(ch.status)) throw new DomainError(`${ch.number} is ${words(ch.status)}: nothing more comes back on it`, 409);
    const today = await this.today(ctx, ch.companyId);
    const inwardDate = this.day(input.inwardDate, today, 'The inward date', today);
    if (inwardDate > today || inwardDate < ch.challanDate) throw new DomainError(`The inward date is between the challan's (${ch.challanDate}) and today`, 422);
    // A blank is 0; a word is refused, never let through to the stock postings as NaN
    const amount = (v: unknown, at: string) => {
      if (v === undefined || v === null || v === '') return 0;
      const n = Number(v);
      if (!Number.isFinite(n)) throw new DomainError(`${at} is a number`, 422);
      return q3(n);
    };
    // The step's pieces that came back (owner 2026-11-26): they wait for their QC; never more than are still out
    const piecesOut = ch.pieces === null ? null : q3(ch.pieces - ch.received);
    const received = input.received === undefined || input.received === null || (input.received as unknown) === '' ? null : amount(input.received, `The ${ch.unitIn} that came back`);
    if (ch.pieces !== null && !input.entry) {
      if (!(received !== null && received > 0)) throw new DomainError(`Enter the ${ch.unitIn} that came back`, 422);
      if (q3(received - (piecesOut as number)) > 0) throw new DomainError(`Only ${qtyText(piecesOut as number)} ${ch.unitIn} are still at ${ch.supplierName}`, 422);
    }
    // Its lines when none are given: the job's work back and the store material used, in the share of the pieces back
    const share = received !== null && piecesOut ? Math.min(1, received / piecesOut) : 1;
    // In each item's unit (whole sheets); all of what is out when the last pieces come back, at least one sheet else
    const units = await unitsOf(ctx);
    const part = (l: (typeof ch.lines)[number]) => (share >= 1 ? l.outstanding : Math.min(l.outstanding, inUnit(l.outstanding * share, l.uom, units)));
    // Lost there (a Subcontracting Receipt's Short, audit 2026-12-13): the job's work is used up at the job worker, never
    // back into its work in process (it showed sheets that never came back)
    const asked = (input.lines ?? []).length ? (input.lines ?? [])
      : ch.lines.map((l) => (l.source === 'store' || opts.lost ? { lineNo: l.lineNo, used: part(l), back: 0 } : { lineNo: l.lineNo, back: part(l), used: 0 }));
    if (!(input.lines ?? []).length && received && !asked.some((l) => Number(l.back ?? 0) + Number(l.used ?? 0) > 0)) {
      const first = ch.lines.find((l) => l.source !== 'store' && l.outstanding > 0);
      if (first) (asked.find((l) => l.lineNo === first.lineNo) as { back: number; used: number })[opts.lost ? 'used' : 'back'] = Math.min(first.outstanding, inUnit(1, first.uom, units));
    }
    const lines = asked.map((l, i) => ({ lineNo: Number(l.lineNo), back: amount(l.back, `Line ${l.lineNo ?? i + 1}: what came back`), used: amount(l.used, `Line ${l.lineNo ?? i + 1}: what was used there`) }))
      .filter((l) => l.back !== 0 || l.used !== 0);
    if (!lines.length && !(received !== null && received > 0)) throw new DomainError('Enter what came back (or was used up at the job worker)', 422);
    for (const l of lines) {
      const line = ch.lines.find((x) => x.lineNo === l.lineNo);
      if (!line) throw new DomainError(`Line ${l.lineNo} is not on ${ch.number}`, 422);
      if (l.back < 0 || l.used < 0) throw new DomainError('Quantities are 0 or more', 422);
      if (q3(l.back + l.used - line.outstanding) > 0) throw new DomainError(`Line ${l.lineNo} (${line.itemName}): only ${line.outstanding} ${line.uom} is still at ${ch.supplierName}`, 422);
    }
    const [supplier] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, ch.supplierId)).limit(1);
    const vendor = await this.org.vendorPlaceOf(ctx, ch.plantId, supplier);
    const wip = (await this.org.manufacturingPlaces(ctx, ch.plantId)).wip;
    // Sent twice from a screen (`once`, owner 2026-12-12): the same inward by the same person moments ago is not recorded again
    const [twin] = !opts.once ? [] : (await ctx.tx.execute<{ inward_no: number }>(sql`
      select inward_no from job_work_inwards where challan_id = ${id} and cancelled_at is null and created_by is not distinct from ${ctx.userId}
        and created_at > now() - interval '20 seconds' and created_at <> now() and lines = ${JSON.stringify(lines)}::jsonb and received is not distinct from ${received === null ? null : String(received)}::numeric
      order by inward_no desc limit 1`)).rows;
    if (twin) throw new DomainError(`${ch.number}: this inward was recorded a moment ago (inward ${twin.inward_no}); it is not recorded twice`, 409);
    const [{ next }] = (await ctx.tx.execute<{ next: number }>(sql`select coalesce(max(inward_no), 0) + 1 as next from job_work_inwards where challan_id = ${id}`)).rows;
    const of = (l: (typeof lines)[number]) => ch.lines.find((x) => x.lineNo === l.lineNo) as (typeof ch.lines)[number];
    // Store material supplied against the job's MR line moves on that line (its issued figure follows the ledger); the
    // rest on the challan's line
    const sourceOf = (l: (typeof lines)[number]) => (of(l).source === 'store' && of(l).mrLineId ? { docType: SOURCE_MR_LINE, lineId: of(l).mrLineId as string } : { docType: JWC, lineId: of(l).id });
    const from = (l: (typeof lines)[number]) => ({ itemId: of(l).itemId, storageLocationId: vendor.id, batch: of(l).batch, specialStock: 'job' as const, specialRef: ch.cardId, source: sourceOf(l) });
    const work = lines.filter((l) => of(l).source !== 'store');
    const supplied = lines.filter((l) => of(l).source === 'store');
    const backLegs = [
      // The job's work back into its work in process
      ...work.filter((l) => l.back > 0).map((l) => ({ movementType: 'back_from_job_worker', ...from(l), quantity: l.back, toStorageLocationId: wip.id, toSpecialStock: 'job' as const, toSpecialRef: ch.cardId })),
      // Store material used: into the job's work, its value with it (ERPNext: the supplied items consumed into the finished good)
      ...supplied.filter((l) => l.used > 0).map((l) => ({ movementType: 'back_from_job_worker', ...from(l), quantity: l.used, toStorageLocationId: wip.id, toSpecialStock: 'job' as const, toSpecialRef: ch.cardId })),
      // and what was not used back to its store
      ...supplied.filter((l) => l.back > 0).map((l) => ({ movementType: 'supplied_back_to_store', ...from(l), quantity: l.back, toStorageLocationId: of(l).storeLocationId as string, toSpecialStock: '' as const })),
    ];
    const usedLegs = work.filter((l) => l.used > 0).map((l) => ({ movementType: 'used_at_job_worker', ...from(l), quantity: l.used }));
    const reason = `${ch.number}: inward ${next} from ${ch.supplierName}${input.supplierDocNo ? ` (${input.supplierDocNo})` : ''}`;
    const backDoc = backLegs.length ? await this.ledger.post(ctx, { postingDate: inwardDate, reference: { docId: id }, idempotencyKey: `JWC:${id}:in-${next}`, reason, lines: backLegs }, { fromDocument: true }) : null;
    // What came back to the store is the job's MR line's again (it asks it again, as a return from the floor)
    for (const l of supplied.filter((x) => x.back > 0 && of(x).mrLineId)) await this.mrs.takeReturn(ctx, await this.mrOfLine(ctx, of(l).mrLineId as string), of(l).mrLineId as string, l.back);
    const usedDoc = usedLegs.length ? await this.ledger.post(ctx, { postingDate: inwardDate, reference: { docId: id }, idempotencyKey: `JWC:${id}:used-${next}`, reason: `${reason}: used up there`, lines: usedLegs }, { fromDocument: true }) : null;
    // Accepted at once (an entry given: no QC asked), else waiting for its QC (owner 2026-11-26)
    let rowId: string | null = null;
    let serviceAmount = 0;
    if (input.entry) {
      await this.opcs.addEntry(ctx, ch.opcId, { ...input.entry, entryDate: input.entry.entryDate ?? inwardDate, note: input.entry.note ?? reason }, { wholeOperation: true });
      const [row] = await ctx.tx.select({ id: operationCardRows.id, good: operationCardRows.good }).from(operationCardRows).where(eq(operationCardRows.cardId, ch.opcId)).orderBy(desc(operationCardRows.rowNo)).limit(1);
      rowId = row.id;
      serviceAmount = ch.rate ? Math.round(Number(row.good ?? 0) * ch.rate * 100) / 100 : 0;
    }
    await ctx.tx.insert(jobWorkInwards).values({
      tenantId: ctx.tenantId, challanId: id, inwardNo: Number(next), inwardDate, supplierDocNo: input.supplierDocNo?.trim() || null, lines, rowId,
      backDocId: backDoc?.id ?? null, usedDocId: usedDoc?.id ?? null, serviceAmount: String(serviceAmount), createdBy: ctx.userId,
      received: received === null ? null : String(received), qcStatus: input.entry || ch.pieces === null ? 'accepted' : 'pending',
      accepted: input.entry && received !== null ? String(received) : null, rejected: input.entry && received !== null ? '0' : null,
    });
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'inward', meta: { inward: Number(next) },
      text: `recorded inward ${next}${input.supplierDocNo ? ` (${input.supplierDocNo.trim()})` : ''}: ${received !== null ? `${qtyText(received)} ${ch.unitIn} back${input.entry ? '' : ', waiting for QC'}; ` : ''}${lines.map((l) => `line ${l.lineNo} ${qtyText(l.back)} back${l.used ? `, ${qtyText(l.used)} used there` : ''}`).join('; ')}` });
    await this.follow(ctx, id);
    await this.changed(ctx, id);
    return this.get(ctx, id);
  }

  /**
   * An inward's QC (owner 2026-11-26): what came back is checked; the accepted pieces are the outside step's good (its
   * entry, charged at the challan's rate); the rejected go back to the same job worker on a draft rework challan (Submit
   * sends them), or are the step's waste with a reason when they can't be redone. A step with rejected pieces out for
   * rework is not final
   */
  async qc(ctx: Ctx, id: string, inwardNo: number, input: InwardQcInput) {
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    const [inward] = await ctx.tx.select().from(jobWorkInwards).where(and(eq(jobWorkInwards.challanId, id), eq(jobWorkInwards.inwardNo, inwardNo), isNull(jobWorkInwards.cancelledAt))).limit(1);
    if (!inward) throw new DomainError(`${ch.number} has no inward ${inwardNo} standing`, 404);
    if (inward.qcStatus !== 'pending') throw new DomainError(`Inward ${inwardNo}'s QC is decided already`, 409);
    const received = Number(inward.received ?? 0);
    const num = (v: unknown, what: string) => { const x = Number(v); if (!Number.isFinite(x) || x < 0) throw new DomainError(`${what} is 0 or more`, 422); return q3(x); };
    const rejected = input.rejected === undefined || input.rejected === null ? q3(received - num(input.accepted ?? received, 'Accepted')) : num(input.rejected, 'Rejected');
    const accepted = input.accepted === undefined || input.accepted === null ? q3(received - rejected) : num(input.accepted, 'Accepted');
    if (Math.abs(accepted + rejected - received) > 0.0005) throw new DomainError(`Accepted and rejected make the ${qtyText(received)} ${ch.unitIn} that came back`, 422);
    // Owner 2026-12-04: QC judges, a Rejection Note decides: the rejected are held for its decision (rework, scrap or
    // waste). Rework / waste straight away only for what is never looked at again (short, Complete on an Outward step)
    const rejectedAs = rejected > 0 ? (input.rejectedAs ?? 'hold') : null;
    const why = String(input.reason ?? '').trim();
    if (rejected > 0 && why.length < MIN_REASON) throw new DomainError(`Say why ${qtyText(rejected)} ${ch.unitIn} are rejected (at least ${MIN_REASON} characters)`, 422);
    if (rejectedAs && !['rework', 'waste', 'hold'].includes(rejectedAs)) throw new DomainError('Rejected pieces are held for a Rejection Note, go back for rework or are waste', 422);
    if (rejectedAs === 'hold' && input.final) throw new DomainError(`${qtyText(rejected)} ${ch.unitIn} rejected wait for a Rejection Note's decision: the step is complete once they are decided`, 422);
    if (rejectedAs === 'rework' && input.final) throw new DomainError(`${qtyText(rejected)} ${ch.unitIn} go back to ${ch.supplierName} for rework: the step takes them when they come back, it is not final yet`, 422);
    // Final only once nothing of the step is still out, on a draft, or waiting for another QC (2026-11-26: it asked a waste
    // reason for 50 sheets still at the laminator)
    if (input.final) {
      const stillAway = q3((await this.busyOf(ctx, ch.opcId)) - received);
      if (stillAway > 0) {
        const where = (await ctx.tx.execute<{ number: string }>(sql`
          select d.number from job_work_challans c join documents d on d.id = c.id where c.opc_id = ${ch.opcId} and c.pieces is not null and d.status not in ('cancelled', 'received')
          union select d.number from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id
          where c.opc_id = ${ch.opcId} and w.cancelled_at is null and (w.qc_status = 'pending' or (w.rejected_as = 'hold' and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id
            where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted'))) and w.id <> ${inward.id} order by 1`)).rows.map((r) => r.number);
        throw new DomainError(`${qtyText(stillAway)} ${ch.unitIn} of ${ch.opcNumber} are still at ${ch.supplierName}, on a draft, waiting for QC or for a Rejection Note (${where.join(', ')}): the step is final once they are in`, 422);
      }
    }
    const marks = input.inspected ? await this.marksFor(ctx, ch.opcId, input.marks ?? []) : null;
    const inwardDate = String(inward.inwardDate);
    let rowId: string | null = null;
    if (accepted > 0 || rejectedAs === 'waste' || input.final) {
      await this.opcs.addEntry(ctx, ch.opcId, {
        good: accepted, final: !!input.final, entryDate: input.entryDate ?? inwardDate, notAccountedReasonId: input.notAccountedReasonId ?? undefined,
        // Waste above the step's allowance: the rejected pieces' own reason says why, unless another is given
        overWasteReasonId: input.overWasteReasonId ?? (rejectedAs === 'waste' ? input.wasteReasonId ?? undefined : undefined),
        waste: rejectedAs === 'waste' ? [{ phase: 'running', reasonId: input.wasteReasonId ?? undefined, quantity: rejected }] : [],
        note: `${ch.number} inward ${inwardNo}: QC ${qtyText(accepted)} accepted${rejected ? `, ${qtyText(rejected)} rejected (${why})` : ''}`,
      } as EntryInput, { wholeOperation: true });
      const [row] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(eq(operationCardRows.cardId, ch.opcId)).orderBy(desc(operationCardRows.rowNo)).limit(1);
      rowId = row.id;
    }
    // Rejected for rework: the same job worker takes them back (a draft rework challan of those pieces, from the work in process they came back to)
    let reworkId: string | null = null;
    if (rejectedAs === 'rework') {
      const lines = await this.linesFor(ctx, ch.opcId, rejected, false);
      const rework = await this.draft(ctx, ch.opcId, { pieces: rejected, lines, note: `Rework of ${ch.number} inward ${inwardNo}: ${why}`, rate: null }, { kind: 'rework', parentId: id });
      reworkId = rework.id;
    }
    await ctx.tx.update(jobWorkInwards).set({
      qcStatus: rejected <= 0 ? 'accepted' : accepted <= 0 ? 'rejected' : 'partly', accepted: String(accepted), rejected: String(rejected), rejectedAs, qcReason: why || null, qcMarks: marks,
      qcBy: ctx.userId, qcAt: new Date(), rowId, reworkId, serviceAmount: String(ch.rate ? Math.round(accepted * ch.rate * 100) / 100 : 0),
    }).where(eq(jobWorkInwards.id, inward.id));
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'qc', meta: { inward: inwardNo },
      text: `QC of inward ${inwardNo}: ${qtyText(accepted)} accepted${rejected ? `, ${qtyText(rejected)} rejected (${why}) ${rejectedAs === 'rework' ? 'back for rework' : rejectedAs === 'hold' ? 'held for a Rejection Note' : 'as waste'}` : ''}` });
    await this.changed(ctx, id);
    return this.get(ctx, id);
  }

  /**
   * Complete on an Outward step (owner 2026-12-03): what came back from the job worker, as the regular Complete form says
   * it (its good, its waste worked out, partly or fully complete), entered on its challans still out, the oldest first:
   * each an inward of what came back and its QC (the good accepted, the waste rejected as waste); its entry's time from
   * the challan's transfer to now. Never more than is at the job worker
   */
  async completeOutward(ctx: Ctx, opcId: string, input: { good?: number; waste?: number; final?: boolean }) {
    const good = Number(input.good ?? 0);
    const waste = Number(input.waste ?? 0);
    if (!Number.isFinite(good) || good < 0 || !Number.isFinite(waste) || waste < 0) throw new DomainError('Good and waste are 0 or more', 422);
    const challans = (await ctx.tx.execute<{ id: string; number: string; out: string; sent_at: Date | null }>(sql`
      select c.id, d.number, c.pieces - coalesce((select sum(w.received) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null), 0) as out, c.submitted_at as sent_at
      from job_work_challans c join documents d on d.id = c.id
      where c.opc_id = ${opcId} and c.pieces is not null and d.status in ('sent', 'partly_received') order by c.submitted_at nulls last, c.created_at`)).rows
      .map((r) => ({ ...r, out: q3(Number(r.out)) })).filter((r) => r.out > 0);
    const atJobWorker = q3(challans.reduce((t, c) => t + c.out, 0));
    if (!challans.length) throw new DomainError('Nothing of this step is at the job worker: Transfer Material sends it first', 409);
    const back = q3(good + waste);
    if (back <= 0) throw new DomainError('Enter what came back good (and its waste)', 422);
    if (back - atJobWorker > 0.0005) throw new DomainError(`Only ${qtyText(atJobWorker)} are at the job worker (${qtyText(back)} entered)`, 422);
    let goodLeft = good;
    let left = back;
    const now = new Date();
    for (const [i, c] of challans.entries()) {
      if (left <= 0) break;
      const take = q3(Math.min(left, c.out));
      const accepted = q3(Math.min(goodLeft, take));
      const rejected = q3(take - accepted);
      const after = await this.inward(ctx, c.id, { received: take });
      const inwardNo = Math.max(...(after.inwards ?? []).map((w: { inwardNo: number }) => Number(w.inwardNo)));
      const last = i === challans.length - 1 || q3(left - take) <= 0;
      await this.qc(ctx, c.id, inwardNo, { accepted, rejected, rejectedAs: rejected > 0 ? 'waste' : undefined, reason: rejected > 0 ? 'Waste at the job worker (Complete)' : undefined, final: !!input.final && last });
      // Its time: from the material's transfer to now (the job worker's process time)
      const [w] = await ctx.tx.select({ rowId: jobWorkInwards.rowId }).from(jobWorkInwards)
        .where(and(eq(jobWorkInwards.challanId, c.id), eq(jobWorkInwards.inwardNo, inwardNo))).limit(1);
      if (w?.rowId && c.sent_at) {
        const from = new Date(c.sent_at);
        await ctx.tx.update(operationCardRows).set({ fromTime: from, toTime: now, runningMinutes: String(Math.max(0, Math.round((now.getTime() - from.getTime()) / 60000))) })
          .where(eq(operationCardRows.id, w.rowId));
      }
      goodLeft = q3(goodLeft - accepted);
      left = q3(left - take);
    }
    return this.opcs.get(ctx, opcId);
  }

  /** An inward cancelled with a reason: its stock postings reversed and its step entry reversed (the step's latest only) */
  async cancelInward(ctx: Ctx, id: string, inwardNo: number, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the inward is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    const [inward] = await ctx.tx.select().from(jobWorkInwards).where(and(eq(jobWorkInwards.challanId, id), eq(jobWorkInwards.inwardNo, inwardNo), isNull(jobWorkInwards.cancelledAt))).limit(1);
    if (!inward) throw new DomainError(`${ch.number} has no inward ${inwardNo} standing`, 404);
    // Its rejected pieces' Rejection Note (owner 2026-12-04): a draft is cancelled with it; a submitted one first
    const notes = (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
      select n.id, d.number, d.status from rejection_notes n join documents d on d.id = n.id
      where n.challan_id = ${id} and n.inward_no = ${inwardNo} and d.status <> 'cancelled'`)).rows;
    const decided = notes.find((n) => n.status === 'submitted');
    if (decided) throw new DomainError(`Inward ${inwardNo}'s rejected pieces are decided on ${decided.number}: cancel that first`, 409);
    if (inward.rowId) {
      const [latest] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(and(eq(operationCardRows.cardId, ch.opcId), isNull(operationCardRows.reversedAt))).orderBy(desc(operationCardRows.rowNo)).limit(1);
      if (latest?.id !== inward.rowId) throw new DomainError(`Inward ${inwardNo}'s entry is not ${ch.opcNumber}'s latest: reverse the later one first`, 409);
    }
    for (const n of notes) {
      await ctx.tx.execute(sql`update rejection_notes set cancelled_at = now(), cancel_reason = ${`${ch.number} inward ${inwardNo} cancelled: ${why}`} where id = ${n.id}`);
      await this.docs.transition(ctx, { id: n.id, action: 'cancel', reason: `${ch.number} inward ${inwardNo} cancelled: ${why}` });
    }
    // Its rejected pieces' rework challan: only while it is a draft (then cancelled with it)
    if (inward.reworkId) {
      const rework = await this.docs.get(ctx, inward.reworkId);
      if (!['draft', 'cancelled'].includes(rework.status)) throw new DomainError(`Inward ${inwardNo}'s rejected pieces went back on ${rework.label}: cancel that first`, 409);
      if (rework.status === 'draft') await this.docs.transition(ctx, { id: inward.reworkId, action: 'cancel', reason: `${ch.number} inward ${inwardNo} cancelled: ${why}` });
    }
    await ctx.tx.update(jobWorkInwards).set({ cancelledAt: new Date(), cancelReason: why }).where(eq(jobWorkInwards.id, inward.id));
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'inward_cancel', reason: why, meta: { inward: inwardNo }, text: `cancelled inward ${inwardNo}` });
    if (inward.rowId) await this.opcs.reverseLast(ctx, ch.opcId, `${ch.number} inward ${inwardNo} cancelled: ${why}`);
    if (inward.usedDocId) await this.ledger.reverse(ctx, inward.usedDocId, `${ch.number} inward ${inwardNo} cancelled: ${why}`, { fromDocument: true });
    if (inward.backDocId) await this.ledger.reverse(ctx, inward.backDocId, `${ch.number} inward ${inwardNo} cancelled: ${why}`, { fromDocument: true });
    // Store material it brought back to the store is out with the job worker again: issued on its MR line again
    for (const l of inward.lines) {
      const line = ch.lines.find((x) => x.lineNo === l.lineNo);
      if (line?.source === 'store' && line.mrLineId && l.back > 0) await this.mrs.takeIssueAgain(ctx, await this.mrOfLine(ctx, line.mrLineId), line.mrLineId, l.back);
    }
    await this.follow(ctx, id);
    await this.changed(ctx, id);
    return this.get(ctx, id);
  }

  /** The challan cancelled with a reason while nothing came back on it: its goods back in the work in process */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the challan is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    // A draft moved nothing: only its status
    if (ch.status === 'draft') {
      await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
      await this.changed(ctx, id);
      return this.get(ctx, id);
    }
    if (ch.status !== 'sent') throw new DomainError(`${ch.number} is ${words(ch.status)}: cancel its inwards first`, 409);
    if (ch.materialDocId) await this.ledger.reverse(ctx, ch.materialDocId, `${ch.number} cancelled: ${why}`, { fromDocument: true });
    // Its store material back in the store: its MR lines ask it again
    for (const l of ch.lines.filter((x) => x.source === 'store' && x.mrLineId)) await this.mrs.takeReturn(ctx, await this.mrOfLine(ctx, l.mrLineId as string), l.mrLineId as string, l.quantity);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    // Its order's tools are back in the plant when no other challan of the order is out (the send was undone)
    if (ch.subcontractingOrderId) {
      const otherOut = await ctx.tx.execute(sql`
        select 1 from job_work_challans c join documents d on d.id = c.id
        where c.subcontracting_order_id = ${ch.subcontractingOrderId} and c.id <> ${id} and d.status in ('sent', 'partly_received', 'received') limit 1`);
      if (!otherOut.rows.length) await this.tools.markBack(ctx, { orderId: ch.subcontractingOrderId });
    }
    await this.changed(ctx, id);
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select({ c: jobWorkChallans, supplierName: suppliers.name, gstin: suppliers.gstin, opcNumber: sql<string>`(select number from documents od where od.id = ${qualified(jobWorkChallans.opcId)})`, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(jobWorkChallans.cardId)})`, operation: operationCards.operation, unitOut: operationCards.unitOut, unitIn: operationCards.unitIn,
      parentNumber: sql<string | null>`(select number from documents pd where pd.id = ${qualified(jobWorkChallans.parentId)})`,
      orderNumber: sql<string | null>`(select number from documents sd where sd.id = ${qualified(jobWorkChallans.subcontractingOrderId)})` })
      .from(jobWorkChallans).innerJoin(suppliers, eq(suppliers.id, jobWorkChallans.supplierId)).innerJoin(operationCards, eq(operationCards.id, jobWorkChallans.opcId)).where(eq(jobWorkChallans.id, id)).limit(1);
    if (!h) throw new DomainError('Job Work Challan not found', 404);
    const lines = await ctx.tx.select({ l: jobWorkChallanLines, itemName: items.name, uom: items.stockUom, hsn: items.hsnCode }).from(jobWorkChallanLines).innerJoin(items, eq(items.id, jobWorkChallanLines.itemId))
      .where(eq(jobWorkChallanLines.challanId, id)).orderBy(asc(jobWorkChallanLines.lineNo));
    const inwards = await ctx.tx.select().from(jobWorkInwards).where(eq(jobWorkInwards.challanId, id)).orderBy(asc(jobWorkInwards.inwardNo));
    const live = inwards.filter((x) => !x.cancelledAt);
    const sum = (lineNo: number, k: 'back' | 'used') => q3(live.reduce((t, x) => t + (x.lines.find((l) => l.lineNo === lineNo)?.[k] ?? 0), 0));
    const c = h.c;
    const today = await this.today(ctx, c.companyId);
    const out = lines.map(({ l, itemName, uom, hsn }) => {
      const back = sum(l.lineNo, 'back');
      const used = sum(l.lineNo, 'used');
      return {
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName, uom, hsn, batch: l.batch, description: l.description, quantity: Number(l.quantity), value: Number(l.value), back, used, outstanding: q3(Number(l.quantity) - back - used),
        source: l.source, storeLocationId: l.storeLocationId, mrLineId: l.mrLineId,
      };
    });
    const outstanding = out.some((l) => l.outstanding > 0);
    const reworks = live.filter((x) => x.reworkId).length
      ? (await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status }).from(documents).where(inArray(documents.id, live.filter((x) => x.reworkId).map((x) => x.reworkId as string)))) : [];
    const pieces = c.pieces === null ? null : Number(c.pieces);
    const received = q3(live.reduce((t, x) => t + Number(x.received ?? 0), 0));
    return {
      // Owner 2026-11-26: the step's pieces it carries, what came back of them, what waits for QC; a rework challan's parent
      kind: c.kind, parentId: c.parentId, parentNumber: h.parentNumber, subcontractingOrderId: c.subcontractingOrderId, subcontractingOrderNumber: h.orderNumber, pieces, unitIn: h.unitIn, received, piecesOut: pieces === null ? null : q3(pieces - received),
      waitingQc: live.filter((x) => x.qcStatus === 'pending').map((x) => x.inwardNo), submittedAt: c.submittedAt,
      id, number: doc.label, status: doc.status, companyId: c.companyId, plantId: c.plantId, cardId: c.cardId, jobNumber: h.jobNumber, opcId: c.opcId, opcNumber: h.opcNumber,
      operation: kinds.label(h.operation), supplierId: c.supplierId, supplierName: h.supplierName, gstin: h.gstin,
      challanDate: c.challanDate, dueBack: c.dueBack, overdue: doc.status !== 'cancelled' && outstanding && String(c.dueBack) < today, vehicleNo: c.vehicleNo, note: c.note, materialDocId: c.materialDocId,
      value: Math.round(out.reduce((t, l) => t + l.value, 0) * 100) / 100, lines: out,
      inwards: inwards.map((x) => ({
        inwardNo: x.inwardNo, inwardDate: x.inwardDate, supplierDocNo: x.supplierDocNo, lines: x.lines, serviceAmount: Number(x.serviceAmount), cancelledAt: x.cancelledAt, cancelReason: x.cancelReason, at: x.createdAt,
        received: x.received === null ? null : Number(x.received), qcStatus: x.qcStatus, accepted: x.accepted === null ? null : Number(x.accepted), rejected: x.rejected === null ? null : Number(x.rejected),
        rejectedAs: x.rejectedAs, qcReason: x.qcReason, qcMarks: x.qcMarks ?? null, qcAt: x.qcAt, rework: x.reworkId ? (reworks.find((r) => r.id === x.reworkId) ? { id: x.reworkId, number: reworks.find((r) => r.id === x.reworkId)?.number, status: reworks.find((r) => r.id === x.reworkId)?.status } : null) : null,
      })),
      // The job worker's charge (ERPNext: the service item): its rate, what the inwards charged, its bills
      rate: c.rate === null ? null : Number(c.rate), unitOut: h.unitOut,
      serviceCharged: Math.round(live.reduce((t, x) => t + Number(x.serviceAmount), 0) * 100) / 100,
      bills: (await ctx.tx.select().from(jobWorkBills).where(eq(jobWorkBills.challanId, id)).orderBy(asc(jobWorkBills.billDate))).map((b) => ({
        billNo: b.billNo, billDate: b.billDate, amount: Number(b.amount), taxAmount: Number(b.taxAmount), note: b.note, at: b.createdAt, cancelledAt: b.cancelledAt, cancelReason: b.cancelReason,
      })),
      at: c.createdAt,
    };
  }

  private async mrOfLine(ctx: Ctx, mrLineId: string) {
    const [r] = (await ctx.tx.execute<{ mr_id: string }>(sql`select mr_id from mr_lines where id = ${mrLineId}`)).rows;
    return r.mr_id;
  }

  /** The job worker's charges of a job's outside steps, by Operation Card (they are those steps' cost) */
  async chargesOf(ctx: Ctx, cardId: string) {
    const rows = (await ctx.tx.execute<{ opc_id: string; amount: string }>(sql`
      select c.opc_id, coalesce(sum(w.service_amount), 0) as amount from job_work_inwards w join job_work_challans c on c.id = w.challan_id
      where c.card_id = ${cardId} and w.cancelled_at is null group by c.opc_id`)).rows;
    return new Map(rows.map((r) => [r.opc_id, Number(r.amount)]));
  }

  /**
   * The challans of the plants, newest first: ?status (out: at the job worker, sent and partly received), or several (a
   * list tab's, owner 2026-11-17), overdue first among them; a column's sort; paged when asked (none: every one)
   */
  async list(ctx: Ctx, input: { plantIds: string[]; status?: string | null; statuses?: string[] | null; q?: string | null; sort?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    if (!input.plantIds.length) return { data: [], counts: { draft: 0, waitingQc: 0, out: 0, received: 0, cancelled: 0, overdue: 0 }, pagination: { total: 0, page, limit: input.limit ?? 0, totalPages: 0, hasNextPage: false, hasPrevPage: false } };
    // Every challan of the plants with its figures worked out in the database (what it sent, what is still out, overdue,
    // an inward waiting for QC); searched, counted, sorted and paged there; only the page's challans read in full
    const rows = sql`
      select c.id, d.number, d.status, c.challan_date, c.due_back, d.created_at, s.name as supplier_name, jd.number as job_number, od.number as opc_number,
        coalesce(t.quantity, 0) as quantity, coalesce(t.value, 0) as value, coalesce(t.quantity, 0) - coalesce(b.back, 0) as outstanding,
        (d.status <> 'cancelled' and coalesce(t.quantity, 0) - coalesce(b.back, 0) > 0 and c.due_back < (now() at time zone co.time_zone)::date) as overdue,
        exists (select 1 from job_work_inwards i where i.challan_id = c.id and i.cancelled_at is null and i.qc_status = 'pending') as waiting_qc
      from job_work_challans c join documents d on d.id = c.id join suppliers s on s.id = c.supplier_id join companies co on co.id = c.company_id
      left join documents jd on jd.id = c.card_id left join documents od on od.id = c.opc_id
      left join lateral (select sum(l.quantity) as quantity, sum(l.value) as value from job_work_challan_lines l where l.challan_id = c.id) t on true
      left join lateral (select sum(coalesce((e->>'back')::numeric, 0) + coalesce((e->>'used')::numeric, 0)) as back
        from job_work_inwards i cross join jsonb_array_elements(i.lines) e where i.challan_id = c.id and i.cancelled_at is null) b on true
      where c.plant_id in ${input.plantIds}`;
    const q = input.q?.trim();
    const like = q ? likeText(q) : null;
    const found = like ? sql`(number ilike ${like} or job_number ilike ${like} or supplier_name ilike ${like} or opc_number ilike ${like})` : sql`true`;
    const known = ['draft', 'sent', 'partly_received', 'received', 'cancelled'];
    const several = (input.statuses ?? []).filter((x) => known.includes(x));
    const shown = several.length ? sql`status in ${several}` : input.status === 'out' ? sql`status in ('sent', 'partly_received')`
      : input.status && known.includes(input.status) ? sql`status = ${input.status}` : sql`true`;
    const [n] = (await ctx.tx.execute<Record<string, number>>(sql`
      with r as (${rows}) select
        count(*) filter (where ${shown})::int as total, count(*) filter (where status = 'draft')::int as draft, count(*) filter (where waiting_qc)::int as waiting_qc,
        count(*) filter (where status in ('sent', 'partly_received'))::int as out, count(*) filter (where status = 'received')::int as received,
        count(*) filter (where status = 'cancelled')::int as cancelled, count(*) filter (where overdue)::int as overdue
      from r where ${found}`)).rows;
    // A column's sort (?sort=field or -field), empty values last; none: overdue first; then the newest first
    const asked = String(input.sort ?? '').trim();
    const column = ({ number: 'number', challanDate: 'challan_date', dueBack: 'due_back', supplier: 'supplier_name', supplierName: 'supplier_name', jobNumber: 'job_number', outstanding: 'outstanding', value: 'value', status: 'status' } as Record<string, string>)[asked.replace(/^-/, '')];
    const order = column ? sql`${sql.raw(column)} ${sql.raw(asked.startsWith('-') ? 'desc' : 'asc')} nulls last` : sql`overdue desc`;
    const total = Number(n.total);
    const limit = input.limit ? Math.max(1, Math.floor(input.limit)) : Math.max(1, total);
    const ids = (await ctx.tx.execute<{ id: string }>(sql`
      with r as (${rows}) select id from r where ${found} and ${shown} order by ${order}, challan_date desc, created_at desc, id limit ${limit} offset ${(page - 1) * limit}`)).rows;
    const data = (await Promise.all(ids.map((r) => this.get(ctx, r.id)))).map(({ lines, inwards, ...c }) => ({
      ...c, quantity: lines.reduce((t, l) => t + l.quantity, 0), outstanding: q3(lines.reduce((t, l) => t + l.outstanding, 0)), inwards: inwards.filter((i) => !i.cancelledAt).length,
    }));
    return {
      data,
      counts: { draft: Number(n.draft), waitingQc: Number(n.waiting_qc), out: Number(n.out), received: Number(n.received), cancelled: Number(n.cancelled), overdue: Number(n.overdue) },
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
    };
  }

  /** What of a job is at its job workers now (it neither finishes nor closes with it there) */
  async atJobWorkers(ctx: Ctx, cardId: string) {
    const rows = (await ctx.tx.execute<{ number: string }>(sql`
      select distinct d.number from job_work_challans c join documents d on d.id = c.id
      where c.card_id = ${cardId} and d.status in ('sent', 'partly_received') order by d.number`)).rows;
    return rows.map((r) => r.number);
  }
}
