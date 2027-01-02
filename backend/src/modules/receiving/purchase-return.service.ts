import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { priceTaxableLines, round2 } from '../../core/money/gst-engine';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { companies, documents, grns, items, mrLines, outboxEvents, plants, poLines, purchaseReturnLines, purchaseReturns, storageLocations, suppliers } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { assertOffered, reasonCodeSql, reasonIdOf } from '../masters/reason-views';
import { CHARGES_GST, CHARGES_LINE, DebitNoteService, HANDLING_LINE } from './debit-note.service';
import { chargesOn } from '../purchasing/domain/landed-cost';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { openOnLine } from '../purchasing/domain/po-receipt-rules';
import { NOT_POSTED } from './domain/receiving-rules';
import { allocateReplacements, checkRetest, checkReview, checkSettlement, inBlocked, SETTLEMENTS, owed, ReturnLineState, ReviewLineInput, SettlementLineInput, SettlementPart, toReturn } from './domain/return-rules';
import { MrService } from '../stock/mr.service';
import { PoService } from '../purchasing/po.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import type { BlockedLot, HeldForReturns } from '../stock/return-hold-hooks';

export const PRET = 'PR';
/**
 * The mailer's events of a return (the current app's return emails, without its supplier link: staff record the
 * supplier's choice). PR.send (the lifecycle's) with { via, email, note }: emailed when via is 'email'; PR.resend
 * { email }: the notice again ("Email again"); PR.reviewed { sentBefore, summary, toReturn }: a review, told to the
 * supplier (when it was sent) where its notice reached it; PR.replacement_reminder { email }: the replacement is due
 */
export const PR_RESEND = 'PR.resend';
export const PR_REVIEWED = 'PR.reviewed';
export const PR_REPLACEMENT_REMINDER = 'PR.replacement_reminder';
/** A replacement reminder by hand is refused within this time of the last one (the current app's 10 minutes) */
export const REMINDER_GAP_MS = 10 * 60 * 1000;
const RESOLVE = 'purchaseReturn_resolve';
const UPDATE = 'purchaseReturn_update';
const SEND_VIA = ['email', 'manual'];
const given = (v: unknown) => v !== undefined && v !== null && v !== '';
/**
 * How a return is sent: `via`, or `sendVia` (the current screens' field name, owner decision 2026-10-31), with the
 * same values; email when neither says. Both given and different: refused, nothing is guessed
 */
export const sendViaOf = (input: { via?: unknown; sendVia?: unknown }): unknown => {
  if (given(input.via) && given(input.sendVia) && input.via !== input.sendVia) {
    throw new DomainError(`via "${String(input.via)}" and sendVia "${String(input.sendVia)}" differ: say once how the return is sent (email or manual)`, 422);
  }
  return given(input.via) ? input.via : given(input.sendVia) ? input.sendVia : 'email';
};
/** GRN statuses whose lines still claim their PO line's open quantity (received, not yet checked): receiving's one list */
export const OPEN_GRN = NOT_POSTED;
const label = (s: string) => s.replace(/_/g, ' ');
const q3 = (v: number) => roundTo(v, 3);

export interface RejectedLine { grnLineId: string; poLineId: string; itemId: string; rejected: number; rejectedQty?: number; reason: string; keepBatch: string }

/**
 * A part of a return line's goods in the PO line's unit (SAP: the order unit on the PO and the debit memo; splits of
 * blocked stock are base-unit postings): the part that finishes the line takes all of its rejected quantity not yet
 * settled, so a whole rejection debited is the quantity rejected at QC (50 Kg exactly); a part of it, its share by the
 * line's own ratio
 */
const orderPartOf = (l: { rejected: number; rejectedQty: number; settledQty: number; settledStock: number; orderDecimals: number }, stockPart: number): number => {
  if (!(stockPart > 0)) return 0;
  if (q3(l.settledStock + stockPart - l.rejected) >= 0) return Math.max(0, q3(l.rejectedQty - l.settledQty));
  return l.rejected > 0 ? roundTo((stockPart * l.rejectedQty) / l.rejected, l.orderDecimals) : 0;
};

/**
 * The supplier's decision as staff record it. The debit note's charges (owner decision 2026-10-31): its "Freight and
 * charges on rejected goods" line is the PO's charges on those goods unless whoever raises it says another amount
 * (chargesAmount, with chargesReason when it differs from that proposal) or leaves it out (leaveOutCharges with
 * leaveOutReason); an "Unloading / handling on rejected goods" line may be added (handlingAmount). The current screens'
 * recoveredCharges { freight, unloading } say the same
 */
export interface DecisionInput {
  decision?: string;
  lines?: SettlementLineInput[] | null;
  promisedDate?: string | null;
  remarks?: string | null;
  leaveOutCharges?: boolean | null;
  leaveOutReason?: string | null;
  chargesAmount?: number | null;
  chargesReason?: string | null;
  handlingAmount?: number | null;
  recoveredCharges?: { freight?: unknown; unloading?: unknown } | null;
}

/** The most a charge line of a debit note may be (the current app's 1,00,00,000) */
const MAX_CHARGE = 1e7;
const chargeOf = (value: unknown, what: string): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (!(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_CHARGE)) throw new DomainError(`${what} is an amount from 0 to ${MAX_CHARGE}`, 422);
  return round2(value);
};

/** The charges asked for the debit note, checked: the freight line's amount (none: the proposal) and why, the handling line */
const chargesAsked = (input: DecisionInput) => {
  const rc = input.recoveredCharges;
  if (rc !== undefined && rc !== null && typeof rc !== 'object') throw new DomainError('recoveredCharges is { freight, unloading }', 422);
  if (rc && (input.chargesAmount !== undefined || input.handlingAmount !== undefined)) throw new DomainError('Give the charges as chargesAmount / handlingAmount or as recoveredCharges, not both', 422);
  const amount = chargeOf(rc ? rc.freight : input.chargesAmount, `"${CHARGES_LINE}"`);
  const handling = chargeOf(rc ? rc.unloading : input.handlingAmount, `"${HANDLING_LINE}"`) ?? 0;
  if (input.chargesReason !== undefined && input.chargesReason !== null && typeof input.chargesReason !== 'string') throw new DomainError('chargesReason is text', 422);
  const reason = typeof input.chargesReason === 'string' && input.chargesReason.trim() ? input.chargesReason.trim() : null;
  if (reason && reason.length > 500) throw new DomainError('chargesReason is at most 500 characters', 422);
  return { amount, reason, handling };
};

/** Leaving the charges out, checked: true with a reason of at least MIN_REASON characters; a reason alone leaves nothing out */
const leaveOutOf = (input: DecisionInput): { reason: string } | null => {
  const reason = typeof input.leaveOutReason === 'string' ? input.leaveOutReason.trim() : '';
  if (input.leaveOutCharges !== undefined && input.leaveOutCharges !== null && typeof input.leaveOutCharges !== 'boolean') throw new DomainError('leaveOutCharges is true or false', 422);
  if (!input.leaveOutCharges) {
    if (reason) throw new DomainError('A reason to leave the freight and charges out is given only with leaveOutCharges: true', 422);
    return null;
  }
  if (reason.length < MIN_REASON) throw new DomainError(`Give the reason to leave the freight and charges out of the debit note (at least ${MIN_REASON} characters)`, 422);
  return { reason };
};

/**
 * Purchase returns: the goods a QC rejected (SAP: blocked stock + return delivery; Dynamics 365: return order), as
 * agreed for the current app. Made by the QC (draft); a manager reviews each line first (keep: blocked → usable at
 * the value it entered, counts as received; retest: QC checks again, only before sending; scrap: written off, the PO
 * line closed short for it; the rest is returned); sent to the supplier (recorded as sent by hand); the supplier's
 * decision, for the whole return or split per line (replacement: stays open on the PO, the next deliveries replace
 * it, counting last; debit note: the PO line closed short, a debit note with the PO's freight and charges on those
 * goods, unless left out with the reason, and a NEW re-order MR for the job, the original MR untouched); the goods go
 * back out of blocked stock once. It closes when it is finished: the goods back
 * with the supplier, the debit note settled and the replacements in; or when nothing is left to return. The supplier
 * is emailed the return (sent by email; again by hand), what a review changed after that, and replacement reminders.
 */
@Injectable()
export class PurchaseReturnService {
  constructor(
    private readonly docs: DocumentService,
    private readonly pos: PoService,
    private readonly ledger: StockLedgerService,
    private readonly debitNotes: DebitNoteService,
    private readonly mrs: MrService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The PO's freight, packing and other charges that belong to these goods (stock units of its lines), shared as the
   * PO's landed cost shares them (by taxable value), for the debit note (owner decision 2026-10-31)
   */
  private chargesOf(po: Awaited<ReturnType<PoService['get']>>, taken: { poLineId: string; quantity: number }[]): number {
    const live = po.lines.filter((l) => l.status !== 'cancelled');
    return chargesOn(
      live.map((l) => ({ quantity: l.quantityStock, taxable: l.taxableAmount })),
      roundTo(po.freightCharges + po.packingCharges + po.otherCharges, 2),
      live.map((l) => taken.filter((x) => x.poLineId === l.id).reduce((t, x) => t + x.quantity, 0)),
    );
  }

  /**
   * What a debit note raised now would carry as its "Freight and charges on rejected goods" line (for the decision
   * screen, which may leave it out): the PO's charges on what is still owed and the PO still waits for, at the
   * setting's GST %
   */
  async debitNoteCharges(ctx: Ctx, prId: string) {
    const pr = await this.get(ctx, prId);
    const po = await this.pos.get(ctx, pr.poId);
    const taken = pr.lines.filter((l) => l.owed > 0).map((l) => {
      const pl = po.lines.find((x) => x.id === l.poLineId) as (typeof po.lines)[number];
      return { poLineId: pl.id, quantity: Math.min(l.owed, openOnLine(pl, 0)) };
    });
    const gstPercent = (await this.settings.get<number>(ctx, CHARGES_GST, { companyId: pr.companyId, plantId: pr.plantId })).value;
    // The proposal: whoever raises the debit note may charge another amount (with the reason) and add the unloading
    return {
      amount: this.chargesOf(po, taken), gstPercent, poCharges: roundTo(po.freightCharges + po.packingCharges + po.otherCharges, 2),
      description: CHARGES_LINE, editable: true, handling: { description: HANDLING_LINE, amount: 0 },
    };
  }

  /** Where a return's emails go: the supplier master's email, else its contact's (the current app's) */
  private async supplierEmail(ctx: Ctx, pr: { supplierId: string; supplierName: string }): Promise<string> {
    const [s] = await ctx.tx.select({ email: suppliers.email, contactEmail: suppliers.contactEmail }).from(suppliers).where(eq(suppliers.id, pr.supplierId));
    const email = (s?.email || s?.contactEmail || '').trim();
    if (!email) throw new DomainError(`${pr.supplierName} has no email address in the supplier master`, 422);
    return email;
  }

  /** Made by a QC that rejected goods (in its transaction): priced at the PO lines' taxable value per stock unit */
  async createFromQc(ctx: Ctx, input: {
    grn: { id: string; number: string; companyId: string; plantId: string; poId: string; supplierId: string; storageLocationId: string };
    seq: number; rejectLocationId: string; blockedBatch: string; lines: RejectedLine[];
  }) {
    const po = await this.pos.get(ctx, input.grn.poId);
    const units = await unitsOf(ctx);
    const lines = input.lines.map((l) => {
      const pl = po.lines.find((x) => x.id === l.poLineId) as (typeof po.lines)[number];
      const unitValue = roundTo(pl.taxableAmount / pl.quantityStock, 6);
      const rejectedQty = l.rejectedQty ?? units.round(l.rejected / pl.factor, pl.uom);
      // Per unit of the PO line: its taxable value per stock unit × its own stock units per unit (1872 sheets ÷ 300 Kg)
      return { ...l, rejectedQty, unitValue, orderUnitValue: roundTo((unitValue * pl.quantityStock) / pl.quantity, 4), gstPercent: pl.gstPercent };
    });
    // Valued in the PO's unit at its price (50 Kg × the Kg's value), as its debit note would bill it
    const money = this.price(lines.map((l) => ({ quantity: l.rejectedQty, unitValue: l.orderUnitValue, gstPercent: l.gstPercent })), po.isInterState);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: PRET, companyId: input.grn.companyId, plantId: input.grn.plantId, from: { id: input.grn.id, relation: 'rejected_goods' } });
    await ctx.tx.insert(purchaseReturns).values({
      id, tenantId: ctx.tenantId, companyId: input.grn.companyId, plantId: input.grn.plantId, grnId: input.grn.id, poId: input.grn.poId, supplierId: input.grn.supplierId,
      raisedSeq: input.seq, isInterState: po.isInterState, ...money, createdBy: ctx.userId,
    });
    // The QC's reject reasons, by their ids
    const reasonIds = new Map<string, string>();
    for (const code of new Set(lines.map((l) => l.reason))) reasonIds.set(code, await reasonIdOf(ctx, 'grn_reject', code));
    await ctx.tx.insert(purchaseReturnLines).values(lines.map((l, i) => ({
      tenantId: ctx.tenantId, returnId: id, lineNo: i + 1, grnLineId: l.grnLineId, poLineId: l.poLineId, itemId: l.itemId, rejectedStock: String(l.rejected), rejectedQty: String(l.rejectedQty),
      rejectionReasonId: reasonIds.get(l.reason) as string, unitValue: String(l.unitValue), gstPercent: String(l.gstPercent), blockedLocationId: input.rejectLocationId, blockedBatch: input.blockedBatch,
      keepLocationId: input.grn.storageLocationId, keepBatch: l.keepBatch,
    })));
    // Its lines' HSN codes: their PO lines' (as the PO went out), else the items'
    await ctx.tx.execute(sql`update purchase_return_lines r set hsn_code = coalesce(p.hsn_code, i.hsn_code) from po_lines p, items i where r.return_id = ${id} and p.id = r.po_line_id and i.id = r.item_id`);
    return id;
  }

  /** Amounts of what is (still) to go back, at the receipt values: the GST engine, as the PO */
  private price(lines: { quantity: number; unitValue: number; gstPercent: number }[], isInterState: boolean) {
    const m = priceTaxableLines(lines.map((l) => ({ amount: round2(l.quantity * l.unitValue), gstPercent: l.gstPercent })), { isInterState });
    return { taxableAmount: String(m.subtotal), cgstAmount: String(m.cgstAmount), sgstAmount: String(m.sgstAmount), igstAmount: String(m.igstAmount), totalAmount: String(m.totalAmount) };
  }

  /**
   * How much of each return line of a PO the supplier's later deliveries replaced (stock units), worked out every
   * time from the QC'd deliveries ("replacement counts last"), never stored
   */
  async replacements(ctx: Ctx, poId: string): Promise<Map<string, number>> {
    const po = await this.pos.get(ctx, poId);
    const deliveries = await ctx.tx.execute<{ po_line_id: string; seq: string; received: string; rejected: string }>(sql`
      select gl.po_line_id, gi.seq, gl.received_stock as received, gil.rejected_stock as rejected
      from grn_inspection_lines gil
      join grn_inspections gi on gi.id = gil.inspection_id
      join grn_lines gl on gl.id = gil.grn_line_id
      join grns g on g.id = gl.grn_id and g.qc_round = gi.round
      join documents d on d.id = g.id
      join po_lines pl on pl.id = gl.po_line_id
      where pl.po_id = ${poId} and d.status = 'qc_done'`);
    const claims = await ctx.tx.select({ l: purchaseReturnLines, raisedSeq: purchaseReturns.raisedSeq }).from(purchaseReturnLines)
      .innerJoin(purchaseReturns, eq(purchaseReturns.id, purchaseReturnLines.returnId)).where(eq(purchaseReturns.poId, poId));
    const out = new Map<string, number>();
    for (const line of po.lines) {
      const mine = claims.filter((c) => c.l.poLineId === line.id);
      if (!mine.length) continue;
      const byReturns = mine.reduce((t, c) => t + Number(c.l.debitedStock) + Number(c.l.scrapClosedStock), 0);
      const got = allocateReplacements({
        ordered: line.quantityStock,
        closedByOthers: Math.max(0, q3(line.closedShortStock - byReturns)),
        received: line.receivedStock,
        closedShort: line.closedShortStock,
        deliveries: deliveries.rows.filter((d) => d.po_line_id === line.id).map((d) => ({ seq: Number(d.seq), received: Number(d.received), rejected: Number(d.rejected) })),
        claims: mine.map((c) => {
          const state = this.stateOf(c.l);
          return { key: c.l.id, raisedSeq: Number(c.raisedSeq), owedBefore: Math.max(0, q3(toReturn(state) - state.debited)) };
        }),
      });
      for (const [k, v] of got) out.set(k, v);
    }
    return out;
  }

  private stateOf(l: typeof purchaseReturnLines.$inferSelect): ReturnLineState {
    return {
      rejected: Number(l.rejectedStock), kept: Number(l.keptStock), retestOpen: Number(l.retestStock), retestPassed: Number(l.retestPassedStock),
      scrapped: Number(l.scrappedStock), returned: Number(l.returnedStock), debited: Number(l.debitedStock),
    };
  }

  /**
   * After a delivery is checked (or a line closed short, goods kept, a decision recorded): returns of the PO waiting
   * for their replacement close once they are finished (closeIfDone), with `reason`
   */
  async settleReplacements(ctx: Ctx, poId: string, reason: string) {
    const waiting = await ctx.tx.select({ id: purchaseReturns.id }).from(purchaseReturns).innerJoin(documents, eq(documents.id, purchaseReturns.id))
      .where(and(eq(purchaseReturns.poId, poId), eq(documents.status, 'replacement_pending')));
    if (!waiting.length) return [];
    const replaced = await this.replacements(ctx, poId);
    const closed = [];
    for (const { id } of waiting) {
      const number = await this.closeIfDone(ctx, id, reason, replaced);
      if (number) closed.push(number);
    }
    return closed;
  }

  /**
   * A return with the supplier's decision is finished (SAP / Dynamics 365: the return delivery and the credit are
   * two steps, both done) when its goods are back with the supplier, its debit note (if any) is settled and nothing
   * is owed any more (the replacements are in). Closed then, with `reason`; returns its number when it closed
   */
  private async closeIfDone(ctx: Ctx, prId: string, reason: string, replaced?: Map<string, number>): Promise<string | null> {
    const pr = await this.get(ctx, prId, replaced);
    if (pr.status !== 'replacement_pending' && pr.status !== 'debit_note_raised') return null;
    if (pr.lines.some((l) => l.owed > 0 || q3(l.toReturn - l.returned) > 0)) return null;
    if (pr.debitNoteStatus && pr.debitNoteStatus !== 'settled') return null;
    await this.close(ctx, prId, reason);
    return pr.number;
  }

  private async close(ctx: Ctx, prId: string, reason: string) {
    await this.docs.transition(ctx, { id: prId, action: 'close', reason });
    await ctx.tx.update(purchaseReturns).set({ closedAt: new Date(), closeReason: reason, updatedAt: new Date() }).where(eq(purchaseReturns.id, prId));
  }

  /** The return and its PO locked, in that order after the PO (every path that moves a return's quantities) */
  private async locked(ctx: Ctx, prId: string) {
    const [head] = await ctx.tx.select({ poId: purchaseReturns.poId }).from(purchaseReturns).where(eq(purchaseReturns.id, prId)).limit(1);
    if (!head) throw new DomainError('Purchase return not found', 404);
    const po = await this.pos.lock(ctx, head.poId);
    await ctx.tx.execute(sql`select id from purchase_returns where id = ${prId} for update`);
    return { po, pr: await this.get(ctx, prId) };
  }

  /** What other GRNs not yet checked still claim on each PO line (stock units), with their numbers */
  private async inOpenGrns(ctx: Ctx, poLineIds: string[]) {
    if (!poLineIds.length) return new Map<string, { quantity: number; numbers: string[] }>();
    const res = await ctx.tx.execute<{ po_line_id: string; q: string; numbers: string }>(sql`
      select gl.po_line_id, sum(gl.received_stock) as q, string_agg(distinct d.number, ', ') as numbers
      from grn_lines gl join documents d on d.id = gl.grn_id
      where gl.po_line_id in ${poLineIds} and d.status in ${OPEN_GRN}
      group by gl.po_line_id`);
    return new Map(res.rows.map((r) => [r.po_line_id, { quantity: Number(r.q), numbers: r.numbers.split(', ') }]));
  }

  /**
   * Kept goods (or goods that passed a retest) count as received: the PO line must still have room for them, after
   * the GRNs still in progress on it
   */
  private async assertRoom(ctx: Ctx, po: Awaited<ReturnType<PoService['get']>>, wanted: Map<string, { lineNo: number; quantity: number }>) {
    const inGrns = await this.inOpenGrns(ctx, [...wanted.keys()]);
    for (const [poLineId, w] of wanted) {
      const pl = po.lines.find((l) => l.id === poLineId) as (typeof po.lines)[number];
      const open = inGrns.get(poLineId);
      const room = openOnLine(pl, open?.quantity ?? 0);
      if (q3(w.quantity - room) > 0) {
        throw new DomainError(`Line ${w.lineNo}: only ${room} ${pl.stockUom} can be kept on ${po.number}${open ? ` (${open.quantity} ${pl.stockUom} are in ${open.numbers.join(', ')}, not checked yet)` : ''}`, 409);
      }
    }
  }

  /**
   * The manager's review of rejected goods, per line: keep (use as is), retest (only before the return is sent),
   * scrap; the rest stays to be returned. Before the supplier decides and before the goods go back
   */
  async review(ctx: Ctx, actor: Principal, prId: string, input: { lines?: ReviewLineInput[]; note?: string; returnAll?: boolean }) {
    const { po, pr } = await this.locked(ctx, prId);
    assertCan(actor, RESOLVE, { companyId: pr.companyId, plantId: pr.plantId }, `review the rejected goods of ${pr.number}`);
    const note = input.note?.trim();
    if (!note) throw new DomainError('Write the review note: why the goods are kept, retested or scrapped', 422);
    if (pr.dispatchDate) throw new DomainError(`The goods of ${pr.number} were already sent back to the supplier (${pr.dispatchDate}): they can't be reviewed any more`, 409);
    if (pr.status !== 'draft' && pr.status !== 'sent') throw new DomainError(`${pr.number} is ${label(pr.status)}: rejected goods are reviewed before the supplier's decision`, 409);
    // Return all: the manager decides nothing is kept, retested or scrapped (ERPNext: a return of the whole rejected
    // quantity). Nothing moves; the decision and its note are kept in the change log
    if (input.returnAll) {
      if (input.lines?.length) throw new DomainError('Return all keeps, retests and scraps nothing: send it without lines', 422);
      const owed = pr.lines.filter((l) => l.owed > 0);
      if (!owed.length) throw new DomainError(`${pr.number} has nothing left to return`, 409);
      await this.audit.record(ctx, {
        docType: PRET, docId: prId, action: 'update', reason: note,
        changes: owed.map((l) => ({ field: `line ${l.lineNo}`, from: null, to: { returnAll: l.owed, uom: l.uom } })),
      });
      return { purchaseReturn: await this.get(ctx, prId), materialDocument: null, discountNote: null };
    }
    const chosen = checkReview(pr.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, decidable: l.owed, uom: l.uom, decimals: l.decimals, unitValue: l.rejected > 0 ? (l.orderUnitValue * l.rejectedQty) / l.rejected : undefined })), input.lines || [], {
      retestAllowed: pr.status === 'draft', retestRefusal: `${pr.number} was already sent to the supplier: a retest is chosen before it is sent (keep or scrap the goods instead, or let them go back)`,
    });
    const keep = new Map<string, { lineNo: number; quantity: number; orderQuantity: number }>();
    for (const [lineId, part] of chosen) {
      const l = pr.lines.find((x) => x.id === lineId) as (typeof pr.lines)[number];
      if (part.keep > 0) keep.set(l.poLineId, { lineNo: l.lineNo, quantity: part.keep, orderQuantity: orderPartOf(l, part.keep) });
    }
    await this.assertRoom(ctx, po, keep);

    const postings = [];
    const changes = [];
    // In the current app's words, for the supplier's update ("100 Sheets Art Card kept (use as is)")
    const summary: string[] = [];
    const scrapClose: { lineId: string; quantity: number; orderQuantity: number; returnLineId: string }[] = [];
    const inGrns = await this.inOpenGrns(ctx, [...chosen.keys()].map((id) => (pr.lines.find((l) => l.id === id) as (typeof pr.lines)[number]).poLineId));
    for (const [lineId, part] of chosen) {
      const l = pr.lines.find((x) => x.id === lineId) as (typeof pr.lines)[number];
      const source = { docType: PRET, lineId: l.id };
      if (part.keep > 0) postings.push({ movementType: 'transfer', itemId: l.itemId, storageLocationId: l.blockedLocationId, batch: l.blockedBatch, stockType: 'blocked', quantity: part.keep, toStorageLocationId: l.keepLocationId, toBatch: l.keepBatch, toStockType: 'unrestricted', source });
      if (part.scrap > 0) {
        postings.push({ movementType: 'scrap', itemId: l.itemId, storageLocationId: l.blockedLocationId, batch: l.blockedBatch, stockType: 'blocked', quantity: part.scrap, source });
        // The PO stops waiting for scrapped goods (never more than it still has open, after GRNs in progress)
        const pl = po.lines.find((x) => x.id === l.poLineId) as (typeof po.lines)[number];
        const close = Math.min(part.scrap, Math.max(0, q3(openOnLine(pl, inGrns.get(l.poLineId)?.quantity ?? 0) - part.keep)));
        const keptQty = keep.get(l.poLineId)?.orderQuantity ?? 0;
        if (close > 0) scrapClose.push({ lineId: l.poLineId, quantity: close, returnLineId: l.id, orderQuantity: orderPartOf({ ...l, settledStock: l.settledStock + part.keep, settledQty: l.settledQty + keptQty }, close) });
      }
      const settled = (part.keep > 0 ? (keep.get(l.poLineId)?.orderQuantity ?? 0) : 0) + (scrapClose.find((c) => c.returnLineId === l.id)?.orderQuantity ?? 0);
      await ctx.tx.update(purchaseReturnLines).set({
        settledQty: sql`${purchaseReturnLines.settledQty} + ${settled}`,
        keptStock: sql`${purchaseReturnLines.keptStock} + ${part.keep}`, retestStock: sql`${purchaseReturnLines.retestStock} + ${part.retest}`,
        scrappedStock: sql`${purchaseReturnLines.scrappedStock} + ${part.scrap}`,
      }).where(eq(purchaseReturnLines.id, lineId));
      changes.push({ field: `line ${l.lineNo}`, from: null, to: { keep: part.keep, retest: part.retest, scrap: part.scrap, ...(part.discount > 0 ? { discount: part.discount } : {}), uom: l.uom } });
      if (part.keep > 0) summary.push(`${part.keep} ${l.uom} ${l.itemName} kept (use as is)`);
      if (part.scrap > 0) summary.push(`${part.scrap} ${l.uom} ${l.itemName} scrapped`);
      if (part.retest > 0) summary.push(`${part.retest} ${l.uom} ${l.itemName} sent to retest`);
    }
    let materialDocument = null;
    if (postings.length) materialDocument = await this.ledger.post(ctx, { lines: postings, reference: { docId: prId }, reason: `${pr.number} review: ${note}` }, { fromDocument: true });
    for (const c of scrapClose) await ctx.tx.update(purchaseReturnLines).set({ scrapClosedStock: sql`${purchaseReturnLines.scrapClosedStock} + ${c.quantity}` }).where(eq(purchaseReturnLines.id, c.returnLineId));
    await this.audit.record(ctx, { docType: PRET, docId: prId, action: 'update', changes, reason: note });
    if (keep.size) await this.pos.receive(ctx, po.id, [...keep].map(([lineId, k]) => ({ lineId, quantity: k.quantity, orderQuantity: k.orderQuantity })), `${pr.number}: rejected goods kept after review`);
    if (scrapClose.length) await this.pos.closeShort(ctx, po.id, scrapClose, `${pr.number}: rejected goods scrapped after review`);
    // The supplier's discount on what is kept: a debit note of its own, settled like any; the stock and the PO stay as they are
    const discounts = [...chosen].filter(([, part]) => part.discount > 0).map(([lineId, part]) => {
      const l = pr.lines.find((x) => x.id === lineId) as (typeof pr.lines)[number];
      return { returnLineId: l.id, poLineId: l.poLineId, itemId: l.itemId, quantity: part.keep, uom: l.uom, amount: part.discount, gstPercent: l.gstPercent };
    });
    const discountNote = discounts.length ? await this.debitNotes.raise(ctx, { returnId: prId, companyId: pr.companyId, plantId: pr.plantId, poId: po.id, supplierId: pr.supplierId, isInterState: pr.isInterState, lines: [], discounts }) : null;
    await this.afterChange(ctx, prId, po.id, 'nothing left to return after review', `${po.number} has everything it ordered after the review of ${pr.number}`);
    const after = await this.get(ctx, prId);
    // The supplier already has the return: told what it is (no longer) asked to take back, where the notice reached it
    await this.outbox.publish(ctx, { type: PR_REVIEWED, docType: PRET, docId: prId, payload: { number: pr.number, sentBefore: pr.status === 'sent', summary, toReturn: after.lines.some((l) => l.toReturn > 0) } });
    return { purchaseReturn: after, materialDocument, discountNote };
  }

  /** Reprice what is still to go back; close when nothing is; returns waiting on the PO may be complete now */
  private async afterChange(ctx: Ctx, prId: string, poId: string, closeReason: string, othersReason: string) {
    const pr = await this.get(ctx, prId);
    await ctx.tx.update(purchaseReturns).set({ ...this.price(pr.lines.map((l) => ({ quantity: orderPartOf(l, l.toReturn), unitValue: l.orderUnitValue, gstPercent: l.gstPercent })), pr.isInterState), updatedAt: new Date() })
      .where(eq(purchaseReturns.id, prId));
    if ((pr.status === 'draft' || pr.status === 'sent') && pr.lines.every((l) => l.toReturn === 0 && l.retestOpen === 0)) await this.close(ctx, prId, closeReason);
    await this.settleReplacements(ctx, poId, othersReason);
  }

  /**
   * The retest result (Quality Check, grn_qc: the person who received the GRN needs grn_qc_own): of each line sent
   * to retest, how much passed (into usable stock at the value it entered, counts as received) and failed (to go back)
   */
  async retestResult(ctx: Ctx, actor: Principal, prId: string, input: { lines?: { lineId: string; passed?: number; failed?: number }[]; note?: string }) {
    const { po, pr } = await this.locked(ctx, prId);
    const org = { companyId: pr.companyId, plantId: pr.plantId };
    assertCan(actor, 'grn_qc', org, `record the retest of ${pr.number}`);
    const [grn] = await ctx.tx.select({ createdBy: grns.createdBy, sentToQcBy: grns.sentToQcBy }).from(grns).where(eq(grns.id, pr.grnId));
    if ([grn.createdBy, grn.sentToQcBy].includes(actor.userId) && !can(actor, 'grn_qc_own', org)) {
      throw new DomainError(`You received ${pr.grnNumber}: recording the retest of its goods needs the right grn_qc_own`, 403);
    }
    if (!pr.lines.some((l) => l.retestOpen > 0)) throw new DomainError(`Nothing of ${pr.number} is waiting for a retest`, 409);
    const results = checkRetest(pr.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, retestOpen: l.retestOpen, uom: l.uom, decimals: l.decimals })), input.lines || []);
    const passed = new Map<string, { lineNo: number; quantity: number; orderQuantity: number }>();
    for (const [lineId, r] of results) {
      const l = pr.lines.find((x) => x.id === lineId) as (typeof pr.lines)[number];
      if (r.passed > 0) passed.set(l.poLineId, { lineNo: l.lineNo, quantity: r.passed, orderQuantity: orderPartOf(l, r.passed) });
    }
    await this.assertRoom(ctx, po, passed);
    const postings = [];
    const changes = [];
    for (const [lineId, r] of results) {
      const l = pr.lines.find((x) => x.id === lineId) as (typeof pr.lines)[number];
      if (r.passed > 0) postings.push({ movementType: 'transfer', itemId: l.itemId, storageLocationId: l.blockedLocationId, batch: l.blockedBatch, stockType: 'blocked', quantity: r.passed, toStorageLocationId: l.keepLocationId, toBatch: l.keepBatch, toStockType: 'unrestricted', source: { docType: PRET, lineId: l.id } });
      await ctx.tx.update(purchaseReturnLines).set({ retestStock: '0', retestPassedStock: sql`${purchaseReturnLines.retestPassedStock} + ${r.passed}`, settledQty: sql`${purchaseReturnLines.settledQty} + ${r.passed > 0 ? (passed.get(l.poLineId)?.orderQuantity ?? 0) : 0}` }).where(eq(purchaseReturnLines.id, lineId));
      changes.push({ field: `line ${l.lineNo} retest`, from: { waiting: l.retestOpen }, to: { passed: r.passed, failed: r.failed, uom: l.uom } });
    }
    let materialDocument = null;
    if (postings.length) materialDocument = await this.ledger.post(ctx, { lines: postings, reference: { docId: prId }, reason: `${pr.number}: passed the retest${input.note?.trim() ? `: ${input.note.trim()}` : ''}` }, { fromDocument: true });
    await this.audit.record(ctx, { docType: PRET, docId: prId, action: 'update', changes, reason: input.note?.trim() || null });
    if (passed.size) await this.pos.receive(ctx, po.id, [...passed].map(([lineId, p]) => ({ lineId, quantity: p.quantity, orderQuantity: p.orderQuantity })), `${pr.number}: rejected goods passed the retest`);
    await this.afterChange(ctx, prId, po.id, 'nothing left to return after the retest', `${po.number} has everything it ordered after the retest of ${pr.number}`);
    return { purchaseReturn: await this.get(ctx, prId), materialDocument };
  }

  /**
   * Sent to the supplier, after its retests are done: by email (the default, as the current app: the return notice to
   * the supplier's email, event PR.send; the supplier answers us and staff record its choice), or recorded as sent by
   * hand (manual). `via` or the current screens' `sendVia` says which (sendViaOf)
   */
  async send(ctx: Ctx, actor: Principal | undefined, prId: string, input: { via?: string; sendVia?: string; note?: string } = {}) {
    const { pr } = await this.locked(ctx, prId);
    if (actor) assertCan(actor, UPDATE, { companyId: pr.companyId, plantId: pr.plantId }, `send ${pr.number}`);
    const via = sendViaOf(input) as string;
    if (!SEND_VIA.includes(via)) throw new DomainError('Send the return by email, or record it as sent by hand (manual)', 422);
    const waiting = pr.lines.filter((l) => l.retestOpen > 0);
    if (waiting.length) throw new DomainError(`Record the retest result of line ${waiting.map((l) => l.lineNo).join(', ')} first: ${pr.number} is sent once its retests are done`, 409);
    const note = input.note?.trim() || null;
    const email = via === 'email' && pr.status === 'draft' ? await this.supplierEmail(ctx, pr) : null;
    await this.docs.transition(ctx, { id: prId, action: 'send', reason: note || undefined, payload: { via, email, note } });
    await ctx.tx.update(purchaseReturns).set({ sentAt: new Date(), sentBy: ctx.userId, sentVia: via, updatedAt: new Date() }).where(eq(purchaseReturns.id, prId));
    return this.get(ctx, prId);
  }

  /** The return notice emailed again (the current app's "Email again"), once it was sent; the return is not changed */
  async resend(ctx: Ctx, actor: Principal, prId: string) {
    const pr = await this.get(ctx, prId);
    assertCan(actor, UPDATE, { companyId: pr.companyId, plantId: pr.plantId }, `email ${pr.number} again`);
    if (!pr.sentAt) throw new DomainError(`Send ${pr.number} to the supplier first`, 409);
    const email = await this.supplierEmail(ctx, pr);
    await this.outbox.publish(ctx, { type: PR_RESEND, docType: PRET, docId: prId, payload: { number: pr.number, email } });
    return { purchaseReturn: pr.number, email };
  }

  /**
   * The supplier reminded of the replacement it agreed to (the current app's remindReplacement): only while the return
   * waits for it, not while its PO is on hold, not again within 10 minutes; to the supplier's email
   */
  async remindReplacement(ctx: Ctx, actor: Principal, prId: string) {
    const { po, pr } = await this.locked(ctx, prId);
    assertCan(actor, UPDATE, { companyId: pr.companyId, plantId: pr.plantId }, `remind the supplier of ${pr.number}`);
    if (pr.status !== 'replacement_pending') throw new DomainError(`${pr.number} is not waiting for a replacement`, 409);
    if (po.onHold) throw new DomainError(`${po.label} is on hold: the supplier is not asked for the replacement until it is resumed`, 409);
    const [last] = await ctx.tx.select({ at: outboxEvents.createdAt }).from(outboxEvents)
      .where(and(eq(outboxEvents.type, PR_REPLACEMENT_REMINDER), eq(outboxEvents.docId, prId), gte(outboxEvents.createdAt, new Date(Date.now() - REMINDER_GAP_MS))))
      .orderBy(desc(outboxEvents.createdAt)).limit(1);
    if (last) throw new DomainError('A reminder was sent a few minutes ago', 409);
    const email = await this.supplierEmail(ctx, pr);
    await this.outbox.publish(ctx, { type: PR_REPLACEMENT_REMINDER, docType: PRET, docId: prId, payload: { number: pr.number, email } });
    return { purchaseReturn: pr.number, email };
  }

  /**
   * The supplier's decision on what the return still owes, recorded by staff: all replaced, all debited, or per line
   * split between the two (lines: [{ lineId, replacement, debitNote }]). Replaced: the quantity stays open on the PO
   * and the next deliveries replace it (counting last). Debited: the PO line is closed short for it, a debit note is
   * raised and a new re-order MR (same job, pointing at the original MR line) buys it again. What the supplier
   * already re-delivered is neither replaced again nor debited. The return closes once the goods are back with the
   * supplier, the debit note is settled and the replacements are in.
   */
  async decide(ctx: Ctx, actor: Principal, prId: string, input: DecisionInput) {
    const { po, pr } = await this.locked(ctx, prId);
    assertCan(actor, RESOLVE, { companyId: pr.companyId, plantId: pr.plantId }, `record the supplier's decision on ${pr.number}`);
    const { kind, parts } = checkSettlement(pr.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, owed: l.owed, uom: l.uom, decimals: l.decimals })), input);
    if (pr.status === 'draft') throw new DomainError(`Send ${pr.number} to the supplier first`, 409);
    if (pr.status !== 'sent') throw new DomainError(pr.decision ? `${pr.number} already has the supplier's decision (${label(pr.decision)})` : `${pr.number} is ${label(pr.status)}`, 409);
    if (pr.lines.some((l) => l.retestOpen > 0)) throw new DomainError(`Part of ${pr.number} is being retested: record the retest result first`, 409);
    // A choice the factory turned off (Master › Reasons › the supplier's decision) is refused
    const chosen = parts.size ? SETTLEMENTS.filter((s) => [...parts.values()].some((p) => (s === 'replacement' ? p.replacement : p.debit) > 0)) : [kind];
    for (const s of chosen) await assertOffered(ctx, 'return_decision', s);
    // The PO's freight and charges on the debited goods go on the debit note, unless whoever raises it leaves them
    // out with the reason (owner decision 2026-10-31)
    const leaveOut = leaveOutOf(input);
    if (leaveOut && !pr.lines.some((l) => (parts.get(l.id)?.debit ?? 0) > 0)) throw new DomainError(`Only a debit note carries the freight and charges: ${pr.number} raises none, so there is nothing to leave out`, 422);
    const asked = chargesAsked(input);
    if (leaveOut && asked.amount !== undefined) throw new DomainError('Leave the freight and charges out (leaveOutCharges) or give their amount (chargesAmount), not both', 422);
    if ((asked.amount !== undefined || asked.handling > 0) && !pr.lines.some((l) => (parts.get(l.id)?.debit ?? 0) > 0)) {
      throw new DomainError(`Only a debit note carries the freight and charges: ${pr.number} raises none`, 422);
    }
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, pr.companyId));
    const today = localToday(company.timeZone);
    let promisedDate: string | null = null;
    if (kind !== 'debit_note' && input.promisedDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.promisedDate) || Number.isNaN(Date.parse(`${input.promisedDate}T00:00:00Z`))) throw new DomainError(`The promised date is a date like ${today}`, 422);
      if (input.promisedDate < today) throw new DomainError(`The promised date can't be in the past (${input.promisedDate})`, 422);
      promisedDate = input.promisedDate;
    }
    const remarks = input.remarks?.trim() || null;
    await ctx.tx.update(purchaseReturns).set({ decision: kind, decisionAt: new Date(), decisionBy: actor.userId, decisionRemarks: remarks, promisedDate, updatedAt: new Date() })
      .where(eq(purchaseReturns.id, prId));
    const debitLines = pr.lines.filter((l) => (parts.get(l.id)?.debit ?? 0) > 0);
    // Something still to come from the supplier (or nothing owed at all): waiting for its replacement; else the debit note
    const action = kind === 'debit_note' && debitLines.length ? 'choose_debit_note' : 'choose_replacement';
    if (!parts.size) {
      await this.docs.transition(ctx, { id: prId, action, reason: remarks || undefined });
      await this.closeIfDone(ctx, prId, 'the supplier already re-delivered everything: nothing to replace or debit');
      return { purchaseReturn: await this.get(ctx, prId), debitNote: null, reorderMrs: [] };
    }
    let dn: Awaited<ReturnType<DebitNoteService['raise']>> | null = null;
    let reorderMrs: Awaited<ReturnType<PurchaseReturnService['reorder']>> = [];
    if (debitLines.length) {
      // A receipt still in progress on the line could be the replacement itself; it is checked first
      const inGrns = await this.inOpenGrns(ctx, debitLines.map((l) => l.poLineId));
      for (const l of debitLines) {
        const open = inGrns.get(l.poLineId);
        if (open) throw new DomainError(`${open.numbers.join(', ')} on ${po.number} for ${l.itemName} ${open.numbers.length > 1 ? 'are' : 'is'} not checked yet: finish its QC or cancel it before a debit note`, 409);
      }
      const debit = debitLines.map((l) => {
        const pl = po.lines.find((x) => x.id === l.poLineId) as (typeof po.lines)[number];
        const quantity = Math.min((parts.get(l.id) as SettlementPart).debit, openOnLine(pl, 0));
        return { line: l, pl, quantity, orderQuantity: orderPartOf(l, quantity) };
      }).filter((d) => d.quantity > 0);
      if (!debit.length) throw new DomainError(`${po.number} has nothing open for these goods any more: nothing to debit`, 409);
      // The proposal: the PO's charges on these goods; whoever raises it may charge another amount, with the reason
      const proposed = this.chargesOf(po, debit.map((d) => ({ poLineId: d.pl.id, quantity: d.quantity })));
      if (leaveOut && !(proposed > 0)) throw new DomainError(`${po.number} has no freight, packing or other charges on these goods: there is nothing to leave out`, 422);
      const amount = leaveOut ? 0 : asked.amount ?? proposed;
      const differs = Math.abs(amount - proposed) >= 0.005;
      if (!leaveOut && differs && (asked.reason ?? '').length < MIN_REASON) {
        throw new DomainError(`"${CHARGES_LINE}" worked out from ${po.number} is ${proposed.toFixed(2)}: give the reason for ${amount.toFixed(2)} (chargesReason, at least ${MIN_REASON} characters)`, 422);
      }
      const gstPercent = (await this.settings.get<number>(ctx, CHARGES_GST, { companyId: pr.companyId, plantId: pr.plantId })).value;
      // Charged as nothing (0) of a proposal: left out, with its reason, as leaveOutCharges does
      const leftOutReason = leaveOut?.reason ?? (amount === 0 && proposed > 0 ? asked.reason : null);
      dn = await this.debitNotes.raise(ctx, {
        returnId: prId, companyId: pr.companyId, plantId: pr.plantId, poId: po.id, supplierId: pr.supplierId, isInterState: pr.isInterState,
        // In the PO's unit at its price (SAP: the debit memo bills the order unit), the stock figure kept with it
        lines: debit.map((d) => ({ returnLineId: d.line.id, poLineId: d.pl.id, itemId: d.line.itemId, quantity: d.orderQuantity, quantityStock: d.quantity, uom: d.line.orderUom, unitValue: d.line.orderUnitValue, gstPercent: d.line.gstPercent })),
        charges: { proposed, amount, gstPercent, reason: differs || asked.amount !== undefined ? asked.reason : null, leftOutReason },
        handling: asked.handling > 0 ? { amount: asked.handling, gstPercent } : null,
      });
      for (const d of debit) await ctx.tx.update(purchaseReturnLines).set({ debitedStock: sql`${purchaseReturnLines.debitedStock} + ${d.quantity}`, settledQty: sql`${purchaseReturnLines.settledQty} + ${d.orderQuantity}` }).where(eq(purchaseReturnLines.id, d.line.id));
      await this.pos.closeShort(ctx, po.id, debit.map((d) => ({ lineId: d.pl.id, quantity: d.quantity, orderQuantity: d.orderQuantity })), `${pr.number}: settled by debit note ${dn.number}`);
      await ctx.tx.update(purchaseReturns).set({ debitNoteId: dn.id }).where(eq(purchaseReturns.id, prId));
      reorderMrs = await this.reorder(ctx, pr, dn.number, debit.map((d) => ({ mrLineId: d.pl.mrLineId, itemId: d.line.itemId, quantity: d.quantity })), po.plantId);
    }
    await this.docs.transition(ctx, { id: prId, action, reason: remarks || undefined });
    await this.settleReplacements(ctx, po.id, dn ? `${po.number} has everything it ordered after debit note ${dn.number}` : `replacement agreed on ${pr.number}`);
    return { purchaseReturn: await this.get(ctx, prId), debitNote: dn, reorderMrs };
  }

  /**
   * A NEW re-order MR per original MR for the debited quantity (same job, sent for review like any MR); each line
   * points at the original MR line, which is never edited (what the re-order covers is derived from these lines)
   */
  private async reorder(ctx: Ctx, pr: { id: string; number: string; grnNumber: string }, dnNumber: string, lines: { mrLineId: string | null; itemId: string; quantity: number }[], plantId: string) {
    const parents = lines.filter((l) => l.mrLineId).length
      ? await ctx.tx.select({ id: mrLines.id, mrId: mrLines.mrId, specification: mrLines.specification }).from(mrLines).where(inArray(mrLines.id, lines.filter((l) => l.mrLineId).map((l) => l.mrLineId as string)))
      : [];
    const groups = new Map<string, { mrId: string | null; lines: { itemId: string; quantity: number; specification: string; parentLineId: string | null }[] }>();
    for (const l of lines) {
      const parent = parents.find((p) => p.id === l.mrLineId);
      const key = parent?.mrId ?? 'none';
      const g = groups.get(key) ?? { mrId: parent?.mrId ?? null, lines: [] };
      const same = g.lines.find((x) => x.parentLineId === (parent?.id ?? null) && x.itemId === l.itemId);
      if (same) same.quantity = q3(same.quantity + l.quantity);
      else g.lines.push({ itemId: l.itemId, quantity: l.quantity, specification: parent?.specification ?? '', parentLineId: parent?.id ?? null });
      groups.set(key, g);
    }
    const made = [];
    for (const g of groups.values()) {
      const original = g.mrId ? await this.mrs.get(ctx, g.mrId) : null;
      const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).innerJoin(plants, eq(plants.companyId, companies.id)).where(eq(plants.id, plantId));
      const today = localToday(company.timeZone);
      // Critical, for the original's department (the current app's urgent re-order MR)
      const mr = await this.mrs.create(ctx, {
        mrType: 'reorder', plantId: original?.plantId ?? plantId, jobDocId: original?.jobDocId ?? null,
        requiredBy: original?.requiredBy && original.requiredBy >= today ? original.requiredBy : null,
        purpose: `Re-order: rejected at QC on ${pr.grnNumber} (${pr.number}), supplier settled by debit note ${dnNumber}${original ? `; original ${original.number}` : ''}`,
        departmentId: original?.departmentId ?? null, urgency: 'critical',
        lines: g.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, specification: l.specification, parentLineId: l.parentLineId })),
      }, undefined, { departmentId: original?.departmentId ?? null });
      await this.docs.link(ctx, { fromId: pr.id, toId: mr.id, relation: 'reordered_as' });
      if (original) await this.docs.link(ctx, { fromId: original.id, toId: mr.id, relation: 'reordered_as' });
      await this.mrs.submit(ctx, mr.id);
      made.push({ id: mr.id, number: mr.number });
    }
    return made;
  }

  /** The goods go back to the supplier, once: out of blocked stock (return to supplier); refused when nothing is left */
  async dispatch(ctx: Ctx, actor: Principal | undefined, prId: string, input: { dispatchDate?: string; challanNo?: string; vehicleNo?: string; lrNo?: string } = {}) {
    const { pr } = await this.locked(ctx, prId);
    if (actor) assertCan(actor, UPDATE, { companyId: pr.companyId, plantId: pr.plantId }, `dispatch the goods of ${pr.number}`);
    if (pr.status === 'draft') throw new DomainError(`Send ${pr.number} to the supplier first`, 409);
    if (pr.dispatchDate) throw new DomainError(`The goods of ${pr.number} were already sent back on ${pr.dispatchDate}`, 409);
    const lines = pr.lines.map((l) => ({ l, quantity: Math.max(0, q3(l.toReturn - l.returned)) })).filter((x) => x.quantity > 0);
    if (!lines.length) throw new DomainError(`Nothing is left to return on ${pr.number}`, 409);
    const doc = await this.ledger.post(ctx, {
      postingDate: input.dispatchDate, reference: { docId: prId }, idempotencyKey: `PR:${prId}:dispatch`, reason: `${pr.number}: rejected goods sent back to ${pr.supplierName}`,
      lines: lines.map(({ l, quantity }) => ({ movementType: 'return_supplier', itemId: l.itemId, storageLocationId: l.blockedLocationId, batch: l.blockedBatch, stockType: 'blocked', quantity, source: { docType: PRET, lineId: l.id } })),
    }, { fromDocument: true });
    for (const { l, quantity } of lines) await ctx.tx.update(purchaseReturnLines).set({ returnedStock: sql`${purchaseReturnLines.returnedStock} + ${quantity}` }).where(eq(purchaseReturnLines.id, l.id));
    await ctx.tx.update(purchaseReturns).set({
      dispatchDate: doc.postingDate, dispatchChallanNo: input.challanNo?.trim() || null, dispatchVehicleNo: input.vehicleNo?.trim() || null, dispatchLrNo: input.lrNo?.trim() || null,
      dispatchDocId: doc.id, dispatchedBy: ctx.userId, updatedAt: new Date(),
    }).where(eq(purchaseReturns.id, prId));
    await this.audit.record(ctx, { docType: PRET, docId: prId, action: 'update', changes: lines.map(({ l, quantity }) => ({ field: `line ${l.lineNo} sent back`, from: l.returned, to: q3(l.returned + quantity) })) });
    await this.closeIfDone(ctx, prId, `rejected goods sent back to ${pr.supplierName}`);
    return { purchaseReturn: await this.get(ctx, prId), materialDocument: doc };
  }

  /**
   * The supplier's late replacement switched to a debit note (the current app's switch-to-debit-note): what is still
   * owed (deliveries since replaced the rest) is debited and re-ordered like any debit-note decision; the decision
   * taken back is kept in the return's history with the reason
   */
  async switchToDebitNote(ctx: Ctx, actor: Principal, prId: string, input: DecisionInput & { reason?: string }) {
    const { pr } = await this.locked(ctx, prId);
    assertCan(actor, RESOLVE, { companyId: pr.companyId, plantId: pr.plantId }, `switch ${pr.number} to a debit note`);
    const why = String(input.reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason (at least ${MIN_REASON} characters)`, 422);
    if (pr.status === 'closed' && pr.decision === 'replacement') throw new DomainError(`${pr.number}: everything was already replaced (nothing is owed on it).`, 409);
    if (pr.status !== 'replacement_pending') throw new DomainError(`${pr.number} is not waiting for a replacement.`, 409);
    if (!pr.lines.some((l) => l.owed > 0)) throw new DomainError('Everything was already replaced.', 409);
    await this.docs.transition(ctx, { id: prId, action: 'reopen_decision', reason: `Replacement switched to debit note: ${why}` });
    await ctx.tx.update(purchaseReturns).set({ decision: null, decisionAt: null, decisionBy: null, promisedDate: null, updatedAt: new Date() }).where(eq(purchaseReturns.id, prId));
    const { reason: _r, ...decision } = input;
    return this.decide(ctx, actor, prId, { ...decision, decision: 'debit_note', lines: undefined, promisedDate: null, remarks: `Replacement switched to debit note: ${why}` });
  }

  /**
   * A disputed debit note cancelled (the current app's resolve-dispute cancel; SAP: a credit memo request withdrawn):
   * its re-order MRs are withdrawn (refused while one issued material or an RFQ / PO buys it: the goods would be owed
   * twice); what it closed short on the PO is due again; the return waits for the supplier's decision again (the next
   * debit note is a new one). The original MR and RFQ were never edited, so nothing else goes back
   */
  async cancelDebitNote(ctx: Ctx, actor: Principal, dnId: string, reason: string) {
    const dn0 = await this.debitNotes.get(ctx, dnId);
    assertCan(actor, 'debitNote_update', { companyId: dn0.companyId, plantId: dn0.plantId }, `cancel ${dn0.number}`);
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason for cancelling the debit note (at least ${MIN_REASON} characters)`, 422);
    const { po, pr } = await this.locked(ctx, dn0.returnId);
    // A discount withdrawn: the goods stay kept, nothing on the PO or the return was waiting on it
    if (dn0.isDiscount) return { debitNote: await this.debitNotes.cancel(ctx, dnId, why), purchaseReturn: pr, withdrawn: [] as string[] };
    if (pr.debitNoteId !== dnId || pr.status !== 'debit_note_raised') throw new DomainError(`${dn0.number} is not the open debit note of its purchase return, so the return cannot be reopened.`, 409);
    if (dn0.status !== 'disputed') throw new DomainError(`Cannot cancel debit note in '${dn0.status}' status. Only a disputed debit note can be cancelled (its return then waits for the supplier's decision again).`, 409);
    const reorders = (await this.docs.successorsOf(ctx, [pr.id], 'reordered_as')).filter((d) => d.docType === 'MR' && d.status !== 'cancelled');
    for (const r of reorders) {
      const mr = await this.mrs.get(ctx, r.id);
      if (mr.lines.some((l) => l.issuedQty > 0)) throw new DomainError(`The re-order MR ${mr.number} already issued material for the job: cancelling the debit note would owe the quantity twice. Settle the debit note instead.`, 409);
      const buying = (await this.docs.openSuccessors(ctx, mr.id)).find((d) => d.docType === 'PO' || d.docType === 'RFQ');
      if (buying) throw new DomainError(`The re-order MR ${mr.number} is already on ${buying.label}: cancelling the debit note would owe the quantity twice (from ${dn0.number}'s supplier again and from the re-order). Cancel ${buying.label} first, then cancel the debit note.`, 409);
    }
    const dn = await this.debitNotes.cancel(ctx, dnId, why);
    for (const r of reorders) {
      if (r.status === 'rejected' || r.status === 'closed' || r.status === 'fulfilled') continue;
      await this.mrs.withdraw(ctx, r.id, `Cancelled: debit note ${dn.number} cancelled (${why})`);
    }
    // Exactly what this debit note closed short on each PO line is due again
    const goods = dn.lines.filter((l) => l.kind === 'goods');
    // A line in the PO's unit gives its quantity back as it is; an older one in stock units, by the PO line's factor
    const orderQty = (l: (typeof goods)[number]) => (l.uom === po.lines.find((x) => x.id === l.poLineId)?.uom ? l.quantity : undefined);
    await this.pos.reopenShort(ctx, po.id, goods.map((l) => ({ lineId: l.poLineId as string, quantity: l.quantityStock, orderQuantity: orderQty(l) })), `debit note ${dn.number} of ${pr.number} cancelled: ${why}`);
    for (const l of goods) {
      const pl = po.lines.find((x) => x.id === l.poLineId);
      const back = orderQty(l) ?? (pl && pl.factor > 0 ? (await unitsOf(ctx)).round(l.quantityStock / pl.factor, pl.uom) : l.quantityStock);
      await ctx.tx.update(purchaseReturnLines).set({ debitedStock: sql`greatest(0, ${purchaseReturnLines.debitedStock} - ${l.quantityStock})`, settledQty: sql`greatest(0, ${purchaseReturnLines.settledQty} - ${back})` }).where(eq(purchaseReturnLines.id, l.returnLineId as string));
    }
    await this.docs.transition(ctx, { id: pr.id, action: 'reopen_decision', reason: `Debit note ${dn.number} cancelled after a dispute: ${why}` });
    await ctx.tx.update(purchaseReturns).set({ decision: null, decisionAt: null, decisionBy: null, decisionRemarks: null, debitNoteId: null, updatedAt: new Date() }).where(eq(purchaseReturns.id, pr.id));
    return { debitNote: dn, purchaseReturn: await this.get(ctx, pr.id), withdrawn: reorders.map((r) => r.label) };
  }

  /**
   * May the GRN's posted receipt be cancelled? Its return (if any) must be a draft nothing was done with (no review,
   * retest or decision); no other return of the PO may still be waiting for a replacement this delivery could be
   * (replacement counts last). Refusals in the current app's words
   */
  async assertGrnCancellable(ctx: Ctx, grn: { id: string; number: string; poId: string; poIds?: string[] }) {
    const all = await this.allOfGrn(ctx, grn.id);
    for (const own of all) {
      if (own.lines.some((l) => l.kept > 0 || l.scrapped > 0 || l.retestOpen > 0 || l.retestPassed > 0)) {
        throw new DomainError(`${grn.number} cannot be cancelled: its rejected goods were already reviewed on ${own.number} (kept, scrapped or sent to retest).`, 409);
      }
      if (own.status === 'closed') throw new DomainError(`${grn.number} cannot be cancelled: its purchase return ${own.number} is already settled (closed), so this receipt is final. Correct stock with a stock adjustment if needed.`, 409);
      if (own.status !== 'draft' || own.decision) throw new DomainError(`${grn.number} cannot be cancelled: its purchase return ${own.number} was already ${own.decision ? 'decided by the supplier' : 'sent to the supplier'}. Settle the return first.`, 409);
    }
    const waiting = await ctx.tx.execute<{ number: string }>(sql`
      select d.number from purchase_returns pr join documents d on d.id = pr.id
      where pr.po_id in ${grn.poIds?.length ? grn.poIds : [grn.poId]} and pr.grn_id <> ${grn.id} and pr.decision in ('replacement', 'mixed') and d.status in ('replacement_pending', 'closed')
        and pr.raised_seq < coalesce((select max(gi.seq) from grn_inspections gi where gi.grn_id = ${grn.id}), 0) limit 1`);
    if (waiting.rows[0]) throw new DomainError(`${grn.number} cannot be cancelled: its goods were counted as the replacement for purchase return ${waiting.rows[0].number}.`, 409);
    return all;
  }

  /** The GRN's draft return cancelled with it (its goods went back with the receipt's reversal) */
  async cancelWithGrn(ctx: Ctx, prId: string, reason: string) {
    await this.docs.transition(ctx, { id: prId, action: 'cancel', reason });
    await ctx.tx.update(purchaseReturns).set({ closedAt: new Date(), closeReason: reason, updatedAt: new Date() }).where(eq(purchaseReturns.id, prId));
  }

  /** The debit note recorded settled; its return closes when it is finished (its goods back with the supplier too) */
  async settleDebitNote(ctx: Ctx, actor: Principal | undefined, dnId: string, input: { reference?: string | null; remarks?: string | null } = {}) {
    const dn0 = await this.debitNotes.get(ctx, dnId);
    if (actor) assertCan(actor, 'debitNote_settle', { companyId: dn0.companyId, plantId: dn0.plantId }, `settle ${dn0.number}`);
    const { pr } = await this.locked(ctx, dn0.returnId);
    const dn = await this.debitNotes.settle(ctx, dnId, input);
    await this.closeIfDone(ctx, pr.id, `debit note ${dn.number} settled`);
    return { debitNote: dn, purchaseReturn: await this.get(ctx, pr.id) };
  }

  async get(ctx: Ctx, prId: string, replaced?: Map<string, number>) {
    const doc = await this.docs.get(ctx, prId);
    const [h] = await ctx.tx.select().from(purchaseReturns).where(eq(purchaseReturns.id, prId)).limit(1);
    if (!h) throw new DomainError('Purchase return not found', 404);
    const [grnDoc, poDoc] = await Promise.all([this.docs.get(ctx, h.grnId), this.docs.get(ctx, h.poId)]);
    const [s] = await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, h.supplierId));
    const dnDoc = h.debitNoteId ? await this.docs.get(ctx, h.debitNoteId) : null;
    const rows = await ctx.tx.select({ l: purchaseReturnLines, rejectCode: reasonCodeSql(purchaseReturnLines.rejectionReasonId), itemName: items.name, uom: items.stockUom, blockedLocation: storageLocations.name, orderUom: poLines.uom, poFactor: poLines.factor, poQuantity: poLines.quantity, poQuantityStock: poLines.quantityStock }).from(purchaseReturnLines)
      .innerJoin(items, eq(items.id, purchaseReturnLines.itemId)).innerJoin(storageLocations, eq(storageLocations.id, purchaseReturnLines.blockedLocationId))
      .innerJoin(poLines, eq(poLines.id, purchaseReturnLines.poLineId))
      .where(eq(purchaseReturnLines.returnId, prId)).orderBy(asc(purchaseReturnLines.lineNo));
    const got = replaced ?? await this.replacements(ctx, h.poId);
    const units = await unitsOf(ctx);
    return {
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, grnId: h.grnId, grnNumber: grnDoc.label, poId: h.poId, poNumber: poDoc.label,
      supplierId: h.supplierId, supplierName: s.name, isInterState: h.isInterState, taxableAmount: Number(h.taxableAmount), cgstAmount: Number(h.cgstAmount),
      sgstAmount: Number(h.sgstAmount), igstAmount: Number(h.igstAmount), totalAmount: Number(h.totalAmount), sentAt: h.sentAt, sentBy: h.sentBy, sentVia: h.sentVia,
      decision: h.decision, decisionAt: h.decisionAt, decisionBy: h.decisionBy, decisionRemarks: h.decisionRemarks, promisedDate: h.promisedDate,
      debitNoteId: h.debitNoteId, debitNoteNumber: dnDoc?.number ?? null, debitNoteStatus: dnDoc?.status ?? null, dispatchDate: h.dispatchDate, dispatchChallanNo: h.dispatchChallanNo, dispatchVehicleNo: h.dispatchVehicleNo,
      dispatchLrNo: h.dispatchLrNo, dispatchDocId: h.dispatchDocId, closedAt: h.closedAt, closeReason: h.closeReason, createdBy: h.createdBy,
      lines: rows.map(({ l, rejectCode, itemName, uom, blockedLocation, orderUom, poFactor, poQuantity, poQuantityStock }) => {
        const state = this.stateOf(l);
        const replacedQty = got.get(l.id) ?? 0;
        // In the PO line's unit (the order unit): what was rejected at QC, what of it is settled, the unit's value
        const factor = Number(poFactor) > 0 ? Number(poFactor) : 1;
        const order = {
          // The decimals of the stock unit and of the order unit (Master › Units)
          decimals: units.decimals(uom), orderDecimals: units.decimals(orderUom),
          orderUom, rejectedQty: l.rejectedQty === null ? units.round(state.rejected / factor, orderUom) : Number(l.rejectedQty), settledQty: Number(l.settledQty),
          settledStock: q3(state.kept + state.retestPassed + Number(l.scrapClosedStock) + state.debited),
          hsnCode: l.hsnCode,
          orderUnitValue: Number(poQuantity) > 0 ? roundTo((Number(l.unitValue) * Number(poQuantityStock)) / Number(poQuantity), 4) : Number(l.unitValue),
        };
        return {
          id: l.id, lineNo: l.lineNo, grnLineId: l.grnLineId, poLineId: l.poLineId, itemId: l.itemId, itemName, uom, rejectionReason: rejectCode as string,
          rejected: state.rejected, kept: state.kept, retestOpen: state.retestOpen, retestPassed: state.retestPassed, scrapped: state.scrapped, returned: state.returned,
          debited: state.debited, scrapClosed: Number(l.scrapClosedStock), replaced: replacedQty, toReturn: toReturn(state), inBlocked: inBlocked(state), owed: owed(state, replacedQty),
          unitValue: Number(l.unitValue), gstPercent: Number(l.gstPercent), blockedLocationId: l.blockedLocationId, blockedLocation, blockedBatch: l.blockedBatch,
          keepLocationId: l.keepLocationId, keepBatch: l.keepBatch, ...order,
        };
      }),
    };
  }

  /** PO line → what the PO's open returns still owe on it (a return not yet decided, or waiting for its replacement) */
  async owedOn(ctx: Ctx, poId: string) {
    const open = await ctx.tx.select({ id: purchaseReturns.id }).from(purchaseReturns).innerJoin(documents, eq(documents.id, purchaseReturns.id))
      .where(and(eq(purchaseReturns.poId, poId), inArray(documents.status, ['draft', 'sent', 'replacement_pending'])));
    const out = new Map<string, { quantity: number; numbers: string[] }>();
    if (!open.length) return out;
    const replaced = await this.replacements(ctx, poId);
    for (const { id } of open) {
      const pr = await this.get(ctx, id, replaced);
      for (const l of pr.lines.filter((x) => x.owed > 0)) {
        const was = out.get(l.poLineId) ?? { quantity: 0, numbers: [] };
        out.set(l.poLineId, { quantity: q3(was.quantity + l.owed), numbers: [...new Set([...was.numbers, pr.number])] });
      }
    }
    return out;
  }

  /**
   * What open purchase returns still hold in a blocked lot (to go back to the supplier, or waiting for its review or
   * retest), in stock units, with their numbers: that stock is dealt with on the return, never adjusted away
   */
  async heldIn(ctx: Ctx, lot: BlockedLot): Promise<HeldForReturns> {
    return (await this.heldInLots(ctx, [lot]))[0];
  }

  /** `heldIn` for several lots in one query (grouped by lot and return), in the order asked */
  async heldInLots(ctx: Ctx, lots: BlockedLot[]): Promise<HeldForReturns[]> {
    if (!lots.length) return [];
    const keyOf = (l: BlockedLot) => `${l.itemId}|${l.storageLocationId}|${l.batch}`;
    const keys = sql.join(lots.map((l) => sql`(${l.itemId}::uuid, ${l.storageLocationId}::uuid, ${l.batch}::text)`), sql`, `);
    const res = await ctx.tx.execute<{ item_id: string; location_id: string; batch: string; number: string; held: string }>(sql`
      select l.item_id, l.blocked_location_id as location_id, l.blocked_batch as batch, d.number,
        sum(greatest(0, l.rejected_stock - l.kept_stock - l.retest_passed_stock - l.scrapped_stock - l.returned_stock)) as held
      from (select distinct * from (values ${keys}) as v(item, loc, batch)) k
      join purchase_return_lines l on l.item_id = k.item and l.blocked_location_id = k.loc and l.blocked_batch = k.batch
      join purchase_returns r on r.id = l.return_id join documents d on d.id = r.id
      where d.status not in ('closed', 'cancelled')
      group by l.item_id, l.blocked_location_id, l.blocked_batch, d.number order by d.number`);
    const byLot = new Map<string, { number: string; held: number }[]>();
    for (const r of res.rows) {
      if (!(Number(r.held) > 0)) continue;
      const key = keyOf({ itemId: r.item_id, storageLocationId: r.location_id, batch: r.batch });
      byLot.set(key, [...(byLot.get(key) ?? []), { number: r.number, held: Number(r.held) }]);
    }
    return lots.map((l) => {
      const rows = byLot.get(keyOf(l)) ?? [];
      return { quantity: q3(rows.reduce((t, r) => t + r.held, 0)), numbers: rows.map((r) => r.number) };
    });
  }

  /**
   * A return its review closed, given the words of the current screens' Cancel (kept or scrapped, and why): its close
   * reason says it was cancelled, so it reads as Cancelled. A return still open is left as it is
   */
  async noteCancelled(ctx: Ctx, prId: string, note: string) {
    await ctx.tx.update(purchaseReturns).set({ closeReason: note }).where(and(eq(purchaseReturns.id, prId), isNotNull(purchaseReturns.closedAt)));
  }

  /** The return a GRN's QC made (null: nothing was rejected); a GRN of several POs: its first PO's, else the first */
  async ofGrn(ctx: Ctx, grnId: string) {
    const [row] = await ctx.tx.select({ id: purchaseReturns.id }).from(purchaseReturns).innerJoin(grns, eq(grns.id, purchaseReturns.grnId))
      .where(eq(purchaseReturns.grnId, grnId)).orderBy(sql`${purchaseReturns.poId} = ${grns.poId} desc`, asc(purchaseReturns.createdAt)).limit(1);
    return row ? this.get(ctx, row.id) : null;
  }

  /** Every return a GRN's QC made (one per PO whose goods it rejected) */
  async allOfGrn(ctx: Ctx, grnId: string) {
    const rows = await ctx.tx.select({ id: purchaseReturns.id }).from(purchaseReturns).where(eq(purchaseReturns.grnId, grnId)).orderBy(asc(purchaseReturns.createdAt));
    return Promise.all(rows.map((r) => this.get(ctx, r.id)));
  }
}
