import { ProgressQueue } from '../../core/progress/progress-queue.service';
import { MrProgressService } from './mr-progress.service';
import { IssueCheckService } from './issue-check.service';
import { REGISTERED_ONLY } from '../../core/records/scanners.service';
import { DEFAULT_LEAD_DAYS, DEFAULT_LEAD_TIME_DAYS } from './domain/reorder-rules';
import { Module, OnModuleInit } from '@nestjs/common';
import { materialPlanningPolicies, materialIssueLines, mrLines, stockAdjustmentLines, stockBatches, stockCountLines, stockMovements, stockTransferLines } from '../../db/schema';
import { ItemUsageHooks, rowsNaming } from '../masters/item-usage-hooks';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { ALL, can } from '../../core/authz/authz';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { StockBatchController } from './batch.controller';
import { BatchQualityService } from './batch-quality.service';
import { BATCH, BatchService } from './batch.service';
import { ISSUE_RECEIVER_CONFIRMS, MaterialIssueService, MI, SHORT_ISSUE } from './material-issue.service';
import { MrJobHooks } from './mr-job-hooks';
import { MrController } from './mr.controller';
import { MrFiguresService } from './mr-figures.service';
import { PlanningPolicyService } from './planning-policy.service';
import { FLOOR_TOP_UP, FloorTopUpService } from './floor-top-up.service';
import { StoragePolicyService } from './storage-policy.service';
import { MR, MrService, OVER_ISSUE_PERCENT, PRQ, PURPOSE_REQUIRED } from './mr.service';
import { ProcurementHooks } from './procurement-hooks';
import { ProjectedStockService } from './projected-stock.service';
import { ReorderController } from './reorder.controller';
import { REORDER_RULE, ReorderService, STOCK_READ } from './reorder.service';
import { HeldInService } from './held-in.service';
import { HOLD_DAYS, HOLD_ORDER, HOLD_ORDERS, HOLD_WARN_DAYS, ReservationService } from './reservation.service';
import { HoldHistoryService } from './hold-history.service';
import { ReturnHoldHooks } from './return-hold-hooks';
import { VendorStockHooks } from './vendor-stock-hooks';
import { StockAdjustmentController } from './stock-adjustment.controller';
import { ADJ, STOCK_ADJUSTMENT_APPROVE, StockAdjustmentService } from './stock-adjustment.service';
import { StockCountController } from './stock-count.controller';
import { AUD, StockCountService } from './stock-count.service';
import { STE, STOCK_ENTRY_APPROVE, StockEntryService } from './stock-entry.service';
import { StockEntryTypesService } from './stock-entry-types.service';
import { MaterialIssueController, StockTransferController } from './stock-documents.controller';
import { FROZEN_UPTO, FROZEN_UPTO_DAYS, MATDOC, StockLedgerService } from './stock-ledger.service';
import { StockListsService } from './stock-lists.service';
import { StockTransferService, TRF } from './stock-transfer.service';
import { StockController } from './stock.controller';
import { LotHoldService, QH } from './lot-hold.service';

/** An MR's steps, shared by the documents kept on its lines (a requisition, a Job Material Demand) */
export const MR_LIFECYCLE = defineLifecycle({
  initial: 'draft',
  closed: ['rejected', 'cancelled', 'closed', 'fulfilled'],
  actions: {
    submit: { from: ['draft', 'rejected'], to: 'pending_approval', label: 'submit' },
    hold: { from: ['pending_approval'], to: 'under_review', label: 'hold' },
    approve: { from: ['pending_approval', 'under_review'], to: 'approved', label: 'approve' },
    reject: { from: ['pending_approval', 'under_review'], to: 'rejected', label: 'reject', requiresReason: true },
    // Every item rejected after the approval, nothing bought or issued (S5c, the current app's rule): back to the requester
    withdraw_approval: { from: ['approved'], to: 'rejected', label: 'withdraw the approval', requiresReason: true },
    // As the current app: a draft, an MR waiting for (or held in) its review, an approved one; never a rejected one
    cancel: { from: ['draft', 'pending_approval', 'under_review', 'approved'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
    close: { from: ['approved'], to: 'closed', label: 'close', requiresReason: true, requiresNoOpenSuccessors: true },
    // A closed MR opened again (the current app's Re-open; S5a): approved, what it still needs is bought again
    reopen: { from: ['closed'], to: 'approved', label: 'reopen' },
    fulfil: { from: ['approved'], to: 'fulfilled', label: 'fulfil' },
    // Stock back from the floor on a fulfilled MR (an issue slip's return, S5b): it waits for that stock again
    unfulfil: { from: ['fulfilled'], to: 'approved', label: 'take a return on' },
    // A re-order MR withdrawn with its debit note (S5b; the debit note cancelled after a dispute)
    withdraw: { from: ['draft', 'pending_approval', 'under_review', 'approved'], to: 'cancelled', label: 'withdraw', requiresReason: true, requiresNoOpenSuccessors: true },
  },
});

const SERVICES = [
  StockLedgerService, ReservationService, HoldHistoryService, BatchService, BatchQualityService, StockAdjustmentService, StockCountService, StockTransferService, ProjectedStockService, ReorderService,
  PlanningPolicyService, StoragePolicyService, FloorTopUpService, VendorStockHooks, MrFiguresService, MrService, MrJobHooks, MaterialIssueService, StockListsService, ProcurementHooks, ReturnHoldHooks, HeldInService,
  MrProgressService, StockEntryTypesService, StockEntryService, IssueCheckService, LotHoldService,
];

/**
 * Stock (SAP: Inventory Management; ERPNext: Stock): the stock ledger (material documents, balances, valuation),
 * reservations, batches (expiry, retests), transfers, adjustments and counts, the material requisitions and their issue
 * slips, projected stock and reorder levels (the low-stock list). The lowest of the three inventory modules: purchasing
 * and receiving use it; it asks them only through its hooks (ProcurementHooks: what is being bought for an MR;
 * ReturnHoldHooks: what a purchase return holds), which they provide
 */
@Module({
  imports: [MastersModule],
  controllers: [StockController, StockBatchController, StockAdjustmentController, StockCountController, ReorderController, MrController, StockTransferController, MaterialIssueController],
  providers: SERVICES,
  // Every service: purchasing, receiving, production and the compatibility layer (src/compat/inventory) use them
  exports: SERVICES,
})
export class StockModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry, private readonly settings: SettingsService, private readonly usage: ItemUsageHooks,
    private readonly ledger: StockLedgerService, private readonly floor: FloorTopUpService,
    private readonly progress: ProgressQueue, private readonly mrProgress: MrProgressService,
  ) {}

  onModuleInit(): void {
    // An MR's stored progress (per ordered / received / issued, its list words), kept by the progress queue
    this.progress.provide('mr', this.mrProgress);
    // The floor kept between its Min and Max: a posting that moved a floor item on the floor may ask the store for more
    this.ledger.onPosted((ctx, moved) => this.floor.afterPosting(ctx, moved));
    this.settings.define({
      key: FLOOR_TOP_UP, label: 'A Floor Inventory item below its floor Min asks the store by itself (a draft stock transfer up to its floor Max)',
      schema: z.enum(['off', 'request']), default: 'request', scopes: ['tenant', 'company', 'plant'],
    });
    // The documents keeping an item's quantities in its stock unit (the item master asks before its unit changes)
    for (const [where, table, column] of [
      ['stock postings', stockMovements, stockMovements.itemId], ['MRs', mrLines, mrLines.itemId], ['batches', stockBatches, stockBatches.itemId],
      ['stock counts', stockCountLines, stockCountLines.itemId], ['stock adjustments', stockAdjustmentLines, stockAdjustmentLines.itemId],
      ['material issues', materialIssueLines, materialIssueLines.itemId], ['stock transfers', stockTransferLines, stockTransferLines.itemId],
      ['reorder levels', materialPlanningPolicies, materialPlanningPolicies.itemId],
    ] as const) this.usage.provide(where, rowsNaming(table, column));
    this.settings.define({
      key: SHORT_ISSUE, label: 'A Material Issue with too little stock for a line: post what is there (the rest stays open on the MR) or refuse the whole slip',
      schema: z.enum(['post', 'refuse']), default: 'post', scopes: ['tenant', 'company', 'plant'],
    });
    // The floor confirms what arrived (owner 2026-12-13, the workflow PDF): off keeps an issue posted at once
    this.settings.define({
      key: ISSUE_RECEIVER_CONFIRMS, label: 'The floor confirms each Material Issue: what arrived counts for the job, what did not goes back to the store and stays open on the MR',
      schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({ key: REGISTERED_ONLY, label: 'Only registered scanners may scan (Stock Transfer, Scan records, Scanners)', schema: z.boolean(), default: false, scopes: ['tenant'] });
    this.settings.define({ key: DEFAULT_LEAD_DAYS, label: 'Days a supplier takes when nothing says otherwise (no lead time on the planning policy, an MR with no required date, a quote with no delivery days)', schema: z.number().int().min(0).max(365), default: DEFAULT_LEAD_TIME_DAYS, scopes: ['tenant', 'company', 'plant'] });
    // Stock Settings (ERPNext): frozen stock, replacing the open window and the stock period closes (migration 0229).
    // 62 days by default: the whole previous month always stays open, as the one-month window did
    this.settings.define({
      key: FROZEN_UPTO, label: 'Stock Frozen Up To: no stock transaction on or before this date (empty: none), except by a user with the right to edit frozen stock',
      schema: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date like 2026-10-31').nullable(), default: null, scopes: ['tenant', 'company'],
    });
    this.settings.define({
      key: FROZEN_UPTO_DAYS, label: 'Freeze Stocks Older Than (Days): no stock transaction this many days old or older (0: none), except by a user with the right to edit frozen stock',
      schema: z.number().int().min(0).max(3650), default: 62, scopes: ['tenant', 'company'],
    });
    // Firm holds (owner 2026-11-17): the line held first keeps its stock; by need date is the earlier order, kept as a choice
    this.settings.define({
      key: HOLD_ORDER, label: 'Which job gets stock first: the one that held it first keeps it (first_held), or the one needing it soonest (need_date)',
      schema: z.enum(HOLD_ORDERS), default: 'first_held', scopes: ['tenant', 'company', 'plant'],
    });
    // Reservations with an expiry (the architecture flow; 0369). 0 by default: a hold never ends by itself
    this.settings.define({
      key: HOLD_DAYS, label: 'Days a job keeps stock reserved before the reservation ends (0: until it is issued; a job released or running always keeps it)',
      schema: z.number().int().min(0).max(365), default: 0, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: HOLD_WARN_DAYS, label: 'A reservation ending within this many days shows under Ending soon on Stock Reservations',
      schema: z.number().int().min(0).max(60), default: 3, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: OVER_ISSUE_PERCENT, label: 'An issue may give this % more than an MR line asks (a whole ream, a whole tin; 0: never more)', schema: z.number().min(0).max(50), default: 0, scopes: ['tenant', 'company', 'plant'],
    });
    this.settings.define({
      key: PURPOSE_REQUIRED, label: 'An advance purchase (an MR without a job) must say why it is bought ahead', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'],
    });
    // Material documents never block the documents they came from: their stock is handled by those documents
    // (cancelling a GRN reverses its posting)
    this.types.register({
      type: MATDOC,
      label: 'Material document',
      readRights: ['stock_read'],
      numberPattern: 'MD-{YYYY}-{######}',
      lifecycle: defineLifecycle({ initial: 'posted', closed: ['posted', 'reversed'], actions: { reverse: { from: ['posted'], to: 'reversed', requiresReason: true } } }),
    });
    // Quality Holds of a material lot (owner 2026-12-21, plan.txt step 25): draft → on hold → released / rejected; a
    // draft is cancelled
    this.types.register({
      type: QH, label: 'Quality Hold', readRights: ['stock_read'], numberPattern: 'QH-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft', closed: ['released', 'rejected', 'cancelled'],
        actions: {
          place: { from: ['draft'], to: 'on_hold', label: 'place' },
          release: { from: ['on_hold'], to: 'released', label: 'release' },
          reject: { from: ['on_hold'], to: 'rejected', label: 'reject' },
          cancel: { from: ['draft'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Stock adjustments, as the current app: draft (edited, also after a rejection) → submitted for approval at its
    // value → approved / rejected → posted to the ledger (separate step and right: stockAdjustment_post) → cancelled,
    // a posted one by reversing its posting; one waiting for approval is not cancelled (the approver rejects it)
    this.types.register({
      type: ADJ,
      // ERPNext's Stock Reconciliation (0232: it was the stock adjustment; its number range stays ADJ-)
      label: 'Stock Reconciliation',
      readRights: ['stockAdjustment_read'],
      numberPattern: 'ADJ-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['posted', 'cancelled'],
        actions: {
          submit: { from: ['draft', 'rejected'], to: 'pending_approval', label: 'submit' },
          approve: { from: ['pending_approval'], to: 'approved', label: 'approve' },
          reject: { from: ['pending_approval'], to: 'rejected', label: 'reject', requiresReason: true },
          post: { from: ['approved'], to: 'posted', label: 'post' },
          cancel: { from: ['draft', 'rejected', 'approved', 'posted'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Approve', permission: STOCK_ADJUSTMENT_APPROVE }] },
    });
    // Stock Entries (ERPNext: Stock Entry; 0231) made on their own (Material Receipt, Material Issue, Repack): draft →
    // submitted for approval at its value → approved / rejected → submitted (posted to the ledger: stockEntry_post) →
    // cancelled, a submitted one by reversing its posting
    this.types.register({
      type: STE,
      label: 'Stock Entry',
      readRights: ['stockEntry_read'],
      numberPattern: 'MAT-STE-{YYYY}-{#####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['submitted', 'cancelled'],
        actions: {
          submit: { from: ['draft', 'rejected'], to: 'pending_approval', label: 'submit' },
          approve: { from: ['pending_approval'], to: 'approved', label: 'approve' },
          reject: { from: ['pending_approval'], to: 'rejected', label: 'reject', requiresReason: true },
          post: { from: ['approved'], to: 'submitted', label: 'post' },
          cancel: { from: ['draft', 'rejected', 'approved', 'submitted'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Approve', permission: STOCK_ENTRY_APPROVE }] },
    });
    // Stock counts (the current app's inventory audits, AUD-…): draft → counting → for review → completed (its
    // adjustment made from it once); cancelled while a draft or counting
    this.types.register({
      type: AUD,
      label: 'Stock count',
      readRights: ['inventoryAudit_read'],
      numberPattern: 'AUD-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['completed', 'cancelled'],
        actions: {
          start: { from: ['draft'], to: 'in_progress', label: 'start' },
          submit: { from: ['in_progress'], to: 'pending_review', label: 'submit for review' },
          complete: { from: ['pending_review'], to: 'completed', label: 'complete' },
          cancel: { from: ['draft', 'in_progress'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // MRs: draft → submitted for approval → (some lines held: under review) → approved / rejected (editable and
    // submitted again) → fulfilled by itself once every approved line is issued (SAP: final issue), or closed by hand
    // with a reason while no RFQ / PO for it is open; a draft or rejected MR may be cancelled, an approved one too
    // while nothing is issued to it and no RFQ / PO for it is open (the current app; SAP: a requisition deleted
    // before it is ordered)
    this.types.register({
      type: MR,
      label: 'MR',
      // As the current app's MR page and activity: its readers, its approvers and the buyers
      readRights: ['materialRequisition_read', 'materialRequisition_approve', 'rfq_read'],
      numberPattern: 'MR-{YYYY}-{####}',
      lifecycle: MR_LIFECYCLE,
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Review', permission: 'materialRequisition_approve' }] },
    });
    // Purchase Requisitions: an MR's steps and lines, with their own number and one approval
    this.types.register({
      type: PRQ,
      label: 'Purchase Requisition',
      readRights: ['materialRequisition_read', 'materialRequisition_approve', 'rfq_read'],
      numberPattern: 'PRQ-{YYYY}-{####}',
      lifecycle: MR_LIFECYCLE,
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [{ label: 'Purchase approval', permission: 'materialRequisition_approve' }] },
    });
    // Stock transfers: draft → submitted (posted) → cancelled (reversed); a draft cancelled as it is
    this.types.register({
      type: TRF,
      label: 'Stock transfer',
      readRights: ['stock_read'],
      numberPattern: 'TRF-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['submitted', 'cancelled'],
        actions: {
          submit: { from: ['draft'], to: 'submitted', label: 'submit' },
          cancel: { from: ['draft', 'submitted'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Material issue slips: draft → issued → partly returned → returned (stock back from the floor; a return cancelled
    // goes back a step); cancelled while a draft, or issued with nothing back (its postings reversed)
    this.types.register({
      type: MI,
      label: 'Material issue',
      readRights: ['stock_read'],
      numberPattern: 'MI-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['issued', 'partially_returned', 'returned', 'cancelled'],
        actions: {
          issue: { from: ['draft'], to: 'issued', label: 'issue' },
          return_part: { from: ['issued'], to: 'partially_returned', label: 'record a return on' },
          return_all: { from: ['issued', 'partially_returned'], to: 'returned', label: 'record a return on' },
          unreturn_part: { from: ['returned'], to: 'partially_returned', label: 'cancel a return on' },
          unreturn_all: { from: ['partially_returned', 'returned'], to: 'issued', label: 'cancel a return on' },
          cancel: { from: ['draft', 'issued'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    // Records of a company with readers of their own (owner decision 2026-10-31): their history (GET
    // /admin/documents/:id/changes, the Audit Logs' GET /admin/audit/documents/:id) for whoever reads them on their own
    // screens. A batch: stock_read for its company, or at a plant where it has a lot (stock there now or before, as
    // GET /admin/stock/batches/:id finds it); a reorder level, for the whole company: stock_read anywhere in it
    this.types.registerRecord({
      type: BATCH, label: 'Batch', readRights: [STOCK_READ],
      canRead: async (ctx, who, id) => {
        const res = await ctx.tx.execute<{ company_id: string; plant_ids: string[] }>(sql`
          select b.company_id, array(select distinct sb.plant_id from stock_balances sb where sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch) as plant_ids
          from stock_batches b where b.id = ${id}`);
        const batch = res.rows[0];
        return !!batch && (can(who, STOCK_READ, { companyId: batch.company_id })
          || batch.plant_ids.some((plantId) => can(who, STOCK_READ, { companyId: batch.company_id, plantId })));
      },
    });
    this.types.registerRecord({
      type: REORDER_RULE, label: 'Reorder level', readRights: [STOCK_READ],
      canRead: async (ctx, who, id) => {
        const res = await ctx.tx.execute<{ company_id: string }>(sql`select company_id from material_planning_policies where id = ${id}`);
        const companyId = res.rows[0]?.company_id;
        return !!companyId && who.grants.some((g) => (g.permission === STOCK_READ || g.permission === ALL) && (!g.companyId || g.companyId === companyId));
      },
    });
  }
}
