import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { ProgressQueue } from '../../core/progress/progress-queue.service';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { JobSheetHooks } from '../production/job-sheet-hooks';
import { ProductionModule } from '../production/production.module';
import { StockModule } from '../stock/stock.module';
import { VendorStockHooks } from '../stock/vendor-stock-hooks';
import { SalesModule } from '../sales/sales.module';
import { OPEN_STATUSES, STEP_READ_RIGHTS, stepRight } from './domain/process-step-rules';
import { ProcessStepLinksService } from './process-step-links.service';
import { ProcessStepsController, PublicProcessStepController } from './process-steps.controller';
import { ProcessStepsService, PS, PS_LINK_DAYS } from './process-steps.service';
import { VendorStockService } from './vendor-stock.service';

/**
 * Process steps (the current app's Process Approval: printing plate, coating plate, die drawing, foils, emboss; SAP:
 * external operations with production resources / tools): made from a Job Sheet, sent to tooling vendors, answered
 * on the vendor's tracking page; reusable dies and blocks. Takes part in the Job Sheet's edits through production's
 * hook (an ArtWork taken off the sheet takes its open steps with it)
 */
@Module({
  imports: [MastersModule, StockModule, SalesModule, ProductionModule],
  controllers: [ProcessStepsController, PublicProcessStepController],
  providers: [ProcessStepsService, ProcessStepLinksService, VendorStockService],
  exports: [ProcessStepsService, VendorStockService],
})
export class ProcessStepsModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly sheetHooks: JobSheetHooks,
    private readonly steps: ProcessStepsService,
    private readonly vendorHooks: VendorStockHooks,
    private readonly vendorStock: VendorStockService,
    private readonly progress: ProgressQueue,
  ) {}

  onModuleInit(): void {
    // A stock transfer sent to a tooling vendor, and a PO delivered there, count in the vendor's stock of ours
    this.vendorHooks.provide(this.vendorStock);
    // Each change of that count is in the stock ledger before it commits (0375)
    this.progress.provide('vendor_stock', this.vendorStock);
    this.settings.define({ key: PS_LINK_DAYS, label: 'A process step\'s tracking link works this many days after it is sent', schema: z.number().int().min(1).max(365), default: 30, scopes: ['tenant', 'company'] });
    // pending → sent (only by the send) → viewed (the link first opened) → responded (the vendor's answer on the page)
    // → done; a die drawing: approved / correction required / rejected by the designer after a response, sent again
    // after a correction or rejection; a repeat order's die or block reused (or a new one made after all); cancelled
    // with a reason from any open status (foils and emboss only before they are sent), reinstated to the status it had
    // while no other step of its sheet, kind and ArtWork is kept. A foils or emboss step saved as a draft by its team
    // (pending → draft, owner decision 2026-10-31) is open: sent, reused or cancelled from there
    this.types.register({
      type: PS,
      label: 'Process step',
      // Each step is read with its own kind's right (the current app's five screens): a die drawing with dieDrawing_read
      readRights: STEP_READ_RIGHTS,
      readRightsOf: async (ctx, id) => [stepRight((await this.steps.head(ctx, id)).kind, 'read')],
      numberPattern: 'PS-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'pending',
        closed: ['done', 'approved', 'reused', 'cancelled'],
        // A die finished by the designer's approval, before every tool had its own Received and QC (2026-12-26)
        history: ['approved'],
        actions: {
          save_draft: { from: ['pending'], to: 'draft', label: 'save as a draft' },
          send: { from: ['pending', 'draft', 'sent', 'viewed', 'responded', 'correction_required', 'rejected'], to: 'sent', label: 'send' },
          view: { from: ['sent'], to: 'viewed', label: 'mark as viewed' },
          respond: { from: ['sent', 'viewed'], to: 'responded', label: 'take a response to' },
          // The designer decides after the vendor's response, and may change the decision until it is approved (the old
          // team's designer action from Vendor Response Received, Need Corrections or Rejected)
          // Approved is the drawing only (owner 2026-12-26): the die itself is then received and checked, as every tool
          approve: { from: ['responded', 'correction_required', 'rejected'], to: 'drawing_approved', label: 'approve' },
          request_correction: { from: ['responded', 'rejected'], to: 'correction_required', label: 'ask for corrections on', requiresReason: true },
          reject: { from: ['responded', 'correction_required'], to: 'rejected', label: 'reject', requiresReason: true },
          // Plates and blocks are ordered by phone too (no vendor has an email; 1 of 245 finished plates went through the app)
          mark_done: { from: ['pending', 'draft', 'sent', 'viewed', 'responded', 'drawing_approved'], to: 'done', label: 'mark done' },
          // Back where the vendor flow stood before Received (the old team kept the plate status): sent, viewed or answered
          undo_done: { from: ['done'], to: 'sent', label: 'take back the receipt of', requiresReason: true },
          undo_done_viewed: { from: ['done'], to: 'viewed', label: 'take back the receipt of', requiresReason: true },
          undo_done_responded: { from: ['done'], to: 'responded', label: 'take back the receipt of', requiresReason: true },
          undo_done_approved: { from: ['done'], to: 'drawing_approved', label: 'take back the receipt of', requiresReason: true },
          undo_done_unsent: { from: ['done'], to: 'pending', label: 'take back the receipt of', requiresReason: true },
          // QC after Received (owner 2026-12-26): rejected pieces back to the vendor for a remake, Received and checked again
          qc_reject: { from: ['done'], to: 'sent', label: 'send back for a remake', requiresReason: true },
          reuse: { from: ['pending', 'draft'], to: 'reused', label: 'reuse a tool for' },
          make_new: { from: ['reused'], to: 'pending', label: 'take back the tool reused for' },
          discard_draft: { from: ['draft'], to: 'pending', label: 'throw away the draft of', requiresReason: true },
          cancel: { from: [...OPEN_STATUSES], to: 'cancelled', label: 'cancel', requiresReason: true },
          reinstate: { from: ['cancelled'], to: 'pending', label: 'reinstate' },
          // The other steps of one foils / emboss entry follow its first step (the old team's draft_child / complete_child)
          group_draft: { from: ['pending'], to: 'draft', label: 'put in its entry' },
          group_done: { from: ['pending', 'draft'], to: 'done', label: 'finish with its entry' },
          group_undo: { from: ['done'], to: 'draft', label: 'take back with its entry' },
          group_leave: { from: ['draft'], to: 'pending', label: 'take out of its entry' },
        },
      }),
    });
    this.sheetHooks.onArtworksRemoved((ctx, e) => this.steps.artworksRemoved(ctx, e));
    // The Job Sheet stays editable after Move to Process (owner 2026-12-24, as the old team's): its steps don't hold its
    // reopen or cancel; a cancel cancels the open ones, a completion after a change brings them in line
    this.types.registerPassiveLink('processed_as');
    this.sheetHooks.onCancelled((ctx, e) => this.steps.sheetCancelled(ctx, e));
    this.sheetHooks.onCompleted((ctx, e) => this.steps.sheetCompleted(ctx, e));
  }
}
