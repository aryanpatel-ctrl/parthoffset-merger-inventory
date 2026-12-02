import { Inject, Injectable } from '@nestjs/common';
import { ENV, Env } from '../config/env';
import { AuditService } from '../core/audit/audit.service';
import { and, eq, isNull } from 'drizzle-orm';
import { DomainError } from '../core/domain-error';
import { hashOf, isSecret, newSecret } from '../core/links/secrets';
import { Ctx, DbService } from '../db/db.service';
import { sharedDocumentLinks, tenants } from '../db/schema';
import { paymentTermsLabelOf, transportModeLabelOf } from '../modules/purchasing/terms-views';
import { PO, PoService } from '../modules/purchasing/po.service';
import { DocumentPdfService, PdfFile } from './pdf/document-pdf.service';

const NOT_VALID = 'This order link is not valid any more. Please contact the buyer.';
/** A PO the supplier no longer needs to look at: its link stops (the current app: the order is finished) */
const FINISHED = ['cancelled', 'received', 'closed'];

export const poViewPathOf = (tenantCode: string, rawToken: string) => `/public/purchase-order/${encodeURIComponent(tenantCode)}/${rawToken}`;

/**
 * The supplier's private link to a PO it was sent (the current app's vendor PO page, view only since 2026-10-28):
 * the order as it was sent and its PDF. One link per send (in that send's email and WhatsApp message), kept only as
 * a SHA-256; it stops once the PO is cancelled, fully received or closed. Opening it is recorded, nothing else.
 */
@Injectable()
export class PoViewLinkService {
  constructor(
    private readonly db: DbService,
    private readonly pos: PoService,
    private readonly pdfs: DocumentPdfService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async issue(ctx: Ctx, poId: string, supplierId: string): Promise<string> {
    const [t] = await ctx.tx.select({ code: tenants.code }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    const secret = newSecret();
    await ctx.tx.insert(sharedDocumentLinks).values({ tenantId: ctx.tenantId, docType: PO, docId: poId, partyId: supplierId, tokenHash: secret.hash, createdBy: ctx.userId });
    return poViewPathOf(t.code, secret.raw);
  }

  /**
   * The supplier's link for the buyer to pass on by hand (the current app's Copy link / WhatsApp from the PO page): a new
   * link (only hashes are kept, so an earlier one can't be shown again; the earlier ones keep working), for a PO sent
   * and not finished; recorded in the PO's change documents. Answers the link's full address (PUBLIC_APP_URL)
   */
  async copyLink(ctx: Ctx, poId: string): Promise<{ url: string; supplierName: string }> {
    const po = await this.pos.get(ctx, poId);
    if (FINISHED.includes(po.status)) throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: the order is finished; the supplier link is closed.`, 422);
    if (!['sent', 'partially_received'].includes(po.status)) throw new DomainError('Send the PO to the supplier first', 422);
    if (!this.env.PUBLIC_APP_URL) throw new DomainError('The public address for links (PUBLIC_APP_URL) is not set, so a supplier link can\'t be made', 422);
    const path = await this.issue(ctx, po.id, po.supplierId);
    await this.audit.record(ctx, { docType: PO, docId: po.id, action: 'update', changes: [{ field: 'supplier link', from: null, to: 'copied for the supplier' }] });
    return { url: `${this.env.PUBLIC_APP_URL.replace(/\/+$/, '')}${path}`, supplierName: po.supplierName };
  }

  private async forLink<T>(company: string, rawToken: string, work: (ctx: Ctx, poId: string, linkId: string) => Promise<T>): Promise<T> {
    if (!isSecret(rawToken) || typeof company !== 'string' || company.length > 50) throw new DomainError(NOT_VALID, 404);
    const [tenant] = await this.db.db.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.code, company), eq(tenants.status, 1))).limit(1);
    if (!tenant) throw new DomainError(NOT_VALID, 404);
    return this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const [link] = await ctx.tx.select().from(sharedDocumentLinks).where(and(eq(sharedDocumentLinks.tokenHash, hashOf(rawToken)), eq(sharedDocumentLinks.docType, PO), isNull(sharedDocumentLinks.revokedAt))).limit(1);
      if (!link) throw new DomainError(NOT_VALID, 404);
      const po = await this.pos.get(ctx, link.docId);
      if (po.status === 'draft' || FINISHED.includes(po.status)) throw new DomainError(NOT_VALID, 404);
      await ctx.tx.update(sharedDocumentLinks).set({ openedAt: new Date() }).where(and(eq(sharedDocumentLinks.id, link.id), isNull(sharedDocumentLinks.openedAt)));
      return work(ctx, link.docId, link.id);
    });
  }

  /** What the supplier sees: the order as it was sent (its copies of both parties), nothing internal */
  async view(company: string, rawToken: string) {
    return this.forLink(company, rawToken, async (ctx, poId) => {
      const po = await this.pos.get(ctx, poId);
      const ours = po.companySnapshot ?? {};
      const theirs = po.supplierSnapshot ?? {};
      return {
        company: { name: ours.name, legalName: ours.legalName, gstin: ours.gstin },
        supplier: { name: theirs.name, gstin: theirs.gstin },
        po: {
          number: po.number, sentAt: po.sentAt, deliveryDate: po.deliveryDate, onHold: po.onHold, status: po.status,
          paymentTerms: await paymentTermsLabelOf(ctx, po.paymentTerms), modeOfTransport: await transportModeLabelOf(ctx, po.modeOfTransport),
          lines: po.lines.filter((l) => l.status !== 'cancelled').map((l) => ({ lineNo: l.lineNo, itemName: l.itemName, quantity: l.quantity, uom: l.uom, rate: l.rate, gstPercent: l.gstPercent, taxableAmount: l.taxableAmount, amount: l.amount })),
          taxableAmount: po.taxableAmount, cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount, igstAmount: po.igstAmount,
          freightCharges: po.freightCharges, packingCharges: po.packingCharges, otherCharges: po.otherCharges, totalAmount: po.totalAmount,
        },
      };
    });
  }

  async pdf(company: string, rawToken: string): Promise<PdfFile> {
    return this.forLink(company, rawToken, (ctx, poId) => this.pdfs.po(ctx, poId));
  }
}
