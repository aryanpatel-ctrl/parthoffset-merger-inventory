import { Get, Param } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { can, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { debitNotes, documents, materialRequisitions, poLines, purchaseOrders, purchaseReturns, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PAYMENT_TERMS } from '../../../modules/inventory/domain/payment-terms';
import { MrService } from '../../../modules/inventory/mr.service';
import { QuotationReviewService } from '../../../modules/inventory/quotation-review.service';
import { RfqService } from '../../../modules/inventory/rfq.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { idIn, L, people, person, read } from '../shared';
import { oldCode } from '../../compat-shapes';
import { CompatRfqReader } from './rfq-reader';

type Row = Record<string, unknown>;
type Mr = Awaited<ReturnType<MrService['get']>>;
const MR_READERS = ['materialRequisition_read', 'materialRequisition_approve', 'rfq_read'];
const termsLabel = (v: string | null | undefined) => PAYMENT_TERMS.find((t) => t.value === v)?.label ?? v ?? null;

/**
 * S5c, the earlier RFQ of a re-order MR (after a debit note) or an order-increase MR (a supplementary MR "Order
 * increase: …"), as the current app's Create RFQ form and Create PO from earlier quotes read it:
 *   GET /inventory/material-requisition/:id/shortfall-sourcing  (vendorRFQ.carryOverOptions): the earlier RFQ and,
 *       per supplier's quote on it, its rate for what each line still needs, what it still offers, the total
 *       (cheapest first); never a supplier settled by a debit note for that need (RfqService.earlierQuoteOptions)
 *   GET /inventory/material-requisition/:id/earlier-rfq  (earlierRfq.service contextOf): that RFQ in full — why this
 *       RFQ (the return and debit note / the main MR), who was asked and answered, every quote, what the review chose,
 *       the POs made and their receipts; rates and totals only for those who read RFQs, the debit note's money only
 *       for those who read debit notes (owner default 2026-10-28)
 * Any other MR: { applies: false } / null, as the current app.
 */
@CompatController('inventory/material-requisition')
export class CompatEarlierRfqController {
  constructor(
    private readonly db: DbService,
    private readonly mrs: MrService,
    private readonly rfqs: RfqService,
    private readonly reviews: QuotationReviewService,
    private readonly reader: CompatRfqReader,
  ) {}

  private async mrOf(ctx: Ctx, who: Principal, id: unknown) {
    const mr = await this.mrs.get(ctx, await idIn(ctx.tx, materialRequisitions, id, 'Material Requisition not found'));
    if (mr.deletedAt) throw new CompatError(404, 'Material Requisition not found');
    const org = { companyId: mr.companyId, plantId: mr.plantId };
    if (!MR_READERS.some((r) => can(who, r, org))) throw new CompatError(403, 'You do not have permission for this action');
    return mr;
  }

  /** What kind of earlier RFQ applies: a re-order after a debit note, an order increase, else none */
  private kindOf(mr: Mr): 'debit_note' | 'order_increase' | null {
    if (mr.mrType === 'reorder') return 'debit_note';
    if (mr.mrType === 'supplementary' && /^Order increase:/.test(mr.purpose ?? '')) return 'order_increase';
    return null;
  }

  /** Why the RFQ: the purchase return and debit note a re-order came from / the main MR an order increase adds to */
  private async whyOf(ctx: Ctx, mr: Mr, kind: 'debit_note' | 'order_increase', who: Principal) {
    if (kind === 'order_increase') {
      const [main] = (await ctx.tx.execute<{ id: string; number: string | null }>(sql`
        select d.id, d.number from document_links k join documents d on d.id = k.from_id where k.to_id = ${mr.id} and k.relation = 'supplemented_by' limit 1`)).rows;
      return { kind, parentMr: main ? { _id: L(main.id), requisitionNo: main.number } : null, orderIncrease: null, text: mr.purpose ?? null, failedPo: null };
    }
    const [link] = (await ctx.tx.execute<{ id: string }>(sql`
      select k.from_id as id from document_links k join documents d on d.id = k.from_id where k.to_id = ${mr.id} and k.relation = 'reordered_as' and d.doc_type = 'PRET' limit 1`)).rows;
    if (!link) return { kind, failedPo: null };
    const [pr] = await ctx.tx.select({ id: purchaseReturns.id, poId: purchaseReturns.poId, grnId: purchaseReturns.grnId, supplierId: purchaseReturns.supplierId, number: documents.number, status: documents.status })
      .from(purchaseReturns).innerJoin(documents, eq(documents.id, purchaseReturns.id)).where(eq(purchaseReturns.id, link.id));
    const [dn] = await ctx.tx.select({ id: debitNotes.id, number: documents.number, status: documents.status, totalAmount: debitNotes.totalAmount })
      .from(debitNotes).innerJoin(documents, eq(documents.id, debitNotes.id)).where(eq(debitNotes.returnId, link.id)).limit(1);
    const [po] = pr ? await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, pr.poId)) : [];
    const [grn] = pr ? await ctx.tx.select({ number: documents.number, at: documents.createdAt }).from(documents).where(eq(documents.id, pr.grnId)) : [];
    const [sup] = pr ? await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, pr.supplierId)) : [];
    const money = can(who, 'debitNote_read', { companyId: mr.companyId, plantId: mr.plantId });
    return {
      kind,
      failedPo: pr ? { _id: L(pr.poId), poNumber: po?.number ?? null, supplierName: sup?.name ?? null, supplier: L(pr.supplierId) } : null,
      purchaseReturn: pr ? { _id: L(pr.id), returnNumber: pr.number, returnStatus: pr.status, grn: grn ? { _id: L(pr.grnId), grnNumber: grn.number, receiptDate: grn.at } : null, lines: [] } : null,
      debitNote: dn ? { _id: L(dn.id), debitNoteNumber: dn.number, debitNoteStatus: oldCode('debitNote', dn.status) ?? dn.status, ...(money ? { totalAmount: Number(dn.totalAmount) } : {}) } : null,
    };
  }

  /** The earlier RFQ and the quotes on it for what the MR's lines still need (the current app's carryOverOptions) */
  private async sourcing(ctx: Ctx, mr: Mr, kind: 'debit_note' | 'order_increase') {
    const figures = await this.mrs.figures(ctx, mr.id);
    const needy = mr.lines.filter((l) => (figures.find((f) => f.lineId === l.id)?.figures.toRfq ?? 0) > 0);
    const per = new Map<string, Awaited<ReturnType<RfqService['earlierQuoteOptions']>>['options']>();
    for (const l of needy) per.set(l.id, (await this.rfqs.earlierQuoteOptions(ctx, l.id)).options.filter((o) => !o.debited));
    // The earlier RFQ: the one asking the most of these lines (the newest of those)
    const covering = new Map<string, Set<string>>();
    for (const [lineId, list] of per) for (const o of list) covering.set(o.rfqId, (covering.get(o.rfqId) ?? new Set()).add(lineId));
    const rfqId = [...covering.entries()].sort((a, b) => b[1].size - a[1].size || (b[0] > a[0] ? 1 : -1))[0]?.[0] ?? null;
    if (!rfqId) return { rfqId: null, rfq: null, options: [] as Row[] };
    const rfq = await this.rfqs.get(ctx, rfqId);
    const lines = await this.reader.lines(ctx, rfq);
    const quoteIds = [...new Set([...per.values()].flat().filter((o) => o.rfqId === rfqId).map((o) => o.quoteId))];
    const options = quoteIds.map((quoteId) => {
      const any = [...per.values()].flat().find((o) => o.quoteId === quoteId) as NonNullable<ReturnType<typeof per.get>>[number];
      const ls = needy.map((l) => {
        const o = (per.get(l.id) ?? []).find((x) => x.quoteId === quoteId);
        const rl = o ? lines.find((x) => x.id === o.rfqLineId) : undefined;
        return o ? { rfqItemIndex: rl?.index ?? 0, itemName: l.itemName, unit: o.uom, need: o.need, rate: o.rate, gstPercent: o.gstPercent, deliveryDays: o.deliveryDays ?? null, free: o.free, enough: o.enough } : null;
      });
      const complete = ls.every(Boolean);
      const total = complete ? Math.round(ls.reduce((t, l) => t + (l as { rate: number; need: number }).rate * (l as { need: number }).need, 0) * 100) / 100 : null;
      return {
        quoteId: L(quoteId), quoteNumber: any.quoteNumber, supplier: { _id: L(any.supplierId), supplierName: any.supplierName }, validUntil: any.validUntil, expired: any.expired,
        complete, enough: complete && ls.every((l) => (l as { enough: boolean }).enough), lines: ls, total,
      };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    return { rfqId, rfq: { _id: L(rfq.id), rfqNumber: rfq.number, paymentTerms: rfq.paymentTerms }, options };
  }

  @Get(':id/shortfall-sourcing')
  @RequirePermission(MR_READERS)
  async shortfallSourcing(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Shortfall sourcing', await read(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, who, id);
      const kind = this.kindOf(mr);
      if (!kind) return { applies: false };
      const why = await this.whyOf(ctx, mr, kind, who);
      const { rfq, options } = await this.sourcing(ctx, mr, kind);
      const dn = (why as { debitNote?: { debitNoteNumber: string | null } | null }).debitNote;
      const pr = (why as { purchaseReturn?: { returnNumber: string | null } | null }).purchaseReturn;
      return {
        applies: true, ...(kind === 'order_increase' ? { kind } : {}), parentMr: (why as { parentMr?: unknown }).parentMr ?? undefined, orderIncrease: null,
        returnNumber: pr?.returnNumber ?? undefined, debitNoteNumber: dn?.debitNoteNumber ?? undefined, failedPo: why.failedPo ?? null,
        excludedSuppliers: why.failedPo ? [why.failedPo.supplier] : [], rfq, options,
      };
    }));
  }

  @Get(':id/earlier-rfq')
  @RequirePermission(MR_READERS)
  async earlierRfq(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Earlier RFQ', await read(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, who, id);
      const kind = this.kindOf(mr);
      if (!kind) return null;
      const why = await this.whyOf(ctx, mr, kind, who);
      const { rfqId } = await this.sourcing(ctx, mr, kind);
      if (!rfqId) return { applies: true, kind, why, rfq: null, suppliers: [], quotes: [], review: null, after: [] };
      const rates = can(who, 'rfq_read', { companyId: mr.companyId, plantId: mr.plantId });
      const doc = await this.reader.rfqDoc(ctx, rfqId);
      const review = await this.reader.liveReview(ctx, rfqId);
      const chosen = new Set((review?.awards ?? []).map((a) => a.quoteId));
      const today = new Date().toISOString().slice(0, 10);
      const entries = (doc.suppliers as Row[]) ?? [];
      const quotes = entries.filter((e) => e.quoteId).map((e) => {
        const q = e.quoteId as Row;
        const expired = !!q.isExpired;
        return {
          _id: q.revisionId, quoteNumber: q.quoteNumber, supplierName: e.supplierName, revision: q.revision, quoteDate: q.quoteDate, validUntil: q.validUntil, expired,
          quoteStatus: chosen.has(String(q.revisionId)) ? 'selected' : expired ? 'expired' : review?.status === 'sent_for_po' ? 'rejected' : 'received', submittedVia: q.submittedVia,
          paymentTermsLabel: termsLabel(q.paymentTerms as string), deliveryTerms: doc.deliveryTerms ?? null, warrantyTerms: null, remarks: null, supplierRefNumber: null,
          lines: ((q.items as Row[]) ?? []).map((l) => ({ itemName: l.itemName, quotedQty: l.quotedQty, unit: l.unit, rate: rates ? l.rate : undefined, gstPercent: l.gstPercent, deliveryDays: l.deliveryDays, remarks: null, isAvailable: true })),
          ...(rates ? { subtotal: q.subtotal, totalGst: q.totalGst, freightCharges: q.freightCharges, packingCharges: q.packingCharges, otherCharges: q.otherCharges, grandTotal: q.grandTotal } : {}),
        };
      });
      // What happened after: the POs made from it, their lines and receipts
      const pos = await ctx.tx.select({ id: purchaseOrders.id, number: documents.number, status: documents.status, supplierId: purchaseOrders.supplierId, totalAmount: purchaseOrders.totalAmount, source: purchaseOrders.source, sourceReason: purchaseOrders.sourceReason })
        .from(purchaseOrders).innerJoin(documents, eq(documents.id, purchaseOrders.id)).where(and(eq(purchaseOrders.rfqId, rfqId), sql`${purchaseOrders.deletedAt} is null`)).orderBy(asc(purchaseOrders.createdAt));
      const names = new Map((pos.length ? await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, pos.map((p) => p.supplierId))) : []).map((x) => [x.id, x.name]));
      const lineRows = pos.length ? await ctx.tx.execute<{ po_id: string; item: string; quantity: string; uom: string; rate: string; received: string }>(sql`
        select l.po_id, i.name as item, l.quantity, l.uom, l.rate, l.received_stock as received from po_lines l join items i on i.id = l.item_id where l.po_id in ${pos.map((p) => p.id)} order by l.line_no`) : { rows: [] };
      const grns = pos.length ? await ctx.tx.execute<{ po_id: string; id: string; number: string | null; status: string; at: Date }>(sql`
        select g.po_id, d.id, d.number, d.status, d.created_at as at from grns g join documents d on d.id = g.id where g.po_id in ${pos.map((p) => p.id)} order by d.created_at`) : { rows: [] };
      const cancels = pos.length ? await ctx.tx.execute<{ doc_id: string; reason: string | null }>(sql`
        select doc_id, reason from change_log where doc_id in ${pos.map((p) => p.id)} and action = 'cancel'`) : { rows: [] };
      const after = pos.map((p) => ({
        _id: L(p.id), poNumber: p.number, poStatus: oldCode('po', p.status) ?? p.status, supplierName: names.get(p.supplierId) ?? null, ...(rates ? { totalAmount: Number(p.totalAmount) } : {}),
        how: p.source === 'old_quote' ? 'quote_reused' : 'rfq', reusedFor: p.sourceReason ?? null, cancellationReason: cancels.rows.find((c) => c.doc_id === p.id)?.reason ?? null,
        lines: lineRows.rows.filter((l) => l.po_id === p.id).map((l) => ({ itemName: l.item, quantity: Number(l.quantity), unit: l.uom, ...(rates ? { rate: Number(l.rate) } : {}), receivedQty: Number(l.received) })),
        grns: grns.rows.filter((g) => g.po_id === p.id).map((g) => ({ _id: L(g.id), grnNumber: g.number, grnStatus: oldCode('grn', g.status) ?? g.status, receiptDate: g.at })),
      }));
      const by = await people(ctx, [review?.sentBy ?? null]);
      return {
        applies: true, kind, why,
        rfq: {
          _id: doc._id, rfqNumber: doc.rfqNumber, rfqStatus: doc.rfqStatus, rfqDate: doc.rfqDate, createdBy: (doc.createdBy as { name?: string } | null)?.name ?? null, validUntil: doc.validUntil,
          paymentTerms: doc.paymentTerms, paymentTermsLabel: termsLabel(doc.paymentTerms as string), deliveryTerms: doc.deliveryTerms, quotationValidity: doc.quotationValidity,
          items: ((doc.items as Row[]) ?? []).map((l) => ({ itemName: l.itemName, quantity: l.quantity, unit: l.unit })), cancelReason: doc.cancelReason ?? null,
        },
        suppliers: entries.map((e) => ({ supplierName: e.supplierName, sentAt: e.sentAt, sentVia: e.sentVia, responseStatus: e.responseStatus, respondedAt: e.respondedAt, declineReason: e.declineReason ?? null, withdrawReason: e.withdrawReason ?? null, addedAfterSend: !!e.addedAfterSend })),
        quotes,
        review: review ? {
          _id: L(review.id), csNumber: review.number, selectedSuppliers: [...new Set(review.awards.map((a) => entries.find((e) => e._id === L(a.supplierId))?.supplierName as string).filter(Boolean))],
          split: new Set(review.awards.map((a) => a.supplierId)).size > 1, selectedBy: person(by, review.sentBy)?.name ?? null, selectedAt: review.sentForPoAt ?? null, selectionReason: null,
        } : null,
        after,
        today,
      };
    }));
  }
}
