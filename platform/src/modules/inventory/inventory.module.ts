import { Module, OnModuleInit } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { ALL, can } from '../../core/authz/authz';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { SettingsService } from '../../core/settings/settings.service';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { MastersModule } from '../masters/masters.module';
import { InventoryController } from './inventory.controller';
import { MR, MrService, PURPOSE_REQUIRED } from './mr.service';
import { MrController } from './mr.controller';
import { MrJobHooks } from './mr-job-hooks';
import { ProcurementQuantitiesService } from './procurement-quantities.service';
import { ProjectedStockService } from './projected-stock.service';
import { ReorderController } from './reorder.controller';
import { REORDER_RULE, ReorderService, STOCK_READ } from './reorder.service';
import { QT, RFQ, RfqService } from './rfq.service';
import { PublicSupplierQuoteController, RfqController } from './rfq.controller';
import { QUOTE_LINK_GRACE_DAYS, QuoteLinkService } from './quote-link.service';
import { SupplierQuotePageService } from './supplier-quote-page.service';
import { QuoteExtensionService } from './quote-extension.service';
import { DirectPoService } from './direct-po.service';
import { PoProposalService } from './po-proposal.service';
import { EarlierQuotePoService } from './earlier-quote-po.service';
import { GST_INPUT_CREDIT, PO, PoService, VALUE_INCLUDES_CHARGES } from './po.service';
import { PoController, QuotationReviewController } from './purchasing.controller';
import { QR, QuotationReviewService } from './quotation-review.service';
import { ReservationService } from './reservation.service';
import { BATCH, BatchService } from './batch.service';
import { BatchQualityService } from './batch-quality.service';
import { ADJ, STOCK_ADJUSTMENT_APPROVE, StockAdjustmentService } from './stock-adjustment.service';
import { AUD, StockCountService } from './stock-count.service';
import { StockBatchController } from './batch.controller';
import { StockAdjustmentController } from './stock-adjustment.controller';
import { StockCountController } from './stock-count.controller';
import { MATDOC, OPEN_MONTHS_BACK, StockLedgerService } from './stock-ledger.service';
import { DebitNoteController, GateEntryController, GrnController, PurchaseReturnController } from './receiving.controller';
import { CHARGES_GST, DebitNoteService, DN } from './debit-note.service';
import { BATCH_REQUIRED, GRN, GrnService, OVER_RECEIPT_PERCENT } from './grn.service';
import { GATE, GateEntryService } from './gate-entry.service';
import { StockTransferService, TRF } from './stock-transfer.service';
import { MaterialIssueService, MI } from './material-issue.service';
import { MaterialIssueController, StockTransferController } from './stock-documents.controller';
import { PRET, PurchaseReturnService } from './purchase-return.service';
import { InventoryListsService } from './inventory-lists.service';

/**
 * Inventory: the stock ledger (material documents, balances, valuation), batches (expiry, retests), stock adjustments
 * and counts, reservations, projected stock and reorder levels (the low-stock list), material requisitions, buying
 * (RFQs, quotation reviews, POs) and receiving (GRNs, QC, purchase returns, debit notes)
 */
@Module({
  imports: [MastersModule],
  controllers: [InventoryController, StockBatchController, StockAdjustmentController, StockCountController, ReorderController, MrController, RfqController, PublicSupplierQuoteController, QuotationReviewController, PoController, GrnController, GateEntryController, PurchaseReturnController, DebitNoteController, StockTransferController, MaterialIssueController],
  providers: [
    StockLedgerService, ReservationService, BatchService, BatchQualityService, StockAdjustmentService, StockCountService, ProjectedStockService, ReorderService, MrService, MrJobHooks, ProcurementQuantitiesService, QuoteLinkService, RfqService, SupplierQuotePageService, PoService, QuotationReviewService, GrnService,
    PurchaseReturnService, DebitNoteService, InventoryListsService, EarlierQuotePoService, QuoteExtensionService, DirectPoService, PoProposalService, GateEntryService, StockTransferService, MaterialIssueService,
  ],
  // Every service: the compatibility layer (src/compat/inventory) answers the current screens with them
  exports: [
    StockLedgerService, ReservationService, BatchService, BatchQualityService, StockAdjustmentService, StockCountService, ProjectedStockService, ReorderService, MrService, MrJobHooks, ProcurementQuantitiesService, QuoteLinkService, RfqService, SupplierQuotePageService, PoService, QuotationReviewService, GrnService,
    PurchaseReturnService, DebitNoteService, InventoryListsService, EarlierQuotePoService, QuoteExtensionService, DirectPoService, PoProposalService, GateEntryService, StockTransferService, MaterialIssueService,
  ],
})
export class InventoryModule implements OnModuleInit {
  constructor(private readonly types: DocumentTypeRegistry, private readonly settings: SettingsService) {}

  onModuleInit(): void {
    this.settings.define({
      key: OPEN_MONTHS_BACK, label: 'Stock may be posted this many months back (0: this month only)', schema: z.number().int().min(0).max(12), default: 1, scopes: ['tenant', 'company'],
    });
    this.settings.define({ key: VALUE_INCLUDES_CHARGES, label: 'Stock is valued with the PO\'s freight, packing and other charges', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: GST_INPUT_CREDIT, label: 'GST on purchases is claimed back (input tax credit): kept out of the stock value', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({
      key: PURPOSE_REQUIRED, label: 'An advance purchase (an MR without a job) must say why it is bought ahead', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    // The current app's over_receipt_tolerance_percent and require_batch_number (S5b)
    this.settings.define({ key: OVER_RECEIPT_PERCENT, label: 'A PO line may receive this % more than it ordered (over-receipt tolerance; 0: never more)', schema: z.number().min(0).max(100), default: 0, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: BATCH_REQUIRED, label: "Every receipt names the supplier's batch / lot number", schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    // The current app's debit_note_recovered_charges_gst_percent (category general, default 0)
    this.settings.define({
      key: CHARGES_GST, label: 'GST % on the freight and charges of rejected goods recovered from the supplier on a debit note (0 = not creditable, the usual case)',
      schema: z.number().min(0).max(100), default: 0, scopes: ['tenant', 'company'],
    });
    this.settings.define({
      key: QUOTE_LINK_GRACE_DAYS, label: 'A supplier\'s quote link works this many days after the RFQ\'s quote deadline (read-only after the deadline)', schema: z.number().int().min(0).max(365), default: 30, scopes: ['tenant', 'company'],
    });
    // Material documents never block the documents they came from: their stock is handled by those documents
    // (cancelling a GRN reverses its posting)
    this.types.register({
      type: MATDOC,
      label: 'Material document',
      readRights: ['stock_read'],
      numberPattern: 'MD-{YYYY}-{######}',
      lifecycle: defineLifecycle({ initial: 'posted', closed: ['posted', 'reversed'], actions: { reverse: { from: ['posted'], to: 'reversed', requiresReason: true } } }),
    });
    // Stock adjustments, as the current app: draft (edited, also after a rejection) → submitted for approval at its
    // value → approved / rejected → posted to the ledger (separate step and right: stockAdjustment_post) → cancelled,
    // a posted one by reversing its posting; one waiting for approval is not cancelled (the approver rejects it)
    this.types.register({
      type: ADJ,
      label: 'Stock adjustment',
      readRights: ['stockAdjustment_read'],
      numberPattern: 'ADJ-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['posted', 'cancelled'],
        actions: {
          submit: { from: ['draft', 'rejected'], to: 'pending_approval', label: 'submit' },
          approve: { from: ['pending_approval'], to: 'approved', label: 'approve' },
          reject: { from: ['pending_approval'], to: 'rejected', label: 'reject', requiresReason: true },
          post: { from: ['approved'], to: 'posted', label: 'post' },
          cancel: { from: ['draft', 'rejected', 'approved', 'posted'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Approve', permission: STOCK_ADJUSTMENT_APPROVE }] },
    });
    // Stock counts (the current app's inventory audits, AUD-…): draft → counting → for review → completed (its
    // adjustment made from it once); cancelled while a draft or counting
    this.types.register({
      type: AUD,
      label: 'Stock count',
      readRights: ['inventoryAudit_read'],
      numberPattern: 'AUD-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['completed', 'cancelled'],
        actions: {
          start: { from: ['draft'], to: 'in_progress', label: 'start' },
          submit: { from: ['in_progress'], to: 'pending_review', label: 'submit for review' },
          complete: { from: ['pending_review'], to: 'completed', label: 'complete' },
          cancel: { from: ['draft', 'in_progress'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // MRs: draft → submitted for approval → (some lines held: under review) → approved / rejected (editable and
    // submitted again) → fulfilled by itself once every approved line is issued (SAP: final issue), or closed by hand
    // with a reason while no RFQ / PO for it is open; a draft or rejected MR may be cancelled, an approved one too
    // while nothing is issued to it and no RFQ / PO for it is open (the current app; SAP: a requisition deleted
    // before it is ordered)
    this.types.register({
      type: MR,
      label: 'MR',
      // As the current app's MR page and activity: its readers, its approvers and the buyers
      readRights: ['materialRequisition_read', 'materialRequisition_approve', 'rfq_read'],
      numberPattern: 'MR-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['rejected', 'cancelled', 'closed', 'fulfilled'],
        actions: {
          submit: { from: ['draft', 'rejected'], to: 'pending_approval', label: 'submit' },
          hold: { from: ['pending_approval'], to: 'under_review', label: 'hold' },
          approve: { from: ['pending_approval', 'under_review'], to: 'approved', label: 'approve' },
          reject: { from: ['pending_approval', 'under_review'], to: 'rejected', label: 'reject', requiresReason: true },
          // Every item rejected after the approval, nothing bought or issued (S5c, the current app's rule): back to the requester
          withdraw_approval: { from: ['approved'], to: 'rejected', label: 'withdraw the approval', requiresReason: true },
          // As the current app: a draft, an MR waiting for (or held in) its review, an approved one; never a rejected one
          cancel: { from: ['draft', 'pending_approval', 'under_review', 'approved'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
          close: { from: ['approved'], to: 'closed', label: 'close', requiresReason: true, requiresNoOpenSuccessors: true },
          // A closed MR opened again (the current app's Re-open; S5a): approved, what it still needs is bought again
          reopen: { from: ['closed'], to: 'approved', label: 'reopen' },
          fulfil: { from: ['approved'], to: 'fulfilled', label: 'fulfil' },
          // Stock back from the floor on a fulfilled MR (an issue slip's return, S5b): it waits for that stock again
          unfulfil: { from: ['fulfilled'], to: 'approved', label: 'take a return on' },
          // A re-order MR withdrawn with its debit note (S5b; the debit note cancelled after a dispute)
          withdraw: { from: ['draft', 'pending_approval', 'under_review', 'approved'], to: 'cancelled', label: 'withdraw', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Review', permission: 'materialRequisition_approve' }] },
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
    // on an open PO, not a status (it keeps its step, as the current app)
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
          send: { from: ['draft'], to: 'sent', label: 'send' },
          receive_part: { from: ['sent', 'partially_received'], to: 'partially_received', label: 'receive' },
          receive_all: { from: ['sent', 'partially_received'], to: 'received', label: 'receive' },
          // A debit note cancelled after a dispute (S5b): what it closed short is due again
          reopen_receipt: { from: ['received', 'closed'], to: 'partially_received', label: 'open again' },
          reopen_sent: { from: ['received', 'closed', 'partially_received'], to: 'sent', label: 'open again' },
          close: { from: ['partially_received', 'received'], to: 'closed', label: 'close', requiresReason: true },
          cancel: { from: ['draft', 'sent'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // GRNs: draft (editable) → sent to QC (stock in quality inspection) → QC done (posted to stock); the QC is posted
    // with the QC itself when the inspector may post (grn_post), else it waits as QC passed / QC failed for someone who
    // may (post; the current app's Post to stock), and may be reset before it is posted (SAP: usage decision changed
    // before its stock posting); cancelled before the QC is posted only
    this.types.register({
      type: GRN,
      label: 'GRN',
      readRights: ['grn_read'],
      numberPattern: 'GRN-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['qc_done', 'cancelled'],
        actions: {
          send_to_qc: { from: ['draft'], to: 'sent_to_qc', label: 'send to QC' },
          record_qc: { from: ['sent_to_qc'], to: 'qc_done', label: 'record the QC of' },
          record_qc_passed: { from: ['sent_to_qc'], to: 'qc_passed', label: 'record the QC of' },
          record_qc_failed: { from: ['sent_to_qc'], to: 'qc_failed', label: 'record the QC of' },
          post: { from: ['qc_passed', 'qc_failed'], to: 'qc_done', label: 'post' },
          reset_qc: { from: ['qc_passed', 'qc_failed'], to: 'sent_to_qc', label: 'reset the QC of' },
          cancel: { from: ['draft', 'sent_to_qc', 'qc_passed', 'qc_failed'], to: 'cancelled', label: 'cancel', requiresReason: true },
          // A posted GRN cancelled (SAP 102: its receipt reversed while its stock is still there; grn_post)
          cancel_posted: { from: ['qc_done'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Stock transfers: draft → submitted (posted) → cancelled (reversed); a draft cancelled as it is
    this.types.register({
      type: TRF,
      label: 'Stock transfer',
      readRights: ['stock_read'],
      numberPattern: 'TRF-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['submitted', 'cancelled'],
        actions: {
          submit: { from: ['draft'], to: 'submitted', label: 'submit' },
          cancel: { from: ['draft', 'submitted'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Material issue slips: draft → issued → partly returned → returned (stock back from the floor; a return cancelled
    // goes back a step); cancelled while a draft, or issued with nothing back (its postings reversed)
    this.types.register({
      type: MI,
      label: 'Material issue',
      readRights: ['stock_read'],
      numberPattern: 'MI-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['issued', 'partially_returned', 'returned', 'cancelled'],
        actions: {
          issue: { from: ['draft'], to: 'issued', label: 'issue' },
          return_part: { from: ['issued'], to: 'partially_returned', label: 'record a return on' },
          return_all: { from: ['issued', 'partially_returned'], to: 'returned', label: 'record a return on' },
          unreturn_part: { from: ['returned'], to: 'partially_returned', label: 'cancel a return on' },
          unreturn_all: { from: ['partially_returned', 'returned'], to: 'issued', label: 'cancel a return on' },
          cancel: { from: ['draft', 'issued'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Gate entries: open (the lorry at the gate) → received (a GRN took it; open again when that GRN is cancelled) /
    // sent back at the gate / cancelled
    this.types.register({
      type: GATE,
      label: 'Gate entry',
      readRights: ['grn_read'],
      numberPattern: 'GE-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['received', 'returned', 'cancelled'],
        actions: {
          receive: { from: ['open'], to: 'received', label: 'receive' },
          release: { from: ['received'], to: 'open', label: 'open again' },
          return: { from: ['open'], to: 'returned', label: 'send back', requiresReason: true },
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Purchase returns: draft (made by the QC; reviewed) → sent to the supplier → the supplier's decision
    // (replacement expected / debit note raised) → closed; closed early when nothing is left to return
    this.types.register({
      type: PRET,
      label: 'Purchase return',
      readRights: ['purchaseReturn_read'],
      numberPattern: 'PR-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['closed', 'cancelled'],
        actions: {
          send: { from: ['draft'], to: 'sent', label: 'send' },
          // Cancelled with its GRN (a posted GRN cancelled before anything was done with its rejected goods)
          cancel: { from: ['draft'], to: 'cancelled', label: 'cancel', requiresReason: true },
          choose_replacement: { from: ['sent'], to: 'replacement_pending', label: 'record a replacement on' },
          choose_debit_note: { from: ['sent'], to: 'debit_note_raised', label: 'record a debit note on' },
          // The supplier's decision taken back (S5b): its debit note cancelled after a dispute, or a late replacement
          // switched to a debit note (the decision is recorded again)
          reopen_decision: { from: ['debit_note_raised', 'replacement_pending'], to: 'sent', label: 'take back the decision on', requiresReason: true },
          close: { from: ['draft', 'sent', 'replacement_pending', 'debit_note_raised'], to: 'closed', label: 'close' },
        },
      }),
    });
    // Debit notes: raised by a return's decision (never by hand) → settled; the supplier may dispute it (S5b): it agrees
    // after all (raised again) or the debit note is cancelled (its return waits for the supplier's decision again)
    this.types.register({
      type: DN,
      label: 'Debit note',
      readRights: ['debitNote_read'],
      numberPattern: 'DN-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'raised',
        closed: ['settled', 'cancelled'],
        actions: {
          settle: { from: ['raised'], to: 'settled', label: 'settle' },
          dispute: { from: ['raised'], to: 'disputed', label: 'record a dispute on', requiresReason: true },
          agree: { from: ['disputed'], to: 'raised', label: 'settle the dispute on' },
          cancel: { from: ['disputed'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Records of a company with readers of their own (owner decision 2026-10-31): their history (GET
    // /admin/documents/:id/changes, the Audit Logs' GET /admin/audit/documents/:id) for whoever reads them on their own
    // screens. A batch: stock_read for its company, or at a plant where it has a lot (stock there now or before, as
    // GET /admin/stock/batches/:id finds it); a reorder level, for the whole company: stock_read anywhere in it
    this.types.registerRecord({
      type: BATCH, label: 'Batch', readRights: [STOCK_READ],
      canRead: async (ctx, who, id) => {
        const res = await ctx.tx.execute<{ company_id: string; plant_ids: string[] }>(sql`
          select b.company_id, array(select distinct sb.plant_id from stock_balances sb where sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch) as plant_ids
          from stock_batches b where b.id = ${id}`);
        const batch = res.rows[0];
        return !!batch && (can(who, STOCK_READ, { companyId: batch.company_id })
          || batch.plant_ids.some((plantId) => can(who, STOCK_READ, { companyId: batch.company_id, plantId })));
      },
    });
    this.types.registerRecord({
      type: REORDER_RULE, label: 'Reorder level', readRights: [STOCK_READ],
      canRead: async (ctx, who, id) => {
        const res = await ctx.tx.execute<{ company_id: string }>(sql`select company_id from item_reorder_rules where id = ${id}`);
        const companyId = res.rows[0]?.company_id;
        return !!companyId && who.grants.some((g) => (g.permission === STOCK_READ || g.permission === ALL) && (!g.companyId || g.companyId === companyId));
      },
    });
  }
}
