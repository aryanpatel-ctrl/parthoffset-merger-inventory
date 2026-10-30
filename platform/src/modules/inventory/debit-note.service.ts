import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { priceTaxableLines, round2 } from '../../core/money/gst-engine';
import { Ctx } from '../../db/db.service';
import { debitNoteLines, debitNotes, items, suppliers } from '../../db/schema';

export const DN = 'DN';

export interface DebitLine { returnLineId: string; poLineId: string; itemId: string; quantity: number; uom: string; unitValue: number; gstPercent: number }

/**
 * Debit notes: raised only by a purchase return's debit-note decision (no manual debit notes), for the quantity the
 * PO line stopped waiting for, at the return lines' receipt values (GST engine: IGST for another state, CGST + SGST
 * for ours). Amounts and the supplier's details are frozen when it is raised; it is recorded settled once.
 */
@Injectable()
export class DebitNoteService {
  constructor(private readonly docs: DocumentService) {}

  /** Called by the purchase return (its decision), in its transaction */
  async raise(ctx: Ctx, input: { returnId: string; companyId: string; plantId: string; poId: string; supplierId: string; isInterState: boolean; lines: DebitLine[] }) {
    if (!input.lines.length) throw new DomainError('A debit note needs at least one line', 422);
    const money = priceTaxableLines(input.lines.map((l) => ({ amount: round2(l.quantity * l.unitValue), gstPercent: l.gstPercent })), { isInterState: input.isInterState });
    const [s] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, input.supplierId));
    const id = randomUUID();
    const registered = await this.docs.register(ctx, { id, docType: DN, companyId: input.companyId, plantId: input.plantId, from: { id: input.returnId, relation: 'debited_as' } });
    await ctx.tx.insert(debitNotes).values({
      id, tenantId: ctx.tenantId, companyId: input.companyId, plantId: input.plantId, returnId: input.returnId, poId: input.poId, supplierId: input.supplierId,
      isInterState: input.isInterState, taxableAmount: String(money.subtotal), cgstAmount: String(money.cgstAmount), sgstAmount: String(money.sgstAmount),
      igstAmount: String(money.igstAmount), totalAmount: String(money.totalAmount),
      supplierSnapshot: { name: s.name, code: s.code, gstin: s.gstin, stateCode: s.stateCode, address: s.address, city: s.city, pincode: s.pincode, email: s.email, phone: s.phone },
      createdBy: ctx.userId,
    });
    await ctx.tx.insert(debitNoteLines).values(input.lines.map((l, i) => ({
      tenantId: ctx.tenantId, debitNoteId: id, lineNo: i + 1, returnLineId: l.returnLineId, poLineId: l.poLineId, itemId: l.itemId, quantity: String(l.quantity), uom: l.uom,
      unitValue: String(l.unitValue), taxableAmount: String(money.lines[i].amount), gstPercent: String(money.lines[i].gstPercent), cgstAmount: String(money.lines[i].cgstAmount),
      sgstAmount: String(money.lines[i].sgstAmount), igstAmount: String(money.lines[i].igstAmount), amount: String(round2(money.lines[i].amount + money.lines[i].gstAmount)),
    })));
    return { id, number: registered.number };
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

  async get(ctx: Ctx, dnId: string) {
    const doc = await this.docs.get(ctx, dnId);
    const [h] = await ctx.tx.select().from(debitNotes).where(eq(debitNotes.id, dnId)).limit(1);
    if (!h) throw new DomainError('Debit note not found', 404);
    const lines = await ctx.tx.select({ l: debitNoteLines, itemName: items.name }).from(debitNoteLines).innerJoin(items, eq(items.id, debitNoteLines.itemId))
      .where(eq(debitNoteLines.debitNoteId, dnId)).orderBy(asc(debitNoteLines.lineNo));
    return {
      id: h.id, number: doc.number, status: doc.status, companyId: h.companyId, plantId: h.plantId, returnId: h.returnId, poId: h.poId, supplierId: h.supplierId,
      isInterState: h.isInterState, taxableAmount: Number(h.taxableAmount), cgstAmount: Number(h.cgstAmount), sgstAmount: Number(h.sgstAmount), igstAmount: Number(h.igstAmount),
      totalAmount: Number(h.totalAmount), supplierSnapshot: h.supplierSnapshot as Record<string, unknown>, settledAt: h.settledAt, settledBy: h.settledBy,
      settlementReference: h.settlementReference, settlementRemarks: h.settlementRemarks, createdBy: h.createdBy,
      lines: lines.map(({ l, itemName }) => ({
        id: l.id, lineNo: l.lineNo, returnLineId: l.returnLineId, poLineId: l.poLineId, itemId: l.itemId, itemName, quantity: Number(l.quantity), uom: l.uom,
        unitValue: Number(l.unitValue), taxableAmount: Number(l.taxableAmount), gstPercent: Number(l.gstPercent), cgstAmount: Number(l.cgstAmount), sgstAmount: Number(l.sgstAmount),
        igstAmount: Number(l.igstAmount), amount: Number(l.amount),
      })),
    };
  }
}
