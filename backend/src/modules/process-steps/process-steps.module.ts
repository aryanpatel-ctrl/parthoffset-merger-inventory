import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { JobSheetHooks } from '../production/job-sheet-hooks';
import { ProductionModule } from '../production/production.module';
import { SalesModule } from '../sales/sales.module';
import { OPEN_STATUSES, STEP_READ_RIGHTS, stepRight } from './domain/process-step-rules';
import { ProcessStepLinksService } from './process-step-links.service';
import { ProcessStepsController, PublicProcessStepController } from './process-steps.controller';
import { ProcessStepsService, PS, PS_LINK_DAYS } from './process-steps.service';

/**
 * Process steps (the current app's Process Approval: printing plate, coating plate, die drawing, foils, emboss; SAP:
 * external operations with production resources / tools): made from a Job Sheet, sent to tooling vendors, answered
 * on the vendor's tracking page; reusable dies and blocks. Takes part in the Job Sheet's edits through production's
 * hook (an ArtWork taken off the sheet takes its open steps with it)
 */
@Module({
  imports: [MastersModule, SalesModule, ProductionModule],
  controllers: [ProcessStepsController, PublicProcessStepController],
  providers: [ProcessStepsService, ProcessStepLinksService],
  exports: [ProcessStepsService],
})
export class ProcessStepsModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly sheetHooks: JobSheetHooks,
    private readonly steps: ProcessStepsService,
  ) {}

  onModuleInit(): void {
    this.settings.define({ key: PS_LINK_DAYS, label: 'A process step\'s tracking link works this many days after it is sent', schema: z.number().int().min(1).max(365), default: 30, scopes: ['tenant', 'company'] });
    // pending → sent (only by the send) → viewed (the link first opened) → responded (the vendor's answer on the page)
    // → done; a die drawing: approved / correction required / rejected by the designer after a response, sent again
    // after a correction or rejection; a repeat order's die or block reused (or a new one made after all); cancelled
    // with a reason from any open status, reinstated while no other step of its sheet, kind and ArtWork is open. A
    // foils or emboss step saved as a draft by its team (pending → draft, owner decision 2026-10-31) is open: sent,
    // reused or cancelled from there. Closed steps don't hold the Job Sheet's cancel or reopen; open ones do; a Job
    // Card never waits for them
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
        actions: {
          save_draft: { from: ['pending'], to: 'draft', label: 'save as a draft' },
          send: { from: ['pending', 'draft', 'sent', 'viewed', 'responded', 'correction_required', 'rejected'], to: 'sent', label: 'send' },
          view: { from: ['sent'], to: 'viewed', label: 'mark as viewed' },
          respond: { from: ['sent', 'viewed'], to: 'responded', label: 'take a response to' },
          approve: { from: ['responded'], to: 'approved', label: 'approve' },
          request_correction: { from: ['responded'], to: 'correction_required', label: 'ask for corrections on', requiresReason: true },
          reject: { from: ['responded'], to: 'rejected', label: 'reject', requiresReason: true },
          // Plates and blocks are ordered by phone too (no vendor has an email; 1 of 245 finished plates went through the app)
          mark_done: { from: ['pending', 'draft', 'sent', 'viewed', 'responded'], to: 'done', label: 'mark done' },
          undo_done: { from: ['done'], to: 'sent', label: 'take back the receipt of', requiresReason: true },
          undo_done_unsent: { from: ['done'], to: 'pending', label: 'take back the receipt of', requiresReason: true },
          reuse: { from: ['pending', 'draft'], to: 'reused', label: 'reuse a tool for' },
          make_new: { from: ['reused'], to: 'pending', label: 'take back the tool reused for' },
          discard_draft: { from: ['draft'], to: 'pending', label: 'throw away the draft of', requiresReason: true },
          cancel: { from: [...OPEN_STATUSES], to: 'cancelled', label: 'cancel', requiresReason: true },
          reinstate: { from: ['cancelled'], to: 'pending', label: 'reinstate' },
        },
      }),
    });
    this.sheetHooks.onArtworksRemoved((ctx, e) => this.steps.artworksRemoved(ctx, e));
  }
}
