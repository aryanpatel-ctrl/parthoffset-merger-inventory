import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { zId } from '../../common/fields';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { ProcessStepsModule } from '../process-steps/process-steps.module';
import { ProductionModule } from '../production/production.module';
import { StockModule } from '../stock/stock.module';
import { DESK_TIME_CHECK, ENFORCE_TIME_LOGS, OperationCardService, WASTE_OVER_ALLOWANCE } from './operation-card.service';
import { ProductionPlanService } from './production-plan.service';
import { OperationReadinessService, START_EACH_OPERATION } from './operation-readiness.service';
import { OPC, ProductionJobService, REOPEN_CLOSED, SUBMIT_NEEDS_STOCK_COMPLETE } from './production-job.service';
import { FG_QC_SKIP_CATEGORIES, OVER_PRODUCTION_PCT, PRD, ProductionReceiptService, REWORK_COST_IN_FG } from './production-receipt.service';
import { ReworkService } from './rework.service';
import { ALLOW_OVERTIME, FLOOR_SUPPLY_ON_SUBMIT, MINS_BETWEEN_OPERATIONS, MachinePlanningService, NO_SLOT, NO_SLOT_ACTIONS, PLANNING_DAYS, PLAN_ON_SUBMIT, PRODUCTION_ON_HOLIDAYS, STOP_RELEASES_BOOKINGS, WORKING_DAYS } from './machine-planning.service';
import { ProductionPriorityService } from './production-priority.service';
import { MachineScreenService } from './machine-screen.service';
import { JobHoldsService } from './job-holds.service';
import { PQC, ProcessQualityService } from './process-quality.service';
import { QcCheckListService } from './qc-check-list.service';
import { JobWorkService, JWC } from './job-work.service';
import { SCO, SCR, SubcontractingService } from './subcontracting.service';
import { SCRAP_ITEM, ScrapService, SCS } from './scrap.service';
import { FGM, FgStockService } from './fg-stock.service';
import { PlanSideService } from './plan-side.service';
import { FgQualityService, FQC, FG_QC_NOT_BY_RECEIVER } from './fg-quality.service';
import { FinishedGoodsOpeningService } from './fg-opening.service';
import { DowntimeService, DTE } from './downtime.service';
import { CHECK_ACTIONS, CHECK_MISSING, CHECK_REJECTED } from './domain/in-process-check';
import { JobCostService } from './job-cost.service';
import { ManufacturingReportsService } from './manufacturing-reports.service';

/**
 * Manufacturing, rebuilt on ERPNext's flow (backend/docs/manufacturing-erp-flow.md): a Job Card as the Work Order once
 * submitted to production, and its Operation Cards. Above production, process steps and stock: it asks them, none knows of it
 */
@Module({
  imports: [MastersModule, ProductionModule, ProcessStepsModule, StockModule],
  providers: [OperationReadinessService, ProductionPlanService, QcCheckListService, ProcessQualityService, JobHoldsService, ProductionJobService, OperationCardService, ProductionReceiptService, FgQualityService, FinishedGoodsOpeningService, DowntimeService, JobCostService, ManufacturingReportsService, ReworkService, MachinePlanningService, MachineScreenService, ProductionPriorityService, JobWorkService, ScrapService, FgStockService, PlanSideService, SubcontractingService],
  exports: [OperationReadinessService, ProductionPlanService, QcCheckListService, ProcessQualityService, JobHoldsService, ProductionJobService, OperationCardService, ProductionReceiptService, FgQualityService, FinishedGoodsOpeningService, DowntimeService, JobCostService, ManufacturingReportsService, ReworkService, MachinePlanningService, MachineScreenService, ProductionPriorityService, JobWorkService, ScrapService, FgStockService, PlanSideService, SubcontractingService],
})
export class ManufacturingModule implements OnModuleInit {
  constructor(private readonly types: DocumentTypeRegistry, private readonly settings: SettingsService) {}

  onModuleInit(): void {
    // Operation Cards (ERPNext: Job Card): made open at the job's submit; work in progress once started on its machine or
    // from its first entry; on hold while paused (its runs not entered yet); completed by its final entry (back with its
    // reversal); cancelled when the job goes back to open. OperationCardService.settle keeps it right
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
          hold: { from: ['work_in_progress'], to: 'on_hold', label: 'pause' },
          resume: { from: ['on_hold'], to: 'work_in_progress', label: 'resume' },
          unstart: { from: ['work_in_progress', 'on_hold'], to: 'open', label: 'back to open' },
          complete: { from: ['work_in_progress', 'on_hold'], to: 'completed', label: 'complete' },
          reopen: { from: ['completed'], to: 'work_in_progress', label: 're-open', requiresReason: true },
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true },
          // Back with its job's re-open after a close cancelled it untouched (F8)
          restore: { from: ['cancelled'], to: 'open', label: 'restore', requiresReason: true },
        },
      }),
    });
    // D2 (owner 2026-11-05 kept): no job is submitted short of material; off, a shortage only warns (ERPNext's default)
    // Production Receipts (ERPNext: a Manufacture stock entry): posted; cancelled (its postings reversed) while its goods are untouched
    this.types.register({
      type: PRD,
      label: 'Production Receipt',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'PRD-{YYYY}-{####}',
      // Owner 2026-12-02 (ERPNext: Finish makes a draft Manufacture entry): a draft first, its Submit posts it
      lifecycle: defineLifecycle({ initial: 'draft', closed: ['cancelled'], actions: {
        submit: { from: ['draft'], to: 'posted', label: 'submit' },
        cancel: { from: ['draft', 'posted'], to: 'cancelled', label: 'cancel', requiresReason: true },
      } }),
    });
    // Downtime Entries (F9; ERPNext: Downtime Entry): running while the machine is down (no end yet), ended once it has
    // one; cancelled with a reason
    this.types.register({
      type: DTE,
      label: 'Downtime Entry',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'DTE-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'running',
        closed: ['ended', 'cancelled'],
        actions: {
          end: { from: ['running'], to: 'ended', label: 'end' },
          cancel: { from: ['running', 'ended'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Job Work Challans (section 5; GST Rule 55): sent to the job worker; partly received; received (all back or used up
    // there), and back as an inward is cancelled; cancelled with a reason while nothing came back
    this.types.register({
      type: JWC,
      label: 'Job Work Challan',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'JWC-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        // Owner 2026-11-26: a draft first (nothing moves), sent by its Submit
        initial: 'draft',
        closed: ['received', 'cancelled'],
        actions: {
          submit: { from: ['draft'], to: 'sent', label: 'send' },
          part_back: { from: ['sent', 'received'], to: 'partly_received', label: 'receive part' },
          all_back: { from: ['sent', 'partly_received'], to: 'received', label: 'receive all' },
          none_back: { from: ['partly_received', 'received'], to: 'sent', label: 'take the inward back' },
          cancel: { from: ['draft', 'sent'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Subcontracting Orders (ERPNext's, owner 2026-12-02, no BOM): Draft → Open, then the status follows what went and
    // what came back (ERPNext's update_status); Closed by hand and Re-opened; Cancelled while nothing went
    const live = ['open', 'partial_material_transferred', 'material_transferred', 'partially_received', 'completed'];
    this.types.register({
      type: SCO, label: 'Subcontracting Order', readRights: ['jobcardgenerate_read'], numberPattern: 'SCO-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft', closed: ['cancelled'],
        actions: {
          submit: { from: ['draft'], to: 'open', label: 'submit' },
          ...Object.fromEntries(live.map((to) => [`to_${to}`, { from: live.filter((x) => x !== to), to, label: to.replace(/_/g, ' ') }])),
          close: { from: live, to: 'closed', label: 'close', requiresReason: true },
          reopen: { from: ['closed'], to: 'open', label: 're-open' },
          cancel: { from: ['draft', 'open'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Subcontracting Receipts: a draft moves nothing; Submit (Completed) records the inwards and their QC; Cancelled
    this.types.register({
      type: SCR, label: 'Subcontracting Receipt', readRights: ['jobcardgenerate_read'], numberPattern: 'SCR-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft', closed: ['cancelled'],
        actions: {
          submit: { from: ['draft'], to: 'completed', label: 'submit' },
          cancel: { from: ['draft', 'completed'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Scrap Sales: posted (scrap out of the yard), cancelled with a reason (back in)
    this.types.register({
      type: SCS, label: 'Scrap Sale', readRights: ['jobcardgenerate_read'], numberPattern: 'SCS-{YYYY}-{####}',
      lifecycle: defineLifecycle({ initial: 'posted', closed: ['cancelled'], actions: { cancel: { from: ['posted'], to: 'cancelled', label: 'cancel', requiresReason: true } } }),
    });
    // Finished goods written off or moved to another order (owner 2026-11-22; SAP 551 / 413): posted; cancelled with a reason
    this.types.register({
      type: FGM, label: 'Finished Goods Move', readRights: ['stock_read', 'jobcardgenerate_read'], numberPattern: 'FGM-{YYYY}-{####}',
      lifecycle: defineLifecycle({ initial: 'posted', closed: ['cancelled'], actions: { cancel: { from: ['posted'], to: 'cancelled', label: 'cancel', requiresReason: true } } }),
    });
    // FG Quality Checks (ERPNext: Quality Inspection; SAP: the usage decision): decided; cancelled while its stock is untouched
    this.types.register({
      type: FQC,
      label: 'FG Quality Check',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'FQC-{YYYY}-{####}',
      lifecycle: defineLifecycle({ initial: 'decided', closed: ['cancelled'], actions: { cancel: { from: ['decided'], to: 'cancelled', label: 'cancel', requiresReason: true } } }),
    });
    // In-process quality checks (J5; ERPNext: Quality Inspection, In Process): decided (accepted or rejected); cancelled
    this.types.register({
      type: PQC,
      label: 'In-process Quality Check',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'PQC-{YYYY}-{####}',
      lifecycle: defineLifecycle({ initial: 'decided', closed: ['cancelled'], actions: { cancel: { from: ['decided'], to: 'cancelled', label: 'cancel', requiresReason: true } } }),
    });
    // D7: every category's finished pieces are checked until the owner says which skip it
    this.settings.define({ key: FLOOR_SUPPLY_ON_SUBMIT, label: 'A job sent to production asks the store for the floor items (glue, CMYK, varnish) the Production Floor lacks: a draft Store → Floor transfer', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: FG_QC_NOT_BY_RECEIVER, label: 'The one who received the finished pieces may not decide their QC (someone else inspects)', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: FG_QC_SKIP_CATEGORIES, label: 'The categories whose finished pieces skip their QC (none: every category is checked)', schema: z.array(zId()).max(500), default: [], scopes: ['tenant', 'company', 'plant'] });
    // ERPNext's over production allowance: 0 until the owner sets it
    // F11 (ERPNext: Add Corrective Operation Cost in Finished Good Valuation): rework time in the finished goods' value
    this.settings.define({ key: REWORK_COST_IN_FG, label: 'Rework time (corrective and rework cards) is in the finished goods\' value', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    // F12 (ERPNext: capacity planning): the plant's working days, and a job's steps booked on their machines at its submit
    this.settings.define({ key: WORKING_DAYS, label: 'The plant\'s working days (0 Sunday … 6 Saturday)', schema: z.array(z.number().int().min(0).max(6)).max(7), default: [1, 2, 3, 4, 5, 6], scopes: ['tenant', 'company', 'plant'] });
    // ERPNext's Disable Capacity Planning, the other way round (on: capacity planning is done): one setting, not two
    this.settings.define({ key: PLAN_ON_SUBMIT, label: 'Capacity Planning (ERPNext: Disable Capacity Planning off): a job\'s steps are booked on their workstations when it is submitted to production', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: REOPEN_CLOSED, label: 'Re-open closed jobs: a closed job may be re-opened with a reason (off: closed is final)', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: MINS_BETWEEN_OPERATIONS, label: 'Time Between Operations (Mins): a job\'s next step is booked this long after the one it takes from, and a card this long after another job\'s booking it meets on the workstation (0: none)', schema: z.number().int().min(0).max(1440), default: 10, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: ALLOW_OVERTIME, label: 'Allow Overtime: booking ignores the workstation\'s working hours and holidays (a card runs round the clock, every day, as ERPNext)', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: PRODUCTION_ON_HOLIDAYS, label: 'Allow Production on Holidays: the Holiday List\'s days and the days off are booked as working days', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    // Owner 2026-12-01: no free slot only warns unless the plant says refuse (ERPNext's CapacityError)
    this.settings.define({ key: NO_SLOT, label: 'If no time slot is found within Capacity Planning For (Days): warn (the step is not booked, said at submit and on the job) or refuse (ERPNext: CapacityError, nothing is booked)', schema: z.enum(NO_SLOT_ACTIONS), default: 'warn', scopes: ['tenant', 'company', 'plant'] });
    // Owner 2026-12-01 (bug 6): a stopped job frees its machines; its re-open books its steps again
    this.settings.define({ key: STOP_RELEASES_BOOKINGS, label: 'Stop releases bookings: a stopped job\'s steps are taken off their workstations, and booked again when it is re-opened', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: PLANNING_DAYS, label: 'Capacity Planning For (Days): how far ahead a step is booked', schema: z.number().int().min(1).max(366), default: 30, scopes: ['tenant', 'company', 'plant'] });
    // The item a job's waste goes into the scrap yard as (made once, "Paper scrap" in Kg, when none is set)
    this.settings.define({ key: SCRAP_ITEM, label: 'The item a job\'s waste goes into the scrap yard as', schema: zId().nullable(), default: null, scopes: ['tenant'] });
    // Overs (owner 2026-11-26: at 0% the good pieces beyond the job's quantity could not be received at all): a print
    // run gives a few more than asked, so 5% unless the factory says otherwise
    this.settings.define({ key: OVER_PRODUCTION_PCT, label: 'Overproduction Percentage For Work Order: a job may receive this % more pieces than its production quantity (overs)', schema: z.number().min(0).max(100), default: 5, scopes: ['tenant', 'company', 'plant'] });
    // ERPNext's Enforce Time Logs: off, as before (a card may be completed with no minutes)
    this.settings.define({ key: ENFORCE_TIME_LOGS, label: 'Enforce Time Logs: an Operation Card is completed only with its time (its entries\' minutes or a run on its machine)', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    // D6: waste above a step's allowance warns and asks a reason, or is refused
    this.settings.define({ key: DESK_TIME_CHECK, label: 'One operator or one machine is never booked for more time on a date and shift than the shift has (stop), or it is let be (off)', schema: z.enum(['stop', 'off']), default: 'stop', scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: WASTE_OVER_ALLOWANCE, label: 'Waste above a step\'s allowance: allow it (shown as over), or block it', schema: z.enum(['warn', 'block']), default: 'warn', scopes: ['tenant', 'company', 'plant'] });
    // Owner 2026-11-19: an operation starts on its own needs (cutting runs while the ink is still coming)
    // Owner 2026-11-21 (ERPNext: Stock Settings' Action if Quality Inspection is not submitted / is rejected, both Stop)
    this.settings.define({ key: CHECK_MISSING, label: 'A step whose process needs an in-process quality check, not checked yet: its output waits for the check (stop), or goes on with a warning (warn)', schema: z.enum(CHECK_ACTIONS), default: 'stop', scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: CHECK_REJECTED, label: 'A step whose in-process quality check is rejected: its output waits for a new accepted check (stop), or goes on with a warning (warn)', schema: z.enum(CHECK_ACTIONS), default: 'stop', scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: START_EACH_OPERATION, label: 'An operation starts when its own materials and tools are ready (off: a job starts only when all its material is in stock)', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: SUBMIT_NEEDS_STOCK_COMPLETE, label: 'A Job Card is submitted to production only when its MR is Stock Complete (off: a shortage only warns)', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
  }
}
