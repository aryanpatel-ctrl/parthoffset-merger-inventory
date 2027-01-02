import { Injectable } from '@nestjs/common';
import { rfqGroups } from '../../modules/purchasing/domain/rfq-groups';
import { and, eq, inArray } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { calculateDocument } from '../../core/money/gst-engine';
import { Ctx } from '../../db/db.service';
import { documents, items, mrLines, plants, quotes, reviewAwards, suppliers } from '../../db/schema';
import { DebitNoteService } from '../../modules/receiving/debit-note.service';
import { paymentTermsLabelOf, transportModeLabelOf } from '../../modules/purchasing/terms-views';
import { grnRejectReasons } from '../../modules/receiving/grn-reject-views';
import { paperSpecs } from '../../modules/inventory-desk/item-views';
import { PoService } from '../../modules/purchasing/po.service';
import { PurchaseReturnService } from '../../modules/receiving/purchase-return.service';
import { RfqService } from '../../modules/purchasing/rfq.service';
import { CompanyProfileService } from '../company-profile.service';
import { debitNotePdf, Party, poPdf, rfqPdf } from './document-pdfs';

export interface PdfFile { fileName: string; content: Buffer }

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
/** A line bought in another unit than it is stocked in: both go to the supplier (billed by the Kg, delivered by the sheet) */
const inStockOf = (uom: string, stockUom: string | undefined, quantity: number | undefined) => (stockUom && uom !== stockUom && quantity ? `= ${quantity.toLocaleString('en-IN')} ${stockUom}` : null);

/**
 * PO lines as the supplier reads them: lines of one item, unit, rate, GST and discount added into one (several jobs'
 * MR lines of one paper bought on one PO); lines of different items never, even of the same name
 */
export const mergedForSupplier = <L extends { itemId: string; uom: string; rate: number; gstPercent: number; discountPercent: number; quantity: number; taxableAmount: number; quantityStock?: number }>(lines: L[]): L[] => {
  const out: L[] = [];
  for (const l of lines) {
    const same = out.find((o) => o.itemId === l.itemId && o.uom === l.uom && o.rate === l.rate && o.gstPercent === l.gstPercent && o.discountPercent === l.discountPercent);
    if (!same) { out.push({ ...l }); continue; }
    same.quantity = Math.round((same.quantity + l.quantity) * 1e6) / 1e6;
    same.taxableAmount = Math.round((same.taxableAmount + l.taxableAmount) * 100) / 100;
    if (same.quantityStock !== undefined && l.quantityStock !== undefined) same.quantityStock = same.quantityStock + l.quantityStock;
  }
  return out;
};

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

  /**
   * The PO's PDF; `revision` (S5c, the current app's ?version=): an earlier version exactly as it was sent, from its
   * po_versions copy (lines, rates, terms, charges, amounts and the supplier as sent); the current revision, or none,
   * is the PO as it is now. A revision never sent: 404
   */
  async po(ctx: Ctx, poId: string, revision?: number | null): Promise<PdfFile> {
    const po = await this.pos.get(ctx, poId);
    const doc = await this.docs.get(ctx, poId);
    let version: { revision: number; sentAt: Date; head: Record<string, unknown>; lines: Record<string, unknown>[] } | null = null;
    if (revision !== undefined && revision !== null && revision !== po.revision) {
      const kept = (await this.pos.versions(ctx, poId)).find((v) => v.revision === revision);
      if (!kept) throw new DomainError(`${po.number || 'This PO'} has no version ${revision}`, 404);
      version = { revision: kept.revision, sentAt: kept.sentAt, head: kept.head as Record<string, unknown>, lines: kept.lines as Record<string, unknown>[] };
    }
    const draft = po.status === 'draft';
    const profile = await this.profiles.of(ctx, po.companyId, draft ? null : po.companySnapshot);
    const head = version?.head;
    let supplier: Party;
    const snapshot = (head?.supplierSnapshot as Record<string, unknown> | null | undefined) ?? po.supplierSnapshot;
    if (snapshot) supplier = partyOf(snapshot as Record<string, unknown>);
    else {
      const [m] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, po.supplierId));
      supplier = partyOf(m as unknown as Record<string, unknown>);
    }
    const n = (v: unknown, fallback: number) => (v === undefined || v === null ? fallback : Number(v));
    // The lines as sent then (each keeps its line id), else the PO's own (a cancelled line only on a cancelled PO)
    const live = version
      ? version.lines.map((l) => {
        const now = po.lines.find((x) => x.id === l.lineId);
        return { itemId: String(l.itemId), mrLineId: now?.mrLineId ?? null, hsnCode: now?.hsnCode ?? null, itemName: String(l.itemName ?? now?.itemName ?? ''), quantity: Number(l.quantity), uom: String(l.uom),
          rate: Number(l.rate), discountPercent: Number(l.discountPercent ?? 0), gstPercent: Number(l.gstPercent), taxableAmount: Number(l.taxableAmount) };
      })
      : po.lines.filter((l) => l.status !== 'cancelled' || po.status === 'cancelled');
    const charges = {
      discountPercent: n(head?.discountPercent, po.discountPercent), freightCharges: n(head?.freightCharges, po.freightCharges),
      packingCharges: n(head?.packingCharges, po.packingCharges), otherCharges: n(head?.otherCharges, po.otherCharges),
    };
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
      ...charges, isInterState: po.isInterState,
    });
    const number = (head?.number as string | null | undefined) ?? po.number;
    // Delivered to the PO's own plant (its address), not the head office's letterhead
    const [plant] = await ctx.tx.select({ name: plants.name, address: plants.address }).from(plants).where(eq(plants.id, po.plantId)).limit(1);
    // Or straight to a tooling vendor (deliver-to.ts), at its address
    const vendor = (version ? head?.deliverTo : po.deliverTo) as { name: string; address: string | null; city: string | null; pincode: string | null; phone: string | null } | null | undefined;
    const specs = await paperSpecs(ctx, live.map((l) => l.itemId));
    const content = await poPdf({
      deliverTo: vendor ? { name: vendor.name, address: [vendor.address?.replace(/\s*\n\s*/g, ', '), vendor.city, vendor.pincode, vendor.phone].filter(Boolean).join(', ') || null } : plant?.address ? { name: `${profile.letterhead.name} (${plant.name})`, address: plant.address.replace(/\s*\n\s*/g, ', ') } : null,
      company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone,
      number, draft, date: version?.sentAt ?? po.sentAt ?? doc.createdAt, supplier,
      deliveryDate: version ? (head?.deliveryDate as string | null) ?? null : po.deliveryDate,
      paymentTermsLabel: await paymentTermsLabelOf(ctx, version ? (head?.paymentTerms as string | null) ?? po.paymentTerms : po.paymentTerms),
      // In Master › Reasons' words (Transport modes), as the payment terms are
      modeOfTransportLabel: await transportModeLabelOf(ctx, version ? (head?.modeOfTransport as string | null) ?? null : po.modeOfTransport),
      requisitions: [...new Set(mrRows.map((m) => numbers.get(m.mrId)).filter(Boolean) as string[])], rfqNumber: po.rfqId ? numbers.get(po.rfqId) ?? null : null,
      // Awarded on a review, or bought from an earlier quote (its number as the PO keeps it)
      quoteNumbers: po.sourceRef && po.source === 'old_quote' ? [po.sourceRef] : quoteDocs.map((q) => numbers.get(q.docId)).filter(Boolean) as string[],
      // The supplier's copy: one line per item at one rate (owner 2026-11-11), however many jobs' MR lines it buys for. The
      // PO keeps a line per MR line inside, so what is received still reaches each job
      lines: mergedForSupplier(live.map((l) => ({
        itemId: l.itemId, itemName: l.itemName, hsnCode: (l as { hsnCode?: string | null }).hsnCode || mrRows.find((m) => m.id === l.mrLineId)?.hsn || itemRows.find((i) => i.id === l.itemId)?.hsn || null,
        quantity: l.quantity, uom: l.uom, rate: l.rate, gstPercent: l.gstPercent, discountPercent: Number((l as { discountPercent?: number }).discountPercent ?? 0), taxableAmount: l.taxableAmount,
        stockUom: (l as { stockUom?: string }).stockUom, quantityStock: (l as { quantityStock?: number }).quantityStock,
      }))).map(({ itemId, discountPercent: _d, stockUom, quantityStock, ...l }) => ({ ...l, specification: specs.get(itemId) || null, inStock: inStockOf(l.uom, stockUom, quantityStock) })),
      // What it was ordered at (the PO's own amounts, or the version's as sent); subtotal and discount follow from its lines
      subtotal: money.subtotal, discountAmount: money.discountAmount,
      taxableAmount: n(head?.taxableAmount, po.taxableAmount), cgstAmount: n(head?.cgstAmount, po.cgstAmount), sgstAmount: n(head?.sgstAmount, po.sgstAmount), igstAmount: n(head?.igstAmount, po.igstAmount),
      isInterState: po.isInterState, ...charges, totalAmount: n(head?.totalAmount, po.totalAmount),
      remarks: version ? (head?.remarks as string | null) ?? null : po.remarks, onHold: version ? false : po.onHold, cancelled: !version && po.status === 'cancelled',
    });
    const shown = version?.revision ?? po.revision;
    return { fileName: fileNameOf(`${number ?? 'Draft-PO'}${number && shown ? `-R${shown}` : ''}`), content };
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
    const specs = await paperSpecs(ctx, rfq.lines.map((l) => l.itemId));
    const content = await rfqPdf({
      company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone,
      number: rfq.number, draft: rfq.status === 'draft', date: rfq.sentAt ?? doc.createdAt, supplier, quoteDeadline: rfq.quoteDeadline,
      paymentTermsLabel: await paymentTermsLabelOf(ctx, rfq.paymentTerms), deliveryTerms: rfq.deliveryTerms, validityDays: rfq.validityDays, remarks: rfq.remarks,
      // An item several MRs ask, once (owner 2026-11-26), as the supplier's page shows it
      lines: rfqGroups(rfq.lines).map(({ first: l, askedQuantity, quantity }) => ({ itemName: l.itemName, specification: l.specification || specs.get(l.itemId) || null, quantity: askedQuantity, uom: l.askedUom, inStock: inStockOf(l.askedUom, l.uom, quantity) })),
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
    const { labels } = await grnRejectReasons(ctx);
    const reasonOf = (returnLineId: string | null) => {
      const code = returnLineId ? pr.lines.find((l) => l.id === returnLineId)?.rejectionReason ?? null : null;
      return (code && labels[code]) || code || '-';
    };
    // Paper in the sheets that go back, its rate per sheet; the money is the PO's (owner 2027-01-01: Kg on the RFQ and the PO only)
    const inSheets = (l: (typeof dn.lines)[number]) => (l.kind !== 'charges' && l.uom !== 'Sheets' && l.quantityStock > 0 && pr.lines.find((p) => p.id === l.returnLineId)?.uom === 'Sheets'
      ? { quantity: l.quantityStock, uom: 'Sheets', unitValue: Math.round(((l.unitValue * l.quantity) / l.quantityStock) * 100) / 100 } : {});
    const content = await debitNotePdf({
      company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone,
      number: dn.number, date: doc.createdAt, supplier: partyOf(dn.supplierSnapshot), poNumber: numbers.get(dn.poId) ?? null, returnNumber: numbers.get(dn.returnId) ?? null,
      settled: dn.status === 'settled', settlementReference: dn.settlementReference,
      lines: dn.lines.map((l) => ({
        itemName: l.itemName, hsnCode: l.hsnCode ?? null, quantity: l.kind === 'charges' ? null : l.quantity, uom: l.uom, unitValue: l.unitValue, ...inSheets(l), reason: reasonOf(l.returnLineId), taxableAmount: l.taxableAmount, gstPercent: l.gstPercent, amount: l.amount,
      })),
      chargesAmount: dn.chargesAmount, taxableAmount: dn.taxableAmount, cgstAmount: dn.cgstAmount, sgstAmount: dn.sgstAmount, igstAmount: dn.igstAmount, isInterState: dn.isInterState, totalAmount: dn.totalAmount,
    });
    return { fileName: fileNameOf(dn.number), content };
  }
}
