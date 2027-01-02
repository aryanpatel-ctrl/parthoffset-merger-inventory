import { randomUUID } from 'node:crypto';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { Injectable } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { priceTaxableLines, round2 } from '../../core/money/gst-engine';
import { Ctx } from '../../db/db.service';
import { debitNoteLines, debitNotes, items, suppliers } from '../../db/schema';

export const DN = 'DN';
/** The words of a debit note's charges line (owner decision 2026-10-31) */
export const CHARGES_LINE = 'Freight and charges on rejected goods';
/** The words of its unloading line (the current app's "Unloading / handling on rejected goods"; not on the PO) */
export const HANDLING_LINE = 'Unloading / handling on rejected goods';
/** The words of the supplier's discount on damaged goods kept (owner 2027-01-01) */
export const DISCOUNT_LINE = 'discount on damaged goods kept';
/** Setting: the GST % of that line (the current app's debit_note_recovered_charges_gst_percent; 0 = not creditable) */
export const CHARGES_GST = 'debit_note.charges_gst_percent';

/** A goods line: `quantity` in `uom` (the PO's unit) at `unitValue` per that unit; `quantityStock` what it closes short in stock units */
export interface DebitLine { returnLineId: string; poLineId: string; itemId: string; quantity: number; quantityStock: number; uom: string; unitValue: number; gstPercent: number }
/** Damaged goods kept (stock units) and what the supplier takes off for them, before GST */
export interface DiscountLine { returnLineId: string; poLineId: string; itemId: string; quantity: number; uom: string; amount: number; gstPercent: number }
/**
 * The PO's freight and other charges on the debited goods: on the debit note as its own line at `amount`, or left out
 * with why. `proposed`: the share worked out from the PO (the amount when not said); `reason`: why `amount` differs
 */
export interface DebitCharges { amount: number; gstPercent: number; leftOutReason?: string | null; proposed?: number; reason?: string | null }
/** The unloading / handling paid on the rejected goods, recovered on its own line */
export interface DebitHandling { amount: number; gstPercent: number }
const differ = (a: number, b: number) => Math.abs(a - b) >= 0.005;

/**
 * Debit notes: raised only by a purchase return's debit-note decision (no manual debit notes), for the quantity the
 * PO line stopped waiting for, at the return lines' receipt values, and the PO's freight and other charges that belong
 * to those goods as their own line, "Freight and charges on rejected goods" (owner decisions 2026-10-31: that share is
 * the proposal; whoever raises it may charge another amount, with the reason when it differs, or leave the line out,
 * with the reason, kept with the amount it would have been; and may add an "Unloading / handling on rejected goods"
 * line, as the current app; both at setting debit_note.charges_gst_percent; each kept on the debit note and in its
 * history). GST engine: IGST for another state, CGST + SGST for ours. Amounts and the supplier's details are frozen
 * when it is raised; it is recorded settled once.
 */
@Injectable()
export class DebitNoteService {
  constructor(private readonly docs: DocumentService, private readonly audit: AuditService) {}

  /** Called by the purchase return (its decision), in its transaction */
  async raise(ctx: Ctx, input: { returnId: string; companyId: string; plantId: string; poId: string; supplierId: string; isInterState: boolean; lines: DebitLine[]; discounts?: DiscountLine[]; charges?: DebitCharges | null; handling?: DebitHandling | null }) {
    const discounts = input.discounts ?? [];
    const isDiscount = discounts.length > 0;
    if (!input.lines.length && !isDiscount) throw new DomainError('A debit note needs at least one line', 422);
    const c = input.charges ?? null;
    const proposed = c ? round2(c.proposed ?? c.amount) : null;
    // Left out (with why): the amount it would have been, the proposal
    const leftOut = c?.leftOutReason && (proposed ?? 0) > 0 ? { reason: c.leftOutReason, amount: proposed as number } : null;
    const charged = c && !c.leftOutReason && c.amount > 0 ? { amount: round2(c.amount), gstPercent: c.gstPercent } : null;
    const handling = input.handling && input.handling.amount > 0 ? { amount: round2(input.handling.amount), gstPercent: input.handling.gstPercent } : null;
    const extra = [...(charged ? [{ ...charged, description: CHARGES_LINE }] : []), ...(handling ? [{ ...handling, description: HANDLING_LINE }] : [])];
    const money = priceTaxableLines([
      ...input.lines.map((l) => ({ amount: round2(l.quantity * l.unitValue), gstPercent: l.gstPercent })),
      ...discounts.map((l) => ({ amount: round2(l.amount), gstPercent: l.gstPercent })),
      ...extra.map((x) => ({ amount: x.amount, gstPercent: x.gstPercent })),
    ], { isInterState: input.isInterState });
    const [s] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, input.supplierId));
    const id = randomUUID();
    const registered = await this.docs.register(ctx, { id, docType: DN, companyId: input.companyId, plantId: input.plantId, from: { id: input.returnId, relation: 'debited_as' } });
    await ctx.tx.insert(debitNotes).values({
      id, tenantId: ctx.tenantId, companyId: input.companyId, plantId: input.plantId, returnId: input.returnId, poId: input.poId, supplierId: input.supplierId,
      isInterState: input.isInterState, taxableAmount: String(money.subtotal), cgstAmount: String(money.cgstAmount), sgstAmount: String(money.sgstAmount),
      igstAmount: String(money.igstAmount), totalAmount: String(money.totalAmount),
      supplierSnapshot: { name: s.name, code: s.code, gstin: s.gstin, stateCode: s.stateCode, address: s.address, city: s.city, pincode: s.pincode, email: s.email, phone: s.phone },
      chargesLeftOutReason: leftOut?.reason ?? null, chargesLeftOutAmount: leftOut ? String(leftOut.amount) : null,
      chargesProposed: proposed === null ? null : String(proposed), chargesReason: c?.reason ?? null, isDiscount,
      createdBy: ctx.userId,
    });
    const priced = (i: number) => ({
      taxableAmount: String(money.lines[i].amount), gstPercent: String(money.lines[i].gstPercent), cgstAmount: String(money.lines[i].cgstAmount),
      sgstAmount: String(money.lines[i].sgstAmount), igstAmount: String(money.lines[i].igstAmount), amount: String(round2(money.lines[i].amount + money.lines[i].gstAmount)),
    });
    // Its goods lines' HSN codes: their PO lines' (as the PO went out), else the items' (a debit note line is written once)
    const goodsIds = [...input.lines, ...discounts].map((l) => l.poLineId);
    const hsnRows = goodsIds.length ? (await ctx.tx.execute<{ id: string; hsn: string | null }>(sql`
      select p.id, coalesce(p.hsn_code, i.hsn_code) as hsn from po_lines p join items i on i.id = p.item_id where p.id in ${goodsIds}`)).rows : [];
    const hsnOf = new Map(hsnRows.map((r) => [r.id, r.hsn]));
    await ctx.tx.insert(debitNoteLines).values([
      ...input.lines.map((l, i) => ({
        tenantId: ctx.tenantId, debitNoteId: id, lineNo: i + 1, kind: 'goods', returnLineId: l.returnLineId, poLineId: l.poLineId, itemId: l.itemId, hsnCode: hsnOf.get(l.poLineId) ?? null,
        quantity: String(l.quantity), quantityStock: String(l.quantityStock), uom: l.uom, unitValue: String(l.unitValue), ...priced(i),
      })),
      // What was taken off for the goods kept: the rate is the discount per unit; nothing closes short on the PO
      ...discounts.map((l, i) => ({
        tenantId: ctx.tenantId, debitNoteId: id, lineNo: input.lines.length + 1 + i, kind: 'discount', description: DISCOUNT_LINE, returnLineId: l.returnLineId, poLineId: l.poLineId, itemId: l.itemId,
        hsnCode: hsnOf.get(l.poLineId) ?? null, quantity: String(l.quantity), quantityStock: '0', uom: l.uom, unitValue: String(Math.round((l.amount / l.quantity) * 1e6) / 1e6), ...priced(input.lines.length + i),
      })),
      ...extra.map((x, i) => ({
        tenantId: ctx.tenantId, debitNoteId: id, lineNo: input.lines.length + discounts.length + 1 + i, kind: 'charges', description: x.description, quantity: '1', uom: null,
        unitValue: String(x.amount), ...priced(input.lines.length + discounts.length + i),
      })),
    ]);
    // Left out, or charged at another amount than the proposal, by whoever raised it: the reason and the amounts, in
    // the debit note's change documents too; the unloading added likewise
    if (leftOut) {
      await this.audit.record(ctx, { docType: DN, docId: id, action: 'update', changes: [{ field: 'freight and charges on rejected goods', from: leftOut.amount, to: 'left out' }], reason: leftOut.reason });
    } else if (c && proposed !== null && differ(charged?.amount ?? 0, proposed)) {
      await this.audit.record(ctx, { docType: DN, docId: id, action: 'update', changes: [{ field: 'freight and charges on rejected goods', from: proposed, to: charged?.amount ?? 0 }], reason: c.reason ?? null });
    }
    if (handling) {
      await this.audit.record(ctx, { docType: DN, docId: id, action: 'update', changes: [{ field: 'unloading / handling on rejected goods', from: null, to: handling.amount }] });
    }
    return { id, number: registered.label };
  }

  /** The discounts on damaged goods kept of a return: each its own debit note */
  async discountsOf(ctx: Ctx, returnId: string) {
    const res = await ctx.tx.execute<{ id: string; number: string; status: string; total: string }>(sql`
      select dn.id, d.number, d.status, dn.total_amount as total from debit_notes dn join documents d on d.id = dn.id where dn.return_id = ${returnId} and dn.is_discount order by dn.created_at`);
    return res.rows.map((r) => ({ id: r.id, number: r.number, status: r.status, totalAmount: Number(r.total) }));
  }

  /** Recorded settled (the supplier's credit note or payment): once, for the whole amount */
  async settle(ctx: Ctx, dnId: string, input: { reference?: string | null; remarks?: string | null }) {
    const dn = await this.get(ctx, dnId);
    if (dn.status !== 'raised') throw new DomainError(`${dn.number} is already settled`, 409);
    await this.docs.transition(ctx, { id: dnId, action: 'settle', reason: input.remarks?.trim() || undefined });
    await ctx.tx.update(debitNotes).set({ settledAt: new Date(), settledBy: ctx.userId, settlementReference: input.reference?.trim() || null, settlementRemarks: input.remarks?.trim() || null })
      .where(eq(debitNotes.id, dnId));
    return this.get(ctx, dnId);
  }

  /** The supplier disputes it (recorded by staff, with its reason): nothing is settled while it is disputed */
  async dispute(ctx: Ctx, dnId: string, reason: string) {
    const dn = await this.get(ctx, dnId);
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason the supplier disputes it (at least ${MIN_REASON} characters)`, 422);
    if (dn.status !== 'raised') throw new DomainError(`Cannot mark debit note as disputed in '${dn.status}' status`, 409);
    await this.docs.transition(ctx, { id: dnId, action: 'dispute', reason: why });
    await ctx.tx.update(debitNotes).set({ disputeReason: why, disputedAt: new Date(), disputedBy: ctx.userId }).where(eq(debitNotes.id, dnId));
    return this.get(ctx, dnId);
  }

  /** The supplier agreed after all: raised again (to be settled) */
  async agree(ctx: Ctx, dnId: string, note?: string | null) {
    const dn = await this.get(ctx, dnId);
    if (dn.status !== 'disputed') throw new DomainError(`${dn.number} is ${dn.status}; only a disputed debit note can be resolved this way.`, 409);
    await this.docs.transition(ctx, { id: dnId, action: 'agree', reason: note?.trim() || undefined });
    return this.get(ctx, dnId);
  }

  /** Cancelled after a dispute (the caller reopens its return: PurchaseReturnService.cancelDebitNote) */
  async cancel(ctx: Ctx, dnId: string, reason: string) {
    const dn = await this.get(ctx, dnId);
    if (dn.status !== 'disputed') throw new DomainError(`Cannot cancel debit note in '${dn.status}' status. Only a disputed debit note can be cancelled${dn.isDiscount ? '.' : ' (its return then waits for the supplier\'s decision again).'}`, 409);
    await this.docs.transition(ctx, { id: dnId, action: 'cancel', reason });
    await ctx.tx.update(debitNotes).set({ cancelledAt: new Date() }).where(eq(debitNotes.id, dnId));
    return this.get(ctx, dnId);
  }

  /** Its remarks (the current app's allow-on-submit field): kept while it is not cancelled */
  async setRemarks(ctx: Ctx, dnId: string, remarks: string | null | undefined) {
    const dn = await this.get(ctx, dnId);
    if (dn.status === 'cancelled') throw new DomainError(`${dn.number} is cancelled: it does not change`, 409);
    const to = String(remarks ?? '').trim() || null;
    if (to && to.length > 1000) throw new DomainError('Remarks are at most 1000 characters', 422);
    if (to === dn.remarks) return dn;
    await ctx.tx.update(debitNotes).set({ remarks: to }).where(eq(debitNotes.id, dnId));
    await this.audit.record(ctx, { docType: DN, docId: dnId, action: 'update', changes: [{ field: 'remarks', from: dn.remarks, to }] });
    return this.get(ctx, dnId);
  }

  async get(ctx: Ctx, dnId: string) {
    const doc = await this.docs.get(ctx, dnId);
    const [h] = await ctx.tx.select().from(debitNotes).where(eq(debitNotes.id, dnId)).limit(1);
    if (!h) throw new DomainError('Debit note not found', 404);
    // A charges line has no item: its own words instead
    const rows = await ctx.tx.select({ l: debitNoteLines, itemName: items.name }).from(debitNoteLines).leftJoin(items, eq(items.id, debitNoteLines.itemId))
      .where(eq(debitNoteLines.debitNoteId, dnId)).orderBy(asc(debitNoteLines.lineNo));
    const lines = rows.map(({ l, itemName }) => ({
      id: l.id, lineNo: l.lineNo, kind: l.kind as 'goods' | 'charges' | 'discount', returnLineId: l.returnLineId, poLineId: l.poLineId, itemId: l.itemId, itemName: l.kind === 'discount' ? `${itemName}: ${l.description}` : l.description ?? itemName ?? '',
      quantity: Number(l.quantity), quantityStock: l.quantityStock === null ? Number(l.quantity) : Number(l.quantityStock), uom: l.uom, unitValue: Number(l.unitValue), taxableAmount: Number(l.taxableAmount), gstPercent: Number(l.gstPercent), cgstAmount: Number(l.cgstAmount),
      sgstAmount: Number(l.sgstAmount), igstAmount: Number(l.igstAmount), amount: Number(l.amount), hsnCode: l.hsnCode,
    }));
    return {
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, returnId: h.returnId, poId: h.poId, supplierId: h.supplierId, isDiscount: h.isDiscount,
      isInterState: h.isInterState, taxableAmount: Number(h.taxableAmount), cgstAmount: Number(h.cgstAmount), sgstAmount: Number(h.sgstAmount), igstAmount: Number(h.igstAmount),
      totalAmount: Number(h.totalAmount),
      // The taxable amount's two parts: the goods, and the PO's freight and other charges on them (their own line)
      goodsAmount: round2(lines.filter((l) => l.kind !== 'charges').reduce((t, l) => t + l.taxableAmount, 0)),
      chargesAmount: round2(lines.filter((l) => l.kind === 'charges').reduce((t, l) => t + l.taxableAmount, 0)),
      chargesLeftOut: h.chargesLeftOutReason ? { reason: h.chargesLeftOutReason, amount: Number(h.chargesLeftOutAmount) } : null,
      // Its charge lines: the freight and charges (the proposal worked out from the PO, what was charged, why it
      // differs) and the unloading / handling
      charges: {
        proposed: h.chargesProposed === null ? null : Number(h.chargesProposed),
        freight: round2(lines.filter((l) => l.kind === 'charges' && l.itemName === CHARGES_LINE).reduce((t, l) => t + l.taxableAmount, 0)),
        handling: round2(lines.filter((l) => l.kind === 'charges' && l.itemName === HANDLING_LINE).reduce((t, l) => t + l.taxableAmount, 0)),
        reason: h.chargesReason,
      },
      supplierSnapshot: h.supplierSnapshot as Record<string, unknown>, settledAt: h.settledAt, settledBy: h.settledBy,
      settlementReference: h.settlementReference, settlementRemarks: h.settlementRemarks, createdBy: h.createdBy, createdAt: h.createdAt,
      remarks: h.remarks, disputeReason: h.disputeReason, disputedAt: h.disputedAt, disputedBy: h.disputedBy, cancelledAt: h.cancelledAt,
      lines,
    };
  }

  /**
   * The suppliers whose goods for these MR lines went back on a debit note (purchasing asks: ReceiptHooks); a debit
   * note cancelled (the supplier was right) does not count
   */
  async debitedSuppliers(ctx: Ctx, mrLineIds: string[]): Promise<Set<string>> {
    if (!mrLineIds.length) return new Set();
    const res = await ctx.tx.execute<{ supplier_id: string }>(sql`
      select distinct dn.supplier_id from debit_note_lines dl join debit_notes dn on dn.id = dl.debit_note_id join po_lines pl on pl.id = dl.po_line_id
        join documents d on d.id = dn.id
      where pl.mr_line_id in ${mrLineIds} and d.status <> 'cancelled' and not dn.is_discount`);
    return new Set(res.rows.map((r) => r.supplier_id));
  }
}
