import { Module, OnModuleInit } from '@nestjs/common';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { MastersModule } from '../masters/masters.module';
import { InventoryController } from './inventory.controller';
import { MR, MrService } from './mr.service';
import { MrController } from './mr.controller';
import { ProcurementQuantitiesService } from './procurement-quantities.service';
import { RFQ, RfqService } from './rfq.service';
import { RfqController } from './rfq.controller';
import { PO, PoService } from './po.service';
import { PoController, QuotationReviewController } from './purchasing.controller';
import { QR, QuotationReviewService } from './quotation-review.service';
import { ReservationService } from './reservation.service';
import { MATDOC, StockLedgerService } from './stock-ledger.service';

/** Inventory: the stock ledger (material documents, balances, valuation), reservations and material requisitions */
@Module({
  imports: [MastersModule],
  controllers: [InventoryController, MrController, RfqController, QuotationReviewController, PoController],
  providers: [StockLedgerService, ReservationService, MrService, ProcurementQuantitiesService, RfqService, PoService, QuotationReviewService],
  exports: [StockLedgerService, ReservationService, MrService, RfqService, PoService, QuotationReviewService],
})
export class InventoryModule implements OnModuleInit {
  constructor(private readonly types: DocumentTypeRegistry) {}

  onModuleInit(): void {
    // Material documents never block the documents they came from: their stock is handled by those documents
    // (cancelling a GRN reverses its posting)
    this.types.register({
      type: MATDOC,
      label: 'Material document',
      numberPattern: 'MD-{YYYY}-{######}',
      lifecycle: defineLifecycle({ initial: 'posted', closed: ['posted', 'reversed'], actions: { reverse: { from: ['posted'], to: 'reversed', requiresReason: true } } }),
    });
    // MRs: draft → submitted for approval → (some lines held: under review) → approved / rejected (editable and
    // submitted again) → closed; a draft or rejected MR may be cancelled
    this.types.register({
      type: MR,
      label: 'MR',
      numberPattern: 'MR-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['rejected', 'cancelled', 'closed'],
        actions: {
          submit: { from: ['draft', 'rejected'], to: 'pending_approval', label: 'submit' },
          hold: { from: ['pending_approval'], to: 'under_review', label: 'hold' },
          approve: { from: ['pending_approval', 'under_review'], to: 'approved', label: 'approve' },
          reject: { from: ['pending_approval', 'under_review'], to: 'rejected', label: 'reject', requiresReason: true },
          cancel: { from: ['draft', 'rejected'], to: 'cancelled', label: 'cancel', requiresReason: true },
          close: { from: ['approved'], to: 'closed', label: 'close', requiresReason: true },
        },
      }),
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Review', permission: 'materialRequisition_approve' }] },
    });
    // RFQs: draft → sent (quotes come in) → sent for quotation review (the reviewer chooses) → closed; a draft or a
    // sent RFQ may be cancelled. Back from review to sent when the reviewer sends it back
    this.types.register({
      type: RFQ,
      label: 'RFQ',
      numberPattern: 'RFQ-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['cancelled', 'closed'],
        actions: {
          send: { from: ['draft'], to: 'sent', label: 'send' },
          send_for_review: { from: ['sent'], to: 'sent_for_review', label: 'send for quotation review' },
          reopen: { from: ['sent_for_review'], to: 'sent', label: 'reopen', requiresReason: true },
          close: { from: ['sent_for_review'], to: 'closed', label: 'close' },
          cancel: { from: ['draft', 'sent'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // Quotation reviews (comparative statements): pending → sent for PO, or sent back to the buyer, or cancelled
    this.types.register({
      type: QR,
      label: 'Quotation review',
      numberPattern: 'CS-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'pending',
        closed: ['sent_for_po', 'sent_back', 'cancelled'],
        actions: {
          send_for_po: { from: ['pending'], to: 'sent_for_po', label: 'send for PO' },
          send_back: { from: ['pending'], to: 'sent_back', label: 'send back', requiresReason: true },
          cancel: { from: ['pending'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // POs: draft → sent (⇄ on hold) → partly received → received → closed; cancelled before anything is received
    this.types.register({
      type: PO,
      label: 'PO',
      numberPattern: 'PO-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['received', 'closed', 'cancelled'],
        actions: {
          send: { from: ['draft'], to: 'sent', label: 'send' },
          hold: { from: ['sent'], to: 'on_hold', label: 'hold', requiresReason: true },
          resume: { from: ['on_hold'], to: 'sent', label: 'resume' },
          receive_part: { from: ['sent', 'on_hold', 'partially_received'], to: 'partially_received', label: 'receive' },
          receive_all: { from: ['sent', 'on_hold', 'partially_received'], to: 'received', label: 'receive' },
          close: { from: ['partially_received', 'received'], to: 'closed', label: 'close', requiresReason: true },
          cancel: { from: ['draft', 'sent', 'on_hold'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
  }
}
