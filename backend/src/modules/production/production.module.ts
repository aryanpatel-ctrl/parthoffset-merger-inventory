import { Module, OnModuleInit } from '@nestjs/common';
import { jobSheets } from '../../db/schema';
import { ItemUsageHooks, rowsNaming } from '../masters/item-usage-hooks';
import { z } from 'zod';
import { zId } from '../../common/fields';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { StockModule } from '../stock/stock.module';
import { MastersModule } from '../masters/masters.module';
import { OrderFlowHooks } from '../sales/order-flow-hooks';
import { SalesModule } from '../sales/sales.module';
import { DEFAULT_INK_RATES } from './domain/ink-rules';
import { DEFAULT_MAX_OVER_ORDER, INK_COVERAGE_UNREAD_PCT } from './domain/production-rules';
import { InkCalculatorService } from './ink-calculator.service';
import { FinishCalculatorService } from './finish-calculator.service';
import { InkReaderService } from './ink-reader.service';
import { JobSheetHooks } from './job-sheet-hooks';
import { DEFAULT_FILM_ROLL } from './domain/finish-rules';
import { FILM_ROLL } from './finish-calculator.service';
import { JobSheetService, PAPER_GSM_MATCH, PAPER_TYPE_MATCH } from './job-sheet.service';
import { JobSheetController } from './production.controller';
import { INK_COVERAGE_FROM_PDFS, INK_COVERAGE_UNREAD, INK_RATES, JS, MAX_OVER_ORDER, PROCESS_INKS } from './production-types';

/**
 * Production: Job Sheets (the plan of a sheet's paper and print; owner 2026-12-28: one sheet may carry many sales orders) with the ink and
 * coating / lamination calculators. Takes part in the order flow through the sales hooks (quantity changes). What comes
 * after the Job Sheet (the old Job Card and manufacturing) was removed on 2026-12-24, to be built again step by step
 * (backend/docs/manufacturing-plan-2026-12-24.md)
 */
@Module({
  imports: [MastersModule, SalesModule, StockModule],
  controllers: [JobSheetController],
  providers: [JobSheetService, JobSheetHooks, InkReaderService, InkCalculatorService, FinishCalculatorService],
  exports: [JobSheetService, JobSheetHooks, InkCalculatorService, FinishCalculatorService],
})
export class ProductionModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly orderFlow: OrderFlowHooks,
    private readonly sheets: JobSheetService,
    private readonly usage: ItemUsageHooks,
  ) {}

  onModuleInit(): void {
    this.usage.provide('Job Sheets', rowsNaming(jobSheets, jobSheets.paperItemId));
    this.settings.define({
      key: MAX_OVER_ORDER, label: 'A Job Sheet row may plan this many pieces above what is pending', schema: z.number().int().min(0).max(1_000_000),
      default: DEFAULT_MAX_OVER_ORDER, scopes: ['tenant', 'company', 'plant'],
    });
    const ink = zId().nullable().optional();
    this.settings.define({
      key: PROCESS_INKS, label: 'The ink item of each process colour (C, M, Y, K), as the ink calculator names it', schema: z.object({ c: ink, m: ink, y: ink, k: ink }).strict(),
      default: {}, scopes: ['tenant', 'company', 'plant'],
    });
    const gsm = z.number().positive().max(20);
    this.settings.define({
      key: INK_RATES, label: 'The ink calculator: g/m² on coated and uncoated paper (a paper\'s Paper Type says if it is uncoated; these qualities for a paper with no type), and a Pantone\'s press minimum (Kg)',
      schema: z.object({ coatedGsm: gsm, uncoatedGsm: gsm, uncoatedQualities: z.array(z.string().min(1)), spotMinimumKg: z.number().min(0).max(100) }).strict(),
      default: DEFAULT_INK_RATES, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: PAPER_TYPE_MATCH, label: 'A Job Sheet\'s paper of another paper type than its orders\' (owner 2026-11-22): warn, or stop its completion',
      schema: z.enum(['warn', 'stop']), default: 'warn', scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: PAPER_GSM_MATCH, label: 'A Job Sheet\'s paper of another GSM than its orders\': warn, or stop its completion',
      schema: z.enum(['warn', 'stop']), default: 'warn', scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: FILM_ROLL, label: 'Lamination film by roll width: a job takes the narrowest stocked roll at least this many mm wider than its sheet\'s feeding side (best within the most), and which side feeds',
      schema: z.object({ minOverMm: z.number().min(0).max(200), maxOverMm: z.number().min(0).max(500), across: z.enum(['shorter', 'longer']) }).strict().refine((v) => v.maxOverMm >= v.minOverMm, 'The most is at least the least'),
      default: DEFAULT_FILM_ROLL, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: INK_COVERAGE_UNREAD, label: 'Ink for a printed side with no PDF read: the coverage of each colour assumed to estimate it (%)', schema: z.number().positive().max(100), default: INK_COVERAGE_UNREAD_PCT, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: INK_COVERAGE_FROM_PDFS, label: 'Ink for a side with no PDF: use the coverage measured on earlier PDFs (the same product\'s, else the factory\'s last 50) before the fixed %', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    // Job Sheets: pending (planned, edited) → complete (every artwork approved) ⇄ back to pending; cancelled
    this.types.register({
      type: JS,
      label: 'Job Sheet',
      readRights: ['jobSheetPreparation_read'],
      numberPattern: 'JS-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'pending',
        closed: ['cancelled'],
        actions: {
          complete: { from: ['pending'], to: 'complete', label: 'complete' },
          reopen: { from: ['complete'], to: 'pending', label: 'reopen', requiresReason: true, requiresNoOpenSuccessors: true },
          cancel: { from: ['pending', 'complete'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    this.orderFlow.onQuantityChanged((ctx, change) => this.sheets.followQuantity(ctx, change));
  }
}
