import { WAITING_FOR_WHATSAPP } from '../../../integration/messaging/outbound.service';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { qualified } from '../../../db/sql-helpers';
import { AuditService } from '../../../core/audit/audit.service';
import { can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx } from '../../../db/db.service';
import {
  companies, documents, items, materialRequisitions, mrLines, outboundMessages, outboxEvents, purchaseOrders, quotationReviews, reviewAwards, rfqLines, rfqSuppliers, suppliers,
} from '../../../db/schema';
import { localToday, DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import { QuotationReviewService } from '../../../modules/purchasing/quotation-review.service';
import { RfqService } from '../../../modules/purchasing/rfq.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { awardOrderedSql } from '../../../modules/purchasing/procurement-quantities.service';
import { L, people, person, supplierRefs } from '../shared';
import {
  ChangeRow, Comparison, CS_LABELS, csStatusOf, endOfDay, HistoryEntry, itemModelOf, lastSelection, oldPoRef, oldQuote, oldSnapshot, PlatformQuote, reviewHistory, rfqListStatusOf, rfqStatusOf,
} from './old-rfq';
import { paperSpecs } from '../../../modules/inventory-desk/item-views';

type Rfq = Awaited<ReturnType<RfqService['get']>>;
type Review = Awaited<ReturnType<QuotationReviewService['get']>>;
type Row = Record<string, unknown>;

/** An RFQ line with what the current app's line says about it (its MR line by index, the unit asked, the factor to stock) */
export interface LineInfo {
  id: string; index: number; lineNo: number; itemId: string; itemName: string; itemType: string; itemCode: string; hsnCode: string | null; specification: string;
  unit: string; quantity: number; stockUom: string; stockQuantity: number; factor: number; mrLineId: string; mrId: string; mrNumber: string; mrItemIndex: number; requiredBy: string | null; mrType: string;
}

/**
 * Reads what the current RFQ, quotation review and list screens show, from the platform's own records (RfqService.get,
 * QuotationReviewService.get, the change documents, the POs made from a review, the messages sent) and puts them in
 * the current app's shapes (old-rfq.ts). Lookups only: every figure is the platform's.
 */
@Injectable()
export class CompatRfqReader {
  constructor(
    private readonly rfqs: RfqService,
    private readonly reviews: QuotationReviewService,
    private readonly items: ItemsService,
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
  ) {}

  async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c?.timeZone || DEFAULT_TIME_ZONE);
  }

  /** The RFQ's lines with their MR line (its index on the MR), item and the factor of the unit asked to the stock unit */
  async lines(ctx: Ctx, rfq: Rfq): Promise<LineInfo[]> {
    const rows = await ctx.tx.select({
      id: rfqLines.id, mrId: mrLines.mrId, mrLineNo: mrLines.lineNo, mrNumber: documents.number, requiredBy: materialRequisitions.requiredBy, mrType: materialRequisitions.mrType,
      itemType: items.itemType, itemCode: items.code, hsnCode: items.hsnCode,
    }).from(rfqLines).innerJoin(mrLines, eq(mrLines.id, rfqLines.mrLineId)).innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId))
      .innerJoin(documents, eq(documents.id, mrLines.mrId)).innerJoin(items, eq(items.id, rfqLines.itemId)).where(eq(rfqLines.rfqId, rfq.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const specs = await paperSpecs(ctx, rfq.lines.map((l) => l.itemId));
    const out: LineInfo[] = [];
    for (const [index, l] of rfq.lines.entries()) {
      const r = byId.get(l.id);
      const factor = l.askedUom === l.uom ? 1 : await this.items.toStockUnits(ctx, l.itemId, 1, l.askedUom);
      out.push({
        id: l.id, index, lineNo: l.lineNo, itemId: l.itemId, itemName: l.itemName, itemType: r?.itemType ?? 'other', itemCode: r?.itemCode ?? '', hsnCode: r?.hsnCode ?? null, specification: l.specification || specs.get(l.itemId) || '',
        unit: l.askedUom, quantity: l.askedQuantity, stockUom: l.uom, stockQuantity: l.quantity, factor, mrLineId: l.mrLineId, mrId: r?.mrId ?? '', mrNumber: r?.mrNumber ?? '',
        mrItemIndex: (r?.mrLineNo ?? 1) - 1, requiredBy: r?.requiredBy ?? null, mrType: r?.mrType ?? '',
      });
    }
    return out;
  }

  /** The RFQ's live review: its latest one not cancelled (the current app's openFor), or null */
  async liveReview(ctx: Ctx, rfqId: string): Promise<Review | null> {
    const [r] = await ctx.tx.select({ id: quotationReviews.id }).from(quotationReviews).innerJoin(documents, eq(documents.id, quotationReviews.id))
      .where(and(eq(quotationReviews.rfqId, rfqId), ne(documents.status, 'cancelled'))).orderBy(desc(quotationReviews.createdAt)).limit(1);
    return r ? this.reviews.get(ctx, r.id) : null;
  }

  /** Every review of the RFQ, oldest first (its activity tells each one's steps) */
  async reviewsOf(ctx: Ctx, rfqId: string) {
    return ctx.tx.select({ id: quotationReviews.id, number: documents.number, status: documents.status }).from(quotationReviews).innerJoin(documents, eq(documents.id, quotationReviews.id))
      .where(eq(quotationReviews.rfqId, rfqId)).orderBy(asc(quotationReviews.createdAt));
  }

  /** The POs a review of the RFQ made (draft without a number until sent), oldest first */
  async posOf(ctx: Ctx, where: { rfqId?: string; reviewId?: string }) {
    return ctx.tx.select({ id: purchaseOrders.id, number: documents.number, status: documents.status, supplierId: purchaseOrders.supplierId, totalAmount: purchaseOrders.totalAmount, reviewId: purchaseOrders.reviewId, createdAt: purchaseOrders.createdAt })
      .from(purchaseOrders).innerJoin(documents, eq(documents.id, purchaseOrders.id))
      // A draft deleted is not one of them any more (the current app's delete)
      .where(and(eq(purchaseOrders.source, 'rfq'), isNull(purchaseOrders.deletedAt), where.rfqId ? eq(purchaseOrders.rfqId, where.rfqId) : undefined, where.reviewId ? eq(purchaseOrders.reviewId, where.reviewId) : undefined))
      .orderBy(asc(purchaseOrders.createdAt));
  }

  /** Each supplier's latest RFQ message per channel (the current app's emailStatus / waStatus) */
  private async messages(ctx: Ctx, rfqId: string) {
    const rows = await ctx.tx.select({ channel: outboundMessages.channel, partyId: outboundMessages.partyId, status: outboundMessages.status, lastError: outboundMessages.lastError, sentAt: outboundMessages.sentAt, deliveredAt: outboundMessages.deliveredAt, readAt: outboundMessages.readAt, deliveryStatus: outboundMessages.deliveryStatus, recipient: outboundMessages.recipient })
      .from(outboundMessages).where(and(eq(outboundMessages.docId, rfqId), eq(outboundMessages.recipientKind, 'supplier'))).orderBy(asc(outboundMessages.createdAt));
    const out = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (r.partyId) out.set(`${r.channel}:${r.partyId}`, r);
    return out;
  }

  /** The suppliers named by the events of the RFQ's transactions (who was added, who withdrawn) */
  async supplierEvents(ctx: Ctx, rfqId: string) {
    const rows = await ctx.tx.select({ type: outboxEvents.type, at: outboxEvents.createdAt, payload: outboxEvents.payload }).from(outboxEvents)
      .where(and(eq(outboxEvents.docId, rfqId), inArray(outboxEvents.type, ['RFQ.quote_link', 'RFQ.supplier_withdrawn'])));
    return rows.map((r) => {
      const p = (r.payload ?? {}) as { supplierId?: string; supplierName?: string; why?: string };
      return { type: r.type, at: r.at, supplierId: p.supplierId ?? null, supplierName: p.supplierName ?? null, why: p.why ?? null };
    });
  }

  /** A review's history in the current app's words (cs.history), with the supplier names of the RFQ */
  async historyOf(ctx: Ctx, reviewId: string, rfq: Rfq, poCount = 0): Promise<HistoryEntry[]> {
    const rows = (await this.audit.history(ctx, reviewId)) as ChangeRow[];
    const names = new Map(rfq.suppliers.map((s) => [s.supplierId, s.name]));
    return reviewHistory(rows, (id) => names.get(id) ?? 'Supplier', poCount);
  }

  /** The RFQ as the current app's GET /inventory/rfq/:id answers it (vendorRFQ.service getById) */
  async rfqDoc(ctx: Ctx, rfqId: string, preloaded?: Rfq): Promise<Row> {
    const rfq = preloaded ?? await this.rfqs.get(ctx, rfqId);
    const doc = await this.docs.get(ctx, rfq.id);
    const lines = await this.lines(ctx, rfq);
    const today = await this.today(ctx, rfq.companyId);
    const review = await this.liveReview(ctx, rfq.id);
    const history = review ? await this.historyOf(ctx, review.id, rfq) : [];
    const refs = await supplierRefs(ctx, rfq.suppliers.map((s) => s.supplierId));
    // As the current app populates suppliers.supplier: its GST registration, contact and WhatsApp too (the quote form prices by them)
    if (refs.size) {
      const more = await ctx.tx.select({ id: suppliers.id, gstRegistrationType: suppliers.gstRegistrationType, contactName: suppliers.contactName, contactPhone: suppliers.contactPhone, contactEmail: suppliers.contactEmail, paymentTerms: suppliers.paymentTerms, whatsappNumber: suppliers.whatsappNumber, whatsappGroupId: suppliers.whatsappGroupId, whatsappConsent: suppliers.whatsappConsent, stateCode: suppliers.stateCode })
        .from(suppliers).where(inArray(suppliers.id, [...refs.keys()]));
      for (const m of more) {
        const ref = refs.get(m.id) as unknown as Row;
        Object.assign(ref, { gstRegistrationType: m.gstRegistrationType, concernPersonName: m.contactName, concernPersonPhoneNo: m.contactPhone, concernPersonEmail: m.contactEmail, paymentTerms: m.paymentTerms, whatsappNumber: m.whatsappNumber, whatsappGroupId: m.whatsappGroupId, whatsappConsent: m.whatsappConsent, stateCode: m.stateCode });
      }
    }
    const invited = new Map((await ctx.tx.select({ supplierId: rfqSuppliers.supplierId, invitedAt: rfqSuppliers.invitedAt }).from(rfqSuppliers).where(eq(rfqSuppliers.rfqId, rfq.id))).map((r) => [r.supplierId, r.invitedAt]));
    const msgs = await this.messages(ctx, rfq.id);
    const pos = await this.posOf(ctx, { rfqId: rfq.id });
    const changes = (await this.audit.history(ctx, rfq.id)) as ChangeRow[];
    const cancelled = doc.status === 'cancelled' ? [...changes].reverse().find((c) => c.action === 'cancel') : undefined;
    const selection = lastSelection(history);
    const who = await people(ctx, [doc.createdBy, cancelled?.userId, selection?.by]);
    const docOf = new Map(rfq.quotes.map((q) => [q.id, q.docId]));
    const lineRefs = lines.map((l) => ({ id: l.id, index: l.index, itemName: l.itemName, itemType: l.itemType, unit: l.unit }));
    const supplierOf = (id: string, name: string) => refs.get(id) ?? { _id: L(id), id: L(id), supplierName: name };

    // A supplier whose PO from the review was cancelled and whose award is not open any more: its award withdrawn
    // (the current app's quote.awardWithdrawn: shown, never selected again)
    const withdrawn = new Map<string, { at: Date | string; reason: string; purchaseOrder: string | null }>();
    for (const f of review?.failedSuppliers ?? []) {
      if ((review?.awards ?? []).some((a) => a.supplierId === f.supplierId && a.released)) continue;
      const cancel = (await this.audit.history(ctx, f.poId) as ChangeRow[]).filter((c) => c.action === 'cancel').pop();
      withdrawn.set(f.supplierId, { at: cancel?.at ?? doc.updatedAt, reason: `its purchase order ${f.poLabel} was cancelled${cancel?.reason ? `: ${cancel.reason}` : ''}`, purchaseOrder: L(f.poId) });
    }
    const entries = rfq.suppliers.map((s) => {
      const current = rfq.quotes.find((q) => q.supplierId === s.supplierId && q.status === 'current');
      const at = invited.get(s.supplierId);
      const added = !!(rfq.sentAt && at && new Date(at).getTime() > new Date(rfq.sentAt).getTime());
      const email = msgs.get(`email:${s.supplierId}`);
      const wa = msgs.get(`whatsapp:${s.supplierId}`);
      const emailStatus = !email ? 'not_sent' : email.status === 'queued' ? 'sending' : email.status === 'sent' ? 'sent' : email.status === 'failed' ? 'failed' : /turned off|MAIL_TRANSPORT/i.test(email.lastError ?? '') ? 'email_off' : /address/i.test(email.lastError ?? '') ? 'no_email' : 'not_sent';
      // Queued while WhatsApp Web is not connected: it waits (not 'sending', which the page keeps asking about)
      const waWaits = wa?.status === 'queued' && wa.lastError === WAITING_FOR_WHATSAPP;
      const waStatus = !wa ? 'not_sent' : waWaits ? 'waiting' : wa.status === 'queued' ? 'sending' : wa.status === 'failed' ? 'failed' : wa.status === 'skipped' ? (/number|whatsapp/i.test(wa.lastError ?? '') && !/off|turned/i.test(wa.lastError ?? '') ? 'no_whatsapp' : 'not_sent')
        : wa.deliveryStatus === 'read' ? 'read' : wa.deliveryStatus === 'delivered' ? 'delivered' : 'sent';
      return {
        _id: L(s.supplierId), id: L(s.supplierId), supplier: supplierOf(s.supplierId, s.name), supplierName: s.name, supplierSnapshot: { name: s.name },
        sentAt: rfq.sentAt ? (added ? at : rfq.sentAt) : null, sentVia: 'manual', quoteReceived: s.response === 'quoted' && !!current,
        quoteId: current ? { ...oldQuote(current as PlatformQuote, rfq.id, lineRefs, supplierOf(s.supplierId, s.name), today), ...(withdrawn.get(s.supplierId) ? { awardWithdrawn: withdrawn.get(s.supplierId) } : {}) } : null,
        responseStatus: s.status === 'withdrawn' ? 'withdrawn' : s.response, respondedAt: current?.createdAt ?? null, respondedVia: current ? (current.source === 'supplier_link' ? 'vendor_link' : 'manual') : null,
        declineReason: s.declineReason ?? undefined, addedAfterSend: added, addedAt: added ? at : undefined, withdrawReason: s.withdrawnReason ?? undefined,
        email: s.link?.email ?? refs.get(s.supplierId)?.email ?? undefined, emailStatus, emailError: email?.status === 'failed' || email?.status === 'skipped' ? email.lastError ?? undefined : undefined, emailSentAt: email?.sentAt ?? undefined,
        waStatus, waError: wa?.status === 'failed' || wa?.status === 'skipped' ? wa.lastError ?? undefined : undefined, waSentAt: wa?.sentAt ?? undefined, waDeliveredAt: wa?.deliveredAt ?? undefined, waReadAt: wa?.readAt ?? undefined,
        firstViewedAt: s.link?.openedAt ?? undefined, lastViewedAt: s.link?.openedAt ?? undefined, viewCount: s.link?.openedAt ? 1 : 0,
        linkStatus: s.link?.status ?? null, linkExpiresAt: s.link?.expiresAt ?? null,
      };
    });

    // Each award as the current app keeps it (S5c): its part on a live PO (purchaseOrder), and its part no PO orders
    // (a draft deleted or a line taken off; releasedFrom: what a cancelled PO left, for the review to re-award or release)
    const poRef = (id: string | null) => { const po = id ? pos.find((p) => p.id === id) : undefined; return po ? { _id: L(po.id), poNumber: po.number, poStatus: oldPoRef(po).poStatus } : undefined; };
    const awards = (review?.awards ?? []).flatMap((a) => {
      const line = lines.find((l) => l.id === a.rfqLineId);
      const q = rfq.quotes.find((x) => x.id === a.quoteId);
      const ql = q?.lines.find((x) => x.rfqLineId === a.rfqLineId);
      const name = rfq.suppliers.find((s) => s.supplierId === a.supplierId)?.name ?? '';
      const inLine = (v: number) => Math.round((v / (line?.factor || 1)) * 1e6) / 1e6;
      const base = {
        rfqItemIndex: line?.index ?? 0, supplier: { _id: L(a.supplierId), supplierName: name }, supplierName: name, supplierSnapshot: { name },
        quote: { _id: L(docOf.get(a.quoteId) ?? a.quoteId), quoteNumber: q?.number ?? null, validUntil: endOfDay(q?.validUntil) }, rate: ql?.rate, awardedAt: selection?.at,
      };
      const parts = [];
      if (a.ordered > 1e-9 && a.poId) parts.push({ ...base, quantity: inLine(Math.min(a.ordered, a.quantity)), awardedQty: inLine(a.quantity), purchaseOrder: poRef(a.poId) });
      if (a.open > 1e-9 || !parts.length) {
        const from = a.releasedFromPoId ? pos.find((p) => p.id === a.releasedFromPoId) : undefined;
        parts.push({ ...base, quantity: inLine(a.open || a.quantity), awardedQty: inLine(a.quantity), purchaseOrder: undefined, ...(from ? { releasedFrom: { _id: L(from.id), poNumber: from.number, poStatus: 'cancelled', status: 1 } } : {}) });
      }
      return parts;
    });
    const first = awards[0];
    const firstQuote = first ? rfq.quotes.find((q) => L(q.docId) === first.quote._id && q.status === 'current') : undefined;
    const mrIds = [...new Set(lines.map((l) => l.mrId).filter(Boolean))];
    const mrRefs = mrIds.map((id) => { const l = lines.find((x) => x.mrId === id) as LineInfo; return { _id: L(id), requisitionNo: l.mrNumber, requiredDate: endOfDay(l.requiredBy), isReorder: l.mrType === 'reorder' }; });
    // A cancelled PO leaves the RFQ (the current app takes it off rfq.purchaseOrders); the review keeps it in its history
    const live = pos.filter((p) => p.status !== 'cancelled');
    const poRefs = live.map(oldPoRef);
    const hasAwards = (review?.awards.length ?? 0) > 0 && review?.status === 'pending';
    // Every award on a live PO (none open): the current app's purchaseOrderGenerated / po_generated
    const allOrdered = !!review && review.awards.length > 0 && review.awards.every((a) => a.open <= 1e-9) && live.length > 0;
    const toOrder = !!review && review.awards.some((a) => a.open > 1e-9 && !a.released);

    return {
      _id: L(rfq.id), id: L(rfq.id), rfqNumber: rfq.number, rfqDate: doc.createdAt, validUntil: endOfDay(rfq.quoteDeadline), quoteDeadline: rfq.quoteDeadline, expectedDeliveryDate: null,
      materialRequisition: mrRefs[0] ?? null, materialRequisitions: mrRefs,
      suppliers: entries,
      items: lines.map((l) => ({
        _id: L(l.id), id: L(l.id), itemType: l.itemType, item: L(l.itemId), itemModel: itemModelOf(l.itemType), mrItemIndex: l.mrItemIndex, mrItemId: L(l.mrLineId), conversionFactor: l.factor,
        stockUom: l.stockUom, hsnCode: l.hsnCode ?? undefined, sources: [], itemName: l.itemName, itemCode: l.itemCode, specification: l.specification || undefined, quantity: l.quantity, unit: l.unit,
        stockQuantity: l.stockQuantity,
      })),
      paymentTerms: rfq.paymentTerms, deliveryTerms: rfq.deliveryTerms, specialInstructions: null, quotationValidity: rfq.validityDays, remarks: rfq.remarks,
      rfqStatus: rfqStatusOf(rfq.status, rfq.suppliers, hasAwards, allOrdered),
      selectedSupplier: first ? first.supplier : null, selectedQuote: first ? { _id: first.quote._id, quoteNumber: first.quote.quoteNumber, grandTotal: firstQuote?.totalAmount, subtotal: firstQuote?.taxableAmount, validUntil: first.quote.validUntil } : null,
      selectionReason: first ? selection?.comment ?? null : null, selectedAt: first ? selection?.at ?? null : null, selectedBy: first ? person(who, selection?.by) : null,
      awards, carriedQuotes: [],
      purchaseOrderGenerated: allOrdered, purchaseOrder: poRefs[0] ?? null, purchaseOrders: poRefs,
      cancelReason: cancelled?.reason ?? undefined, cancelledAt: cancelled?.at ?? undefined, cancelledBy: cancelled ? person(who, cancelled.userId) : undefined,
      deadlineHistory: [], status: 1, attachments: [],
      createdBy: person(who, doc.createdBy), createdAt: doc.createdAt, updatedAt: doc.updatedAt, sentAt: rfq.sentAt,
      quotationReview: review ? { _id: L(review.id), csNumber: review.number, status: csStatusOf(review.status, review.awards.length > 0, toOrder), sentAt: review.sentAt, sentBy: person(await people(ctx, [review.sentBy]), review.sentBy), version: review.version } : null,
      reviewRequired: true,
      extensionRequests: [],
    };
  }

  /** The current app's GET /quotation-review/:id: { cs, rfq, quotes, canSelect, reasonCannotSelect, actions } */
  async csAnswer(ctx: Ctx, reviewId: string, who: Principal): Promise<Row> {
    const review = await this.reviews.get(ctx, reviewId);
    const rfq = await this.rfqs.get(ctx, review.rfqId);
    const rfqDoc = await this.rfqDoc(ctx, rfq.id, rfq);
    const lines = await this.lines(ctx, rfq);
    const today = await this.today(ctx, rfq.companyId);
    const pos = await this.posOf(ctx, { reviewId });
    const history = await this.historyOf(ctx, reviewId, rfq, pos.length);
    const by = await people(ctx, [review.sentBy, ...history.map((h) => h.by), ...review.earlierVersions.map((v) => v.sentBackBy)]);
    const docOf = (id: string) => rfq.quotes.find((q) => q.id === id)?.docId ?? id;
    const snapLines = lines.map((l) => ({ id: l.id, index: l.index, itemName: l.itemName, itemType: l.itemType, unit: l.unit, quantity: l.quantity }));
    const status = csStatusOf(review.status, review.awards.length > 0, review.awards.some((a) => a.open > 1e-9 && !a.released));
    const selection = lastSelection(history);
    const lastOf = (type: string) => [...history].reverse().find((h) => h.type === type);
    const sentBack = lastOf('sent_back');
    const cancelled = lastOf('cancelled');
    const sentForPo = lastOf('sent_for_po');
    const names = [...new Set(review.awards.map((a) => rfq.suppliers.find((s) => s.supplierId === a.supplierId)?.name ?? 'Supplier'))];
    const remark = [...history].reverse().find((h) => h.type === 'sent_for_review')?.comment;
    const { canSelect, actions } = this.reviews.actionsFor(review, who);
    // The current app selects only while nothing is chosen (pending review): with a choice made the page offers Undo
    const select = actions.select && status === 'pending_review';
    const reviewer = can(who, 'quotationReview_approve', { companyId: review.companyId, plantId: review.plantId });
    const reasonCannotSelect = select ? null
      : status !== 'pending_review' ? (status === 'selected' ? `A supplier is already selected on ${review.number}.` : `${review.number} is ${(CS_LABELS[status] || status).toLowerCase()}: a supplier is selected only while it is pending review.`)
        : !reviewer ? 'Selecting the supplier needs the Quotation Review approve permission.'
          : `You sent ${review.number} for review: only a role with 'Review own quotation' may select the supplier on it.`;
    const cs = {
      _id: L(review.id), id: L(review.id), csNumber: review.number, status, statusLabel: CS_LABELS[status] ?? status, vendorRFQ: { _id: L(rfq.id), rfqNumber: rfq.number }, rfqNumber: rfq.number,
      materialRequisitions: (rfqDoc.materialRequisitions as Row[]).map((m) => ({ _id: m._id, requisitionNo: m.requisitionNo })), requisitionNos: (rfqDoc.materialRequisitions as Row[]).map((m) => m.requisitionNo),
      version: review.version, sentBy: person(by, review.sentBy), sentAt: review.sentAt, remarks: remark,
      snapshot: oldSnapshot(review.comparison as unknown as Comparison, review.sentAt, review.version, snapLines, docOf, today),
      previousSnapshots: review.earlierVersions.map((v) => oldSnapshot(v.comparison as unknown as Comparison, v.sentAt, v.version, snapLines, docOf, today)),
      selectedSuppliers: names, selectedBy: review.awards.length ? person(by, selection?.by) : undefined, selectedAt: review.awards.length ? selection?.at : undefined,
      selectionReason: review.awards.length ? selection?.comment : undefined, split: names.length > 1,
      purchaseOrders: pos.map(oldPoRef), sentForPoBy: sentForPo ? person(by, sentForPo.by) : undefined, sentForPoAt: review.sentForPoAt ?? undefined,
      returnRemark: sentBack?.comment, returnedBy: sentBack ? person(by, sentBack.by) : undefined, returnedAt: sentBack?.at,
      cancelReason: cancelled?.comment, cancelledBy: cancelled ? person(by, cancelled.by) : undefined, cancelledAt: cancelled?.at,
      history: history.map((h) => ({ ...h, by: h.by ? { _id: L(h.by), name: by.get(h.by)?.name ?? null } : null })),
      createdBy: person(by, review.sentBy), createdAt: review.sentAt, updatedAt: history.length ? history[history.length - 1].at : review.sentAt,
    };
    const quotes = (rfqDoc.suppliers as Row[]).filter((s) => s.quoteReceived && s.quoteId).map((s) => ({ ...(s.quoteId as Row), supplier: s.supplier }));
    return { cs, rfq: rfqDoc, quotes, canSelect: select, reasonCannotSelect, actions: { ...actions, select } };
  }

  /** The RFQ list's rows (the platform's list rows) as the current app's list rows */
  async listRows(ctx: Ctx, rows: { id: string; number: string | null; status: string; suppliers: number; quotes: number; responses: number; quoteDeadline: string | null; paymentTerms: string | null; sentAt: Date | null; createdAt: Date }[]): Promise<Row[]> {
    const ids = rows.map((r) => r.id);
    if (!ids.length) return [];
    const lines = await ctx.tx.select({ rfqId: rfqLines.rfqId, id: rfqLines.id, lineNo: rfqLines.lineNo, itemType: items.itemType, itemName: items.name, quantity: rfqLines.quantity, uom: items.stockUom, mrId: mrLines.mrId, mrNumber: documents.number })
      .from(rfqLines).innerJoin(items, eq(items.id, rfqLines.itemId)).innerJoin(mrLines, eq(mrLines.id, rfqLines.mrLineId)).innerJoin(documents, eq(documents.id, mrLines.mrId))
      .where(inArray(rfqLines.rfqId, ids)).orderBy(asc(rfqLines.lineNo));
    const asked = await ctx.tx.select({ rfqId: rfqSuppliers.rfqId, supplierId: rfqSuppliers.supplierId, status: rfqSuppliers.status, response: rfqSuppliers.response, name: suppliers.name, code: suppliers.code })
      .from(rfqSuppliers).innerJoin(suppliers, eq(suppliers.id, rfqSuppliers.supplierId)).where(inArray(rfqSuppliers.rfqId, ids)).orderBy(asc(suppliers.name));
    const reviewRows = await ctx.tx.select({
      rfqId: quotationReviews.rfqId, id: quotationReviews.id, number: documents.number, status: documents.status, sentAt: quotationReviews.createdAt, sentBy: quotationReviews.sentBy,
      awards: sql<number>`(select count(*)::int from ${reviewAwards} a where a.review_id = ${qualified(quotationReviews.id)})`,
      // S5c: awards no live PO orders (open), and of those the ones no cancelled PO released (to send for PO again)
      open: sql<number>`(select count(*)::int from ${reviewAwards} a where a.review_id = ${qualified(quotationReviews.id)} and a.quantity - ${awardOrderedSql('a')} > 0)`,
      toOrder: sql<number>`(select count(*)::int from ${reviewAwards} a where a.review_id = ${qualified(quotationReviews.id)} and a.quantity - ${awardOrderedSql('a')} > 0
        and not exists (select 1 from purchase_orders fp join documents fpd on fpd.id = fp.id join po_lines fpl on fpl.po_id = fp.id
          where fp.review_id = a.review_id and fp.supplier_id = a.supplier_id and fpl.rfq_line_id = a.rfq_line_id and fpd.status = 'cancelled' and fp.deleted_at is null))`,
    }).from(quotationReviews).innerJoin(documents, eq(documents.id, quotationReviews.id))
      .where(and(inArray(quotationReviews.rfqId, ids), ne(documents.status, 'cancelled'))).orderBy(desc(quotationReviews.createdAt));
    const pos = await ctx.tx.select({ rfqId: purchaseOrders.rfqId, id: purchaseOrders.id, number: documents.number, status: documents.status, supplierId: purchaseOrders.supplierId, totalAmount: purchaseOrders.totalAmount, createdAt: purchaseOrders.createdAt })
      .from(purchaseOrders).innerJoin(documents, eq(documents.id, purchaseOrders.id)).where(and(inArray(purchaseOrders.rfqId, ids), eq(purchaseOrders.source, 'rfq'), isNull(purchaseOrders.deletedAt))).orderBy(asc(purchaseOrders.createdAt));
    const docRows = await ctx.tx.select({ id: documents.id, createdBy: documents.createdBy, updatedAt: documents.updatedAt }).from(documents).where(inArray(documents.id, ids));
    const who = await people(ctx, [...docRows.map((d) => d.createdBy), ...reviewRows.map((r) => r.sentBy)]);
    return rows.map((r) => {
      const ls = lines.filter((l) => l.rfqId === r.id);
      const review = reviewRows.find((x) => x.rfqId === r.id);
      const mrIds = [...new Set(ls.map((l) => l.mrId))];
      const mrs = mrIds.map((id) => ({ _id: L(id), requisitionNo: ls.find((l) => l.mrId === id)?.mrNumber ?? null }));
      const poRefs = pos.filter((p) => p.rfqId === r.id && p.status !== 'cancelled').map((p) => oldPoRef({ ...p, supplierId: p.supplierId }));
      const allOrdered = !!review && review.awards > 0 && review.open === 0 && pos.some((p) => p.rfqId === r.id && p.status !== 'cancelled');
      const d = docRows.find((x) => x.id === r.id);
      return {
        _id: L(r.id), id: L(r.id), rowType: 'rfq', rfqNumber: r.number, rfqDate: r.createdAt, date: r.createdAt, validUntil: endOfDay(r.quoteDeadline), paymentTerms: r.paymentTerms,
        rfqStatus: rfqListStatusOf(r.status, r, !!review && review.status === 'pending' && review.awards > 0, allOrdered),
        materialRequisition: mrs[0] ?? null, materialRequisitions: mrs,
        items: ls.map((l) => ({ _id: L(l.id), itemType: l.itemType, itemName: l.itemName, quantity: Number(l.quantity), unit: l.uom })),
        suppliers: asked.filter((s) => s.rfqId === r.id).map((s) => ({
          _id: L(s.supplierId), supplier: { _id: L(s.supplierId), supplierName: s.name, supplierCode: s.code }, responseStatus: s.status === 'withdrawn' ? 'withdrawn' : s.response, quoteReceived: s.response === 'quoted',
        })),
        purchaseOrder: poRefs[0] ?? null, purchaseOrders: poRefs, purchaseOrderGenerated: allOrdered,
        quotationReview: review ? { _id: L(review.id), csNumber: review.number, status: csStatusOf(review.status, review.awards > 0, review.toOrder > 0), sentAt: review.sentAt, sentBy: person(who, review.sentBy) } : null,
        createdBy: person(who, d?.createdBy), createdAt: r.createdAt, updatedAt: d?.updatedAt ?? r.createdAt, sentAt: r.sentAt, status: 1,
      };
    });
  }
}
