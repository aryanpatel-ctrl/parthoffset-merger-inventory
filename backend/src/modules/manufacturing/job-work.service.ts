import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { AuditService } from '../../core/audit/audit.service';

import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { addDays, localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import {
  companies, documents, items, jobWorkBills, jobWorkChallanLines, jobWorkChallans, jobWorkInwards, operationCardRows, operationCards, stockBalances, storageLocations, suppliers,
} from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { MrService } from '../stock/mr.service';
import { ReservationService } from '../stock/reservation.service';
import { claimOrderOf } from '../stock/domain/lot-claims';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { EntryInput, OperationCardService } from './operation-card.service';

/** The Job Work Challan's document type (GST Rule 55 delivery challan for job work) */
export const JWC = 'JWC';
/** Inputs sent for job work come back within a year (CGST Act section 143) */
const RETURN_DAYS = 365;
const qtyText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const words = (s: string) => s.replace(/_/g, ' ');

export interface ChallanInput {
  challanDate?: string | null; dueBack?: string | null; vehicleNo?: string | null; note?: string | null;
  /** The job worker's charge a unit of the step's good */
  rate?: number | null;
  /** source store: store material the job worker works with, from that store lot */
  lines?: { itemId?: string; batch?: string | null; quantity?: number; description?: string | null; source?: 'wip' | 'store' | null; storageLocationId?: string | null }[];
}
export interface BillInput { billNo?: string | null; billDate?: string | null; amount?: number | null; taxAmount?: number | null; note?: string | null }
export interface InwardInput { inwardDate?: string | null; supplierDocNo?: string | null; lines?: { lineNo?: number; back?: number; used?: number }[]; entry?: EntryInput }

/**
 * Job work (backend/docs/manufacturing-erp-flow.md section 5; GST Rule 55, section 143, ITC-04; ERPNext: Subcontracting
 * Order and Receipt): an outside step's Operation Card sends the job's work in process to its job worker on a Job Work
 * Challan (`to_job_worker`: the job's still, at the job worker's place), and store material the job worker works with
 * (`supply_to_job_worker`: ERPNext's supplied items, e.g. the lamination film). Each inward brings back what came
 * (`back_from_job_worker`, into the work in process) and what was used up there (`used_at_job_worker`); of the store
 * material, what was used goes into the job's work (into its work in process, its value with it: ERPNext's consumed
 * supplied items) and the rest back to its store (`supplied_back_to_store`). An inward is that step's entry (its good and
 * waste), its good charged at the challan's rate (ERPNext: the service cost in the finished good's rate); the job
 * worker's bills are recorded against the challan. Due back within a year; nothing of a job stays at a job worker when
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
  ) {}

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
    const [c] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, jobNumber: sql<string>`(select number from documents jd where jd.id = ${operationCards.cardId})`, jobStatus: sql<string>`(select status from documents jd where jd.id = ${operationCards.cardId})` })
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
        and b.item_id in (select ml.item_id from mr_lines ml join material_requisitions m on m.id = ml.mr_id where m.job_doc_id = ${c.op.cardId})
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
    return {
      opc: { id: opcId, number: c.number, operation: kinds.label(c.op.operation), jobNumber: c.jobNumber, unitOut: c.op.unitOut }, supplier: supplier ?? null,
      today, dueBack: addDays(today, RETURN_DAYS), lots: lots.map((l) => ({ ...l, quantity: Number(l.quantity) })),
      storeLots: ordered.map((l) => ({ itemId: l.item_id, itemName: l.item_name, uom: l.uom, batch: l.batch, storageLocationId: l.storage_location_id, locationName: l.location_name, quantity: Number(l.quantity), ownLot: l.ownLot, boughtFor: l.boughtFor })),
    };
  }

  /** A challan: the asked lots of the job's work in process out to the outside step's job worker */
  async create(ctx: Ctx, opcId: string, input: ChallanInput) {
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
    const asked = (input.lines ?? []).filter((l) => Number(l?.quantity) > 0);
    if (!asked.some((l) => l.source !== 'store')) throw new DomainError('Enter what of the job\'s work goes to the job worker', 422);
    const rate = input.rate === undefined || input.rate === null || (input.rate as unknown) === '' ? null : Number(input.rate);
    if (rate !== null && !(Number.isFinite(rate) && rate >= 0)) throw new DomainError('The charge a unit is 0 or more', 422);
    const form = await this.form(ctx, opcId);
    const [supplier] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, c.op.supplierId)).limit(1);
    const vendor = await this.org.vendorPlaceOf(ctx, c.op.plantId, supplier);
    const wipLots = await ctx.tx.select({ itemId: stockBalances.itemId, locationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, c.op.cardId), sql`${stockBalances.quantity} > 0`));
    const storeLots = form.storeLots;
    // Store material goes against the job's MR line for it (issued to the job, taking that line's hold: ERPNext's supplied
    // quantity on the Subcontracting Order); an item the job's MRs do not ask goes only from free stock
    const mrLineOf = new Map<number, Awaited<ReturnType<JobWorkService['mrLineFor']>>>();
    for (const [i, l] of asked.entries()) {
      if (l.source !== 'store') continue;
      const line = await this.mrLineFor(ctx, c.op.cardId, String(l.itemId));
      if (line) {
        await this.mrs.lock(ctx, line.mrId);
        if (q3(Number(l.quantity) - line.still) > 0) throw new DomainError(`Line ${i + 1}: ${line.mrNumber} asks only ${line.still} more of it for the job`, 422);
      }
      mrLineOf.set(i, line);
    }
    const legs = asked.map((l, i) => {
      if (l.source === 'store') {
        const lot = storeLots.find((w) => w.itemId === l.itemId && w.batch === (l.batch ?? '') && w.storageLocationId === l.storageLocationId);
        if (!lot) throw new DomainError(`Line ${i + 1}: that store lot is not stock of the job's materials`, 422);
        if (q3(Number(l.quantity) - lot.quantity) > 0) throw new DomainError(`Line ${i + 1}: only ${lot.quantity} ${lot.uom} of ${lot.itemName} is in ${lot.locationName}`, 422);
        return { movementType: 'supply_to_job_worker', itemId: lot.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, specialStock: '' as const, specialRef: undefined as string | undefined, quantity: q3(Number(l.quantity)),
          toStorageLocationId: vendor.id, toSpecialStock: 'job' as const, toSpecialRef: c.op.cardId, source: 'store' as const };
      }
      const lot = wipLots.find((w) => w.itemId === l.itemId && w.batch === (l.batch ?? ''));
      const name = form.lots.find((x) => x.itemId === l.itemId)?.itemName ?? 'That item';
      if (!lot) throw new DomainError(`Line ${i + 1}: ${name}${l.batch ? ` (${l.batch})` : ''} is not in the job's work in process`, 422);
      if (q3(Number(l.quantity) - Number(lot.quantity)) > 0) throw new DomainError(`Line ${i + 1}: only ${Number(lot.quantity)} of ${name} is in the job's work in process`, 422);
      return { movementType: 'to_job_worker', itemId: lot.itemId, storageLocationId: lot.locationId, batch: lot.batch, specialStock: 'job' as const, specialRef: c.op.cardId as string | undefined, quantity: q3(Number(l.quantity)),
        toStorageLocationId: vendor.id, toSpecialStock: 'job' as const, toSpecialRef: c.op.cardId, source: 'wip' as const };
    });
    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: JWC, companyId: c.op.companyId, plantId: c.op.plantId, from: { id: opcId, relation: 'job_work' } });
    const doc = await this.ledger.post(ctx, { postingDate: challanDate, reference: { docId: id }, idempotencyKey: `JWC:${id}:out`, reason: `${reg.label}: ${c.jobNumber}'s work to ${supplier.name} for ${form.opc.operation}`, lines: legs.map(({ source: _s, specialRef, ...l }) => (specialRef ? { ...l, specialRef } : l)) },
      { fromDocument: true, forMrLineIds: [...mrLineOf.values()].filter(Boolean).map((x) => (x as { id: string }).id) });
    for (const [i, line] of mrLineOf) if (line) await this.mrs.takeIssueAgain(ctx, line.mrId, line.id, q3(Number(asked[i].quantity)));
    await ctx.tx.insert(jobWorkChallans).values({
      id, tenantId: ctx.tenantId, companyId: c.op.companyId, plantId: c.op.plantId, cardId: c.op.cardId, opcId, supplierId: supplier.id, challanDate, dueBack,
      vehicleNo: input.vehicleNo?.trim().toUpperCase() || null, note: input.note?.trim() || null, materialDocId: doc.id, rate: rate === null ? null : String(rate), createdBy: ctx.userId,
    });
    for (const [i, l] of legs.entries()) {
      // Its value: what the lot left the work in process with
      const value = -doc.movements.filter((m) => m.itemId === l.itemId && m.batch === l.batch && m.storageLocationId === l.storageLocationId && m.quantity < 0).reduce((t, m) => t + m.value, 0);
      await ctx.tx.insert(jobWorkChallanLines).values({
        tenantId: ctx.tenantId, challanId: id, lineNo: i + 1, itemId: l.itemId, batch: l.batch, quantity: String(l.quantity), value: String(Math.round(value * 10000) / 10000), description: asked[i].description?.trim() || null,
        source: l.source, storeLocationId: l.source === 'store' ? l.storageLocationId : null, mrLineId: mrLineOf.get(i)?.id ?? null,
      });
    }
    return this.get(ctx, id);
  }

  private async lock(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from job_work_challans where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Job Work Challan not found', 404);
  }

  /** The challan's status from what is still at the job worker: sent, partly received, received */
  private async follow(ctx: Ctx, id: string) {
    const ch = await this.get(ctx, id);
    const back = ch.lines.reduce((t, l) => t + l.back + l.used, 0);
    const want = back <= 0 ? 'sent' : ch.lines.every((l) => l.outstanding <= 0) ? 'received' : 'partly_received';
    if (want === ch.status) return;
    await this.docs.transition(ctx, { id, action: { sent: 'none_back', partly_received: 'part_back', received: 'all_back' }[want] as string });
  }

  /**
   * An inward from the job worker: per line what came back into the job's work in process and what was used up there,
   * never more than is still there; and the outside step's entry (its good and waste, as an entry at the desk)
   */
  async inward(ctx: Ctx, id: string, input: InwardInput) {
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
    const lines = (input.lines ?? []).map((l, i) => ({ lineNo: Number(l.lineNo), back: amount(l.back, `Line ${l.lineNo ?? i + 1}: what came back`), used: amount(l.used, `Line ${l.lineNo ?? i + 1}: what was used there`) }))
      .filter((l) => l.back !== 0 || l.used !== 0);
    if (!lines.length) throw new DomainError('Enter what came back (or was used up at the job worker)', 422);
    for (const l of lines) {
      const line = ch.lines.find((x) => x.lineNo === l.lineNo);
      if (!line) throw new DomainError(`Line ${l.lineNo} is not on ${ch.number}`, 422);
      if (l.back < 0 || l.used < 0) throw new DomainError('Quantities are 0 or more', 422);
      if (q3(l.back + l.used - line.outstanding) > 0) throw new DomainError(`Line ${l.lineNo} (${line.itemName}): only ${line.outstanding} ${line.uom} is still at ${ch.supplierName}`, 422);
    }
    const [supplier] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, ch.supplierId)).limit(1);
    const vendor = await this.org.vendorPlaceOf(ctx, ch.plantId, supplier);
    const wip = (await this.org.manufacturingPlaces(ctx, ch.plantId)).wip;
    const [{ next }] = (await ctx.tx.execute<{ next: number }>(sql`select coalesce(max(inward_no), 0) + 1 as next from job_work_inwards where challan_id = ${id}`)).rows;
    const of = (l: (typeof lines)[number]) => ch.lines.find((x) => x.lineNo === l.lineNo) as (typeof ch.lines)[number];
    const from = (l: (typeof lines)[number]) => ({ itemId: of(l).itemId, storageLocationId: vendor.id, batch: of(l).batch, specialStock: 'job' as const, specialRef: ch.cardId });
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
    // The outside step's entry: what it gave good and wasted, at the job worker's
    await this.opcs.addEntry(ctx, ch.opcId, { ...(input.entry ?? {}), entryDate: input.entry?.entryDate ?? inwardDate, note: input.entry?.note ?? reason });
    const [row] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(eq(operationCardRows.cardId, ch.opcId)).orderBy(desc(operationCardRows.rowNo)).limit(1);
    // The job worker's charge for the good it gave (the challan's rate)
    const [entry] = await ctx.tx.select({ good: operationCardRows.good }).from(operationCardRows).where(eq(operationCardRows.id, row.id)).limit(1);
    const serviceAmount = ch.rate ? Math.round(Number(entry?.good ?? 0) * ch.rate * 100) / 100 : 0;
    await ctx.tx.insert(jobWorkInwards).values({
      tenantId: ctx.tenantId, challanId: id, inwardNo: Number(next), inwardDate, supplierDocNo: input.supplierDocNo?.trim() || null, lines, rowId: row.id,
      backDocId: backDoc?.id ?? null, usedDocId: usedDoc?.id ?? null, serviceAmount: String(serviceAmount), createdBy: ctx.userId,
    });
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'inward', meta: { inward: Number(next) },
      text: `recorded inward ${next}${input.supplierDocNo ? ` (${input.supplierDocNo.trim()})` : ''}: ${lines.map((l) => `line ${l.lineNo} ${qtyText(l.back)} back${l.used ? `, ${qtyText(l.used)} used there` : ''}`).join('; ')}` });
    await this.follow(ctx, id);
    return this.get(ctx, id);
  }

  /** An inward cancelled with a reason: its stock postings reversed and its step entry reversed (the step's latest only) */
  async cancelInward(ctx: Ctx, id: string, inwardNo: number, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the inward is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    const [inward] = await ctx.tx.select().from(jobWorkInwards).where(and(eq(jobWorkInwards.challanId, id), eq(jobWorkInwards.inwardNo, inwardNo), isNull(jobWorkInwards.cancelledAt))).limit(1);
    if (!inward) throw new DomainError(`${ch.number} has no inward ${inwardNo} standing`, 404);
    const [latest] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(and(eq(operationCardRows.cardId, ch.opcId), isNull(operationCardRows.reversedAt))).orderBy(desc(operationCardRows.rowNo)).limit(1);
    if (latest?.id !== inward.rowId) throw new DomainError(`Inward ${inwardNo}'s entry is not ${ch.opcNumber}'s latest: reverse the later one first`, 409);
    await ctx.tx.update(jobWorkInwards).set({ cancelledAt: new Date(), cancelReason: why }).where(eq(jobWorkInwards.id, inward.id));
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'inward_cancel', reason: why, meta: { inward: inwardNo }, text: `cancelled inward ${inwardNo}` });
    await this.opcs.reverseLast(ctx, ch.opcId, `${ch.number} inward ${inwardNo} cancelled: ${why}`);
    if (inward.usedDocId) await this.ledger.reverse(ctx, inward.usedDocId, `${ch.number} inward ${inwardNo} cancelled: ${why}`, { fromDocument: true });
    if (inward.backDocId) await this.ledger.reverse(ctx, inward.backDocId, `${ch.number} inward ${inwardNo} cancelled: ${why}`, { fromDocument: true });
    // Store material it brought back to the store is out with the job worker again: issued on its MR line again
    for (const l of inward.lines) {
      const line = ch.lines.find((x) => x.lineNo === l.lineNo);
      if (line?.source === 'store' && line.mrLineId && l.back > 0) await this.mrs.takeIssueAgain(ctx, await this.mrOfLine(ctx, line.mrLineId), line.mrLineId, l.back);
    }
    await this.follow(ctx, id);
    return this.get(ctx, id);
  }

  /** The challan cancelled with a reason while nothing came back on it: its goods back in the work in process */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the challan is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    if (ch.status !== 'sent') throw new DomainError(`${ch.number} is ${words(ch.status)}: cancel its inwards first`, 409);
    if (ch.materialDocId) await this.ledger.reverse(ctx, ch.materialDocId, `${ch.number} cancelled: ${why}`, { fromDocument: true });
    // Its store material back in the store: its MR lines ask it again
    for (const l of ch.lines.filter((x) => x.source === 'store' && x.mrLineId)) await this.mrs.takeReturn(ctx, await this.mrOfLine(ctx, l.mrLineId as string), l.mrLineId as string, l.quantity);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select({ c: jobWorkChallans, supplierName: suppliers.name, gstin: suppliers.gstin, opcNumber: sql<string>`(select number from documents od where od.id = ${jobWorkChallans.opcId})`, jobNumber: sql<string>`(select number from documents jd where jd.id = ${jobWorkChallans.cardId})`, operation: operationCards.operation, unitOut: operationCards.unitOut })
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
        lineNo: l.lineNo, itemId: l.itemId, itemName, uom, hsn, batch: l.batch, description: l.description, quantity: Number(l.quantity), value: Number(l.value), back, used, outstanding: q3(Number(l.quantity) - back - used),
        source: l.source, storeLocationId: l.storeLocationId, mrLineId: l.mrLineId,
      };
    });
    const outstanding = out.some((l) => l.outstanding > 0);
    return {
      id, number: doc.label, status: doc.status, companyId: c.companyId, plantId: c.plantId, cardId: c.cardId, jobNumber: h.jobNumber, opcId: c.opcId, opcNumber: h.opcNumber,
      operation: kinds.label(h.operation), supplierId: c.supplierId, supplierName: h.supplierName, gstin: h.gstin,
      challanDate: c.challanDate, dueBack: c.dueBack, overdue: doc.status !== 'cancelled' && outstanding && String(c.dueBack) < today, vehicleNo: c.vehicleNo, note: c.note, materialDocId: c.materialDocId,
      value: Math.round(out.reduce((t, l) => t + l.value, 0) * 100) / 100, lines: out,
      inwards: inwards.map((x) => ({ inwardNo: x.inwardNo, inwardDate: x.inwardDate, supplierDocNo: x.supplierDocNo, lines: x.lines, serviceAmount: Number(x.serviceAmount), cancelledAt: x.cancelledAt, cancelReason: x.cancelReason, at: x.createdAt })),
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

  /** The job worker's bill for its work on the challan (ERPNext: the Purchase Invoice of the service): its number once */
  async addBill(ctx: Ctx, id: string, input: BillInput) {
    await this.lock(ctx, id);
    const ch = await this.get(ctx, id);
    if (ch.status === 'cancelled') throw new DomainError(`${ch.number} is cancelled`, 409);
    const billNo = String(input.billNo ?? '').trim().slice(0, 60);
    if (!billNo) throw new DomainError('The bill\'s number', 422);
    const today = await this.today(ctx, ch.companyId);
    const billDate = this.day(input.billDate, today, 'The bill date', today);
    if (billDate > today || billDate < ch.challanDate) throw new DomainError(`The bill date is between the challan's (${ch.challanDate}) and today`, 422);
    const amount = Number(input.amount);
    const taxAmount = input.taxAmount === undefined || input.taxAmount === null ? 0 : Number(input.taxAmount);
    if (!(Number.isFinite(amount) && amount > 0)) throw new DomainError('The bill\'s taxable amount is more than 0', 422);
    if (!(Number.isFinite(taxAmount) && taxAmount >= 0)) throw new DomainError('The GST is 0 or more', 422);
    if (ch.bills.some((b) => !b.cancelledAt && b.billNo.toLowerCase() === billNo.toLowerCase())) throw new DomainError(`Bill ${billNo} is already recorded on ${ch.number}`, 409);
    await ctx.tx.insert(jobWorkBills).values({ tenantId: ctx.tenantId, challanId: id, billNo, billDate, amount: String(Math.round(amount * 100) / 100), taxAmount: String(Math.round(taxAmount * 100) / 100), note: input.note?.trim() || null, createdBy: ctx.userId });
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'bill', text: `recorded bill ${billNo} of ₹${qtyText(Math.round(amount * 100) / 100)}${taxAmount ? ` + ₹${qtyText(Math.round(taxAmount * 100) / 100)} GST` : ''}` });
    return this.get(ctx, id);
  }

  async cancelBill(ctx: Ctx, id: string, billNo: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the bill is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.lock(ctx, id);
    const [b] = await ctx.tx.select().from(jobWorkBills).where(and(eq(jobWorkBills.challanId, id), sql`lower(${jobWorkBills.billNo}) = lower(${billNo})`, isNull(jobWorkBills.cancelledAt))).limit(1);
    if (!b) throw new DomainError(`No bill ${billNo} standing on it`, 404);
    await ctx.tx.update(jobWorkBills).set({ cancelledAt: new Date(), cancelReason: why }).where(eq(jobWorkBills.id, b.id));
    await this.audit.event(ctx, { docType: JWC, docId: id, kind: 'bill_cancel', reason: why, text: `cancelled bill ${b.billNo}` });
    return this.get(ctx, id);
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
    if (!input.plantIds.length) return { data: [], counts: { out: 0, received: 0, cancelled: 0, overdue: 0 }, pagination: { total: 0, page, limit: input.limit ?? 0, totalPages: 0, hasNextPage: false, hasPrevPage: false } };
    const rows = await ctx.tx.select({ id: jobWorkChallans.id, status: documents.status }).from(jobWorkChallans).innerJoin(documents, eq(documents.id, jobWorkChallans.id))
      .where(inArray(jobWorkChallans.plantId, input.plantIds)).orderBy(desc(jobWorkChallans.challanDate), desc(documents.createdAt)).limit(300);
    const all = await Promise.all(rows.map((r) => this.get(ctx, r.id)));
    const q = input.q?.trim().toLowerCase();
    const found = q ? all.filter((c) => [c.number, c.jobNumber, c.supplierName, c.opcNumber].some((x) => String(x ?? '').toLowerCase().includes(q))) : all;
    const isOut = (c: (typeof all)[number]) => ['sent', 'partly_received'].includes(c.status);
    const known = ['sent', 'partly_received', 'received', 'cancelled'];
    const several = (input.statuses ?? []).filter((x) => known.includes(x));
    const shown = several.length ? found.filter((c) => several.includes(c.status)) : input.status === 'out' ? found.filter(isOut)
      : input.status && known.includes(input.status) ? found.filter((c) => c.status === input.status) : found;
    const listed = shown.map(({ lines, inwards, ...c }) => ({ ...c, quantity: lines.reduce((t, l) => t + l.quantity, 0), outstanding: q3(lines.reduce((t, l) => t + l.outstanding, 0)), inwards: inwards.filter((i) => !i.cancelledAt).length }));
    // A column's sort (?sort=field or -field), empty values last; none: overdue first, newest first
    const asked = String(input.sort ?? '').trim();
    const key = ({ number: 'number', challanDate: 'challanDate', dueBack: 'dueBack', supplier: 'supplierName', supplierName: 'supplierName', jobNumber: 'jobNumber', outstanding: 'outstanding', value: 'value', status: 'status' } as Record<string, keyof (typeof listed)[number]>)[asked.replace(/^-/, '')];
    const down = asked.startsWith('-') ? -1 : 1;
    const sorted = key ? listed.sort((a, b) => {
      const x = a[key];
      const y = b[key];
      if (x === null || x === undefined || x === '') return y === null || y === undefined || y === '' ? 0 : 1;
      if (y === null || y === undefined || y === '') return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })) * down;
    }) : listed.sort((a, b) => Number(b.overdue) - Number(a.overdue));
    const total = sorted.length;
    const limit = input.limit ? Math.max(1, Math.floor(input.limit)) : Math.max(1, total);
    return {
      data: sorted.slice((page - 1) * limit, page * limit),
      counts: { out: found.filter(isOut).length, received: found.filter((c) => c.status === 'received').length, cancelled: found.filter((c) => c.status === 'cancelled').length, overdue: found.filter((c) => c.overdue).length },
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
