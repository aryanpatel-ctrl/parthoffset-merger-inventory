import { DEFAULT_LEAD_DAYS } from '../stock/domain/reorder-rules';
import { roundTo } from '../../common/numbers';
import { rfqGroups, spreadAnswers } from './domain/rfq-groups';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { isSecret } from '../../core/links/secrets';
import { Ctx, DbService } from '../../db/db.service';
import { companies, items, rfqSupplierLinks, suppliers, tenants } from '../../db/schema';
import { SettingsService } from '../../core/settings/settings.service';
import { GST_RATES } from '../../core/tax/gst-rates';
import { DEFAULT_GST } from './domain/direct-po-rules';
import { chargesGst } from './domain/landed-cost';
import { PAYMENT_TERMS, QUOTE_VALIDITY_DAYS } from './domain/payment-terms';
import { localToday } from '../../common/local-dates';
import { checkLinkDecline, checkLinkQuote, ExtensionAsk, LinkQuoteInput, linkOpensClosed, linkUsable, pageState } from './domain/quote-rules';
import { QuoteExtensionService } from './quote-extension.service';
import { QuoteLinkService } from './quote-link.service';
import { RFQ, RfqService } from './rfq.service';

/** Business events for the buyer's alert (the current app's buyer email when a supplier answers on its link) */
export const RFQ_SUPPLIER_QUOTED = 'RFQ.supplier_quoted';
export const RFQ_SUPPLIER_DECLINED = 'RFQ.supplier_declined';

// One answer for a wrong, unknown, expired, withdrawn or replaced link, and for an RFQ that no longer takes quotes
const NOT_VALID = 'This quotation link is not valid: it may have been replaced by a newer one. Please contact the buyer.';
const DEADLINE_PASSED = 'The deadline for this RFQ has passed: your quote can no longer be sent or changed. Please contact the buyer if you still want to quote.';
// The current app's words for a closed RFQ's page (the supplier may still ask for its quote to stay valid longer)
const CLOSED = 'This RFQ is closed. Thank you for your response.';

type Link = typeof rfqSupplierLinks.$inferSelect;
type Rfq = Awaited<ReturnType<RfqService['get']>>;

/**
 * A supplier's quote page (public: no sign-in; the link is the key), as the current app's quotation link: the link
 * names the company and carries a token whose SHA-256 is looked up. The supplier sees our company, the RFQ's number,
 * deadline, lines and our payment terms (locked), and its own quote, never another supplier's or anything internal
 * (the MR, the landed values, a removal's reason). It quotes (a second quote is its revision) or declines with a
 * reason, through the RFQ's own rules, until the deadline; after it the page is read-only. It may ask for its quote to
 * stay valid longer (a new date and why; the buyer decides), also after the deadline and once the RFQ is closed (its
 * link then opens the page read-only while it has a quote there, until the link's expiry). No device lock: a
 * supplier's staff may share the link.
 */
@Injectable()
export class SupplierQuotePageService {
  constructor(
    private readonly db: DbService,
    private readonly rfqs: RfqService,
    private readonly links: QuoteLinkService,
    private readonly outbox: OutboxService,
    private readonly extensions: QuoteExtensionService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Runs `work` for the link's company, link and RFQ (one transaction), or refuses the link. `write`: the RFQ's
   * document row is locked first, so the buyer's steps (withdraw, send again, send for review) and this one take turns.
   * `closedToo`: a link the RFQ's close stopped also opens (the page read-only, asking for a longer validity), while
   * its supplier has a quote there
   */
  private async forLink<T>(company: string, rawToken: string, work: (ctx: Ctx, link: Link, rfq: Rfq) => Promise<T>, write = false, closedToo = false): Promise<T> {
    if (!isSecret(rawToken) || typeof company !== 'string' || company.length > 50) throw new DomainError(NOT_VALID, 404);
    const [tenant] = await this.db.db.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.code, company), eq(tenants.status, 1))).limit(1);
    if (!tenant) throw new DomainError(NOT_VALID, 404);
    return this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const found = await this.links.byToken(ctx, rawToken);
      if (!found) throw new DomainError(NOT_VALID, 404);
      if (write) await ctx.tx.execute(sql`select id from documents where id = ${found.rfqId} for update`);
      const link = write ? ((await this.links.byToken(ctx, rawToken)) as Link) : found;
      const rfq = await this.rfqs.get(ctx, link.rfqId);
      const supplier = rfq.suppliers.find((s) => s.supplierId === link.supplierId);
      const now = new Date();
      const hasQuote = rfq.quotes.some((q) => q.supplierId === link.supplierId && q.status === 'current');
      if (!linkUsable(link, rfq.status, supplier?.status ?? null, now) && !(closedToo && linkOpensClosed(link, rfq.status, supplier?.status ?? null, hasQuote, now))) throw new DomainError(NOT_VALID, 404);
      return work(ctx, link, rfq);
    });
  }

  private async today(ctx: Ctx, rfq: Rfq) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, rfq.companyId));
    return localToday(c.timeZone);
  }

  /** The page (the first visit through a link is recorded: the only thing reading writes) */
  async view(company: string, rawToken: string) {
    return this.forLink(company, rawToken, async (ctx, link, rfq) => {
      await this.links.opened(ctx, link.id);
      return this.page(ctx, link, rfq);
    }, false, true);
  }

  /**
   * The supplier asks for its quote to stay valid longer: the new date and why (the buyer accepts it, with that date
   * or another, or refuses it; nothing changes until then). While the RFQ waits for quotes (after the deadline too) or
   * once it is closed; one request open at a time
   */
  async requestExtension(company: string, rawToken: string, input: ExtensionAsk) {
    return this.forLink(company, rawToken, async (ctx, link, rfq) => {
      await this.extensions.request(ctx, rfq, link, input || {});
      await this.links.opened(ctx, link.id);
      return this.page(ctx, link, await this.rfqs.get(ctx, rfq.id));
    }, true, true);
  }

  /** The supplier's quote, or its revision, recorded by the RFQ's own rules as coming from its link */
  async quote(company: string, rawToken: string, input: LinkQuoteInput) {
    return this.forLink(company, rawToken, async (ctx, link, rfq) => {
      const today = await this.today(ctx, rfq);
      if (pageState(rfq.quoteDeadline as string, today) !== 'open') throw new DomainError(DEADLINE_PASSED, 409);
      // The page shows an item several MRs ask once (rfqGroups): its answer goes to each of their lines
      const lines = Array.isArray(input?.lines) ? spreadAnswers(input.lines, rfqGroups(rfq.lines)) : input?.lines;
      const { contactName, ...quote } = checkLinkQuote({ ...(input || {}), lines }, rfq.lines.map((l) => l.id), today);
      const after = await this.rfqs.recordQuote(ctx, rfq.id, { supplierId: link.supplierId, ...quote }, undefined, { linkId: link.id, contactName });
      const q = after.quotes.find((x) => x.supplierId === link.supplierId && x.status === 'current') as Rfq['quotes'][number];
      const supplier = after.suppliers.find((s) => s.supplierId === link.supplierId) as Rfq['suppliers'][number];
      await this.links.opened(ctx, link.id);
      await this.outbox.publish(ctx, {
        type: RFQ_SUPPLIER_QUOTED, docType: RFQ, docId: rfq.id,
        payload: { number: rfq.number, supplierId: link.supplierId, supplierName: supplier.name, quoteNumber: q.number, revision: q.revision, totalAmount: q.totalAmount, contactName, notifyInternal: true, confirmTo: link.email },
      });
      return this.page(ctx, link, after);
    }, true);
  }

  /** The supplier can't quote: its reason (refused once it has sent a quote, as the RFQ's own decline) */
  async decline(company: string, rawToken: string, input: { reason?: unknown; contactName?: unknown }) {
    return this.forLink(company, rawToken, async (ctx, link, rfq) => {
      if (pageState(rfq.quoteDeadline as string, await this.today(ctx, rfq)) !== 'open') throw new DomainError(DEADLINE_PASSED, 409);
      const { reason, contactName } = checkLinkDecline(input || {});
      const supplier = rfq.suppliers.find((s) => s.supplierId === link.supplierId) as Rfq['suppliers'][number];
      if (supplier.response === 'quoted') throw new DomainError('You have already sent a quote: you can revise it, or ask the buyer to remove it', 409);
      const after = await this.rfqs.declineQuote(ctx, rfq.id, link.supplierId, reason);
      await this.links.opened(ctx, link.id);
      await this.outbox.publish(ctx, { type: RFQ_SUPPLIER_DECLINED, docType: RFQ, docId: rfq.id, payload: { number: rfq.number, supplierId: link.supplierId, supplierName: supplier.name, reason, contactName, notifyInternal: true } });
      return this.page(ctx, link, after);
    }, true);
  }

  /** What the supplier sees: our company, the RFQ (lines in the unit it quotes in, our terms locked), its own answer and quote */
  private async page(ctx: Ctx, link: Link, rfq: Rfq) {
    const [company] = await ctx.tx.select({ name: companies.name, legalName: companies.legalName, gstin: companies.gstin, stateCode: companies.stateCode }).from(companies).where(eq(companies.id, rfq.companyId));
    const [s] = await ctx.tx.select({ name: suppliers.name, registration: suppliers.gstRegistrationType, stateCode: suppliers.stateCode, country: suppliers.country }).from(suppliers).where(eq(suppliers.id, link.supplierId));
    const state = rfq.status === 'closed' ? 'closed' : pageState(rfq.quoteDeadline as string, await this.today(ctx, rfq));
    const answer = rfq.suppliers.find((x) => x.supplierId === link.supplierId) as Rfq['suppliers'][number];
    const q = rfq.quotes.find((x) => x.supplierId === link.supplierId && x.status === 'current');
    // Its quote's validity extension: asked (waiting for the buyer), or the buyer's last answer
    const asked = q ? await this.extensions.latestOf(ctx, q.docId) : null;
    // A line's GST to start from (owner 2026-11-22: the page typed 18): its item's rate, else the company's setting
    const fallbackGst = (await this.settings.get<number>(ctx, DEFAULT_GST, { companyId: rfq.companyId, plantId: rfq.plantId })).value;
    // A fresh quote's starting days to deliver and to stay valid (owner 2026-11-22: the page typed 7 and 30)
    const leadDays = (await this.settings.get<number>(ctx, DEFAULT_LEAD_DAYS, { companyId: rfq.companyId, plantId: rfq.plantId })).value;
    const validityDays = (await this.settings.get<number>(ctx, QUOTE_VALIDITY_DAYS, { companyId: rfq.companyId, plantId: rfq.plantId })).value;
    const groups = rfqGroups(rfq.lines);
    const itemGst = new Map((rfq.lines.length ? await ctx.tx.select({ id: items.id, gstRate: items.gstRate }).from(items).where(inArray(items.id, [...new Set(rfq.lines.map((l) => l.itemId))])) : [])
      .map((r) => [r.id, r.gstRate === null ? null : Number(r.gstRate)]));
    return {
      state, stateMessage: state === 'open' ? null : state === 'closed' ? CLOSED : DEADLINE_PASSED, canSubmit: state === 'open', canDecline: state === 'open' && answer.response !== 'quoted',
      canRequestExtension: !!q && asked?.status !== 'pending',
      extension: asked ? { status: asked.status, validUntil: asked.validUntil, requestedUntil: asked.requestedUntil, reason: asked.reason, askedAt: asked.createdAt, decidedUntil: asked.decidedUntil, decidedAt: asked.decidedAt } : null,
      company: { name: company.name, legalName: company.legalName, gstin: company.gstin },
      supplier: { name: s.name },
      rfq: {
        number: rfq.number, quoteDeadline: rfq.quoteDeadline, deliveryTerms: rfq.deliveryTerms, validityDays: rfq.validityDays,
        // Ours: the supplier quotes on them and can't change them
        paymentTerms: rfq.paymentTerms, paymentTermsLabel: PAYMENT_TERMS.find((p) => p.value === rfq.paymentTerms)?.label ?? null, paymentTermsLocked: true,
        // An item several MRs ask, once (owner 2026-11-26): its quantity their sum, known by its first line
        lines: groups.map(({ first: l, askedQuantity, quantity }, i) => ({ rfqLineId: l.id, lineNo: i + 1, itemName: l.itemName, specification: l.specification, quantity: askedQuantity, uom: l.askedUom, gstPercent: itemGst.get(l.itemId) ?? fallbackGst, ...(l.askedUom !== l.uom ? { inStock: { quantity, uom: l.uom } } : {}) })),
      },
      // How its GST will be worked out (a supplier that may not charge GST quotes at 0%)
      defaults: { deliveryDays: leadDays, validityDays },
      gst: { rates: GST_RATES, chargesGst: chargesGst(s.registration), isInterState: s.country !== 'India' || (!!company.stateCode && !!s.stateCode && company.stateCode !== s.stateCode) },
      response: { status: answer.response, declineReason: answer.response === 'declined' ? answer.declineReason : null },
      quote: q ? {
        number: q.number, revision: q.revision, source: q.source, contactName: q.contactName, submittedAt: q.createdAt, validUntil: q.validUntil, paymentTerms: q.paymentTerms,
        discountPercent: q.discountPercent, freightCharges: q.freightCharges, packingCharges: q.packingCharges, otherCharges: q.otherCharges,
        taxableAmount: q.taxableAmount, cgstAmount: q.cgstAmount, sgstAmount: q.sgstAmount, igstAmount: q.igstAmount, totalAmount: q.totalAmount,
        // As the page shows the lines: a group's quote lines as one (their quantities and amounts summed)
        lines: groups.flatMap((g) => {
          const mine = q.lines.filter((l) => g.lines.some((x) => x.id === l.rfqLineId));
          if (!mine.length) return [];
          const [l] = mine;
          const sum = (k: 'quantity' | 'taxableAmount' | 'gstAmount' | 'amount') => roundTo(mine.reduce((t, x) => t + Number(x[k] ?? 0), 0), k === 'quantity' ? 3 : 2);
          return [{ rfqLineId: g.first.id, quantity: sum('quantity'), uom: l.uom, rate: l.rate, gstPercent: l.gstPercent, discountPercent: l.discountPercent, deliveryDays: l.deliveryDays, taxableAmount: sum('taxableAmount'), gstAmount: sum('gstAmount'), amount: sum('amount') }];
        }),
      } : null,
      link: { expiresAt: link.expiresAt },
    };
  }
}
