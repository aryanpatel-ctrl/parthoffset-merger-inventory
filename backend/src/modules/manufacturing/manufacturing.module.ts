import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { ProgressQueue } from '../../core/progress/progress-queue.service';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { DEFAULT_GLUE_RATES } from '../production/domain/glue-rules';
import { ProcessStepsModule } from '../process-steps/process-steps.module';
import { ProductionModule } from '../production/production.module';
import { MrJobHooks } from '../stock/mr-job-hooks';
import { StockModule } from '../stock/stock.module';
import { JobDetailsService } from './job-details.service';
import { JobPlanService } from './job-plan.service';
import { ScheduleService } from './schedule.service';
import { DowntimeService } from './downtime.service';
import { InProcessQcService } from './in-process-qc.service';
import { CompletionService } from './completion.service';
import { FloorMaterialService } from './floor-material.service';
import { JobWorkService } from './job-work.service';
import { OperatorLinkService } from './operator-link.service';
import { ShopFloorService } from './shop-floor.service';
import { INSTRUMENT_OVERDUE } from '../masters/qc-instruments.service';
import { FloorReportService } from './floor-report.service';
import { SheetFlowService } from './sheet-flow.service';
import { WorkOrderService } from './work-order.service';
import { NEXT_STARTS, RELEASE_LATE_RULES, TOOL_KINDS } from './domain/work-order-rules';
import { COLOURS_OVER_RULES } from './domain/schedule-rules';
import { CapaService } from './capa.service';
import { ReusableWasteService } from './reusable-waste.service';
import { ScrapService } from './scrap.service';
import { WipService } from './wip.service';
import { OutboxService } from '../../core/events/outbox.service';
import { OrderFlowHooks } from '../sales/order-flow-hooks';
import { SalesModule } from '../sales/sales.module';
import { workUnderWay } from './held-work-views';
import { ScanService } from './scan.service';
import { MaintenanceService } from './maintenance.service';
import { FgDecisionService } from './fg-decision.service';
import { FLOOR_RIGHT, JOB_WORK_RIGHT, USE_AS_IS_CUSTOMER_OK, OPERATOR_LINK_DAYS, DOWNTIME, FG_DECISION, FG_RECEIPT, FINAL_QC, GLUE_RATES, REUSABLE_ACROSS_JOBS, JOB_PLAN, JOB_WORK, JOB_WORK_CHALLAN, JOB_WORK_RECEIPT, JOB_PLAN_ALLOWANCE, MAKER_MAY_APPROVE, NEXT_STEP_STARTS, PLACE_AFTER_DONE, COLOURS_OVER_PRESS, PLACE_ON_HOLIDAYS, SHEET_FLOW, START_WAITS_FOR_FLOOR, RELEASE_AFTER_DAYS, RELEASE_LATE, RELEASE_TOOLS, STANDARD_PRODUCTION_DAYS, WORK_ORDER, SCRAP_ITEM, SCRAP_NOTE, SCRAP_SALE, QC_EVERY_PROCESS, FIRST_SHEET_AT_START } from './manufacturing-types';

/**
 * Manufacturing, built again from scratch one step at a time (owner 2026-12-24; backend/docs/manufacturing-plan-2026-12-24.md,
 * the owner's PDF "Job sheet to shop floor"). Step 1: the Job Plan from a completed Job Sheet; step 2: the Work Order
 * from an approved plan, with its process orders and its one MR
 */
@Module({
  imports: [MastersModule, SalesModule, ProductionModule, ProcessStepsModule, StockModule],
  providers: [JobPlanService, JobDetailsService, WorkOrderService, ScheduleService, ShopFloorService, SheetFlowService, ReusableWasteService, FloorReportService, InProcessQcService, JobWorkService, DowntimeService, MaintenanceService, CapaService, ScrapService, WipService, ScanService, FloorMaterialService, CompletionService, FgDecisionService, OperatorLinkService],
  exports: [JobPlanService, JobDetailsService, WorkOrderService, ScheduleService, ShopFloorService, SheetFlowService, ReusableWasteService, FloorReportService, InProcessQcService, JobWorkService, DowntimeService, MaintenanceService, CapaService, ScrapService, WipService, ScanService, FloorMaterialService, CompletionService, FgDecisionService, OperatorLinkService],
})
export class ManufacturingModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry, private readonly settings: SettingsService,
    private readonly workOrders: WorkOrderService, private readonly mrHooks: MrJobHooks,
    private readonly progress: ProgressQueue, private readonly reusable: ReusableWasteService,
    private readonly orderFlow: OrderFlowHooks, private readonly outbox: OutboxService,
  ) {}

  onModuleInit(): void {
    // An order held or resumed: whoever looks after what is under way for it is told, one message each (owner 2027-01-02)
    this.orderFlow.onHeld(async (ctx, e) => {
      for (const w of await workUnderWay(ctx, e.orderId)) {
        const at = `${w.woNumber}, operation ${w.seq} ${w.label} (${w.where})`;
        await this.outbox.publish(ctx, {
          type: 'ORDER.held', docType: w.jobWorkId ? JOB_WORK : WORK_ORDER, docId: w.jobWorkId ?? w.woId,
          payload: { right: w.jobWorkId ? JOB_WORK_RIGHT : FLOOR_RIGHT, message: e.on ? `Stop: ${e.orderNumber} is on hold (${e.reason}) · ${at}` : `${e.orderNumber} is resumed, it may go on · ${at}` },
        });
      }
    });
    // Reusable waste is in the stock ledger before what changed it commits (0375)
    this.progress.provide('reusable_waste', this.reusable);
    this.settings.define({
      key: QC_EVERY_PROCESS, label: 'In-process QC: every process is checked (the first sheet in house, each lot it makes, before it goes on), or only as each process asks on the Process Master',
      schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: FIRST_SHEET_AT_START, label: 'In-process QC: the first sheet is checked at Start (its result in the Start dialog; it starts once a first sheet passes), or after it starts',
      schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: USE_AS_IS_CUSTOMER_OK, label: 'QC: faulty goods are used as is only with the customer\'s OK recorded (who agreed and when)',
      schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: INSTRUMENT_OVERDUE, label: 'QC: an instrument past its calibration date (Master › QC Instruments)',
      schema: z.enum(['stop', 'allow']), default: 'stop', scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: OPERATOR_LINK_DAYS, label: 'An operator\'s link works this many days from its last send or copy (0: until it is stopped)',
      schema: z.number().int().min(0).max(3650), default: 90, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: JOB_PLAN_ALLOWANCE, label: 'A Job Plan counts losses as the Job Sheet\'s wastage (one combined allowance), or by each step\'s yield and setup loss',
      schema: z.enum(['job_sheet', 'steps']), default: 'job_sheet', scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: MAKER_MAY_APPROVE, label: 'The one who made a Job Plan may approve it too', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: GLUE_RATES, label: 'Pasting glue by the glue seam: the bead width (mm), wet glue a m² of bead (g/m²) and the glue flap added to the carton height (mm)',
      schema: z.object({ beadWidthMm: z.number().positive().max(50), gsm: z.number().positive().max(1000), flapMm: z.number().min(0).max(200) }).strict(),
      default: DEFAULT_GLUE_RATES, scopes: ['tenant', 'company', 'plant'],
    });
    // Job Plans: draft (the route and figures change, worked out on each save) → approved (frozen) → cancelled with a reason
    this.types.register({
      type: JOB_PLAN,
      label: 'Job Plan',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'JP-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['cancelled'],
        actions: {
          approve: { from: ['draft'], to: 'approved', label: 'approve' },
          cancel: { from: ['draft', 'approved'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    this.settings.define({
      key: STANDARD_PRODUCTION_DAYS, label: 'Standard production days: a work order\'s material is needed this many days before its due date (the need-by date proposed)',
      schema: z.number().int().min(0).max(365), default: 7, scopes: ['tenant', 'company', 'plant'],
    });
    // Release (PDF page 8): plates Ready at release, the die and blocks before their operation; a day for final
    // inspection and dispatch; a late finish shown, not stopping (the planner raises the priority or sales agree a date)
    this.settings.define({
      // Released operation by operation (owner 2026-12-24): each checks its own tools, so every kind by default
      key: RELEASE_TOOLS, label: 'Release: the tools that must be Ready when their operation is released (the others before it starts)',
      schema: z.array(z.enum(TOOL_KINDS)).max(TOOL_KINDS.length), default: [...TOOL_KINDS], scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: RELEASE_AFTER_DAYS, label: 'Release: days after the last operation for final inspection and dispatch (the finish compared with the due date)',
      schema: z.number().int().min(0).max(60), default: 1, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: RELEASE_LATE, label: 'Release: a work order finishing after its due date is released with it shown (allow) or kept back (stop)',
      schema: z.enum(RELEASE_LATE_RULES), default: 'allow', scopes: ['tenant', 'company', 'plant'],
    });
    // Machine capability (the architecture flow, APS): a job with more colours on a side than a press prints in one pass
    this.settings.define({
      key: COLOURS_OVER_PRESS, label: 'Scheduling: a job with more colours on a side than a press prints in one pass is not placed on it (stop), or is placed and run in passes (allow)',
      schema: z.enum(COLOURS_OVER_RULES), default: 'stop', scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: PLACE_ON_HOLIDAYS, label: 'Scheduling: a card may be placed on a holiday of the machine\'s Holiday List (off: a holiday takes no card; the list is the machine\'s, else the plant\'s, else the company\'s)',
      schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'],
    });
    // One operation at a time on the floor (owner 2026-12-24): the next starts once the one before is finished
    this.settings.define({
      key: NEXT_STEP_STARTS, label: 'Shop Floor: the next operation starts once the one before is finished (finished), or once it has good output (output)',
      schema: z.enum(NEXT_STARTS), default: 'finished', scopes: ['tenant', 'company', 'plant'],
    });
    // Owner 2026-12-25: the next operation is placed on the Shop Floor (and released) only once the one before is finished and its QC passed
    this.settings.define({
      key: PLACE_AFTER_DONE, label: 'Shop Floor: an operation is placed and released once every operation before it is finished and its QC passed (off: placed and released ahead, in route order)',
      schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: SHEET_FLOW, label: 'Shop Floor: every machine step is Make Ready, then Production; sheets go on as Good, Sorting and Scrap; Blanking after the die-cut parts the sales orders (off: one Start and output entries, the die-cut makes the pieces)',
      schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    // Owner 2026-12-25: the start waits until the floor has what the step uses from it (off: it starts, entries use what is there)
    this.settings.define({
      key: START_WAITS_FOR_FLOOR, label: 'Shop Floor: an operation starts once the production floor has the inks, coatings and glue it still needs',
      schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    // Work Orders (PDF page 4): created → material pending (its MR sent to procurement; back when the MR is cancelled) →
    // ready to schedule (every MR line fully reserved, its button) → released (the release checks, page 8) →
    // running (its first operation started, pages 10-11) → the later statuses come with their steps; cancelled with a reason (its draft MR with it)
    this.types.register({
      type: WORK_ORDER,
      label: 'Work Order',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'WO-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'created',
        closed: ['cancelled', 'closed'],
        actions: {
          send_mr: { from: ['created'], to: 'material_pending', label: 'send the MR of' },
          // Every MR line fully reserved: its one button (PDF page 24 Scheduling gate)
          ready: { from: ['material_pending'], to: 'ready_to_schedule', label: 'make ready to schedule' },
          mr_back: { from: ['material_pending', 'ready_to_schedule'], to: 'created', label: 'take back the MR of', requiresReason: true },
          // Every release check passed (PDF page 8), by the production manager's right; back to scheduling with why
          release: { from: ['ready_to_schedule'], to: 'released', label: 'release' },
          unrelease: { from: ['released'], to: 'ready_to_schedule', label: 'take back to scheduling', requiresReason: true },
          // Its first operation started on the shop floor (PDF page 10)
          start: { from: ['released'], to: 'running', label: 'start' },
          // Step 13: completed (every operation done, its pieces received) → closed (every receipt decided by Final QC)
          complete: { from: ['running'], to: 'completed', label: 'complete' },
          // Stopped for good before its operations are done (owner 2026-12-26: the customer cancels a running job)
          stop: { from: ['released', 'running'], to: 'completed', label: 'stop', requiresReason: true },
          close: { from: ['completed'], to: 'closed', label: 'close' },
          cancel: { from: ['created', 'material_pending', 'ready_to_schedule', 'released'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
    });
    // Finished goods receipts (step 13): posted (waiting for Final QC) → checked; cancelled with why while waiting
    this.types.register({
      type: FG_RECEIPT,
      label: 'Finished Goods Receipt',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'FGR-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'posted',
        closed: ['checked', 'cancelled'],
        actions: {
          check: { from: ['posted'], to: 'checked', label: 'decide the Final QC of' },
          cancel: { from: ['posted'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Finished goods in quarantine decided (owner 2026-12-26): done at once, or once its rework's result is told
    this.types.register({
      type: FG_DECISION,
      label: 'Finished Goods Decision',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'FGM-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'rework',
        closed: ['done', 'cancelled'],
        actions: {
          finish: { from: ['rework'], to: 'done', label: 'finish' },
          cancel: { from: ['rework', 'done'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    this.settings.define({
      key: FINAL_QC, label: 'A work order\'s finished goods wait for Final QC before they may be dispatched (off: they come in usable)',
      schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    // Job work orders (step 10; PDF page 13): draft (changed, cancelled with why) → sent on its challan → closed once
    // nothing is outside and QC has taken every receipt
    this.types.register({
      type: JOB_WORK,
      label: 'Job Work Order',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'JWO-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['closed', 'cancelled'],
        actions: {
          send: { from: ['draft'], to: 'sent', label: 'send' },
          close: { from: ['sent'], to: 'closed', label: 'close' },
          cancel: { from: ['draft'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Its challan (made when it is sent) and each receipt against it (0367): read as the order
    this.types.register({
      type: JOB_WORK_CHALLAN, label: 'Job Work Challan', readRights: ['jobcardgenerate_read'], numberPattern: 'JWC-{YYYY}-{####}',
      lifecycle: defineLifecycle({ initial: 'sent', closed: ['cancelled'], actions: { cancel: { from: ['sent'], to: 'cancelled', label: 'cancel', requiresReason: true } } }),
    });
    this.types.register({
      type: JOB_WORK_RECEIPT, label: 'Job Work Receipt', readRights: ['jobcardgenerate_read'], numberPattern: 'JWR-{YYYY}-{####}',
      lifecycle: defineLifecycle({ initial: 'received', closed: ['cancelled'], actions: { cancel: { from: ['received'], to: 'cancelled', label: 'cancel', requiresReason: true } } }),
    });
    // Machine breakdowns (step 11; PDF page 14): Open > Under repair > Tested > Released > Closed; cancelled while open
    this.types.register({
      type: DOWNTIME,
      label: 'Machine Downtime',
      readRights: ['jobcardgenerate_read'],
      numberPattern: 'MDT-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'open',
        closed: ['closed', 'cancelled'],
        actions: {
          repair: { from: ['open'], to: 'under_repair', label: 'start the repair of' },
          test: { from: ['under_repair'], to: 'tested', label: 'test' },
          // PDF page 17: a failed test sends it back to repair (with what failed)
          fail: { from: ['tested'], to: 'under_repair', label: 'send back to repair', requiresReason: true },
          release: { from: ['tested'], to: 'released', label: 'release' },
          close: { from: ['released'], to: 'closed', label: 'close' },
          cancel: { from: ['open'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Scrap as stock (0366): a Scrap Note (into the scrap yard) and a Scrap Sale (out of it): posted at once, cancelled with why
    for (const [type, label, numberPattern] of [[SCRAP_NOTE, 'Scrap Note', 'SCN-{YYYY}-{####}'], [SCRAP_SALE, 'Scrap Sale', 'SCS-{YYYY}-{####}']] as const) {
      this.types.register({
        type, label, readRights: ['jobcardgenerate_read'], numberPattern,
        lifecycle: defineLifecycle({ initial: 'posted', closed: ['cancelled'], actions: { cancel: { from: ['posted'], to: 'cancelled', label: 'cancel', requiresReason: true } } }),
      });
    }
    this.settings.define({
      key: SCRAP_ITEM, label: 'Scrap: the item scrap is kept as in the scrap yard when none is chosen (none: "Paper scrap" in Kg is made at the first Scrap Note)',
      schema: z.string().uuid().nullable(), default: null, scopes: ['tenant'],
    });
    this.settings.define({
      key: REUSABLE_ACROSS_JOBS, label: 'Shop Floor: a Make Ready may use the reusable waste of another job on the same sheet and board (off: only its own job\'s)',
      schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    this.workOrders.hookInto(this.mrHooks);
  }
}
