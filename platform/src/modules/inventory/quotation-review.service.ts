import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, documents, quotationReviews, quotationReviewVersions, quotes, reviewAwards, rfqLines } from '../../db/schema';
import { optionalText } from '../masters/domain/fields';
import { ItemsService } from '../masters/items.service';
import { roundTo } from './domain/movement-types';
import { addDays } from './domain/batch-rules';
import { localToday } from './domain/posting-date';
import { PoService } from './po.service';
import { RfqService } from './rfq.service';

export const QR = 'QR';
const REVIEW = 'quotationReview_approve';
/**
 * Who reads a quotation review, everywhere it is read (its page, its count on the dashboard, its history, messages,
 * flow): its readers and its reviewers (owner decision 2026-10-31: choosing the supplier is reading it). The same
 * list as its type's readRights (registered in inventory.module)
 */
export const QR_READERS = ['quotationReview_read', REVIEW];

type Comparison = Awaited<ReturnType<RfqService['comparison']>>;

/**
 * Every line of the review has its choice: each line some supplier quoted has a supplier chosen (one or split), and
 * at least one is chosen
 */
export const selectedAll = (lines: { rfqLineId: string; offers: unknown[] }[], awarded: string[]): boolean => {
  const chosen = new Set(awarded);
  return chosen.size > 0 && lines.every((l) => !l.offers.length || chosen.has(l.rfqLineId));
};

/**
 * Quotation review (comparative statement), as agreed 2026-10-25: the buyer's last RFQ step sends the quotes here;
 * the reviewer (a right of its own; not the person who sent it, unless they hold its "_own" right) chooses the
 * supplier of each line, one or split by quantity, on the comparison as it was sent (frozen), then sends for PO: one
 * draft PO per chosen supplier at the quoted rates. Or sends it back to the buyer with a remark (the RFQ reopens); sent
 * again, it is the same review (its number kept, as the current app) in its next version, the earlier version kept
 * as it was sent back (its comparison, what had been chosen, the remark). Or cancels it (the RFQ is the buyer's
 * again). Each step's remark is kept with its change document: sent for review, sent back, sent again, chosen.
 */
@Injectable()
export class QuotationReviewService {
  constructor(
    private readonly docs: DocumentService,
    private readonly rfqs: RfqService,
    private readonly pos: PoService,
    private readonly items: ItemsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The RFQ's last step and the review it opens (or, sent back before, its next version), in one transaction. The
   * buyer's remark (the current app's remarks: "Mumbai is cheapest, Ahmedabad faster") is kept as the reason of the
   * review's change document of that step (its create, or its resend) and of the RFQ's
   */
  async sendRfqForReview(ctx: Ctx, rfqId: string, actor?: Principal, remark?: unknown) {
    const text = optionalText(remark, 'The remark', 1000) ?? undefined;
    const rfq = await this.rfqs.sendForReview(ctx, rfqId, actor, text);
    const comparison = await this.rfqs.comparison(ctx, rfqId);
    const [back] = await ctx.tx.select({ id: quotationReviews.id, version: quotationReviews.version }).from(quotationReviews)
      .innerJoin(documents, eq(documents.id, quotationReviews.id)).where(and(eq(quotationReviews.rfqId, rfqId), eq(documents.status, 'sent_back'))).limit(1);
    if (back) {
      await ctx.tx.update(quotationReviews).set({ comparison, version: back.version + 1, sentBy: ctx.userId, createdAt: new Date() }).where(eq(quotationReviews.id, back.id));
      await this.docs.transition(ctx, { id: back.id, action: 'resend', reason: text });
      await this.audit.record(ctx, { docType: QR, docId: back.id, action: 'update', changes: [{ field: 'version', from: back.version, to: back.version + 1 }] });
      return this.get(ctx, back.id);
    }
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: QR, companyId: rfq.companyId, plantId: rfq.plantId, from: { id: rfqId, relation: 'reviewed_in' }, reason: text ?? null });
    await ctx.tx.insert(quotationReviews).values({ id, tenantId: ctx.tenantId, rfqId, companyId: rfq.companyId, plantId: rfq.plantId, comparison, sentBy: ctx.userId });
    return this.get(ctx, id);
  }

  private async pending(ctx: Ctx, actor: Principal, reviewId: string) {
    const review = await this.get(ctx, reviewId);
    if (review.status !== 'pending') throw new DomainError(`${review.number} is ${review.status.replace(/_/g, ' ')}`, 409);
    const org = { companyId: review.companyId, plantId: review.plantId };
    assertCan(actor, REVIEW, org, `review the quotes of ${review.number}`);
    if (review.sentBy === actor.userId && !can(actor, `${REVIEW}_own`, org)) throw new DomainError(`You sent ${review.number} for review: choosing the supplier needs the right ${REVIEW}_own`, 403);
    return review;
  }

  /**
   * What the caller may do on the review now: the current app's actions and canSelect (its review page shows only
   * these). A reviewer for its company and plant (its sender only with the "_own" right) chooses, and once something
   * is chosen undoes it or sends for PO; sends it back or cancels it; all while it is pending. Nothing is dropped or
   * re-awarded on a review (owner decision: a cancelled PO's need goes straight back to the MR)
   */
  actionsFor(review: { status: string; companyId: string; plantId: string; sentBy: string | null; awards: unknown[] }, actor: Principal) {
    const org = { companyId: review.companyId, plantId: review.plantId };
    const decides = can(actor, REVIEW, org) && !(review.sentBy === actor.userId && !can(actor, `${REVIEW}_own`, org));
    const open = decides && review.status === 'pending';
    const chosen = review.awards.length > 0;
    const actions = { select: open, undoSelection: open && chosen, sendForPo: open && chosen, sendBack: open, cancel: open, dropAward: false, reaward: false };
    return { canSelect: actions.select, actions };
  }

  /** The review as its page reads it: with what the caller may do on it */
  withActions<T extends Parameters<QuotationReviewService['actionsFor']>[0]>(review: T, actor: Principal) {
    return { ...review, ...this.actionsFor(review, actor) };
  }

  private async todayOf(ctx: Ctx, companyId: string) {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(company.timeZone);
  }

  /**
   * Choose the supplier(s) of one RFQ line: each from its offer in the comparison, never more than it quoted, and
   * together never more than the line asks. Replaces the line's earlier choice. The reviewer's remark (the current
   * app's selection reason) is kept as the reason of its change document
   */
  async award(ctx: Ctx, actor: Principal, reviewId: string, rfqLineId: string, choices: { supplierId: string; quantity?: number }[], remark?: unknown) {
    const text = optionalText(remark, 'The remark', 1000);
    const review = await this.pending(ctx, actor, reviewId);
    const line = review.comparison.lines.find((l) => l.rfqLineId === rfqLineId);
    if (!line) throw new DomainError('That line is not on this review', 422);
    if (!Array.isArray(choices) || !choices.length) throw new DomainError('Choose at least one supplier (or undo the line)', 422);
    const [rfqLine] = await ctx.tx.select({ itemId: rfqLines.itemId }).from(rfqLines).where(eq(rfqLines.id, rfqLineId));
    const rows: (typeof reviewAwards.$inferInsert)[] = [];
    for (const choice of choices) {
      const offer = line.offers.find((o) => o.supplierId === choice.supplierId);
      if (!offer) throw new DomainError(`Line ${line.lineNo}: that supplier has no quote for it`, 422);
      if (rows.some((r) => r.supplierId === offer.supplierId)) throw new DomainError(`Line ${line.lineNo}: ${offer.supplierName} is chosen twice`, 422);
      // An expired quote is never chosen until the supplier extends it (the current app: Expired, no Select)
      const until = (offer as { validUntil?: string | null }).validUntil;
      if (until && until < (await this.todayOf(ctx, review.companyId))) throw new DomainError(`The quote of ${offer.supplierName} expired on ${until}: ask the supplier to extend it first`, 422);
      const quoted = await this.items.toStockUnits(ctx, rfqLine.itemId, offer.quantity, offer.uom);
      const quantity = choice.quantity ?? quoted;
      if (!(quantity > 0)) throw new DomainError(`Line ${line.lineNo}: the quantity must be more than 0`, 422);
      if (roundTo(quantity - quoted, 3) > 0) throw new DomainError(`Line ${line.lineNo}: ${offer.supplierName} quoted only ${quoted} ${line.uom}`, 422);
      rows.push({ tenantId: ctx.tenantId, reviewId, rfqLineId, quoteId: offer.quoteId, supplierId: offer.supplierId, quantity: String(quantity), awardedBy: actor.userId });
    }
    const total = rows.reduce((t, r) => t + Number(r.quantity), 0);
    if (roundTo(total - line.quantity, 3) > 0) throw new DomainError(`Line ${line.lineNo}: ${total} ${line.uom} chosen, more than the ${line.quantity} asked`, 422);
    await ctx.tx.delete(reviewAwards).where(and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, rfqLineId)));
    await ctx.tx.insert(reviewAwards).values(rows);
    await this.audit.record(ctx, { docType: QR, docId: reviewId, action: 'update', changes: [{ field: `line ${line.lineNo}`, from: null, to: rows.map((r) => ({ supplierId: r.supplierId, quantity: Number(r.quantity) })) }], reason: text });
    return this.get(ctx, reviewId);
  }

  /** A line's choice undone; the reviewer's remark (the current app's undo reason), if any, kept as its change document's reason */
  async undo(ctx: Ctx, actor: Principal, reviewId: string, rfqLineId: string, remark?: unknown) {
    const text = optionalText(remark, 'The remark', 1000);
    const review = await this.pending(ctx, actor, reviewId);
    const line = review.comparison.lines.find((l) => l.rfqLineId === rfqLineId);
    if (!line || !review.awards.some((a) => a.rfqLineId === rfqLineId)) throw new DomainError('Nothing chosen on that line', 422);
    await ctx.tx.delete(reviewAwards).where(and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, rfqLineId)));
    await this.audit.record(ctx, { docType: QR, docId: reviewId, action: 'update', changes: [{ field: `line ${line.lineNo}`, from: 'chosen', to: null }], reason: text });
    return this.get(ctx, reviewId);
  }

  /** One draft PO per chosen supplier, at its quote; the quotes must still be valid. The RFQ is done */
  async sendForPo(ctx: Ctx, actor: Principal, reviewId: string) {
    const review = await this.pending(ctx, actor, reviewId);
    if (!review.awards.length) throw new DomainError(`Choose a supplier on ${review.number} first`, 422);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, review.companyId));
    const today = localToday(company.timeZone);
    const rfq = await this.rfqs.get(ctx, review.rfqId);
    const poIds = [];
    for (const supplierId of [...new Set(review.awards.map((a) => a.supplierId))]) {
      const awards = review.awards.filter((a) => a.supplierId === supplierId);
      const quote = rfq.quotes.find((q) => q.id === awards[0].quoteId) as (typeof rfq.quotes)[number];
      if ((quote.validUntil as string) < today) throw new DomainError(`The quote of ${quote.supplierName} was valid until ${quote.validUntil}: send it back to the buyer to have it extended`, 409);
      const [q] = await ctx.tx.select().from(quotes).where(eq(quotes.id, quote.id));
      const lines = [];
      let ordered = 0;
      let leadDays = 0;
      for (const a of awards) {
        const ql = quote.lines.find((l) => l.rfqLineId === a.rfqLineId) as (typeof quote.lines)[number];
        leadDays = Math.max(leadDays, Number(ql.deliveryDays) || 0);
        const rl = rfq.lines.find((l) => l.id === a.rfqLineId) as (typeof rfq.lines)[number];
        ordered += (a.quantity / (await this.items.toStockUnits(ctx, rl.itemId, 1, ql.uom))) * ql.rate;
        lines.push({ itemId: rl.itemId, mrLineId: rl.mrLineId, rfqLineId: rl.id, quantityStock: a.quantity, uom: ql.uom, rate: ql.rate, discountPercent: ql.discountPercent ?? 0, gstPercent: ql.gstPercent });
      }
      // The quote's charges go to this PO in proportion to what it orders of the quoted value, as the current app
      // (all of them when everything quoted is ordered; a quarter when a quarter is)
      const quoted = quote.lines.filter((l) => l.quantity > 0 && l.rate > 0).reduce((t, l) => t + l.quantity * l.rate, 0);
      const share = quoted > 0 ? ordered / quoted : 1;
      const chargeOf = (amount: string) => roundTo(Number(amount) * share, 2);
      poIds.push(await this.pos.createFromReview(ctx, {
        reviewId, rfqId: rfq.id, companyId: review.companyId, plantId: review.plantId, supplierId, paymentTerms: q.paymentTerms, isInterState: q.isInterState,
        discountPercent: Number(q.discountPercent), freightCharges: chargeOf(q.freightCharges), packingCharges: chargeOf(q.packingCharges), otherCharges: chargeOf(q.otherCharges), lines,
        // Expected delivery: today plus the longest delivery days of the lines it orders, 7 when none (the current app's
        // deliveryDateFromLeadTimes, lead decision 2026-10-31); the buyer may change it on the draft
        deliveryDate: addDays(today, leadDays || 7),
      }));
    }
    await this.docs.transition(ctx, { id: reviewId, action: 'send_for_po' });
    await ctx.tx.update(quotationReviews).set({ sentForPoAt: new Date(), sentForPoBy: actor.userId }).where(eq(quotationReviews.id, reviewId));
    await this.rfqs.close(ctx, rfq.id);
    return { review: await this.get(ctx, reviewId), poIds };
  }

  /**
   * Back to the buyer with the remark: the RFQ takes quotes again; whoever sends it back chooses whether its suppliers
   * still asked are told (notifySuppliers, default true: "Quotation Reopened", or "open again" to one that never
   * quoted); this review is done. Answers the review and who was told (suppliersTold, notToldReason)
   */
  async sendBack(ctx: Ctx, actor: Principal, reviewId: string, remark: string, options: { notifySuppliers?: unknown } = {}) {
    const review = await this.pending(ctx, actor, reviewId);
    await this.docs.transition(ctx, { id: reviewId, action: 'send_back', reason: remark });
    // This version kept as it was sent back; the choices start again on the next one
    const [h] = await ctx.tx.select({ createdAt: quotationReviews.createdAt }).from(quotationReviews).where(eq(quotationReviews.id, reviewId));
    await ctx.tx.insert(quotationReviewVersions).values({
      tenantId: ctx.tenantId, reviewId, version: review.version, comparison: review.comparison, awards: review.awards, sentBy: review.sentBy, sentAt: h.createdAt,
      sentBackBy: actor.userId, remark: remark.trim(),
    });
    await ctx.tx.delete(reviewAwards).where(eq(reviewAwards.reviewId, reviewId));
    const { notice } = await this.rfqs.reopen(ctx, review.rfqId, remark, options);
    return { ...(await this.get(ctx, reviewId)), ...notice };
  }

  /**
   * Cancelled by the reviewer with a reason, while pending (the current app's cancel of a review): what was chosen is
   * dropped and the RFQ is back with the buyer, taking quotes again (its suppliers are not told), to be sent for review
   * again (a new review) or cancelled
   */
  async cancel(ctx: Ctx, actor: Principal, reviewId: string, reason: string) {
    const review = await this.pending(ctx, actor, reviewId);
    await this.docs.transition(ctx, { id: reviewId, action: 'cancel', reason });
    await ctx.tx.delete(reviewAwards).where(eq(reviewAwards.reviewId, reviewId));
    await this.rfqs.reopen(ctx, review.rfqId, `${review.number} cancelled: ${reason.trim()}`, { notifySuppliers: false });
    return this.get(ctx, reviewId);
  }

  async get(ctx: Ctx, reviewId: string) {
    const doc = await this.docs.get(ctx, reviewId);
    const [h] = await ctx.tx.select().from(quotationReviews).where(eq(quotationReviews.id, reviewId)).limit(1);
    if (!h) throw new DomainError('Quotation review not found', 404);
    // In the RFQ's line order (the rows themselves come in no fixed order): a PO made from them numbers its lines so
    const awards = (await ctx.tx.select({ a: reviewAwards }).from(reviewAwards).innerJoin(rfqLines, eq(rfqLines.id, reviewAwards.rfqLineId))
      .where(eq(reviewAwards.reviewId, reviewId)).orderBy(asc(rfqLines.lineNo), asc(reviewAwards.awardedAt), asc(reviewAwards.id))).map((r) => r.a);
    const earlier = await ctx.tx.select().from(quotationReviewVersions).where(eq(quotationReviewVersions.reviewId, reviewId)).orderBy(asc(quotationReviewVersions.version));
    const comparison = h.comparison as Comparison;
    return {
      id: h.id, number: doc.label, status: doc.status, version: h.version, rfqId: h.rfqId, companyId: h.companyId, plantId: h.plantId, sentBy: h.sentBy, sentAt: h.createdAt, sentForPoAt: h.sentForPoAt,
      earlierVersions: earlier.map((v) => ({ version: v.version, sentBy: v.sentBy, sentAt: v.sentAt, sentBackBy: v.sentBackBy, sentBackAt: v.sentBackAt, remark: v.remark, awards: v.awards as { rfqLineId: string; supplierId: string; quantity: number }[], comparison: v.comparison as Comparison })),
      comparison,
      awards: awards.map((a) => ({ rfqLineId: a.rfqLineId, quoteId: a.quoteId, supplierId: a.supplierId, quantity: Number(a.quantity), awardedBy: a.awardedBy })),
      // Every line has its choice (owner decision 2026-10-31; a line nobody quoted has none to make): the review stays
      // pending until Send for PO, which closes the RFQ
      selected: selectedAll(comparison.lines, awards.map((a) => a.rfqLineId)),
    };
  }
}
