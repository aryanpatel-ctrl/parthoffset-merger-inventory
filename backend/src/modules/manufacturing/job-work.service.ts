import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { addDays, localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import {
  companies, documents, items, jobWorkChallanLines, jobWorkChallans, jobWorkInwards, operationCardRows, operationCards, stockBalances, storageLocations, suppliers,
} from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { EntryInput, OperationCardService } from './operation-card.service';

/** The Job Work Challan's document type (GST Rule 55 delivery challan for job work) */
export const JWC = 'JWC';
/** Inputs sent for job work come back within a year (CGST Act section 143) */
const RETURN_DAYS = 365;
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const words = (s: string) => s.replace(/_/g, ' ');

export interface ChallanInput { challanDate?: string | null; dueBack?: string | null; vehicleNo?: string | null; note?: string | null; lines?: { itemId?: string; batch?: string | null; quantity?: number; description?: string | null }[] }
export interface InwardInput { inwardDate?: string | null; supplierDocNo?: string | null; lines?: { lineNo?: number; back?: number; used?: number }[]; entry?: EntryInput }

/**
 * Job work (backend/docs/manufacturing-erp-flow.md section 5; GST Rule 55, section 143, ITC-04): an outside step's
 * Operation Card sends the job's work in process to its job worker on a Job Work Challan (`to_job_worker`: the job's
 * still, at the job worker's place); each inward brings back what came (`back_from_job_worker`, into the work in
 * process) and what was used up there (`used_at_job_worker`), and is that step's entry (its good and waste). Due back
 * within a year; nothing of a job stays at a job worker when it finishes or closes
 */
@Injectable()
export class JobWorkService {
  constructor(
    private readonly docs: DocumentService,
    private readonly org: OrgService,
    private readonly ledger: StockLedgerService,
    private readonly opcs: OperationCardService,
  ) {}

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
    const c = await this.opc(ctx, opcId);
    const [supplier] = c.op.supplierId ? await ctx.tx.select({ id: suppliers.id, name: suppliers.name, gstin: suppliers.gstin }).from(suppliers).where(eq(suppliers.id, c.op.supplierId)).limit(1) : [];
    const lots = await ctx.tx.select({ itemId: stockBalances.itemId, itemName: items.name, uom: items.stockUom, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, c.op.cardId), sql`${stockBalances.quantity} > 0`)).orderBy(asc(items.name));
    const today = await this.today(ctx, c.op.companyId);
    return {
      opc: { id: opcId, number: c.number, operation: OPERATION_KINDS[c.op.operation as OperationKind]?.label ?? c.op.operation, jobNumber: c.jobNumber }, supplier: supplier ?? null,
      today, dueBack: addDays(today, RETURN_DAYS), lots: lots.map((l) => ({ ...l, quantity: Number(l.quantity) })),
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
    if (!asked.length) throw new DomainError('Enter what goes to the job worker', 422);
    const form = await this.form(ctx, opcId);
    const [supplier] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, c.op.supplierId)).limit(1);
    const vendor = await this.org.vendorPlaceOf(ctx, c.op.plantId, supplier);
    const wipLots = await ctx.tx.select({ itemId: stockBalances.itemId, locationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, c.op.cardId), sql`${stockBalances.quantity} > 0`));
    const legs = asked.map((l, i) => {
      const lot = wipLots.find((w) => w.itemId === l.itemId && w.batch === (l.batch ?? ''));
      const name = form.lots.find((x) => x.itemId === l.itemId)?.itemName ?? 'That item';
      if (!lot) throw new DomainError(`Line ${i + 1}: ${name}${l.batch ? ` (${l.batch})` : ''} is not in the job's work in process`, 422);
      if (q3(Number(l.quantity) - Number(lot.quantity)) > 0) throw new DomainError(`Line ${i + 1}: only ${Number(lot.quantity)} of ${name} is in the job's work in process`, 422);
      return { movementType: 'to_job_worker', itemId: lot.itemId, storageLocationId: lot.locationId, batch: lot.batch, specialStock: 'job' as const, specialRef: c.op.cardId, quantity: q3(Number(l.quantity)),
        toStorageLocationId: vendor.id, toSpecialStock: 'job' as const, toSpecialRef: c.op.cardId };
    });
    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: JWC, companyId: c.op.companyId, plantId: c.op.plantId, from: { id: opcId, relation: 'job_work' } });
    const doc = await this.ledger.post(ctx, { postingDate: challanDate, reference: { docId: id }, idempotencyKey: `JWC:${id}:out`, reason: `${reg.label}: ${c.jobNumber}'s work to ${supplier.name} for ${form.opc.operation}`, lines: legs }, { fromDocument: true });
    await ctx.tx.insert(jobWorkChallans).values({
      id, tenantId: ctx.tenantId, companyId: c.op.companyId, plantId: c.op.plantId, cardId: c.op.cardId, opcId, supplierId: supplier.id, challanDate, dueBack,
      vehicleNo: input.vehicleNo?.trim().toUpperCase() || null, note: input.note?.trim() || null, materialDocId: doc.id, createdBy: ctx.userId,
    });
    for (const [i, l] of legs.entries()) {
      // Its value: what the lot left the work in process with
      const value = -doc.movements.filter((m) => m.itemId === l.itemId && m.batch === l.batch && m.quantity < 0).reduce((t, m) => t + m.value, 0);
      await ctx.tx.insert(jobWorkChallanLines).values({ tenantId: ctx.tenantId, challanId: id, lineNo: i + 1, itemId: l.itemId, batch: l.batch, quantity: String(l.quantity), value: String(Math.round(value * 10000) / 10000), description: asked[i].description?.trim() || null });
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
    const lines = (input.lines ?? []).map((l) => ({ lineNo: Number(l.lineNo), back: q3(Number(l.back ?? 0)), used: q3(Number(l.used ?? 0)) })).filter((l) => l.back > 0 || l.used > 0);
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
    const backLegs = lines.filter((l) => l.back > 0).map((l) => ({ movementType: 'back_from_job_worker', itemId: of(l).itemId, storageLocationId: vendor.id, batch: of(l).batch, specialStock: 'job' as const, specialRef: ch.cardId, quantity: l.back,
      toStorageLocationId: wip.id, toSpecialStock: 'job' as const, toSpecialRef: ch.cardId }));
    const usedLegs = lines.filter((l) => l.used > 0).map((l) => ({ movementType: 'used_at_job_worker', itemId: of(l).itemId, storageLocationId: vendor.id, batch: of(l).batch, specialStock: 'job' as const, specialRef: ch.cardId, quantity: l.used }));
    const reason = `${ch.number}: inward ${next} from ${ch.supplierName}${input.supplierDocNo ? ` (${input.supplierDocNo})` : ''}`;
    const backDoc = backLegs.length ? await this.ledger.post(ctx, { postingDate: inwardDate, reference: { docId: id }, idempotencyKey: `JWC:${id}:in-${next}`, reason, lines: backLegs }, { fromDocument: true }) : null;
    const usedDoc = usedLegs.length ? await this.ledger.post(ctx, { postingDate: inwardDate, reference: { docId: id }, idempotencyKey: `JWC:${id}:used-${next}`, reason: `${reason}: used up there`, lines: usedLegs }, { fromDocument: true }) : null;
    // The outside step's entry: what it gave good and wasted, at the job worker's
    await this.opcs.addEntry(ctx, ch.opcId, { ...(input.entry ?? {}), entryDate: input.entry?.entryDate ?? inwardDate, note: input.entry?.note ?? reason });
    const [row] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(eq(operationCardRows.cardId, ch.opcId)).orderBy(desc(operationCardRows.rowNo)).limit(1);
    await ctx.tx.insert(jobWorkInwards).values({
      tenantId: ctx.tenantId, challanId: id, inwardNo: Number(next), inwardDate, supplierDocNo: input.supplierDocNo?.trim() || null, lines, rowId: row.id,
      backDocId: backDoc?.id ?? null, usedDocId: usedDoc?.id ?? null, createdBy: ctx.userId,
    });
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
    await this.opcs.reverseLast(ctx, ch.opcId, `${ch.number} inward ${inwardNo} cancelled: ${why}`);
    if (inward.usedDocId) await this.ledger.reverse(ctx, inward.usedDocId, `${ch.number} inward ${inwardNo} cancelled: ${why}`, { fromDocument: true });
    if (inward.backDocId) await this.ledger.reverse(ctx, inward.backDocId, `${ch.number} inward ${inwardNo} cancelled: ${why}`, { fromDocument: true });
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
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select({ c: jobWorkChallans, supplierName: suppliers.name, gstin: suppliers.gstin, opcNumber: sql<string>`(select number from documents od where od.id = ${jobWorkChallans.opcId})`, jobNumber: sql<string>`(select number from documents jd where jd.id = ${jobWorkChallans.cardId})`, operation: operationCards.operation })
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
      return { lineNo: l.lineNo, itemId: l.itemId, itemName, uom, hsn, batch: l.batch, description: l.description, quantity: Number(l.quantity), value: Number(l.value), back, used, outstanding: q3(Number(l.quantity) - back - used) };
    });
    const outstanding = out.some((l) => l.outstanding > 0);
    return {
      id, number: doc.label, status: doc.status, companyId: c.companyId, plantId: c.plantId, cardId: c.cardId, jobNumber: h.jobNumber, opcId: c.opcId, opcNumber: h.opcNumber,
      operation: OPERATION_KINDS[h.operation as OperationKind]?.label ?? h.operation, supplierId: c.supplierId, supplierName: h.supplierName, gstin: h.gstin,
      challanDate: c.challanDate, dueBack: c.dueBack, overdue: doc.status !== 'cancelled' && outstanding && String(c.dueBack) < today, vehicleNo: c.vehicleNo, note: c.note, materialDocId: c.materialDocId,
      value: Math.round(out.reduce((t, l) => t + l.value, 0) * 100) / 100, lines: out,
      inwards: inwards.map((x) => ({ inwardNo: x.inwardNo, inwardDate: x.inwardDate, supplierDocNo: x.supplierDocNo, lines: x.lines, cancelledAt: x.cancelledAt, cancelReason: x.cancelReason, at: x.createdAt })),
      at: c.createdAt,
    };
  }

  /** The challans of the plants, newest first: ?status (at the job worker: sent and partly received), overdue first among them */
  async list(ctx: Ctx, input: { plantIds: string[]; status?: string | null; q?: string | null }) {
    if (!input.plantIds.length) return { data: [], counts: { out: 0, received: 0, cancelled: 0, overdue: 0 } };
    const rows = await ctx.tx.select({ id: jobWorkChallans.id, status: documents.status }).from(jobWorkChallans).innerJoin(documents, eq(documents.id, jobWorkChallans.id))
      .where(inArray(jobWorkChallans.plantId, input.plantIds)).orderBy(desc(jobWorkChallans.challanDate), desc(documents.createdAt)).limit(300);
    const all = await Promise.all(rows.map((r) => this.get(ctx, r.id)));
    const q = input.q?.trim().toLowerCase();
    const found = q ? all.filter((c) => [c.number, c.jobNumber, c.supplierName, c.opcNumber].some((x) => String(x ?? '').toLowerCase().includes(q))) : all;
    const isOut = (c: (typeof all)[number]) => ['sent', 'partly_received'].includes(c.status);
    const shown = input.status === 'out' ? found.filter(isOut) : input.status && ['received', 'cancelled'].includes(input.status) ? found.filter((c) => c.status === input.status) : found;
    return {
      data: shown.sort((a, b) => Number(b.overdue) - Number(a.overdue)).map(({ lines, inwards, ...c }) => ({ ...c, quantity: lines.reduce((t, l) => t + l.quantity, 0), outstanding: q3(lines.reduce((t, l) => t + l.outstanding, 0)), inwards: inwards.filter((i) => !i.cancelledAt).length })),
      counts: { out: found.filter(isOut).length, received: found.filter((c) => c.status === 'received').length, cancelled: found.filter((c) => c.status === 'cancelled').length, overdue: found.filter((c) => c.overdue).length },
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
