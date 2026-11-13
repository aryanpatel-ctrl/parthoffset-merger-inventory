import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { ProcessStepsModule } from '../process-steps/process-steps.module';
import { ProductionModule } from '../production/production.module';
import { StockModule } from '../stock/stock.module';
import { OPC, ProductionJobService, SUBMIT_NEEDS_STOCK_COMPLETE } from './production-job.service';

/**
 * Manufacturing, rebuilt on ERPNext's flow (backend/docs/manufacturing-erp-flow.md): a Job Card as the Work Order once
 * submitted to production, and its Operation Cards. Above production, process steps and stock: it asks them, none knows of it
 */
@Module({
  imports: [MastersModule, ProductionModule, ProcessStepsModule, StockModule],
  providers: [ProductionJobService],
  exports: [ProductionJobService],
})
export class ManufacturingModule implements OnModuleInit {
  constructor(private readonly types: DocumentTypeRegistry, private readonly settings: SettingsService) {}

  onModuleInit(): void {
    // Operation Cards (ERPNext: Job Card): made open at the job's submit; cancelled when the job goes back to open. What a
    // step does (started, on hold, completed) comes with F4
    this.types.register({
      type: OPC,
      label: 'Operation Card',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'OPC-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['cancelled'],
        actions: {
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // D2 (owner 2026-11-05 kept): no job is submitted short of material; off, a shortage only warns (ERPNext's default)
    this.settings.define({ key: SUBMIT_NEEDS_STOCK_COMPLETE, label: 'A Job Card is submitted to production only when its MR is Stock Complete (off: a shortage only warns)', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
  }
}
