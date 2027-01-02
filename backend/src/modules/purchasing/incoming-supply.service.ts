import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { supplyMoves } from '../../db/schema';
import { localToday } from '../../common/local-dates';
import { activeReasonsOf, reasonIdOf } from '../masters/reason-views';
import { MrService } from '../stock/mr.service';
import { ProcurementQuantitiesService } from './procurement-quantities.service';
import { OPEN_PO } from './domain/open-statuses';

const q3 = (n: number) => Math.round(n * 1000) / 1000;
const MR = 'MR';
/** The setting (owner 2026-11-23): how many days ahead Review › Stock ▸ looks for incoming material */
export const COMING_IN_DAYS = 'purchasing.coming_in_days';
/** The right to take incoming material from a job needed no later and no less urgent than this one */
export const SUPPLY_REASSIGN = 'supply_reassign';
/** The event the other job's requester is told by (notifications: document_owner) */
export const SUPPLY_TAKEN = 'MR.supply_taken';
const URGENCY_RANK: Record<string, number> = { normal: 0, high: 1, critical: 2 };

/** Who an incoming PO line's part is for: a job's MR line, or free (bought for stock) */
export interface IncomingPart {
  poLineId: string; poId: string; poNumber: string | null; dueOn: string | null; itemId: string;
  /** The MR line it is promised to (none: free) and whether that is this line */
  holderLineId: string | null; mine: boolean; free: boolean;
  holder: { mrId: string; mrNumber: string | null; job: string | null; needBy: string | null; urgency: string } | null;
  quantity: number;
  /** This line's need is earlier or more urgent than the holder's: taken with a reason, no special right */
  moreUrgent: boolean;
  /** Its PO's delivery date has passed */
  late: boolean;
}

/**
 * Incoming material for an urgent job (owner 2026-11-23, Review › Stock ▸ "Coming in"): the open PO lines of a line's
 * item at its MR's plant due within the setting's days, split by who each part is promised to (a job's MR line, an
 * earlier taker, or free). Taking a part for this line never changes the PO the supplier holds: a supply move says how
 * much of the PO line now counts for this line, the first goods to arrive being its own. The job it was promised to
 * goes short by that much (its To RFQ grows) and its requester is told
 */
@Injectable()
export class IncomingSupplyService {
  constructor(
    private readonly mrs: MrService,
    private readonly quantities: ProcurementQuantitiesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /** The parts of the incoming PO lines of a line's item, due within the days set (none for a line of another kind) */
  async forLine(ctx: Ctx, mrId: string, lineId: string) {
    const mr = await this.mrs.get(ctx, mrId);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    const days = (await this.settings.get<number>(ctx, COMING_IN_DAYS, { companyId: mr.companyId, plantId: mr.plantId })).value ?? 7;
    const [co] = (await ctx.tx.execute<{ time_zone: string }>(sql`select time_zone from companies where id = ${mr.companyId}`)).rows;
    const today = localToday(co?.time_zone ?? 'UTC');
    const until = new Date(Date.parse(`${today}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
    const rows = (await ctx.tx.execute<{ po_line_id: string; po_id: string; number: string | null; due_on: string | null; base: string | null; base_job_line: boolean; open: string; received: string }>(sql`
      select l.id as po_line_id, l.po_id, d.number, coalesce(l.delivery_date, p.delivery_date)::text as due_on, l.mr_line_id as base,
        coalesce(m.mr_type in ('job', 'supplementary') or (m.mr_type = 'reorder' and ml.parent_line_id is not null), false) as base_job_line,
        greatest(0, l.quantity_stock - l.received_stock - l.closed_short_stock) as open, l.received_stock as received
      from po_lines l join purchase_orders p on p.id = l.po_id join documents d on d.id = p.id
      left join mr_lines ml on ml.id = l.mr_line_id left join material_requisitions m on m.id = ml.mr_id
      where p.plant_id = ${mr.plantId} and l.item_id = ${line.itemId} and d.status in ${OPEN_PO}
        and l.status not in ('cancelled', 'closed_short') and l.quantity_stock - l.received_stock - l.closed_short_stock > 0
        and (coalesce(l.delivery_date, p.delivery_date) is null or coalesce(l.delivery_date, p.delivery_date) <= ${until}::date)
      order by coalesce(l.delivery_date, p.delivery_date) nulls last, d.number`)).rows;
    if (!rows.length) return { days, parts: [] as IncomingPart[] };
    const splits = await this.quantities.movedSplits(ctx, [...new Set(rows.map((r) => r.base).filter(Boolean) as string[]), lineId]);
    const moves = (await ctx.tx.execute<{ po_line_id: string; to_line_id: string; quantity: string }>(sql`
      select po_line_id, to_line_id, quantity from supply_moves where undone_at is null and po_line_id in ${rows.map((r) => r.po_line_id)} order by created_at, id`)).rows;
    const parts: { row: (typeof rows)[number]; holderLineId: string | null; quantity: number; free: boolean }[] = [];
    for (const r of rows) {
      const open = Number(r.open);
      // The takers' open parts (each taker's share still to come), then the PO line's own line or free
      const takers = moves.filter((m) => m.po_line_id === r.po_line_id);
      let taken = 0;
      for (const t of takers) {
        const sp = splits.find((x) => x.poLineId === r.po_line_id && x.toLineId === t.to_line_id);
        const o = sp ? sp.open : 0;
        if (o > 0) parts.push({ row: r, holderLineId: t.to_line_id, quantity: q3(o), free: false });
        taken += o;
      }
      const rest = q3(Math.max(0, open - taken));
      if (rest > 0) parts.push({ row: r, holderLineId: r.base_job_line ? r.base : null, quantity: rest, free: !r.base_job_line });
    }
    // The holders' MRs: number, job, need date, urgency
    const holderIds = [...new Set(parts.map((p) => p.holderLineId).filter(Boolean) as string[])];
    const heads = holderIds.length ? (await ctx.tx.execute<{ line_id: string; mr_id: string; number: string | null; job: string | null; need_by: string | null; urgency: string }>(sql`
      select l.id as line_id, m.id as mr_id, d.number, (select jd.number from documents jd where jd.id = m.job_doc_id) as job, m.required_by::text as need_by, m.urgency
      from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id where l.id in ${holderIds}`)).rows : [];
    const mine = { needBy: mr.requiredBy ? String(mr.requiredBy).slice(0, 10) : null, urgency: (mr as { urgency?: string }).urgency ?? 'normal' };
    return {
      days,
      parts: parts.map((p): IncomingPart => {
        const h = heads.find((x) => x.line_id === p.holderLineId);
        const holder = h ? { mrId: h.mr_id, mrNumber: h.number, job: h.job, needBy: h.need_by, urgency: h.urgency } : null;
        return {
          poLineId: p.row.po_line_id, poId: p.row.po_id, poNumber: p.row.number, dueOn: p.row.due_on, itemId: line.itemId, holderLineId: p.holderLineId, mine: p.holderLineId === lineId,
          free: p.free, holder, quantity: p.quantity, moreUrgent: !!holder && this.moreUrgent(mine, holder), late: !!p.row.due_on && p.row.due_on < today,
        };
      }),
    };
  }

  /** Needed earlier than the holder (its need date later or none), or more urgent */
  private moreUrgent(mine: { needBy: string | null; urgency: string }, other: { needBy: string | null; urgency: string }) {
    if ((URGENCY_RANK[mine.urgency] ?? 0) > (URGENCY_RANK[other.urgency] ?? 0)) return true;
    if ((URGENCY_RANK[mine.urgency] ?? 0) < (URGENCY_RANK[other.urgency] ?? 0)) return false;
    return !!mine.needBy && (!other.needBy || mine.needBy < other.needBy);
  }

  /**
   * Take part of an incoming PO line for this line. Free material: taken. Promised to another job: with a reason
   * (Master › Reasons › Incoming material taken), and only when this job is needed earlier or is more urgent, or by
   * someone with the right supply_reassign. Never more than that part, never more than this line still lacks
   */
  async take(ctx: Ctx, actor: Principal, mrId: string, lineId: string, input: { poLineId?: unknown; holderLineId?: unknown; quantity?: unknown; reasonId?: unknown; note?: unknown }) {
    const mr = await this.mrs.get(ctx, mrId);
    assertCan(actor, 'materialRequisition_approve', { companyId: mr.companyId, plantId: mr.plantId }, `take incoming material for ${mr.number}`);
    if (!['pending_approval', 'under_review', 'approved'].includes(mr.status)) throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: incoming material is taken while it is reviewed or approved`, 409);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    if (line.decision === 'rejected') throw new DomainError(`${line.itemName} is rejected: nothing to take for it`, 409);
    const q = typeof input.quantity === 'string' && input.quantity.trim() ? Number(input.quantity) : input.quantity;
    if (!(typeof q === 'number' && Number.isFinite(q) && q > 0)) throw new DomainError(`${line.itemName}: the quantity to take is a number more than 0`, 422);
    const quantity = q3(q);
    const { parts } = await this.forLine(ctx, mrId, lineId);
    const holder = input.holderLineId ? String(input.holderLineId) : null;
    const part = parts.find((p) => p.poLineId === input.poLineId && (p.holderLineId ?? null) === holder && !p.mine);
    if (!part) throw new DomainError(`${line.itemName}: that incoming material is not coming within the days set, or is this line's already (reload)`, 409);
    if (quantity > part.quantity + 1e-9) throw new DomainError(`${line.itemName}: only ${part.quantity} ${line.uom} of ${part.poNumber ?? 'that PO'} is ${part.free ? 'free' : `promised to ${part.holder?.job ?? part.holder?.mrNumber}`}, not ${quantity}`, 409);
    // No more than this line still lacks: what it needs less what it holds and what is being bought for it
    const f = (await this.mrs.figures(ctx, mrId)).find((x) => x.lineId === lineId)?.figures;
    const lacks = q3(Math.max(0, (f?.stillToIssue ?? line.stillToIssue) - (f?.reserved ?? 0) - (f?.inRfq ?? 0) - (f?.onOrder ?? 0)));
    if (quantity > lacks + 1e-9) throw new DomainError(`${line.itemName} lacks only ${lacks} ${line.uom} (what it holds and what is being bought for it counted): take no more than that`, 409);
    // Another job's: why, and the urgency rule or the right
    let reason: string | null = null;
    let reasonId: string | null = null;
    let note: string | null = null;
    if (!part.free) {
      const reasons = await activeReasonsOf(ctx, 'supply_reassign');
      const chosen = reasons.find((r) => r.code === String(input.reasonId ?? '').toLowerCase());
      const typed = typeof input.note === 'string' ? input.note.trim() : '';
      if (!chosen) throw new DomainError(`${line.itemName}: say why it is taken from ${part.holder?.job ?? part.holder?.mrNumber} (${reasons.map((r) => r.label).join(', ')})`, 422);
      if (chosen.needsNote && typed.length < 3) throw new DomainError(`${line.itemName}: "${chosen.label}" needs a note`, 422);
      reason = chosen.needsNote ? typed : typed ? `${chosen.label}: ${typed}` : chosen.label;
      // Kept by the reason's id and the note typed (the words above go to the history and the holder's message)
      reasonId = await reasonIdOf(ctx, 'supply_reassign', chosen.code);
      note = typed || null;
      if (!part.moreUrgent && !can(actor, SUPPLY_REASSIGN, { companyId: mr.companyId, plantId: mr.plantId })) {
        throw new DomainError(`${part.holder?.job ?? part.holder?.mrNumber} is needed ${part.holder?.needBy ? `by ${part.holder.needBy}` : 'as early'} (${part.holder?.urgency}): this job is not more urgent, so taking it needs the right ${SUPPLY_REASSIGN}`, 403);
      }
    }
    // An earlier taker's part: its move gives that much back first
    if (holder && part.holderLineId && part.holderLineId !== (await this.baseOf(ctx, part.poLineId))) {
      const [had] = await ctx.tx.select().from(supplyMoves).where(and(eq(supplyMoves.poLineId, part.poLineId), eq(supplyMoves.toLineId, holder), isNull(supplyMoves.undoneAt))).limit(1);
      if (had) {
        const left = q3(Number(had.quantity) - quantity);
        if (left > 0) await ctx.tx.update(supplyMoves).set({ quantity: String(left) }).where(eq(supplyMoves.id, had.id));
        else await ctx.tx.update(supplyMoves).set({ undoneAt: new Date() }).where(eq(supplyMoves.id, had.id));
      }
    }
    await ctx.tx.insert(supplyMoves).values({ tenantId: ctx.tenantId, poLineId: part.poLineId, fromLineId: part.holderLineId, toLineId: lineId, quantity: String(quantity), reasonId, note, createdBy: ctx.userId });
    const what = `${quantity} ${line.uom} ${line.itemName} of ${part.poNumber ?? 'a draft PO'}${part.dueOn ? ` (due ${part.dueOn})` : ''}`;
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', reason, changes: [{ field: `line ${line.lineNo} ${line.itemName}: incoming`, from: part.free ? 'free' : `for ${part.holder?.job ?? part.holder?.mrNumber}`, to: `${what} for this job` }] });
    if (part.holder) {
      await this.audit.record(ctx, { docType: MR, docId: part.holder.mrId, action: 'update', reason, changes: [{ field: `${line.itemName}: incoming`, from: `${what} for this job`, to: `taken for ${mr.number}${(await this.jobOf(ctx, mr.jobDocId)) ? ` (${await this.jobOf(ctx, mr.jobDocId)})` : ''}: bought again` }] });
      await this.outbox.publish(ctx, {
        type: SUPPLY_TAKEN, docType: MR, docId: part.holder.mrId,
        payload: { message: `${what}, coming for ${part.holder.job ?? part.holder.mrNumber}, was taken for ${(await this.jobOf(ctx, mr.jobDocId)) ?? mr.number}${reason ? ` (${reason})` : ''}: it is to be bought again`, actor: actor.userId },
      });
    }
    return this.forLine(ctx, mrId, lineId);
  }

  private async baseOf(ctx: Ctx, poLineId: string) {
    const [r] = (await ctx.tx.execute<{ base: string | null }>(sql`select mr_line_id as base from po_lines where id = ${poLineId}`)).rows;
    return r?.base ?? null;
  }

  private async jobOf(ctx: Ctx, jobDocId: string | null) {
    if (!jobDocId) return null;
    const [r] = (await ctx.tx.execute<{ number: string | null }>(sql`select number from documents where id = ${jobDocId}`)).rows;
    return r?.number ?? null;
  }
}
