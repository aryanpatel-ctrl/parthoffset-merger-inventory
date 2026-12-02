import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { hashOf, newSecret } from '../../core/links/secrets';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { companies, rfqSupplierLinks, suppliers, tenants } from '../../db/schema';
import { linkExpiry, quoteLinkPathOf } from './domain/quote-rules';
import { supplierMailOf } from '../masters/address-contacts.service';

/** Setting: a supplier's quote link works this many days after the RFQ's quote deadline (read-only after it) */
export const QUOTE_LINK_GRACE_DAYS = 'rfq.quote_link_grace_days';

/** withdrawn: the supplier was withdrawn; replaced: sent again; cancelled / closed: the RFQ */
export type LinkStopReason = 'withdrawn' | 'replaced' | 'cancelled' | 'closed';

/** A link sent now: to whom, where (the raw token inside: only here and in the mailer's event), until when */
export interface SentQuoteLink { supplierId: string; supplierName: string; email: string | null; linkPath: string; expiresAt: string }

type LinkRow = typeof rfqSupplierLinks.$inferSelect;

/**
 * The suppliers' quote links of RFQs (the RFQ's own records; RfqService decides when they are sent and stopped and
 * announces them). Each is 32 random bytes; only the SHA-256 is kept, so a link can't be shown again: sending it
 * again makes a new one and stops the old. One live link per supplier and RFQ (also a database index).
 */
@Injectable()
export class QuoteLinkService {
  constructor(private readonly settings: SettingsService) {}

  private async expiryOf(ctx: Ctx, rfq: { companyId: string; plantId: string; quoteDeadline: string | null }) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, rfq.companyId));
    const { value: grace } = await this.settings.get<number>(ctx, QUOTE_LINK_GRACE_DAYS, { companyId: rfq.companyId, plantId: rfq.plantId });
    return { expiresAt: linkExpiry(rfq.quoteDeadline as string, grace, c.timeZone), grace };
  }

  /**
   * A new live link for the supplier (its earlier one stopped first by the caller); `replaces`: the links it replaces.
   * Refused when it would not work any more (the deadline passed longer ago than the grace days)
   */
  async issue(ctx: Ctx, rfq: { id: string; companyId: string; plantId: string; quoteDeadline: string | null }, supplierId: string, replaces: string[] = [],
    options: { forExtension?: boolean; closed?: boolean } = {}): Promise<SentQuoteLink> {
    const [s] = await ctx.tx.select({ name: suppliers.name, email: suppliers.email, contactEmail: suppliers.contactEmail }).from(suppliers).where(eq(suppliers.id, supplierId));
    const [t] = await ctx.tx.select({ code: tenants.code }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    const normal = await this.expiryOf(ctx, rfq);
    const { grace } = normal;
    // Asked to extend its quote (S5c): the link works for the grace days from now at least, whatever the deadline
    const atLeast = new Date(Date.now() + Math.max(1, grace) * 864e5);
    const expiresAt = options.forExtension && normal.expiresAt.getTime() < atLeast.getTime() ? atLeast : normal.expiresAt;
    if (expiresAt.getTime() <= Date.now()) throw new DomainError(`The quote deadline ${rfq.quoteDeadline} passed more than ${grace} days ago: a new quote link would not work`, 409);
    const secret = newSecret();
    // Its first purchase contact (report 2026-12-01 item 13), else its primary contact's email, else its own email
    const email = (await supplierMailOf(ctx, supplierId, s.email || s.contactEmail)).to;
    // A closed RFQ's link opens read-only, only to ask for the quote's validity (linkOpensClosed): made stopped as closed
    const closed = options.closed ? { revokedAt: new Date(), revokedReason: 'closed' as const } : {};
    const [made] = await ctx.tx.insert(rfqSupplierLinks).values({ tenantId: ctx.tenantId, rfqId: rfq.id, supplierId, email, tokenHash: secret.hash, expiresAt, sentBy: ctx.userId, ...closed }).returning({ id: rfqSupplierLinks.id });
    if (replaces.length) await ctx.tx.update(rfqSupplierLinks).set({ replacedById: made.id }).where(inArray(rfqSupplierLinks.id, replaces));
    return { supplierId, supplierName: s.name, email, linkPath: quoteLinkPathOf(t.code, secret.raw), expiresAt: expiresAt.toISOString() };
  }

  /** Stops the live links of the RFQ (of one supplier, when given); answers the ids stopped */
  async stop(ctx: Ctx, rfqId: string, reason: LinkStopReason, supplierId?: string): Promise<string[]> {
    const rows = await ctx.tx.update(rfqSupplierLinks).set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(rfqSupplierLinks.rfqId, rfqId), isNull(rfqSupplierLinks.revokedAt), supplierId ? eq(rfqSupplierLinks.supplierId, supplierId) : undefined))
      .returning({ id: rfqSupplierLinks.id });
    return rows.map((r) => r.id);
  }

  /** The RFQ's quote deadline moved: its live links work until the new deadline plus the grace days */
  async followDeadline(ctx: Ctx, rfq: { id: string; companyId: string; plantId: string; quoteDeadline: string | null }) {
    await ctx.tx.update(rfqSupplierLinks).set({ expiresAt: (await this.expiryOf(ctx, rfq)).expiresAt }).where(and(eq(rfqSupplierLinks.rfqId, rfq.id), isNull(rfqSupplierLinks.revokedAt)));
  }

  /** The link a raw token is (any state), or null; only a token's hash is ever looked up */
  async byToken(ctx: Ctx, rawToken: string): Promise<LinkRow | null> {
    const [row] = await ctx.tx.select().from(rfqSupplierLinks).where(eq(rfqSupplierLinks.tokenHash, hashOf(rawToken))).limit(1);
    return row ?? null;
  }

  /** The first time the page is opened through a link (the only thing a visit writes) */
  async opened(ctx: Ctx, linkId: string) {
    await ctx.tx.update(rfqSupplierLinks).set({ openedAt: new Date() }).where(and(eq(rfqSupplierLinks.id, linkId), isNull(rfqSupplierLinks.openedAt)));
  }

  /** Each supplier's latest link on the RFQ, for the buyer: sent when, to whom, until when, opened, stopped and why */
  async latestOf(ctx: Ctx, rfqId: string) {
    const rows = await ctx.tx.select().from(rfqSupplierLinks).where(eq(rfqSupplierLinks.rfqId, rfqId)).orderBy(asc(rfqSupplierLinks.createdAt));
    const now = Date.now();
    const out = new Map<string, { sentAt: Date; email: string | null; expiresAt: Date; openedAt: Date | null; status: string; stoppedAt: Date | null; sentTimes: number }>();
    for (const r of rows) {
      const status = r.revokedReason ?? (r.expiresAt.getTime() <= now ? 'expired' : 'active');
      out.set(r.supplierId, { sentAt: r.createdAt, email: r.email, expiresAt: r.expiresAt, openedAt: r.openedAt, status, stoppedAt: r.revokedAt, sentTimes: (out.get(r.supplierId)?.sentTimes ?? 0) + 1 });
    }
    return out;
  }
}
