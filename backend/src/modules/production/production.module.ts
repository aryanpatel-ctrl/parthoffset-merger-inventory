import { Module, OnModuleInit } from '@nestjs/common';
import { jobCards, jobSheets } from '../../db/schema';
import { ItemUsageHooks, rowsNaming } from '../masters/item-usage-hooks';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { StockModule } from '../stock/stock.module';
import { MrJobHooks } from '../stock/mr-job-hooks';
import { MastersModule } from '../masters/masters.module';
import { OrderFlowHooks } from '../sales/order-flow-hooks';
import { SalesModule } from '../sales/sales.module';
import { DEFAULT_INK_RATES } from './domain/ink-rules';
import { DEFAULT_MAX_OVER_ORDER } from './domain/production-rules';
import { InkCalculatorService } from './ink-calculator.service';
import { InkReaderService } from './ink-reader.service';
import { JobCardHooks } from './job-card-hooks';
import { JobCardService } from './job-card.service';
import { JobSheetHooks } from './job-sheet-hooks';
import { JobSheetService } from './job-sheet.service';
import { MANUFACTURING_SETTINGS, ManufacturingSettingsService } from './manufacturing-settings.service';
import { JobCardController, JobSheetController } from './production.controller';
import { INK_RATES, JC, JS, MAX_OVER_ORDER, PROCESS_INKS } from './production-types';

/**
 * Production (SAP PP): Job Sheets (the plan that gangs artworks on one paper), Job Cards made from them, and the
 * MRs made from a Job Card. Takes part in the order flow through the sales hooks (quantity changes) and in the MR's
 * steps through inventory's hooks (an MR only on an open card, within its paper)
 */
@Module({
  imports: [MastersModule, SalesModule, StockModule],
  controllers: [JobSheetController, JobCardController],
  providers: [JobSheetService, JobCardService, JobCardHooks, JobSheetHooks, ManufacturingSettingsService, InkReaderService, InkCalculatorService],
  exports: [JobSheetService, JobCardService, JobCardHooks, JobSheetHooks, ManufacturingSettingsService, InkCalculatorService],
})
export class ProductionModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly orderFlow: OrderFlowHooks,
    private readonly mrHooks: MrJobHooks,
    private readonly sheets: JobSheetService,
    private readonly cards: JobCardService,
    private readonly usage: ItemUsageHooks,
  ) {}

  onModuleInit(): void {
    this.usage.provide('Job Sheets', rowsNaming(jobSheets, jobSheets.paperItemId));
    this.usage.provide('Job Cards', rowsNaming(jobCards, jobCards.paperItemId));
    // The manufacturing settings (M0g): a plant follows the manufacturing flow once switched on, from its start date
    for (const def of MANUFACTURING_SETTINGS) this.settings.define(def);
    this.settings.define({
      key: MAX_OVER_ORDER, label: 'A Job Sheet row may plan this many pieces above what is pending', schema: z.number().int().min(0).max(1_000_000),
      default: DEFAULT_MAX_OVER_ORDER, scopes: ['tenant', 'company', 'plant'],
    });
    const ink = z.string().uuid().nullable().optional();
    this.settings.define({
      key: PROCESS_INKS, label: 'The ink item of each process colour (C, M, Y, K) on MRs made from Job Cards', schema: z.object({ c: ink, m: ink, y: ink, k: ink }).strict(),
      default: {}, scopes: ['tenant', 'company', 'plant'],
    });
    const gsm = z.number().positive().max(20);
    this.settings.define({
      key: INK_RATES, label: 'The ink calculator: g/m² on coated and uncoated paper, the uncoated qualities, and a Pantone\'s press minimum (Kg)',
      schema: z.object({ coatedGsm: gsm, uncoatedGsm: gsm, uncoatedQualities: z.array(z.string().min(1)), spotMinimumKg: z.number().min(0).max(100) }).strict(),
      default: DEFAULT_INK_RATES, scopes: ['tenant', 'company', 'plant'],
    });
    // Job Sheets: pending (planned, edited) → complete (every artwork approved) ⇄ back to pending; cancelled. Neither
    // while a Job Card made from it is open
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
          reopen: { from: ['complete'], to: 'pending', label: 'reopen', requiresNoOpenSuccessors: true },
          cancel: { from: ['pending', 'complete'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // Job Cards. Classic (today's flow): open → complete. Manufacturing (M1, a plant switched on): open → released (its
    // ready check; unreleased back while nothing is issued or entered) → in production (the first entry) → produced
    // (the last operation's final entry; back to in production when that is undone) → complete (the technical close).
    // Cancelled (with a reason) from open or released → revoked back to open. Complete and cancel only while no MR made
    // from it is open
    this.types.register({
      type: JC,
      label: 'Job Card',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'JC-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['complete', 'cancelled'],
        actions: {
          release: { from: ['open'], to: 'released', label: 'release' },
          unrelease: { from: ['released'], to: 'open', label: 'unrelease', requiresReason: true },
          start: { from: ['released'], to: 'in_production', label: 'start production' },
          finish: { from: ['in_production'], to: 'produced', label: 'finish production' },
          resume: { from: ['produced'], to: 'in_production', label: 'resume production', requiresReason: true },
          complete: { from: ['open', 'produced'], to: 'complete', label: 'complete', requiresNoOpenSuccessors: true },
          cancel: { from: ['open', 'released'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
          revoke: { from: ['cancelled'], to: 'open', label: 'revoke' },
        },
      }),
    });
    this.orderFlow.onQuantityChanged((ctx, change) => this.sheets.followQuantity(ctx, change));
    this.orderFlow.onSobChanged((ctx, e) => this.cards.followSob(ctx, e));
    this.mrHooks.onCheck(JC, (ctx, e) => this.cards.checkMr(ctx, e));
    this.mrHooks.onCancelled(JC, (ctx, e) => this.cards.mrCancelled(ctx, e));
    this.mrHooks.onChanging(JC, (ctx, e) => this.cards.mrChanging(ctx, e));
    this.mrHooks.onIssuing(JC, (ctx, e) => this.cards.mrIssuing(ctx, e));
    this.mrHooks.onDescribe(JC, (ctx, ids) => this.cards.describeForMrs(ctx, ids));
  }
}
