import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx } from '../../db/db.service';
import { companies, documents, quoteExtensionRequests, quotes, suppliers, users } from '../../db/schema';
import { idOf, optionalText } from '../masters/domain/fields';
import { localToday } from './domain/posting-date';
import { checkExtensionAsk, checkNewValidity, ExtensionAsk } from './domain/quote-rules';
import { QuoteLinkService } from './quote-link.service';
import { QT, RFQ, RfqService } from './rfq.service';

/**
 * A supplier asked on its quote page to keep its quote valid longer: { number, requestId, quoteNumber, supplierId,
 * supplierName, contactName, validUntil (now), requestedUntil, reason, notifyInternal } — the buyer who sent the RFQ
 * and the purchase alert list are emailed, whoever made the RFQ sees it in the inbox
 */
export const RFQ_EXTENSION_REQUESTED = 'RFQ.extension_requested';
/** The buyer asked a supplier to keep its quote valid longer (S5c): the supplier is emailed its quote link */
export const RFQ_EXTENSION_ASKED = 'RFQ.extension_asked';
export interface ExtensionAskedPayload { number: string; quoteDocId: string; quoteNumber: string; supplierId: string; supplierName: string; validUntil: string | null; reason: string | null; linkPath: string; byUserId: string | null }
/** Who records the buyer's answer: the right to record quotes (the current app's vendorRFQ_update for "extend") */
export const EXTENSION_RIGHT = 'rfq_quote';

type Rfq = Awaited<ReturnType<RfqService['get']>>;

/**
 * Quote validity extension (owner decision 2026-10-31; SAP: the quotation's binding period is the buyer's to change):
 * the supplier asks on its quote page (its link) for a new date with why, while the RFQ waits for quotes (also after
 * the deadline) or once it is closed (a quote bought from again later); never in quotation review, cancelled or
 * withdrawn. The buyer is told (an email in the current app's words and the inbox) and answers: accepted with a date
 * (the one asked, or another) or refused with the reason. Only an accepted request changes the quote's validity (its
 * current revision), kept in the quote's and the RFQ's change documents; the request and its answer are kept. One open
 * request per quote.
 */
@Injectable()
export class QuoteExtensionService {
  constructor(
    private readonly rfqs: RfqService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly links: QuoteLinkService,
  ) {}

  /**
   * The buyer asks the supplier to keep its quotation valid longer (the current app's "Ask to extend validity
   * (email)"): the supplier gets an email with its quote link, where it asks for the new date (request) and the buyer
   * accepts or refuses it. While the RFQ waits for quotes or is closed (sent for PO), never in quotation review (the
   * review compares the quotes as sent) or cancelled; not while the supplier's own request waits for an answer. The
   * link: a new one (the supplier's earlier one stopped, as every link sent again), working the grace days from now at
   * least. In the quote's and the RFQ's change documents; RFQ.extension_asked sends the email
   */
  async askSupplier(ctx: Ctx, actor: Principal | undefined, rfqId: string, quoteDocId: string, input: { reason?: unknown } = {}) {
    const reason = optionalText(input.reason, 'The note', 500);
    await ctx.tx.execute(sql`select id from documents where id = ${rfqId} for update`);
    const rfq = await this.rfqs.get(ctx, rfqId);
    if (actor) assertCan(actor, EXTENSION_RIGHT, { companyId: rfq.companyId, plantId: rfq.plantId }, `ask for quote extensions on ${rfq.number}`);
    if (rfq.status === 'sent_for_review') throw new DomainError(`${rfq.number} is in quotation review: its quotes stay as they were sent`, 409);
    if (!['sent', 'closed'].includes(rfq.status)) throw new DomainError(`${rfq.number} is ${rfq.status.replace(/_/g, ' ')}: a quote's validity is asked to be extended only while the RFQ waits for quotes or is sent for PO`, 409);
    const quote = rfq.quotes.find((q) => q.docId === quoteDocId && q.status === 'current');
    if (!quote) throw new DomainError('That quote is not on this RFQ', 404);
    const supplier = rfq.suppliers.find((x) => x.supplierId === quote.supplierId);
    if (!supplier || supplier.status !== 'invited') throw new DomainError('This supplier is no longer part of the RFQ.', 409);
    const open = await this.pendingOf(ctx, quoteDocId);
    if (open) throw new DomainError(`${supplier.name} already asked to extend ${quote.number} to ${open.requestedUntil}: accept or refuse it`, 409);
    const stopped = await this.links.stop(ctx, rfq.id, 'replaced', quote.supplierId);
    const link = await this.links.issue(ctx, rfq, quote.supplierId, stopped, { forExtension: true, closed: rfq.status === 'closed' });
    const why = `Asked ${supplier.name} to extend ${quote.number} (valid until ${quote.validUntil ?? '-'})${reason ? `: ${reason}` : ''}`;
    await this.audit.record(ctx, { docType: QT, docId: quoteDocId, action: 'update', changes: [{ field: 'validity extension asked of the supplier', from: quote.validUntil, to: null }], reason: why });
    await this.audit.record(ctx, { docType: RFQ, docId: rfq.id, action: 'update', changes: [{ field: `validity extension of ${quote.number} (${supplier.name})`, from: quote.validUntil, to: 'asked' }], reason: why });
    const payload: ExtensionAskedPayload = {
      number: rfq.number, quoteDocId, quoteNumber: quote.number as string, supplierId: quote.supplierId, supplierName: supplier.name,
      validUntil: quote.validUntil as string | null, reason, linkPath: link.linkPath, byUserId: ctx.userId,
    };
    await this.outbox.publish(ctx, { type: RFQ_EXTENSION_ASKED, docType: RFQ, docId: rfq.id, payload: payload as unknown as Record<string, unknown> });
    return { supplierName: supplier.name, email: link.email, quoteNumber: quote.number as string };
  }

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  /** The supplier's current quote on the RFQ (its latest revision), or null */
  private currentQuote(rfq: Rfq, supplierId: string) {
    return rfq.quotes.find((q) => q.supplierId === supplierId && q.status === 'current') ?? null;
  }

  /** The open request of a quote document, or null */
  async pendingOf(ctx: Ctx, quoteDocId: string) {
    const [r] = await ctx.tx.select().from(quoteExtensionRequests).where(and(eq(quoteExtensionRequests.quoteDocId, quoteDocId), eq(quoteExtensionRequests.status, 'pending'))).limit(1);
    return r ?? null;
  }

  /** The latest request of a quote document (any status), or null: what the supplier's page shows */
  async latestOf(ctx: Ctx, quoteDocId: string) {
    const [r] = await ctx.tx.select().from(quoteExtensionRequests).where(eq(quoteExtensionRequests.quoteDocId, quoteDocId)).orderBy(sql`${quoteExtensionRequests.createdAt} desc`).limit(1);
    return r ?? null;
  }

  /**
   * The supplier's request through its link (the caller found the link usable for it and locked the RFQ): its current
   * quote, a new date (today or later, after the current validity, a year at most) and why. One open at a time
   */
  async request(ctx: Ctx, rfq: Rfq, link: { id: string; supplierId: string }, input: ExtensionAsk) {
    const quote = this.currentQuote(rfq, link.supplierId);
    if (!quote) throw new DomainError('There is no quotation to extend yet. Please submit your quotation first.', 409);
    const open = await this.pendingOf(ctx, quote.docId);
    if (open) throw new DomainError(`You have already asked to extend ${quote.number} to ${open.requestedUntil}: please wait for the buyer's answer`, 409);
    const ask = checkExtensionAsk(input || {}, quote.validUntil as string, await this.today(ctx, rfq.companyId));
    const supplier = rfq.suppliers.find((s) => s.supplierId === link.supplierId) as Rfq['suppliers'][number];
    const [made] = await ctx.tx.insert(quoteExtensionRequests).values({
      tenantId: ctx.tenantId, rfqId: rfq.id, quoteDocId: quote.docId, supplierId: link.supplierId, linkId: link.id, contactName: ask.contactName,
      validUntil: quote.validUntil as string, requestedUntil: ask.validUntil, reason: ask.reason,
    }).returning({ id: quoteExtensionRequests.id });
    await this.audit.record(ctx, {
      docType: QT, docId: quote.docId, action: 'update', changes: [{ field: 'validity extension asked', from: quote.validUntil, to: ask.validUntil }],
      reason: `${supplier.name}${ask.contactName ? ` (${ask.contactName})` : ''}: ${ask.reason}`,
    });
    await this.outbox.publish(ctx, {
      type: RFQ_EXTENSION_REQUESTED, docType: RFQ, docId: rfq.id,
      payload: {
        number: rfq.number, requestId: made.id, quoteNumber: quote.number, supplierId: link.supplierId, supplierName: supplier.name, contactName: ask.contactName,
        validUntil: quote.validUntil, requestedUntil: ask.validUntil, reason: ask.reason, notifyInternal: true,
      },
    });
    return made.id;
  }

  /** The request of this RFQ, waiting for the buyer, with the RFQ locked and the caller's right checked */
  private async open(ctx: Ctx, actor: Principal | undefined, rfqId: string, requestId: unknown) {
    const id = idOf(requestId, 'extension request');
    await ctx.tx.execute(sql`select id from documents where id = ${rfqId} for update`);
    const rfq = await this.rfqs.get(ctx, rfqId);
    if (actor) assertCan(actor, EXTENSION_RIGHT, { companyId: rfq.companyId, plantId: rfq.plantId }, `answer extension requests on ${rfq.number}`);
    const [r] = await ctx.tx.select().from(quoteExtensionRequests).where(and(eq(quoteExtensionRequests.id, id), eq(quoteExtensionRequests.rfqId, rfqId))).limit(1);
    if (!r) throw new DomainError('That extension request is not on this RFQ', 404);
    const [q] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, r.quoteDocId));
    if (r.status !== 'pending') throw new DomainError(`The request to extend ${q?.number ?? 'the quote'} was already ${r.status}`, 409);
    const [s] = await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, r.supplierId));
    return { rfq, r, quoteNumber: q?.number ?? '', supplierName: s?.name ?? '' };
  }

  /**
   * Accepted by the buyer: the quote (its current revision) is valid until the date asked, or the one the buyer gives
   * (today or later, after its validity now, a year at most); never while the RFQ is in quotation review (the review
   * compares the quotes as they were sent) or cancelled. In the quote's and the RFQ's change documents
   */
  async accept(ctx: Ctx, actor: Principal | undefined, rfqId: string, requestId: unknown, input: { validUntil?: unknown; note?: unknown } = {}) {
    const { rfq, r, quoteNumber, supplierName } = await this.open(ctx, actor, rfqId, requestId);
    if (rfq.status === 'sent_for_review') throw new DomainError(`${rfq.number} is in quotation review: its quotes stay as they were sent. Answer the request once the review sends it back`, 409);
    if (rfq.status === 'cancelled') throw new DomainError(`${rfq.number} is cancelled: refuse the request instead`, 409);
    const note = optionalText(input.note, 'The note', 500);
    const [quote] = await ctx.tx.select({ id: quotes.id, validUntil: quotes.validUntil }).from(quotes).where(and(eq(quotes.docId, r.quoteDocId), eq(quotes.status, 'current'))).limit(1);
    if (!quote) throw new DomainError(`${quoteNumber} was removed: there is no quote to extend (refuse the request)`, 409);
    const until = checkNewValidity(input.validUntil === undefined || input.validUntil === null || input.validUntil === '' ? r.requestedUntil : input.validUntil, quote.validUntil, await this.today(ctx, rfq.companyId));
    await ctx.tx.update(quotes).set({ validUntil: until }).where(eq(quotes.id, quote.id));
    await ctx.tx.update(quoteExtensionRequests).set({ status: 'accepted', decidedUntil: until, decisionNote: note, decidedBy: ctx.userId, decidedAt: new Date() }).where(eq(quoteExtensionRequests.id, r.id));
    const why = `Extended at ${supplierName}'s request (${r.reason})${until !== r.requestedUntil ? `; asked until ${r.requestedUntil}` : ''}${note ? `; ${note}` : ''}`;
    await this.audit.record(ctx, { docType: QT, docId: r.quoteDocId, action: 'update', changes: [{ field: 'validUntil', from: quote.validUntil, to: until }], reason: why });
    await this.audit.record(ctx, { docType: RFQ, docId: rfq.id, action: 'update', changes: [{ field: `validity of ${quoteNumber} (${supplierName})`, from: quote.validUntil, to: until }], reason: why });
    return this.rfqs.get(ctx, rfq.id);
  }

  /**
   * The buyer records an extension the supplier gave without asking on its link (told by phone or email; the current
   * app's Extend on the quote): the quote (its current revision) is valid until the date given, kept as an accepted
   * extension with what the buyer noted (5 characters at least); the same limits as accepting a request
   */
  async extendByBuyer(ctx: Ctx, actor: Principal | undefined, rfqId: string, quoteDocId: string, input: { validUntil?: unknown; note?: unknown } = {}) {
    const note = optionalText(input.note, 'The note', 500);
    if (!note || note.length < MIN_REASON) throw new DomainError(`Say how the supplier extended it (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.execute(sql`select id from documents where id = ${rfqId} for update`);
    const rfq = await this.rfqs.get(ctx, rfqId);
    if (actor) assertCan(actor, EXTENSION_RIGHT, { companyId: rfq.companyId, plantId: rfq.plantId }, `extend quotes on ${rfq.number}`);
    if (rfq.status === 'sent_for_review') throw new DomainError(`${rfq.number} is in quotation review: its quotes stay as they were sent`, 409);
    if (rfq.status === 'cancelled') throw new DomainError(`${rfq.number} is cancelled`, 409);
    const [quote] = await ctx.tx.select({ id: quotes.id, validUntil: quotes.validUntil, supplierId: quotes.supplierId }).from(quotes)
      .where(and(eq(quotes.docId, quoteDocId), eq(quotes.rfqId, rfqId), eq(quotes.status, 'current'))).limit(1);
    if (!quote) throw new DomainError('That quote is not on this RFQ', 404);
    const until = checkNewValidity(input.validUntil, quote.validUntil, await this.today(ctx, rfq.companyId));
    await ctx.tx.update(quotes).set({ validUntil: until }).where(eq(quotes.id, quote.id));
    await ctx.tx.insert(quoteExtensionRequests).values({
      tenantId: ctx.tenantId, rfqId, quoteDocId, supplierId: quote.supplierId, validUntil: quote.validUntil, requestedUntil: until, reason: note,
      status: 'accepted', decidedUntil: until, decisionNote: 'Recorded by the buyer', decidedBy: ctx.userId, decidedAt: new Date(),
    });
    const [q] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, quoteDocId));
    const [sup] = await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, quote.supplierId));
    const why = `Extended by the buyer: ${note}`;
    await this.audit.record(ctx, { docType: QT, docId: quoteDocId, action: 'update', changes: [{ field: 'validUntil', from: quote.validUntil, to: until }], reason: why });
    await this.audit.record(ctx, { docType: RFQ, docId: rfq.id, action: 'update', changes: [{ field: `validity of ${q?.number ?? 'the quote'} (${sup?.name ?? ''})`, from: quote.validUntil, to: until }], reason: why });
    return this.rfqs.get(ctx, rfq.id);
  }

  /** Refused by the buyer with the reason (5 characters or more): the quote keeps its validity */
  async refuse(ctx: Ctx, actor: Principal | undefined, rfqId: string, requestId: unknown, input: { reason?: unknown } = {}) {
    const reason = optionalText(input.reason, 'The reason', 500);
    if (!reason || reason.length < MIN_REASON) throw new DomainError(`Give the reason for refusing the extension (at least ${MIN_REASON} characters)`, 422);
    const { rfq, r, quoteNumber, supplierName } = await this.open(ctx, actor, rfqId, requestId);
    await ctx.tx.update(quoteExtensionRequests).set({ status: 'refused', decisionNote: reason, decidedBy: ctx.userId, decidedAt: new Date() }).where(eq(quoteExtensionRequests.id, r.id));
    await this.audit.record(ctx, { docType: QT, docId: r.quoteDocId, action: 'update', changes: [{ field: 'validity extension', from: `asked until ${r.requestedUntil}`, to: 'refused' }], reason });
    await this.audit.record(ctx, { docType: RFQ, docId: rfq.id, action: 'update', changes: [{ field: `validity extension of ${quoteNumber} (${supplierName})`, from: `asked until ${r.requestedUntil}`, to: 'refused' }], reason });
    return this.rfqs.get(ctx, rfq.id);
  }

  /** The RFQ's extension requests, oldest first, as its page shows them */
  async ofRfq(ctx: Ctx, rfqId: string) {
    const rows = await ctx.tx.select({ r: quoteExtensionRequests, quoteNumber: documents.number, supplierName: suppliers.name, decidedByName: users.name }).from(quoteExtensionRequests)
      .innerJoin(documents, eq(documents.id, quoteExtensionRequests.quoteDocId)).innerJoin(suppliers, eq(suppliers.id, quoteExtensionRequests.supplierId))
      .leftJoin(users, eq(users.id, quoteExtensionRequests.decidedBy))
      .where(eq(quoteExtensionRequests.rfqId, rfqId)).orderBy(asc(quoteExtensionRequests.createdAt), asc(quoteExtensionRequests.id));
    return rows.map(({ r, quoteNumber, supplierName, decidedByName }) => ({
      id: r.id, quoteDocId: r.quoteDocId, quoteNumber, supplierId: r.supplierId, supplierName, contactName: r.contactName, validUntil: r.validUntil, requestedUntil: r.requestedUntil,
      reason: r.reason, status: r.status, decidedUntil: r.decidedUntil, decisionNote: r.decisionNote, decidedBy: r.decidedBy, decidedByName: decidedByName ?? null, decidedAt: r.decidedAt, createdAt: r.createdAt,
    }));
  }
}
