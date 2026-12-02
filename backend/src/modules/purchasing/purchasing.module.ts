import { Module, OnModuleInit } from '@nestjs/common';
import { poLines, rfqLines } from '../../db/schema';
import { ItemUsageHooks, rowsNaming } from '../masters/item-usage-hooks';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { GST_RATES, isGstRate } from '../../core/tax/gst-rates';
import { DEFAULT_GST, DEFAULT_GST_PERCENT } from './domain/direct-po-rules';
import { DEFAULT_PAYMENT_TERMS, DEFAULT_PAYMENT_TERMS_VALUE, QUOTE_VALIDITY_DAYS, QUOTE_VALIDITY_DAYS_VALUE } from './domain/payment-terms';
// The two defaults are codes of Master › Reasons (Payment terms, Mode of transport): lower case, as documents keep them
const REASON_CODE = /^[a-z0-9][a-z0-9_-]{0,19}$/;
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { ProcurementHooks } from '../stock/procurement-hooks';
import { StockModule } from '../stock/stock.module';
import { DirectPoService } from './direct-po.service';
import { EarlierQuotePoService } from './earlier-quote-po.service';
import { PoProposalService } from './po-proposal.service';
import { COMING_IN_DAYS, IncomingSupplyService } from './incoming-supply.service';
import { DEFAULT_TRANSPORT, GST_INPUT_CREDIT, PO, PoService, VALUE_INCLUDES_CHARGES } from './po.service';
import { ProcurementQuantitiesService } from './procurement-quantities.service';
import { PurchasingListsService } from './purchasing-lists.service';
import { PoController, QuotationReviewController } from './purchasing.controller';
import { QR, QuotationReviewService } from './quotation-review.service';
import { QuoteExtensionService } from './quote-extension.service';
import { QUOTE_LINK_GRACE_DAYS, QuoteLinkService } from './quote-link.service';
import { PublicSupplierQuoteController, RfqController } from './rfq.controller';
import { ReceiptHooks } from './receipt-hooks';
import { QT, RFQ, RFQ_BY_ITEM_TYPE, RfqService } from './rfq.service';
import { SupplierQuotePageService } from './supplier-quote-page.service';

const SERVICES = [
  ProcurementQuantitiesService, QuoteLinkService, RfqService, SupplierQuotePageService, QuoteExtensionService, QuotationReviewService, PoService, DirectPoService, PoProposalService,
  EarlierQuotePoService, PurchasingListsService, ReceiptHooks, IncomingSupplyService,
];

/**
 * Purchasing (SAP: Purchasing; ERPNext: Buying): RFQs and the suppliers' quotes (their quote page and links), quotation
 * reviews (comparative statements), POs (from a review, direct, from an earlier quote), on stock's MRs. It tells stock
 * what is being bought for an MR (ProcurementHooks); it asks receiving through its own hook (ReceiptHooks: open GRNs,
 * debited suppliers)
 */
@Module({
  imports: [MastersModule, StockModule],
  controllers: [RfqController, PublicSupplierQuoteController, QuotationReviewController, PoController],
  providers: SERVICES,
  exports: SERVICES,
})
export class PurchasingModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly procurement: ProcurementHooks,
    private readonly quantities: ProcurementQuantitiesService,
    private readonly usage: ItemUsageHooks,
  ) {}

  onModuleInit(): void {
    this.procurement.provide(this.quantities);
    this.usage.provide('RFQs', rowsNaming(rfqLines, rfqLines.itemId));
    this.usage.provide('POs', rowsNaming(poLines, poLines.itemId));
    this.settings.define({ key: VALUE_INCLUDES_CHARGES, label: 'Stock is valued with the PO\'s freight, packing and other charges', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: GST_INPUT_CREDIT, label: 'GST on purchases is claimed back (input tax credit): kept out of the stock value', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({
      key: DEFAULT_TRANSPORT, label: 'Mode of transport a new PO takes when its supplier has no earlier PO (empty: the buyer fills it in)',
      // A code of Master › Reasons › Mode of transport (checked when a PO takes it)
      schema: z.string().regex(REASON_CODE, 'A mode of transport\'s code (road, courier …)').nullable(), default: 'road', scopes: ['tenant', 'company', 'plant'],
    });
    // Owner decision 2026-10-20 (the current app): one RFQ per item type, asked only of that type's suppliers
    this.settings.define({ key: DEFAULT_GST, label: 'GST % on a purchase line when neither the line nor its item has a GST rate', schema: z.number().min(0).max(Math.max(...GST_RATES)).refine(isGstRate, { message: `GST % is one of the rate slabs: ${GST_RATES.join(', ')}` }), default: DEFAULT_GST_PERCENT, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: DEFAULT_PAYMENT_TERMS, label: 'Payment terms a new RFQ or PO starts with when the supplier has none of its own', schema: z.string().regex(REASON_CODE, 'A payment terms code (net_30 …)'), default: DEFAULT_PAYMENT_TERMS_VALUE, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: COMING_IN_DAYS, label: 'Review › Stock ▸ shows incoming material (open POs) due within this many days, to take for an urgent job', schema: z.number().int().min(1).max(90), default: 7, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: QUOTE_VALIDITY_DAYS, label: 'Days a new RFQ asks the quotation to stay valid', schema: z.number().int().min(1).max(365), default: QUOTE_VALIDITY_DAYS_VALUE, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: RFQ_BY_ITEM_TYPE, label: 'An RFQ is for one item type (paper, ink …) and goes only to the suppliers of that type', schema: z.boolean(), default: true, scopes: ['tenant', 'company'] });
    this.settings.define({
      key: QUOTE_LINK_GRACE_DAYS, label: 'A supplier\'s quote link works this many days after the RFQ\'s quote deadline (read-only after the deadline)', schema: z.number().int().min(0).max(365), default: 30, scopes: ['tenant', 'company'],
    });
    // RFQs: draft → sent (quotes come in) → sent for quotation review (the reviewer chooses) → closed; a draft or a
    // sent RFQ may be cancelled. Back from review to sent when the reviewer sends it back
    this.types.register({
      type: RFQ,
      label: 'RFQ',
      readRights: ['rfq_read'],
      numberPattern: 'RFQ-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['cancelled', 'closed'],
        actions: {
          send: { from: ['draft'], to: 'sent', label: 'send' },
          send_for_review: { from: ['sent'], to: 'sent_for_review', label: 'send for quotation review' },
          reopen: { from: ['sent_for_review'], to: 'sent', label: 'reopen', requiresReason: true },
          close: { from: ['sent_for_review'], to: 'closed', label: 'close' },
          // Its review's selection undone before any PO was made from it (S5c): back with the reviewer, as before Send for PO
          reopen_review: { from: ['closed'], to: 'sent_for_review', label: 'reopen for review' },
          // A closed RFQ whose PO failed and whose review let go of everything (S5c, the current app's cancel of a closed RFQ)
          cancel: { from: ['draft', 'sent', 'closed'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // A supplier's quote on an RFQ (made from the RFQ): current while it takes revisions (each keeps the number), removed
    // with a reason (the supplier's next quote is a new one). A quote never holds up its RFQ: both statuses are closed
    this.types.register({
      type: QT,
      label: 'Quote',
      // A quote is read with its RFQ (the current app keeps quotes on the RFQ)
      readRights: ['rfq_read'],
      numberPattern: 'QT-{YYYY}-{####}',
      lifecycle: defineLifecycle({ initial: 'current', closed: ['current', 'removed'], actions: { remove: { from: ['current'], to: 'removed', label: 'remove', requiresReason: true } } }),
    });
    // Quotation reviews (comparative statements): pending → sent for PO, or sent back to the buyer, or cancelled
    this.types.register({
      type: QR,
      label: 'Quotation review',
      // As the current app's review page and activity: its readers and the reviewers (QR_READERS)
      readRights: ['quotationReview_read', 'quotationReview_approve'],
      numberPattern: 'CS-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'pending',
        closed: ['sent_for_po', 'sent_back', 'cancelled'],
        actions: {
          send_for_po: { from: ['pending'], to: 'sent_for_po', label: 'send for PO' },
          send_back: { from: ['pending'], to: 'sent_back', label: 'send back', requiresReason: true },
          // The RFQ's revised quotes sent again: the same review, its next version
          resend: { from: ['sent_back'], to: 'pending', label: 'send again' },
          cancel: { from: ['pending'], to: 'cancelled', label: 'cancel', requiresReason: true },
          // Nothing chosen any more after its PO failed (S5c: the award released back to the MR, or the selection
          // undone while no PO was ever made from it): pending again, another supplier may be chosen
          release: { from: ['sent_for_po'], to: 'pending', label: 'release' },
        },
      }),
    });
    // POs: draft (no number yet: "Draft PO") → sent (numbered now) → partly received → received → closed; cancelled
    // before anything is received and while no GRN (or a return made from one) is still open on it. On hold is a flag
    // on an open PO, not a status (it keeps its step, as the current app). Approval (owner 2026-11-17): only when an
    // Approval Rule (Setup › Approval Rules, e.g. a PO of ₹1,00,000 or more) asks it, Send waits for it (pending
    // approval → approved, then Send); rejected, back to draft. No rule: Send sends it, as before
    this.types.register({
      type: PO,
      label: 'PO',
      readRights: ['purchaseOrder_read'],
      numberPattern: 'PO-{YYYY}-{####}',
      numberOn: 'send',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['received', 'closed', 'cancelled'],
        actions: {
          submit: { from: ['draft'], to: 'pending_approval', label: 'send for approval' },
          approve: { from: ['pending_approval'], to: 'approved', label: 'approve' },
          reject: { from: ['pending_approval'], to: 'draft', label: 'send back', requiresReason: true },
          send: { from: ['draft', 'approved'], to: 'sent', label: 'send' },
          receive_part: { from: ['sent', 'partially_received'], to: 'partially_received', label: 'receive' },
          receive_all: { from: ['sent', 'partially_received'], to: 'received', label: 'receive' },
          // A debit note cancelled after a dispute (S5b): what it closed short is due again
          reopen_receipt: { from: ['received', 'closed'], to: 'partially_received', label: 'open again' },
          reopen_sent: { from: ['received', 'closed', 'partially_received'], to: 'sent', label: 'open again' },
          // ERPNext's Re-open of a closed PO whose lines are all in (or closed short): back to received
          reopen_received: { from: ['closed'], to: 'received', label: 're-open' },
          // ERPNext's Close (update_status 'Closed'): a sent or partly received PO stops expecting the rest; Re-open undoes it
          close: { from: ['sent', 'partially_received'], to: 'closed', label: 'close', requiresReason: true },
          cancel: { from: ['draft', 'pending_approval', 'approved', 'sent'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
      // No approval unless a rule asks it (an empty default: Send sends at once)
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [] },
    });
  }
}
