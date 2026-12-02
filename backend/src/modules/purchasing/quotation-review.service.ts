import { randomUUID } from 'node:crypto';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, documents, poLines, purchaseOrders, quotationReviews, quotationReviewVersions, quotes, reviewAwards, rfqLines } from '../../db/schema';
import { idOf, optionalText } from '../../common/fields';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { roundTo } from '../../common/numbers';
import { addDays } from '../stock/domain/batch-rules';
import { DEFAULT_LEAD_DAYS, DEFAULT_LEAD_TIME_DAYS } from '../stock/domain/reorder-rules';
import { SettingsService } from '../../core/settings/settings.service';
import { localToday } from '../../common/local-dates';
import { PoService } from './po.service';
import { MrService } from '../stock/mr.service';
import { RfqService } from './rfq.service';

export const QR = 'QR';
const EPS = 1e-9;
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
    private readonly mrs: MrService,
    private readonly settings: SettingsService,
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

  private async pending(ctx: Ctx, actor: Principal, reviewId: string, statuses: string[] = ['pending']) {
    // One decision at a time on a review (a double click, two reviewers): the second sees the first's result
    await ctx.tx.execute(sql`select id from documents where id = ${reviewId} for update`);
    const review = await this.get(ctx, reviewId);
    if (!statuses.includes(review.status)) throw new DomainError(`${review.number} is ${review.status.replace(/_/g, ' ')}`, 409);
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
  actionsFor(review: { status: string; companyId: string; plantId: string; sentBy: string | null; awards: { open: number; released: boolean }[]; everOrdered: boolean; rfqClosed: boolean }, actor: Principal) {
    const org = { companyId: review.companyId, plantId: review.plantId };
    const decides = can(actor, REVIEW, org) && !(review.sentBy === actor.userId && !can(actor, `${REVIEW}_own`, org));
    const open = decides && review.status === 'pending';
    const sent = decides && review.status === 'sent_for_po';
    const chosen = review.awards.length > 0;
    const toOrder = review.awards.some((a) => a.open > EPS && !a.released);
    const released = review.awards.some((a) => a.released);
    // S5c: after Send for PO, what a deleted draft or a cut line left is sent for PO again; what a cancelled PO left
    // (released) is re-awarded to another quote or released back to the MR; the selection is undone only while no PO
    // was ever made from the review (every draft deleted)
    const actions = {
      select: open, undoSelection: (open && chosen) || (sent && chosen && !review.everOrdered), sendForPo: (open && chosen) || (sent && toOrder),
      sendBack: open && !review.rfqClosed, cancel: open, dropAward: sent && released, reaward: sent && released,
    };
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
  /**
   * Choices in stock units; `entryQuantity`: the same in the quote's unit as the reviewer chose it (300 Kg), which the PO
   * orders (SAP: the order unit's quantity leads, the base unit's is derived)
   */
  async award(ctx: Ctx, actor: Principal, reviewId: string, rfqLineId: string, choices: { supplierId: string; quantity?: number; entryQuantity?: number }[], remark?: unknown) {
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
      const units = await unitsOf(ctx);
      const quoted = units.round(await this.items.toStockUnits(ctx, rfqLine.itemId, offer.quantity, offer.uom), line.uom);
      if (choice.quantity !== undefined) units.assertQuantity(choice.quantity, line.uom, `Line ${line.lineNo}`);
      const quantity = choice.quantity ?? quoted;
      if (!(quantity > 0)) throw new DomainError(`Line ${line.lineNo}: the quantity must be more than 0`, 422);
      if (roundTo(quantity - quoted, 3) > 0) throw new DomainError(`Line ${line.lineNo}: ${offer.supplierName} quoted only ${quoted} ${line.uom}`, 422);
      // All it quoted, in another unit: the quote's own figure
      const entry = choice.entryQuantity ?? (choice.quantity === undefined && offer.uom !== line.uom ? offer.quantity : null);
      rows.push({ tenantId: ctx.tenantId, reviewId, rfqLineId, quoteId: offer.quoteId, supplierId: offer.supplierId, quantity: String(quantity), entryQuantity: entry === null ? null : String(entry), awardedBy: actor.userId });
    }
    const total = rows.reduce((t, r) => t + Number(r.quantity), 0);
    if (roundTo(total - line.quantity, 3) > 0) throw new DomainError(`Line ${line.lineNo}: ${total} ${line.uom} chosen, more than the ${line.quantity} asked`, 422);
    // A supplier whose PO from this review was cancelled lost its award (the current app's awardWithdrawn): never chosen again
    for (const r of rows) {
      const failed = review.failedSuppliers.find((f) => f.supplierId === r.supplierId);
      if (!failed) continue;
      const offer = line.offers.find((o) => o.supplierId === r.supplierId) as (typeof line.offers)[number];
      throw new DomainError(`${offer.quoteNumber ?? 'That quotation'} lost its award on ${review.rfqNumber} when its purchase order ${failed.poLabel} was cancelled; it cannot be selected again. Choose another quotation, or ask that supplier for a fresh quotation on a new RFQ.`, 422);
    }
    // Chosen again after a release (S5c: the RFQ is closed, its quantity went back to the MR): never more than the
    // MR still needs now (a new RFQ may have taken it meanwhile); what this line holds already is given back first
    if (review.rfqClosed) {
      const [rl] = await ctx.tx.select({ mrLineId: rfqLines.mrLineId }).from(rfqLines).where(eq(rfqLines.id, rfqLineId));
      const [ml] = await ctx.tx.execute<{ mr_id: string }>(sql`select mr_id from mr_lines where id = ${rl.mrLineId}`).then((x) => x.rows);
      const f = (await this.mrs.figures(ctx, ml.mr_id)).find((x) => x.lineId === rl.mrLineId)?.figures;
      const holding = review.awards.filter((a) => a.rfqLineId === rfqLineId).reduce((t, a) => t + a.open, 0);
      const free = roundTo((f?.toRfq ?? 0) + holding, 3);
      if (roundTo(total - free, 3) > 0) throw new DomainError(`Line ${line.lineNo}: only ${free} ${line.uom} is still needed (the rest was bought meanwhile): choose that much at most`, 422);
    }
    await ctx.tx.delete(reviewAwards).where(and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, rfqLineId)));
    await ctx.tx.insert(reviewAwards).values(rows);
    await this.audit.record(ctx, { docType: QR, docId: reviewId, action: 'update', changes: [{ field: `line ${line.lineNo}`, from: null, to: rows.map((r) => ({ supplierId: r.supplierId, quantity: Number(r.quantity) })) }], reason: text });
    return this.get(ctx, reviewId);
  }

  /** A line's choice undone; the reviewer's remark (the current app's undo reason), if any, kept as its change document's reason */
  async undo(ctx: Ctx, actor: Principal, reviewId: string, rfqLineId: string, remark?: unknown) {
    const text = optionalText(remark, 'The remark', 1000);
    const review = await this.pending(ctx, actor, reviewId, ['pending', 'sent_for_po']);
    // After Send for PO only while no PO was ever made from it (each draft deleted: the selection is back as it was)
    if (review.status === 'sent_for_po' && review.everOrdered) {
      throw new DomainError(review.awards.some((a) => a.released)
        ? `${review.number} is sent for PO and a purchase order from it was cancelled: re-award its quantity to another supplier or release it, instead of undoing the selection`
        : `${review.number} is sent for PO: delete or cancel its purchase order first, then undo the selection`, 409);
    }
    const line = review.comparison.lines.find((l) => l.rfqLineId === rfqLineId);
    if (!line || !review.awards.some((a) => a.rfqLineId === rfqLineId)) throw new DomainError('Nothing chosen on that line', 422);
    await ctx.tx.delete(reviewAwards).where(and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, rfqLineId)));
    await this.audit.record(ctx, { docType: QR, docId: reviewId, action: 'update', changes: [{ field: `line ${line.lineNo}`, from: 'chosen', to: null }], reason: text });
    // Nothing chosen any more on a review sent for PO: with the reviewer again, its RFQ in review again (before Send for PO)
    if (review.status === 'sent_for_po' && !review.awards.some((a) => a.rfqLineId !== rfqLineId)) {
      await this.docs.transition(ctx, { id: reviewId, action: 'release' });
      if (review.rfqClosed && !review.everOrdered && !review.failedSuppliers.length) await this.docs.transition(ctx, { id: review.rfqId, action: 'reopen_review' });
    }
    return this.get(ctx, reviewId);
  }

  /** One draft PO per chosen supplier, at its quote; the quotes must still be valid. The RFQ is done */
  async sendForPo(ctx: Ctx, actor: Principal, reviewId: string) {
    const review = await this.pending(ctx, actor, reviewId, ['pending', 'sent_for_po']);
    if (!review.awards.length) throw new DomainError(`Choose a supplier on ${review.number} first`, 422);
    // What no live PO orders yet (all of it the first time; after a draft deleted or a line removed, that part; never
    // what a cancelled PO released: that is re-awarded or released first)
    const toOrder = review.awards.filter((a) => a.open > EPS && !a.released).map((a) => ({ ...a, quantity: a.open }));
    if (!toOrder.length) {
      throw new DomainError(review.awards.some((a) => a.released)
        ? `What is open on ${review.number} came from a cancelled purchase order: re-award it to another supplier or release it first`
        : `Everything chosen on ${review.number} is already on order (sent for PO)`, 409);
    }
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, review.companyId));
    const today = localToday(company.timeZone);
    // The days to deliver when no quote line gives them: the review's plant's setting, read once when needed
    let lead: number | undefined;
    const fallbackLead = async () => (lead ??= Number((await this.settings.get<number>(ctx, DEFAULT_LEAD_DAYS, { companyId: review.companyId, plantId: review.plantId })).value) || DEFAULT_LEAD_TIME_DAYS);
    const rfq = await this.rfqs.get(ctx, review.rfqId);
    // The MRs it buys for, locked in a fixed order (as a direct PO and an RFQ lock them): a PO from this review and one
    // made straight from the MR at the same time never order the same need twice
    const mrIds = await ctx.tx.execute<{ mr_id: string }>(sql`select distinct l.mr_id from mr_lines l join rfq_lines r on r.mr_line_id = l.id where r.rfq_id = ${review.rfqId} order by l.mr_id`);
    for (const { mr_id: mrId } of mrIds.rows) await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
    const poIds = [];
    for (const supplierId of [...new Set(toOrder.map((a) => a.supplierId))]) {
      const awards = toOrder.filter((a) => a.supplierId === supplierId);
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
        // Nothing of the award on order yet: the quantity as the reviewer chose it, in the quote's unit (300 Kg, never
        // 1872 sheets ÷ 6.239948 = 300.003 Kg)
        const entry = a.entryQuantity !== null && a.ordered <= EPS ? a.entryQuantity : undefined;
        ordered += (entry ?? a.quantity / (await this.items.toStockUnits(ctx, rl.itemId, 1, ql.uom))) * ql.rate;
        lines.push({ itemId: rl.itemId, mrLineId: rl.mrLineId, rfqLineId: rl.id, quantityStock: a.quantity, quantity: entry, uom: ql.uom, rate: ql.rate, discountPercent: ql.discountPercent ?? 0, gstPercent: ql.gstPercent });
      }
      // The quote's charges go to this PO in proportion to what it orders of the quoted value, as the current app
      // (all of them when everything quoted is ordered; a quarter when a quarter is)
      const quoted = quote.lines.filter((l) => l.quantity > 0 && l.rate > 0).reduce((t, l) => t + l.quantity * l.rate, 0);
      const share = quoted > 0 ? ordered / quoted : 1;
      const chargeOf = (amount: string) => roundTo(Number(amount) * share, 2);
      poIds.push(await this.pos.createFromReview(ctx, {
        reviewId, rfqId: rfq.id, companyId: review.companyId, plantId: review.plantId, supplierId, paymentTerms: q.paymentTerms, isInterState: q.isInterState,
        discountPercent: Number(q.discountPercent), freightCharges: chargeOf(q.freightCharges), packingCharges: chargeOf(q.packingCharges), otherCharges: chargeOf(q.otherCharges), lines,
        // Expected delivery: today plus the longest delivery days of the lines it orders, the lead days setting when
        // none (stock.default_lead_days, 7 to start: the current app's deliveryDateFromLeadTimes); the buyer may change it on the draft
        deliveryDate: addDays(today, leadDays || await fallbackLead()),
      }));
    }
    if (review.status === 'pending') await this.docs.transition(ctx, { id: reviewId, action: 'send_for_po' });
    else await this.audit.record(ctx, { docType: QR, docId: reviewId, action: 'update', changes: [{ field: 'sent for PO again', from: null, to: poIds.length }] });
    await ctx.tx.update(quotationReviews).set({ sentForPoAt: new Date(), sentForPoBy: actor.userId }).where(eq(quotationReviews.id, reviewId));
    if (rfq.status === 'sent_for_review') await this.rfqs.close(ctx, rfq.id);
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
    // Its RFQ closed (a PO from it failed and was released, S5c): the RFQ stays closed, for the buyer to cancel
    if (!review.rfqClosed) await this.rfqs.reopen(ctx, review.rfqId, `${review.number} cancelled: ${reason.trim()}`, { notifySuppliers: false });
    return this.get(ctx, reviewId);
  }

  /**
   * The open awards a source left (S5c, the current app's openAwardsOf): { purchaseOrderId } the quantities its
   * cancelled PO released; { fromQuoteId } (a quote document) what that quote's awards still have open, not released
   */
  private openOf(review: Awaited<ReturnType<QuotationReviewService['get']>>, rfq: Awaited<ReturnType<RfqService['get']>>, source: { purchaseOrderId?: string | null; fromQuoteId?: string | null }) {
    if (source.purchaseOrderId) return review.awards.filter((a) => a.released && a.releasedFromPoId === source.purchaseOrderId);
    if (source.fromQuoteId) {
      const quoteIds = rfq.quotes.filter((q) => q.docId === source.fromQuoteId || q.id === source.fromQuoteId).map((q) => q.id);
      return review.awards.filter((a) => a.open > EPS && !a.released && quoteIds.includes(a.quoteId));
    }
    throw new DomainError('Say which purchase order (or quotation) the open quantity comes from', 422);
  }

  /** What one line's open award is, in the words the refusals use: "40 Kg Kraft liner" */
  private async describe(ctx: Ctx, rfq: Awaited<ReturnType<RfqService['get']>>, open: { rfqLineId: string; open: number }[]) {
    return open.map((a) => { const l = rfq.lines.find((x) => x.id === a.rfqLineId); return `${roundTo(a.open, 3)} ${l?.uom ?? ''} ${l?.itemName ?? ''}`.replace(/\s+/g, ' ').trim(); }).join(', ');
  }

  /**
   * The quotes a cancelled PO's open award can go to (the current app's fallback options): the other suppliers'
   * current quotes on the RFQ (never a supplier whose PO from this review was cancelled), each with its rate per open
   * line, what it already holds there, whether it can take all of it, and the total; cheapest first. Quantities in
   * the item's stock unit (the line's uom)
   */
  async fallbackOptions(ctx: Ctx, actor: Principal | undefined, reviewId: string, source: { purchaseOrderId?: string | null; fromQuoteId?: string | null }) {
    const review = await this.get(ctx, reviewId);
    const org = { companyId: review.companyId, plantId: review.plantId };
    if (actor && !QR_READERS.some((r) => can(actor, r, org))) assertCan(actor, QR_READERS[0], org, `see ${review.number}`);
    const rfq = await this.rfqs.get(ctx, review.rfqId);
    const open = source.purchaseOrderId || source.fromQuoteId ? this.openOf(review, rfq, source) : [];
    if (!open.length) return { open: [], options: [] };
    const today = await this.todayOf(ctx, review.companyId);
    const failed = new Set([...review.failedSuppliers.map((f) => f.supplierId), open[0].supplierId]);
    const options = [];
    for (const q of rfq.quotes.filter((x) => x.status === 'current' && !failed.has(x.supplierId))) {
      const lines = [];
      for (const a of open) {
        const ql = q.lines.find((l) => l.rfqLineId === a.rfqLineId && l.quantity > 0 && l.rate > 0);
        const rl = rfq.lines.find((l) => l.id === a.rfqLineId) as (typeof rfq.lines)[number];
        if (!ql) { lines.push(null); continue; }
        const perUnit = await this.items.toStockUnits(ctx, rl.itemId, 1, ql.uom);
        const held = review.awards.filter((x) => x.rfqLineId === a.rfqLineId && x.supplierId === q.supplierId).reduce((t, x) => t + x.quantity, 0);
        const quoted = roundTo(ql.quantity * perUnit, 3);
        lines.push({ rfqLineId: a.rfqLineId, rate: roundTo(ql.rate / perUnit, 4), quotedQty: quoted, held, enough: quoted - held >= a.open - 1e-6 });
      }
      const complete = lines.every(Boolean);
      const total = complete ? roundTo(lines.reduce((t, l, i) => t + (l as { rate: number }).rate * open[i].open, 0), 2) : null;
      options.push({
        quoteId: q.id, quoteDocId: q.docId, quoteNumber: q.number, supplierId: q.supplierId, supplierName: q.supplierName, validUntil: q.validUntil,
        expired: !!q.validUntil && (q.validUntil as string) < today, complete, enough: complete && lines.every((l) => (l as { enough: boolean }).enough), lines, total,
      });
    }
    options.sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    return { open: open.map((a) => ({ rfqLineId: a.rfqLineId, quantity: a.open, uom: rfq.lines.find((l) => l.id === a.rfqLineId)?.uom ?? '' })), options };
  }

  /**
   * A cancelled PO's open quantity given to another supplier's quote on the same RFQ (the current app's re-award):
   * that quote current, not expired, quoting every open line, able to take it (what it quoted, less what it holds
   * there already); never the supplier who failed, nor one whose PO from this review was cancelled. The quantity
   * stays in the review (in RFQ for its MR), now awarded to that supplier: Send for PO makes its draft PO. A reason
   */
  async reaward(ctx: Ctx, actor: Principal, reviewId: string, input: { purchaseOrderId?: string | null; fromQuoteId?: string | null; quoteId?: string; reason?: unknown }) {
    const reason = optionalText(input.reason, 'The reason', 1000);
    if (!reason || reason.length < MIN_REASON) throw new DomainError(`Give the reason for the re-award (at least ${MIN_REASON} characters)`, 422);
    const review = await this.pending(ctx, actor, reviewId, ['sent_for_po']);
    const rfq = await this.rfqs.get(ctx, review.rfqId);
    const open = this.openOf(review, rfq, input);
    if (!open.length) {
      throw new DomainError(input.purchaseOrderId
        ? 'A cancelled purchase order leaves nothing on the review: its quantity is back on its MR, to buy again there (an earlier quote that still holds, or a new RFQ).'
        : 'That quotation has no open award on this RFQ (its quantity was already ordered or re-awarded).', 409);
    }
    const quoteId = idOf(input.quoteId, 'quotation');
    const quote = rfq.quotes.find((q) => (q.id === quoteId || q.docId === quoteId) && q.status === 'current');
    if (!quote) throw new DomainError('Quote not found for this RFQ', 404);
    if (open.some((a) => a.supplierId === quote.supplierId) || review.failedSuppliers.some((f) => f.supplierId === quote.supplierId)) {
      throw new DomainError('Choose a different supplier: this supplier\'s purchase order on this RFQ was cancelled.', 422);
    }
    const today = await this.todayOf(ctx, review.companyId);
    if (quote.validUntil && (quote.validUntil as string) < today) throw new DomainError(`${quote.number} has expired (valid until ${quote.validUntil}). Ask the supplier to revise it, or raise a new RFQ.`, 422);
    for (const a of open) {
      const rl = rfq.lines.find((l) => l.id === a.rfqLineId) as (typeof rfq.lines)[number];
      const ql = quote.lines.find((l) => l.rfqLineId === a.rfqLineId && l.quantity > 0 && l.rate > 0);
      if (!ql) throw new DomainError(`${rl.itemName}: ${quote.number} did not quote this item.`, 422);
      const quoted = (await unitsOf(ctx)).round(ql.quantity * (await this.items.toStockUnits(ctx, rl.itemId, 1, ql.uom)), rl.uom);
      const held = review.awards.filter((x) => x.rfqLineId === a.rfqLineId && x.supplierId === quote.supplierId).reduce((t, x) => t + x.quantity, 0);
      if (roundTo(held + a.open - quoted, 3) > 0) throw new DomainError(`${rl.itemName}: ${quote.number} quoted ${quoted} ${rl.uom}; it cannot take ${roundTo(held + a.open, 3)}.`, 422);
      // The failed award keeps only what a live PO still orders of it; the new supplier takes the rest
      if (a.ordered > EPS) await ctx.tx.update(reviewAwards).set({ quantity: String(a.ordered) }).where(and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, a.rfqLineId), eq(reviewAwards.supplierId, a.supplierId)));
      else await ctx.tx.delete(reviewAwards).where(and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, a.rfqLineId), eq(reviewAwards.supplierId, a.supplierId)));
      if (held > 0) {
        await ctx.tx.update(reviewAwards).set({ quantity: String(roundTo(held + a.open, 3)), quoteId: quote.id, awardedBy: actor.userId, awardedAt: new Date() })
          .where(and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, a.rfqLineId), eq(reviewAwards.supplierId, quote.supplierId)));
      } else {
        await ctx.tx.insert(reviewAwards).values({ tenantId: ctx.tenantId, reviewId, rfqLineId: a.rfqLineId, quoteId: quote.id, supplierId: quote.supplierId, quantity: String(a.open), awardedBy: actor.userId });
      }
    }
    const what = await this.describe(ctx, rfq, open);
    const why = `Re-awarded ${what} to ${quote.number} (${quote.supplierName}): ${reason}`;
    await this.audit.record(ctx, { docType: QR, docId: reviewId, action: 'update', changes: [{ field: 'reawarded', from: open[0].supplierId, to: quote.supplierId }], reason: why });
    await this.audit.record(ctx, { docType: 'RFQ', docId: rfq.id, action: 'update', changes: [{ field: 'reawarded', from: open[0].supplierId, to: quote.supplierId }], reason: why });
    return this.get(ctx, reviewId);
  }

  /**
   * A cancelled PO's open quantity released back to its MR, to be bought again on a new RFQ (the current app's "Release
   * to new RFQ"): the review lets go of it (the supplier's award is withdrawn: never chosen again); nothing chosen any
   * more, the review is pending again (another supplier may be chosen, or it is cancelled). A reason
   */
  async dropAward(ctx: Ctx, actor: Principal, reviewId: string, input: { purchaseOrderId?: string | null; fromQuoteId?: string | null; reason?: unknown }) {
    const reason = optionalText(input.reason, 'The reason', 1000);
    if (!reason || reason.length < MIN_REASON) throw new DomainError(`Give the reason for releasing it (at least ${MIN_REASON} characters)`, 422);
    const review = await this.pending(ctx, actor, reviewId, ['sent_for_po']);
    const rfq = await this.rfqs.get(ctx, review.rfqId);
    const open = this.openOf(review, rfq, input);
    if (!open.length) throw new DomainError(input.purchaseOrderId
      ? 'A cancelled purchase order leaves nothing on the review: its quantity is back on its MR, to buy again there (an earlier quote that still holds, or a new RFQ).'
      : 'Nothing is open on this RFQ for that (its quantity was already re-awarded, ordered or released).', 409);
    for (const a of open) {
      const where = and(eq(reviewAwards.reviewId, reviewId), eq(reviewAwards.rfqLineId, a.rfqLineId), eq(reviewAwards.supplierId, a.supplierId));
      if (a.ordered > EPS) await ctx.tx.update(reviewAwards).set({ quantity: String(a.ordered) }).where(where);
      else await ctx.tx.delete(reviewAwards).where(where);
    }
    const what = await this.describe(ctx, rfq, open);
    const why = `Released ${what} to a new RFQ: ${reason}`;
    await this.audit.record(ctx, { docType: QR, docId: reviewId, action: 'update', changes: [{ field: 'released award', from: what, to: null }], reason: why });
    await this.audit.record(ctx, { docType: 'RFQ', docId: rfq.id, action: 'update', changes: [{ field: 'released award', from: what, to: null }], reason: why });
    const left = await ctx.tx.select({ id: reviewAwards.id }).from(reviewAwards).where(eq(reviewAwards.reviewId, reviewId)).limit(1);
    if (!left.length) await this.docs.transition(ctx, { id: reviewId, action: 'release', reason: why });
    return this.get(ctx, reviewId);
  }

  async get(ctx: Ctx, reviewId: string) {
    const doc = await this.docs.get(ctx, reviewId);
    const [h] = await ctx.tx.select().from(quotationReviews).where(eq(quotationReviews.id, reviewId)).limit(1);
    if (!h) throw new DomainError('Quotation review not found', 404);
    // In the RFQ's line order (the rows themselves come in no fixed order): a PO made from them numbers its lines so
    const awards = (await ctx.tx.select({ a: reviewAwards }).from(reviewAwards).innerJoin(rfqLines, eq(rfqLines.id, reviewAwards.rfqLineId))
      .where(eq(reviewAwards.reviewId, reviewId)).orderBy(asc(rfqLines.lineNo), asc(reviewAwards.lineNo))).map((r) => r.a);
    const earlier = await ctx.tx.select().from(quotationReviewVersions).where(eq(quotationReviewVersions.reviewId, reviewId)).orderBy(asc(quotationReviewVersions.version));
    const comparison = h.comparison as Comparison;
    const [rfqDoc] = await ctx.tx.select({ number: documents.number, status: documents.status }).from(documents).where(eq(documents.id, h.rfqId));
    // The POs made from it (S5c): what each award has on a live PO, what is open, what a cancelled PO released
    const pos = await ctx.tx.select({ id: purchaseOrders.id, supplierId: purchaseOrders.supplierId, deletedAt: purchaseOrders.deletedAt, status: documents.status, number: documents.number, createdAt: purchaseOrders.createdAt })
      .from(purchaseOrders).innerJoin(documents, eq(documents.id, purchaseOrders.id)).where(eq(purchaseOrders.reviewId, reviewId)).orderBy(desc(purchaseOrders.createdAt));
    const poRows = pos.length ? await ctx.tx.select({ poId: poLines.poId, rfqLineId: poLines.rfqLineId, quantityStock: poLines.quantityStock, status: poLines.status }).from(poLines).where(inArray(poLines.poId, pos.map((p) => p.id))) : [];
    const failedPos = pos.filter((p) => p.status === 'cancelled' && !p.deletedAt);
    // What uses an award up: a live PO's live lines, and every line of a PO really cancelled (not a draft deleted):
    // a cancelled PO's need goes back to its MR (owner decision 2026-10-30, kept: "cancelled PO need back to MR"),
    // never held by the review. A draft deleted, or a line taken off a draft, leaves its award open again (2026-10-23)
    const cancelledForGood = new Set(pos.filter((p) => p.status === 'cancelled' && !p.deletedAt).map((p) => p.id));
    const states = awards.map((a) => {
      const live = pos.filter((p) => p.supplierId === a.supplierId && p.status !== 'cancelled');
      const on = poRows.filter((l) => l.rfqLineId === a.rfqLineId && l.status !== 'cancelled' && live.some((p) => p.id === l.poId));
      const spent = poRows.filter((l) => l.rfqLineId === a.rfqLineId && cancelledForGood.has(l.poId) && pos.some((p) => p.id === l.poId && p.supplierId === a.supplierId));
      const ordered = [...on, ...spent].reduce((t, l) => t + Number(l.quantityStock), 0);
      const open = Math.max(0, roundTo(Number(a.quantity) - ordered, 3));
      const from = failedPos.find((p) => p.supplierId === a.supplierId && poRows.some((l) => l.poId === p.id && l.rfqLineId === a.rfqLineId));
      return { ordered, open, released: open > EPS && !!from, poId: on[0]?.poId ?? null, releasedFromPoId: open > EPS && from ? from.id : null };
    });
    const failedSuppliers = [...new Map(failedPos.map((p) => [p.supplierId, { supplierId: p.supplierId, poId: p.id, poLabel: p.number ?? 'Draft PO' }])).values()];
    return {
      id: h.id, number: doc.label, status: doc.status, version: h.version, rfqId: h.rfqId, companyId: h.companyId, plantId: h.plantId, sentBy: h.sentBy, sentAt: h.createdAt, sentForPoAt: h.sentForPoAt,
      rfqNumber: rfqDoc?.number ?? '', rfqClosed: rfqDoc?.status === 'closed',
      // A PO was made from it that was not a draft deleted again (an undo of the selection is refused then)
      everOrdered: pos.some((p) => !p.deletedAt),
      // Suppliers whose PO from this review was cancelled: their award is withdrawn, they are not chosen again
      failedSuppliers,
      earlierVersions: earlier.map((v) => ({ version: v.version, sentBy: v.sentBy, sentAt: v.sentAt, sentBackBy: v.sentBackBy, sentBackAt: v.sentBackAt, remark: v.remark, awards: v.awards as { rfqLineId: string; supplierId: string; quantity: number }[], comparison: v.comparison as Comparison })),
      comparison,
      awards: awards.map((a, i) => ({ rfqLineId: a.rfqLineId, quoteId: a.quoteId, supplierId: a.supplierId, quantity: Number(a.quantity), entryQuantity: a.entryQuantity === null ? null : Number(a.entryQuantity), awardedBy: a.awardedBy, ...states[i] })),
      // Every line has its choice (owner decision 2026-10-31; a line nobody quoted has none to make): the review stays
      // pending until Send for PO, which closes the RFQ
      selected: selectedAll(comparison.lines, awards.map((a) => a.rfqLineId)),
    };
  }
}
