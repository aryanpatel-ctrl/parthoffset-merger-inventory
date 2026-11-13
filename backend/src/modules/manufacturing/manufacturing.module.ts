import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { ProcessStepsModule } from '../process-steps/process-steps.module';
import { ProductionModule } from '../production/production.module';
import { StockModule } from '../stock/stock.module';
import { OperationCardService, WASTE_OVER_ALLOWANCE } from './operation-card.service';
import { OPC, ProductionJobService, SUBMIT_NEEDS_STOCK_COMPLETE } from './production-job.service';

/**
 * Manufacturing, rebuilt on ERPNext's flow (backend/docs/manufacturing-erp-flow.md): a Job Card as the Work Order once
 * submitted to production, and its Operation Cards. Above production, process steps and stock: it asks them, none knows of it
 */
@Module({
  imports: [MastersModule, ProductionModule, ProcessStepsModule, StockModule],
  providers: [ProductionJobService, OperationCardService],
  exports: [ProductionJobService, OperationCardService],
})
export class ManufacturingModule implements OnModuleInit {
  constructor(private readonly types: DocumentTypeRegistry, private readonly settings: SettingsService) {}

  onModuleInit(): void {
    // Operation Cards (ERPNext: Job Card): made open at the job's submit; work in progress from its first entry, completed
    // by its final entry (back with its reversal); cancelled when the job goes back to open
    this.types.register({
      type: OPC,
      label: 'Operation Card',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'OPC-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['cancelled'],
        actions: {
          start: { from: ['open'], to: 'work_in_progress', label: 'start' },
          unstart: { from: ['work_in_progress'], to: 'open', label: 'back to open' },
          complete: { from: ['work_in_progress'], to: 'completed', label: 'complete' },
          reopen: { from: ['completed'], to: 'work_in_progress', label: 're-open', requiresReason: true },
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // D2 (owner 2026-11-05 kept): no job is submitted short of material; off, a shortage only warns (ERPNext's default)
    // D6: waste above a step's allowance warns and asks a reason, or is refused
    this.settings.define({ key: WASTE_OVER_ALLOWANCE, label: 'Waste above a step\'s allowance: warn and ask a reason, or block it', schema: z.enum(['warn', 'block']), default: 'warn', scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: SUBMIT_NEEDS_STOCK_COMPLETE, label: 'A Job Card is submitted to production only when its MR is Stock Complete (off: a shortage only warns)', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
  }
}
