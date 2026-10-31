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
import { ARTWORK_LINK_DAYS, ArtworkService, AW } from './artwork.service';

/** ArtWork (design approval, the current app's Production → ArtWork): made from a completed SOB, approved by the client or by us */
@Module({
  imports: [SalesModule, MastersModule],
  controllers: [ArtworkController, PublicArtworkController],
  providers: [ArtworkService, ArtworkApprovalService],
  exports: [ArtworkService, ArtworkApprovalService],
})
export class ArtworkModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly hooks: OrderFlowHooks,
    private readonly artworks: ArtworkService,
  ) {}

  onModuleInit(): void {
    this.settings.define({ key: ARTWORK_LINK_DAYS, label: 'An ArtWork approval link works this many days after it is sent', schema: z.number().int().min(1).max(365), default: 30, scopes: ['tenant', 'company'] });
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
          cancel: { from: ['pending', 'approval_pending', 'approved', 'correction_required', 'rejected'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // Made in the SOB's own transaction when it is completed (one open per SOB)
    this.hooks.onSobCompleted(async (ctx, e) => { await this.artworks.createForSob(ctx, e.sobId); });
  }
}
