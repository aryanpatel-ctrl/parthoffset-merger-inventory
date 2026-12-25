import { Get, Inject, Param } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { quotationReviews, rfqs, rfqSuppliers } from '../../../db/schema';
import { WHATSAPP_TRANSPORT, WhatsAppTransport } from '../../../integration/whatsapp/whatsapp-transport';
import { Auth, RequirePermission, SignedIn } from '../../../modules/auth/auth.guard';
import { QR, QR_READERS, QuotationReviewService } from '../../../modules/purchasing/quotation-review.service';
import { RfqService } from '../../../modules/purchasing/rfq.service';
import { CompatController, oldOk } from '../../compat-http';
import { idIn, L, people, read } from '../shared';
import { ActivityEntry, ChangeRow, reviewActivity, reviewStepsOnRfq, rfqActivity } from './old-rfq';
import { CompatRfqReader } from './rfq-reader';

/** Entries with their person ({ _id, name }), newest first, numbered as the current app's activity answer */
const answer = async (ctx: Ctx, docType: string, docId: string, entries: ActivityEntry[]) => {
  const who = await people(ctx, entries.map((e) => e.actor ?? null));
  const sorted = [...entries].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return {
    docType, docId: L(docId),
    entries: sorted.map((e, i) => {
      const actor = e.actor ? who.get(e.actor) : undefined;
      return { id: `${docType}-${i}`, ...e, actor: actor ? { _id: actor._id, id: actor._id, name: actor.name || actor.userName } : undefined };
    }),
  };
};

/**
 * The activity timeline of an RFQ and of a quotation review (GET /inventory/activity/rfq/:id and
 * /quotationReview/:id; shared/doc/ActivityFeed.jsx), as the current app's activity.service builds them, from the
 * platform's change documents. Other document types are answered by their own areas' controllers on this path.
 */
@CompatController('inventory/activity')
export class CompatRfqActivityController {
  constructor(
    private readonly db: DbService,
    private readonly rfqsService: RfqService,
    private readonly reviews: QuotationReviewService,
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly reader: CompatRfqReader,
  ) {}

  @Get('rfq/:docId')
  @RequirePermission('rfq_read')
  async rfq(@Auth() who: Principal, @Param('docId') docId: string) {
    return oldOk('Activity retrieved successfully', await read(this.db, who, async (ctx) => {
      const rfqId = await idIn(ctx.tx, rfqs, docId, 'Vendor RFQ not found');
      const rfq = await this.rfqsService.get(ctx, rfqId);
      assertCan(who, 'rfq_read', { companyId: rfq.companyId, plantId: rfq.plantId }, `see ${rfq.number}`);
      const rows = (await this.audit.history(ctx, rfqId)) as ChangeRow[];
      const lines = await this.reader.lines(ctx, rfq);
      const mrs = [...new Map(lines.map((l) => [l.mrId, { id: l.mrId, number: l.mrNumber }])).values()];
      const invited = await ctx.tx.select({ invitedAt: rfqSuppliers.invitedAt }).from(rfqSuppliers).where(eq(rfqSuppliers.rfqId, rfqId));
      const events = await this.reader.supplierEvents(ctx, rfqId);
      const reviews = await this.reader.reviewsOf(ctx, rfqId);
      const sentAt = await ctx.tx.select({ createdAt: quotationReviews.createdAt, id: quotationReviews.id }).from(quotationReviews).where(eq(quotationReviews.rfqId, rfqId));
      const numberAt = (at: Date | string) => {
        const t = new Date(at).getTime();
        const made = reviews.map((r) => ({ ...r, at: sentAt.find((s) => s.id === r.id)?.createdAt?.getTime() ?? 0 }));
        const before = made.filter((r) => r.at <= t + 1).sort((a, b) => b.at - a.at)[0];
        return (before ?? made[made.length - 1] ?? made[0])?.number ?? null;
      };
      const entries = rfqActivity(rows, {
        mrs, events, reviewNumberAt: numberAt,
        // Asked when it was sent: the suppliers on it then (a supplier added later is its own entry)
        suppliersAtSend: (at) => invited.filter((i) => new Date(i.invitedAt).getTime() <= new Date(at).getTime() + 1).length,
      });
      for (const r of reviews) entries.push(...reviewStepsOnRfq(await this.reader.historyOf(ctx, r.id, rfq), r.number ?? 'Quotation Review'));
      return answer(ctx, 'rfq', rfqId, entries);
    }));
  }

  @Get('quotationReview/:docId')
  @RequirePermission(QR_READERS)
  async quotationReview(@Auth() who: Principal, @Param('docId') docId: string) {
    return oldOk('Activity retrieved successfully', await read(this.db, who, async (ctx) => {
      const reviewId = await idIn(ctx.tx, quotationReviews, docId, 'Quotation Review not found');
      const review = await this.reviews.get(ctx, reviewId);
      await this.docs.assertRead(ctx, who, { id: review.id, docType: QR, number: review.number, companyId: review.companyId, plantId: review.plantId }, 'see this review');
      const rfq = await this.rfqsService.get(ctx, review.rfqId);
      const pos = await this.reader.posOf(ctx, { reviewId });
      const history = await this.reader.historyOf(ctx, reviewId, rfq, pos.length);
      return answer(ctx, 'quotationReview', reviewId, reviewActivity(history, { id: rfq.id, number: rfq.number }, pos.map((p) => p.number).filter((n): n is string => !!n)));
    }));
  }
}

/** Is WhatsApp on (GET /inventory/whatsapp/enabled, every signed-in user: the send dialogs grey out WhatsApp when it is off) */
@CompatController('inventory/whatsapp')
export class CompatWhatsAppSwitchController {
  constructor(@Inject(WHATSAPP_TRANSPORT) private readonly whatsapp: WhatsAppTransport) {}

  /** On when the platform can send WhatsApp messages (WHATSAPP_ENABLED and a transport set up) */
  @Get('enabled')
  @SignedIn()
  enabled() {
    return oldOk('WhatsApp switch', { enabled: this.whatsapp.kind !== 'disabled' && !this.whatsapp.unavailable?.() });
  }
}
