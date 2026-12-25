import { ARTWORK_MAX_REMINDERS, MAX_REMINDERS } from './domain/artwork-rules';
import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { OrderFlowHooks } from '../sales/order-flow-hooks';
import { SalesModule } from '../sales/sales.module';
import { ArtworkApprovalService } from './artwork-approval.service';
import { ArtworkController, PublicArtworkController } from './artwork.controller';
import { ArtworkFileHooks } from './artwork-file-hooks';
import { ARTWORK_LINK_DAYS, ARTWORK_LOCK_REQUIRED, ARTWORK_PREPRESS_REQUIRED, ArtworkService, AW } from './artwork.service';

/** ArtWork (design approval, the current app's Production → ArtWork): made from a completed SOB, approved by the client or by us */
@Module({
  imports: [SalesModule, MastersModule],
  controllers: [ArtworkController, PublicArtworkController],
  providers: [ArtworkService, ArtworkApprovalService, ArtworkFileHooks],
  exports: [ArtworkService, ArtworkApprovalService, ArtworkFileHooks],
})
export class ArtworkModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly hooks: OrderFlowHooks,
    private readonly artworks: ArtworkService,
  ) {}

  onModuleInit(): void {
    this.settings.define({ key: ARTWORK_PREPRESS_REQUIRED, label: 'A design goes to the customer only with every prepress check done', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: ARTWORK_LOCK_REQUIRED, label: 'A Job Sheet completes, and a job goes to production, only on a locked ArtWork', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: ARTWORK_MAX_REMINDERS, label: 'How many reminders an ArtWork version sent to the client may get (the last goes from the designer)', schema: z.number().int().min(1).max(10), default: MAX_REMINDERS, scopes: ['tenant', 'company', 'plant'] });
    // 0 (the default, as the current app's links): a link never expires; a number of days: it stops that many days after it is sent
    this.settings.define({ key: ARTWORK_LINK_DAYS, label: 'An ArtWork approval link works this many days after it is sent (0: it never expires)', schema: z.number().int().min(0).max(365), default: 0, scopes: ['tenant', 'company'] });
    // pending → (sent) approval pending → approved / correction required / rejected → sent again …; approved by us
    // without the client; the link withdrawn, an approval reverted; cancelled while nothing made from it is open.
    // The Job Sheet goes on only from an approved ArtWork. Numbered as the current app (A-1)
    this.types.register({
      type: AW,
      label: 'ArtWork',
      readRights: ['artWork_read'],
      numberPattern: 'A-{#}',
      lifecycle: defineLifecycle({
        initial: 'pending',
        closed: ['cancelled'],
        actions: {
          send: { from: ['pending', 'correction_required', 'rejected'], to: 'approval_pending', label: 'send' },
          approve: { from: ['approval_pending'], to: 'approved', label: 'approve' },
          approve_internal: { from: ['pending', 'correction_required'], to: 'approved', label: 'approve internally' },
          request_correction: { from: ['approval_pending'], to: 'correction_required', label: 'ask for a correction on' },
          reject: { from: ['approval_pending'], to: 'rejected', label: 'reject' },
          withdraw: { from: ['approval_pending'], to: 'pending', label: 'withdraw the link of', requiresReason: true },
          // Not while a Job Sheet made from it is open (SAP: a release isn't taken back under its follow-on documents)
          revert: { from: ['approved'], to: 'approval_pending', label: 'revert the approval of', requiresReason: true, requiresNoOpenSuccessors: true },
          // Its SOB's printing changed after the design was approved (owner 2026-11-09): the design is to be redone
          spec_changed: { from: ['approved'], to: 'correction_required', label: 'send back after its SOB changed', requiresReason: true, requiresNoOpenSuccessors: true },
          // A change request approved (Rev3 §01 step 05, 0323): back for its new version even with work open on it, the
          // order held until the change is verified
          change_approved: { from: ['approved'], to: 'correction_required', label: 'send back for its approved change', requiresReason: true },
          cancel: { from: ['pending', 'approval_pending', 'approved', 'correction_required', 'rejected'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // Made in the SOB's own transaction when it is completed (one open per SOB)
    this.hooks.onSobCompleted(async (ctx, e) => { await this.artworks.createForSob(ctx, e.sobId); });
    this.hooks.onSobChanged(async (ctx, e) => { await this.artworks.afterSobChanged(ctx, e); });
    // Its SOB cancelled: its open ArtWork with it (refused while a Job Sheet made from it is open)
    this.hooks.onSobCancelling(async (ctx, e) => {
      const aw = await this.artworks.openOfSob(ctx, e.sobId);
      if (aw && aw.status !== 'cancelled') await this.artworks.cancel(ctx, aw.id, e.reason);
    });
  }
}
