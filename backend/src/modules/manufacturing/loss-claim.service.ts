import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { lossClaims } from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';

/** The Loss Claim's document type */
export const LCL = 'LCL';
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const qtyText = (n: number) => q3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const WORDS: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', settled: 'Settled', cancelled: 'Cancelled' };
export const LOSS_OUTCOMES = ['recovered', 'replaced', 'waived'] as const;
export type LossOutcome = (typeof LOSS_OUTCOMES)[number];
const OUTCOME_WORDS: Record<LossOutcome, string> = { recovered: 'Recovered (debit note in the accounts)', replaced: 'Replaced by the job worker', waived: 'Waived' };

/**
 * Job worker Loss Claims (owner 2026-12-13, the workflow PDF: "the vendor accounts for 2,660 returned plus 20 confirmed
 * lost … keep the service charge and any loss claim on separate records"). What a job worker lost of our work is its
 * Subcontracting Receipt's Short (posted as used at the job worker); claimed from them here, on its own document:
 *   Draft      made by a button on the receipt (nothing automatic), its quantity the Short, a note of the evidence
 *   Submitted  sent to the job worker
 *   Settled    how it ended: recovered (a debit note in the accounts software), replaced, or waived
 *   Cancelled  with a reason, from Draft or Submitted
 * No money here (owner 2026-11-16: supplier bills and payments are in the accounts software). One live claim per receipt row
 */
@Injectable()
export class LossClaimService {
  constructor(private readonly docs: DocumentService, private readonly opTypes: OperationTypesService) {}

  /** Create Loss Claim from a receipt row's Short (a draft) */
  async create(ctx: Ctx, receiptId: string, challanId: string) {
    await ctx.tx.execute(sql`select id from subcontracting_receipts where id = ${receiptId} for update`);
    const [row] = (await ctx.tx.execute<{ short_qty: string; status: string; number: string; company_id: string; plant_id: string; sco_id: string | null; supplier_id: string; opc_id: string; card_id: string }>(sql`
      select i.short_qty, d.status, d.number, r.company_id, r.plant_id, c.subcontracting_order_id as sco_id, c.supplier_id, c.opc_id, c.card_id
      from subcontracting_receipt_items i join subcontracting_receipts r on r.id = i.receipt_id join documents d on d.id = r.id join job_work_challans c on c.id = i.challan_id
      where i.receipt_id = ${receiptId} and i.challan_id = ${challanId}`)).rows;
    if (!row) throw new DomainError('That receipt row is not found', 404);
    if (row.status !== 'submitted' && row.status !== 'completed') {
      if (row.status === 'cancelled') throw new DomainError(`${row.number} is cancelled`, 409);
      if (row.status === 'draft') throw new DomainError(`${row.number} is a draft: submit it first (its Short is what the job worker lost)`, 409);
    }
    const short = q3(Number(row.short_qty));
    if (!(short > 0)) throw new DomainError(`${row.number} has nothing short on that row: nothing was lost`, 409);
    const [live] = (await ctx.tx.execute<{ number: string; status: string }>(sql`
      select d.number, d.status from loss_claims l join documents d on d.id = l.id where l.receipt_id = ${receiptId} and l.challan_id = ${challanId} and d.status <> 'cancelled' limit 1`)).rows;
    if (live) throw new DomainError(`What was lost on ${row.number} is claimed on ${live.number} already (${WORDS[live.status] ?? live.status})`, 409);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: LCL, companyId: row.company_id, plantId: row.plant_id, from: { id: receiptId, relation: 'loss_claimed' } });
    await ctx.tx.insert(lossClaims).values({
      id, tenantId: ctx.tenantId, companyId: row.company_id, plantId: row.plant_id, receiptId, challanId, scoId: row.sco_id, supplierId: row.supplier_id,
      opcId: row.opc_id, cardId: row.card_id, quantity: String(short), createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from loss_claims where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** A draft's quantity (never more than the Short) and its note (the evidence: what the job worker said) */
  async update(ctx: Ctx, id: string, input: { quantity?: unknown; note?: string | null }) {
    const c = await this.locked(ctx, id);
    if (c.status !== 'draft') throw new DomainError(`${c.number} is ${c.statusLabel}: only a draft is changed`, 409);
    let quantity = c.quantity;
    if (input.quantity !== undefined) {
      quantity = q3(Number(input.quantity));
      if (!Number.isFinite(quantity) || quantity <= 0) throw new DomainError('The quantity lost is above 0', 422);
      if (q3(quantity - c.short) > 0) throw new DomainError(`${qtyText(quantity)} is more than the ${qtyText(c.short)} ${c.unit} short on ${c.receiptNumber}`, 422);
    }
    const note = input.note === undefined ? c.note : String(input.note ?? '').trim() || null;
    if (note && note.length > 1000) throw new DomainError('The note is at most 1,000 characters', 422);
    await ctx.tx.update(lossClaims).set({ quantity: String(quantity), note, updatedAt: new Date() }).where(eq(lossClaims.id, id));
    return this.get(ctx, id);
  }

  /** Submitted: sent to the job worker */
  async submit(ctx: Ctx, id: string) {
    const c = await this.locked(ctx, id);
    if (c.status !== 'draft') throw new DomainError(`Can't submit ${c.number}: it is ${c.statusLabel}`, 409);
    await ctx.tx.update(lossClaims).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(lossClaims.id, id));
    await this.docs.transition(ctx, { id, action: 'submit' });
    return this.get(ctx, id);
  }

  /** Settled: how it ended (recovered, replaced or waived) and a note (the debit note's number, what came back) */
  async settle(ctx: Ctx, id: string, input: { outcome?: string | null; note?: string | null }) {
    const c = await this.locked(ctx, id);
    if (c.status !== 'submitted') throw new DomainError(`Can't settle ${c.number}: it is ${c.statusLabel} (a claim is settled once submitted)`, 409);
    const outcome = String(input.outcome ?? '') as LossOutcome;
    if (!LOSS_OUTCOMES.includes(outcome)) throw new DomainError(`How it ended: ${LOSS_OUTCOMES.map((o) => OUTCOME_WORDS[o]).join(', ')}`, 422);
    const note = String(input.note ?? '').trim() || null;
    if (outcome !== 'waived' && !note) throw new DomainError(outcome === 'recovered' ? 'Say how it was recovered (the debit note\'s number)' : 'Say what the job worker replaced', 422);
    if (outcome === 'waived' && (note?.length ?? 0) < MIN_REASON) throw new DomainError(`Say why it is waived (at least ${MIN_REASON} characters)`, 422);
    if (note && note.length > 1000) throw new DomainError('The note is at most 1,000 characters', 422);
    await ctx.tx.update(lossClaims).set({ outcome, outcomeNote: note, settledAt: new Date(), updatedAt: new Date() }).where(eq(lossClaims.id, id));
    await this.docs.transition(ctx, { id, action: 'settle' });
    return this.get(ctx, id);
  }

  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    const c = await this.locked(ctx, id);
    if (c.status === 'cancelled') throw new DomainError(`${c.number} is already cancelled`, 409);
    if (c.status === 'settled') throw new DomainError(`${c.number} is settled: it stays as it ended`, 409);
    await ctx.tx.update(lossClaims).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(lossClaims.id, id));
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [r] = await ctx.tx.select().from(lossClaims).where(eq(lossClaims.id, id)).limit(1);
    if (!r) throw new DomainError('Loss Claim not found', 404);
    const kinds = await this.opTypes.catalogue(ctx);
    const [x] = (await ctx.tx.execute<{ receipt: string; receipt_date: string | null; challan: string; sco: string | null; supplier: string; opc: string; operation: string; unit: string; job: string; short: string }>(sql`
      select rd.number as receipt, sr.posting_date::text as receipt_date, cd.number as challan, sd.number as sco, s.name as supplier, od.number as opc, o.operation, o.unit_in as unit, jd.number as job,
        (select i.short_qty from subcontracting_receipt_items i where i.receipt_id = l.receipt_id and i.challan_id = l.challan_id) as short
      from loss_claims l join documents rd on rd.id = l.receipt_id join subcontracting_receipts sr on sr.id = l.receipt_id join documents cd on cd.id = l.challan_id
      left join documents sd on sd.id = l.sco_id join suppliers s on s.id = l.supplier_id join operation_cards o on o.id = l.opc_id join documents od on od.id = o.id join documents jd on jd.id = l.card_id
      where l.id = ${id}`)).rows;
    return {
      id, number: doc.label, status: doc.status, statusLabel: WORDS[doc.status] ?? doc.status, companyId: r.companyId, plantId: r.plantId,
      receiptId: r.receiptId, receiptNumber: x.receipt, receiptDate: x.receipt_date, challanId: r.challanId, challanNumber: x.challan, scoId: r.scoId, scoNumber: x.sco,
      supplierId: r.supplierId, supplierName: x.supplier, opcId: r.opcId, opcNumber: x.opc, operation: kinds.label(x.operation), unit: x.unit, cardId: r.cardId, jobNumber: x.job,
      short: Number(x.short), quantity: Number(r.quantity), note: r.note, outcome: r.outcome, outcomeLabel: r.outcome ? OUTCOME_WORDS[r.outcome] : null, outcomeNote: r.outcomeNote,
      submittedAt: r.submittedAt, settledAt: r.settledAt, cancelledAt: r.cancelledAt, cancelReason: r.cancelReason, createdAt: r.createdAt,
    };
  }

  /** The list (by status, newest first) */
  async list(ctx: Ctx, input: { plantIds: string[]; statuses?: string[]; q?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.max(1, Math.floor(input.limit ?? 25));
    if (!input.plantIds.length) return { data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: false } };
    const like = input.q?.trim() ? likeText(input.q.trim()) : null;
    const where = sql`l.plant_id in ${input.plantIds} ${input.statuses?.length ? sql`and d.status in ${input.statuses}` : sql``}
      ${like ? sql`and (d.number ilike ${like} or s.name ilike ${like} or jd.number ilike ${like} or rd.number ilike ${like})` : sql``}`;
    const from = sql`from loss_claims l join documents d on d.id = l.id join suppliers s on s.id = l.supplier_id join documents jd on jd.id = l.card_id join documents rd on rd.id = l.receipt_id`;
    const [{ total }] = (await ctx.tx.execute<{ total: number }>(sql`select count(*)::int as total ${from} where ${where}`)).rows;
    const ids = (await ctx.tx.execute<{ id: string }>(sql`select l.id ${from} where ${where} order by d.created_at desc limit ${limit} offset ${(page - 1) * limit}`)).rows;
    const data = await Promise.all(ids.map((r) => this.get(ctx, r.id)));
    const totalPages = Math.ceil(total / limit);
    return { data, pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 } };
  }

  /** A receipt's rows lost and their claims (the receipt page's button) */
  async ofReceipt(ctx: Ctx, receiptId: string) {
    return (await ctx.tx.execute<{ challan_id: string; short: string; claim_id: string | null; claim: string | null; claim_status: string | null }>(sql`
      select i.challan_id, i.short_qty as short, l.id as claim_id, d.number as claim, d.status as claim_status
      from subcontracting_receipt_items i
      left join lateral (select l.id from loss_claims l join documents x on x.id = l.id where l.receipt_id = i.receipt_id and l.challan_id = i.challan_id and x.status <> 'cancelled' limit 1) l on true
      left join documents d on d.id = l.id
      where i.receipt_id = ${receiptId} and i.short_qty > 0 order by i.line_no`)).rows
      .map((r) => ({ challanId: r.challan_id, short: Number(r.short), claimId: r.claim_id, claimNumber: r.claim, claimStatus: r.claim_status }));
  }
}
