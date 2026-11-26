import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { ENV, Env } from '../../config/env';
import { jobCards, jobSheets } from '../../db/schema';
import { ItemUsageHooks, rowsNaming } from '../masters/item-usage-hooks';
import { z } from 'zod';
import { zId } from '../../common/fields';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { StockModule } from '../stock/stock.module';
import { MrJobHooks } from '../stock/mr-job-hooks';
import { MastersModule } from '../masters/masters.module';
import { OrderFlowHooks } from '../sales/order-flow-hooks';
import { SalesModule } from '../sales/sales.module';
import { DEFAULT_INK_RATES } from './domain/ink-rules';
import { INK_KG_PER_COLOUR } from './domain/production-rules';
import { DEFAULT_MAX_OVER_ORDER } from './domain/production-rules';
import { InkCalculatorService } from './ink-calculator.service';
import { InkReaderService } from './ink-reader.service';
import { JobCardService } from './job-card.service';
import { JobSheetHooks } from './job-sheet-hooks';
import { JobSheetService, PAPER_TYPE_MATCH } from './job-sheet.service';
import { JobCardController, JobSheetController } from './production.controller';
import { GJ, PJC } from './domain/gang-rules';
import { GangJobService } from './gang-job.service';
import { JobCalculationService } from './job-calculation.service';
import { JobAvailabilityService } from './job-availability.service';
import { JobDemandService } from './job-demand.service';
import { JMD, JOB_DEMAND_BUTTON, JOB_DEMAND_REVIEW } from './domain/job-demand';
import { JobPlanService } from './job-plan.service';
import { INK_KG_UNREAD, INK_RATES, JC, JS, MAX_OVER_ORDER, PROCESS_INKS } from './production-types';

/**
 * Production (SAP PP): Job Sheets (the plan that gangs artworks on one paper), Job Cards made from them, and the
 * MRs made from a Job Card. Takes part in the order flow through the sales hooks (quantity changes) and in the MR's
 * steps through inventory's hooks (an MR only on an open card, within its paper)
 */
@Module({
  imports: [MastersModule, SalesModule, StockModule],
  controllers: [JobSheetController, JobCardController],
  providers: [JobPlanService, JobCalculationService, JobDemandService, JobAvailabilityService, GangJobService, JobSheetService, JobCardService, JobSheetHooks, InkReaderService, InkCalculatorService],
  exports: [JobPlanService, JobCalculationService, JobDemandService, JobAvailabilityService, GangJobService, JobSheetService, JobCardService, JobSheetHooks, InkCalculatorService],
})
export class ProductionModule implements OnModuleInit {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly types: DocumentTypeRegistry,
    private readonly settings: SettingsService,
    private readonly orderFlow: OrderFlowHooks,
    private readonly mrHooks: MrJobHooks,
    private readonly sheets: JobSheetService,
    private readonly cards: JobCardService,
    private readonly usage: ItemUsageHooks,
    private readonly sheetHooks: JobSheetHooks,
    private readonly gangs: GangJobService,
  ) {}

  onModuleInit(): void {
    this.sheetHooks.onReopened((ctx, e) => this.gangs.sheetReopened(ctx, e));
    this.usage.provide('Job Sheets', rowsNaming(jobSheets, jobSheets.paperItemId));
    this.usage.provide('Job Cards', rowsNaming(jobCards, jobCards.paperItemId));
    this.settings.define({
      key: MAX_OVER_ORDER, label: 'A Job Sheet row may plan this many pieces above what is pending', schema: z.number().int().min(0).max(1_000_000),
      default: DEFAULT_MAX_OVER_ORDER, scopes: ['tenant', 'company', 'plant'],
    });
    const ink = zId().nullable().optional();
    this.settings.define({
      key: PROCESS_INKS, label: 'The ink item of each process colour (C, M, Y, K) on MRs made from Job Cards', schema: z.object({ c: ink, m: ink, y: ink, k: ink }).strict(),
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
      key: INK_KG_UNREAD, label: 'Ink asked for a printed side with no PDF read: Kg of each colour', schema: z.number().positive().max(100), default: INK_KG_PER_COLOUR, scopes: ['tenant', 'company', 'plant'],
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
          reopen: { from: ['complete'], to: 'pending', label: 'reopen', requiresReason: true, requiresNoOpenSuccessors: true },
          cancel: { from: ['pending', 'complete'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // Gang Jobs: draft → pending approval → approved, or back to draft (rejected, taken back); cancelled while no Job Card
    // made from one is open. No approval rule: approved as it is sent. An approval rule of type GJ names who approves
    this.types.register({
      type: GJ,
      label: 'Gang Job',
      readRights: ['jobSheetPreparation_read'],
      numberPattern: 'GJ-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['cancelled'],
        actions: {
          submit: { from: ['draft'], to: 'pending_approval', label: 'send for approval' },
          approve: { from: ['pending_approval'], to: 'approved', label: 'approve' },
          reject: { from: ['pending_approval'], to: 'draft', label: 'reject', requiresReason: true },
          recall: { from: ['pending_approval'], to: 'draft', label: 'take back' },
          // Its Job Sheet reopened to be changed: what was checked and approved is no longer the plan
          sheet_reopened: { from: ['pending_approval', 'approved'], to: 'draft', label: 'back to draft, its Job Sheet reopened', requiresReason: true },
          cancel: { from: ['draft', 'pending_approval', 'approved'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [] },
    });
    // Job Cards (backend/docs/manufacturing-erp-flow.md F2; ERPNext's Work Order): open → submitted to production (not
    // started; its check passed, its Operation Cards made) → back to open with a reason while nothing is sent to it;
    // stopped with a reason and opened again; in process once material went to it (F3); completed by its final receipt
    // (F5), in process again when that is cancelled. A job the move brought finished is completed too. Closed with a
    // reason (F8) once nothing of it is left open: re-opened with a reason to completed (it was), else to stopped (then
    // opened again as a stopped job). Cancelled (with a reason) from open → revoked back to open; cancel only while no MR
    // made from it is open
    this.types.register({
      type: JC,
      label: 'Job Card',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'JC-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['completed', 'closed', 'cancelled'],
        actions: {
          submit: { from: ['open'], to: 'not_started', label: 'submit to production' },
          // The first material sent to it (Material Issue into its work in process)
          start: { from: ['not_started'], to: 'in_process', label: 'start' },
          withdraw: { from: ['not_started', 'in_process'], to: 'open', label: 'take back to open', requiresReason: true },
          stop: { from: ['not_started', 'in_process'], to: 'stopped', label: 'stop', requiresReason: true },
          // Every product received, or a final receipt (manufacturing F5); back in process when a receipt is cancelled
          finish: { from: ['in_process'], to: 'completed', label: 'finish' },
          resume: { from: ['completed'], to: 'in_process', label: 'resume', requiresReason: true },
          reopen: { from: ['stopped'], to: 'not_started', label: 're-open' },
          close: { from: ['not_started', 'in_process', 'stopped', 'completed'], to: 'closed', label: 'close', requiresReason: true },
          unclose_completed: { from: ['closed'], to: 'completed', label: 're-open', requiresReason: true },
          unclose: { from: ['closed'], to: 'stopped', label: 're-open', requiresReason: true },
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
          revoke: { from: ['cancelled'], to: 'open', label: 'revoke' },
        },
      }),
    });
    // A Job Card's MR is reviewed before stock is held for it (owner 2026-11-11); its default from the environment
    this.settings.define({ key: JOB_DEMAND_REVIEW, label: 'A Job Card\'s MR waits for its review before stock is held for it', schema: z.boolean(), default: this.env.JOB_DEMAND_REVIEW === 'true', scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: JOB_DEMAND_BUTTON, label: 'A Job Card\'s MR is made by its Create MR button (off: made with the Job Card)', schema: z.boolean(), default: this.env.JOB_DEMAND_BUTTON === 'true', scopes: ['tenant', 'company', 'plant'] });
    // Job Material Demand: one per Job Card, moving with it, its lines held and issued as approved MR lines. Complete or
    // incomplete is its own field: nothing stops the document being made, and Release reads it. Made waiting for its
    // review (pending_approval, the MRs' own word): approved, its stock is held; sent back, the Job Card is corrected and
    // it waits again; an approved one that asks more waits again for the extra (its approved part stays held). With the
    // review off it is approved as it is made, as before
    this.types.register({
      type: JMD,
      label: 'Job Material Demand',
      readRights: ['jobcardgenerate_read', 'materialRequisition_read'],
      numberPattern: 'JMD-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        // Made with its Job Card as a draft; its MR made by the Job Card's Create MR button waits for its review (owner
        // 2026-11-11). in_planning: one sent to the Material Planning of that day, made from there now as a draft is
        initial: 'draft',
        closed: ['cancelled', 'closed', 'fulfilled'],
        actions: {
          request: { from: ['draft', 'in_planning'], to: 'pending_approval', label: 'create its MR' },
          approve: { from: ['pending_approval'], to: 'approved', label: 'approve' },
          send_back: { from: ['pending_approval'], to: 'sent_back', label: 'send back', requiresReason: true },
          resubmit: { from: ['sent_back'], to: 'pending_approval', label: 'send for review again' },
          ask_more: { from: ['approved'], to: 'pending_approval', label: 'send for review of what it asks more' },
          cancel: { from: ['draft', 'in_planning', 'approved', 'pending_approval', 'sent_back'], to: 'cancelled', label: 'cancel', requiresReason: true },
          close: { from: ['approved'], to: 'closed', label: 'close', requiresReason: true },
          reopen: { from: ['closed'], to: 'approved', label: 'reopen' },
          fulfil: { from: ['approved'], to: 'fulfilled', label: 'fulfil' },
          unfulfil: { from: ['fulfilled'], to: 'approved', label: 'take a return on' },
          revoke: { from: ['cancelled'], to: 'pending_approval', label: 'revoke' },
          // Back with its Job Card when it never had its MR: a draft again, to be sent to Material Planning
          restore: { from: ['cancelled'], to: 'draft', label: 'bring back' },
        },
      }),
    });
    // A product's Job Card under a ganged card: it moves with that card, the shared print run, and has no steps of its own
    this.types.register({
      type: PJC,
      label: 'Job Card',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'PJC-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['complete', 'cancelled'],
        actions: {
          complete: { from: ['open'], to: 'complete', label: 'complete' },
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true },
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
