import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { SettingsService } from '../../core/settings/settings.service';
import { ProcessStepsModule } from '../process-steps/process-steps.module';
import { ProductionModule } from '../production/production.module';
import { CustomerPoService } from './customer-po.service';
import { PendingQtyService } from './pending-qty.service';
import { ProductProgressService } from './product-progress.service';
import { ReportsController } from './reports.controller';
import { AGING_RETEST_DAYS, StockReportsService } from './stock-reports.service';
import { BatchTraceService } from './batch-trace.service';

/**
 * Reports (owner decision 2026-10-30): the ones kept as reports, read from their owners' documents and never writing
 * them: Pending Qty with Set to 0 (production's own step), Product-Wise Progress with its detail page and the Job Card
 * track (from the document flow), stock aging, stock balance, the ledger check and the batch trace (from the stock
 * ledger, in SQL).
 * The current app's other report pages are the documents' own list filters (common/list-filters.ts); Cancelled
 * Records is status=cancelled on each list.
 */
@Module({
  imports: [ProductionModule, ProcessStepsModule],
  controllers: [ReportsController],
  providers: [CustomerPoService, PendingQtyService, ProductProgressService, StockReportsService, BatchTraceService],
  // The compatibility layer calls them too: its report routes (src/compat/admin) and the Job Sheet form's artwork
  // picker (what is still to plan)
  exports: [CustomerPoService, PendingQtyService, ProductProgressService, StockReportsService, BatchTraceService],
})
export class ReportsModule implements OnModuleInit {
  constructor(private readonly settings: SettingsService) {}

  onModuleInit(): void {
    this.settings.define({
      key: AGING_RETEST_DAYS, label: 'Stock aging flags lots without an expiry date older than this many days for a retest (0: never)',
      schema: z.number().int().min(0).max(3650), default: 0, scopes: ['tenant', 'company'],
    });
  }
}
