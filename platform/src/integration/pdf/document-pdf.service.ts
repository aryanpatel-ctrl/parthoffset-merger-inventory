import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { calculateDocument } from '../../core/money/gst-engine';
import { Ctx } from '../../db/db.service';
import { documents, items, mrLines, quotes, reviewAwards, suppliers } from '../../db/schema';
import { DebitNoteService } from '../../modules/inventory/debit-note.service';
import { PAYMENT_TERMS } from '../../modules/inventory/domain/payment-terms';
import { REJECTION_REASONS } from '../../modules/inventory/domain/receiving-rules';
import { PoService } from '../../modules/inventory/po.service';
import { PurchaseReturnService } from '../../modules/inventory/purchase-return.service';
import { RfqService } from '../../modules/inventory/rfq.service';
import { CompanyProfileService } from '../company-profile.service';
import { debitNotePdf, Party, poPdf, rfqPdf } from './document-pdfs';

export interface PdfFile { fileName: string; content: Buffer }

const termsLabel = (value: string | null) => PAYMENT_TERMS.find((t) => t.value === value)?.label ?? value;
const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
/** A party from the copy a document froze (supplierSnapshot) */
const partyOf = (copy: Record<string, unknown>): Party => ({
  name: s(copy.name) || '-', code: s(copy.code), address: s(copy.address), city: s(copy.city), state: s(copy.state), pincode: s(copy.pincode), gstin: s(copy.gstin), phone: s(copy.phone), email: s(copy.email),
});
const fileNameOf = (label: string) => `${label.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;

/**
 * The PDFs of documents, made from what each froze (point in time): a sent PO from its supplier and company copies
 * and its lines (no edits once sent); a draft PO from the masters as they are now, marked DRAFT; the debit note from
 * its amounts and supplier copy (our company as the PO it debits was sent); the RFQ from its lines (not edited once
 * sent). Read through the owning modules' services; nothing is written.
 */
@Injectable()
export class DocumentPdfService {
  constructor(
    private readonly pos: PoService,
    private readonly rfqs: RfqService,
    private readonly debitNotes: DebitNoteService,
    private readonly returns: PurchaseReturnService,
    private readonly docs: DocumentService,
    private readonly profiles: CompanyProfileService,
  ) {}

  private async numbersOf(ctx: Ctx, ids: (string | null)[]): Promise<Map<string, string | null>> {
    const list = [...new Set(ids.filter(Boolean) as string[])];
    if (!list.length) return new Map();
    return new Map((await ctx.tx.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, list))).map((d) => [d.id, d.number]));
  }

  async po(ctx: Ctx, poId: string): Promise<PdfFile> {
    const po = await this.pos.get(ctx, poId);
    const doc = await this.docs.get(ctx, poId);
    const draft = po.status === 'draft';
    const profile = await this.profiles.of(ctx, po.companyId, draft ? null : po.companySnapshot);
    let supplier: Party;
    if (po.supplierSnapshot) supplier = partyOf(po.supplierSnapshot);
    else {
      const [m] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, po.supplierId));
      supplier = partyOf(m as unknown as Record<string, unknown>);
    }
    const live = po.lines.filter((l) => l.status !== 'cancelled' || po.status === 'cancelled');
    // The HSN each line's MR line kept when it was made (else the item's)
    const mrLineIds = live.map((l) => l.mrLineId).filter(Boolean) as string[];
    const mrRows = mrLineIds.length ? await ctx.tx.select({ id: mrLines.id, mrId: mrLines.mrId, hsn: mrLines.hsnCode }).from(mrLines).where(inArray(mrLines.id, mrLineIds)) : [];
    const itemRows = await ctx.tx.select({ id: items.id, hsn: items.hsnCode }).from(items).where(inArray(items.id, [...new Set(live.map((l) => l.itemId))]));
    // The supplier's own quotation the PO was awarded from (the current app's "Your quotation")
    const quoteDocs = po.reviewId ? await ctx.tx.selectDistinct({ docId: quotes.docId }).from(reviewAwards).innerJoin(quotes, eq(quotes.id, reviewAwards.quoteId))
      .where(and(eq(reviewAwards.reviewId, po.reviewId), eq(reviewAwards.supplierId, po.supplierId))) : [];
    const numbers = await this.numbersOf(ctx, [...mrRows.map((m) => m.mrId), po.rfqId, ...quoteDocs.map((q) => q.docId)]);
    const money = calculateDocument({
      items: live.map((l) => ({ quantity: l.quantity, rate: l.rate, discountPercent: l.discountPercent, gstPercent: l.gstPercent })),
      discountPercent: po.discountPercent, freightCharges: po.freightCharges, packingCharges: po.packingCharges, otherCharges: po.otherCharges, isInterState: po.isInterState,
    });
    const content = await poPdf({
      company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone,
      number: po.number, draft, date: po.sentAt ?? doc.createdAt, supplier,
      deliveryDate: po.deliveryDate, paymentTermsLabel: termsLabel(po.paymentTerms), modeOfTransport: po.modeOfTransport,
      requisitions: [...new Set(mrRows.map((m) => numbers.get(m.mrId)).filter(Boolean) as string[])], rfqNumber: po.rfqId ? numbers.get(po.rfqId) ?? null : null,
      // Awarded on a review, or bought from an earlier quote (its number as the PO keeps it)
      quoteNumbers: po.sourceRef && po.source === 'old_quote' ? [po.sourceRef] : quoteDocs.map((q) => numbers.get(q.docId)).filter(Boolean) as string[],
      lines: live.map((l) => ({
        itemName: l.itemName, hsnCode: mrRows.find((m) => m.id === l.mrLineId)?.hsn || itemRows.find((i) => i.id === l.itemId)?.hsn || null,
        quantity: l.quantity, uom: l.uom, rate: l.rate, gstPercent: l.gstPercent, taxableAmount: l.taxableAmount,
      })),
      // What it was ordered at (the PO's own amounts); subtotal and discount follow from its lines
      subtotal: money.subtotal, discountAmount: money.discountAmount, taxableAmount: po.taxableAmount, cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount, igstAmount: po.igstAmount,
      isInterState: po.isInterState, freightCharges: po.freightCharges, packingCharges: po.packingCharges, otherCharges: po.otherCharges, totalAmount: po.totalAmount,
      remarks: po.remarks, onHold: po.onHold, cancelled: po.status === 'cancelled',
    });
    return { fileName: fileNameOf(po.number ?? 'Draft-PO'), content };
  }

  /** The RFQ as asked (for one invited supplier when given: its VENDOR box) */
  async rfq(ctx: Ctx, rfqId: string, supplierId?: string | null): Promise<PdfFile> {
    const rfq = await this.rfqs.get(ctx, rfqId);
    const doc = await this.docs.get(ctx, rfqId);
    let supplier: Party | null = null;
    if (supplierId) {
      if (!rfq.suppliers.some((x) => x.supplierId === supplierId)) throw new DomainError('That supplier is not asked on this RFQ', 404);
      const [m] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, supplierId));
      supplier = partyOf(m as unknown as Record<string, unknown>);
    }
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const content = await rfqPdf({
      company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone,
      number: rfq.number, draft: rfq.status === 'draft', date: rfq.sentAt ?? doc.createdAt, supplier, quoteDeadline: rfq.quoteDeadline,
      paymentTermsLabel: termsLabel(rfq.paymentTerms), deliveryTerms: rfq.deliveryTerms, validityDays: rfq.validityDays, remarks: rfq.remarks,
      lines: rfq.lines.map((l) => ({ itemName: l.itemName, specification: l.specification || null, quantity: l.askedQuantity, uom: l.askedUom })),
    });
    return { fileName: fileNameOf(rfq.number), content };
  }

  async debitNote(ctx: Ctx, dnId: string): Promise<PdfFile> {
    const dn = await this.debitNotes.get(ctx, dnId);
    const doc = await this.docs.get(ctx, dnId);
    const po = await this.pos.get(ctx, dn.poId);
    const profile = await this.profiles.of(ctx, dn.companyId, po.companySnapshot);
    const numbers = await this.numbersOf(ctx, [dn.poId, dn.returnId]);
    const pr = await this.returns.get(ctx, dn.returnId);
    const reasonOf = (returnLineId: string | null) => {
      const code = returnLineId ? pr.lines.find((l) => l.id === returnLineId)?.rejectionReason ?? null : null;
      return (code && REJECTION_REASONS[code]) || code || '-';
    };
    const content = await debitNotePdf({
      company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone,
      number: dn.number, date: doc.createdAt, supplier: partyOf(dn.supplierSnapshot), poNumber: numbers.get(dn.poId) ?? null, returnNumber: numbers.get(dn.returnId) ?? null,
      settled: dn.status === 'settled', settlementReference: dn.settlementReference,
      lines: dn.lines.map((l) => ({
        itemName: l.itemName, quantity: l.kind === 'charges' ? null : l.quantity, uom: l.uom, reason: reasonOf(l.returnLineId), unitValue: l.unitValue, taxableAmount: l.taxableAmount, gstPercent: l.gstPercent, amount: l.amount,
      })),
      chargesAmount: dn.chargesAmount, taxableAmount: dn.taxableAmount, cgstAmount: dn.cgstAmount, sgstAmount: dn.sgstAmount, igstAmount: dn.igstAmount, isInterState: dn.isInterState, totalAmount: dn.totalAmount,
    });
    return { fileName: fileNameOf(dn.number), content };
  }
}
