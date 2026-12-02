import { mongoIds } from '../../compat-shapes';
import { HistoryRow, oldActivity } from '../receiving/old-receiving';
import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { assertCan, Principal } from '../../../core/authz/authz';
import { WorkflowService } from '../../../core/workflow/workflow.service';
import { Ctx, DbService } from '../../../db/db.service';
import { changeLog, documents, materialIssues, stockAdjustments, storageLocations } from '../../../db/schema';
import { DomainError } from '../../../core/domain-error';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { StockListsService } from '../../../modules/stock/stock-lists.service';
import { AdjustmentInput, AdjustmentLineInput, StockAdjustmentService } from '../../../modules/stock/stock-adjustment.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, OldStatus, oldOk } from '../../compat-http';
import { LEGACY_ID, platformId } from '../../compat-ids';
import { dayOf, defaultOrg, idIn, itemRows, L, pageOf, people, person, read, refId, resolveItem, run } from '../shared';
import { adjustmentActivity, ChangeEntry, oldAdjustment, PlatformAdjustment } from './old-stock';
import { StockViewService } from './stock-view.service';

const READ = 'stockAdjustment_read';
const NOT_FOUND = 'Stock adjustment not found';
const text = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

/** The workflow's own-document refusal in the current app's words (stockAdjustment.service.js approve, S5b) */
const ownWords = (e: unknown) => {
  const m = e instanceof DomainError ? /^(\S+) is your own: deciding it needs the right stockAdjustment_approve_own$/.exec(e.message) : null;
  return m ? new CompatError(403, `You created ${m[1]}: only a role with 'Approve own adjustment' may approve it. Ask another approver, or log in as one.`) : e;
};

/**
 * Stock adjustments (backend routes/stockAdjustment.routes.js) on the platform's StockAdjustmentService and approval
 * workflow: the list and its counts, one adjustment (in the current app's shape: oldAdjustment), create and edit a
 * draft (the form's lines: a stock row picked, or an item, bin and batch typed; signed quantities in the stock unit),
 * submit, approve / reject, post, cancel, delete (a draft: cancelled with the reason, the platform keeps every
 * document). The platform approves every adjustment through its workflow: there is no value below which one is
 * approved by itself (the current app's adjustment_approval_threshold). Amend makes a corrected draft of a cancelled
 * one. Refusals the platform answers 409 are the current app's 400 (ApiError.badRequest).
 */
@CompatController('inventory/adjustments')
export class CompatAdjustmentsController {
  constructor(
    private readonly db: DbService,
    private readonly adjustments: StockAdjustmentService,
    private readonly lists: StockListsService,
    private readonly workflow: WorkflowService,
    private readonly audit: AuditService,
    private readonly items: ItemsService,
    private readonly view: StockViewService,
  ) {}

  /** The adjustment in the current app's shape (one read of each lookup) */
  async old(ctx: Ctx, id: string) {
    const adj = (await this.adjustments.get(ctx, id)) as PlatformAdjustment;
    const [approvals, doc, cancelled, itemInfo, locs] = await Promise.all([
      this.workflow.history(ctx, id),
      ctx.tx.select({ createdAt: documents.createdAt, updatedAt: documents.updatedAt }).from(documents).where(eq(documents.id, id)).then((r) => r[0] ?? null),
      ctx.tx.select({ reason: changeLog.reason }).from(changeLog).where(and(eq(changeLog.docId, id), eq(changeLog.action, 'cancel'))).then((r) => r[r.length - 1]?.reason ?? null),
      itemRows(ctx, adj.lines.map((l) => l.itemId)),
      adj.lines.length ? ctx.tx.select({ id: storageLocations.id, code: storageLocations.code }).from(storageLocations).where(inArray(storageLocations.id, [...new Set(adj.lines.map((l) => l.storageLocationId))])) : Promise.resolve([]),
    ]);
    const deciders = approvals.flatMap((a) => a.decisions.map((d) => d.userId));
    const names = await people(ctx, [adj.createdBy, adj.postedBy, adj.submittedBy, ...deciders]);
    return oldAdjustment(adj, {
      person: (uid) => person(names, uid), approvals, cancelReason: cancelled, doc,
      items: new Map([...itemInfo].map(([k, v]) => [k, { code: v.code, itemType: v.itemType }])), locations: new Map(locs.map((l) => [l.id, { code: l.code }])),
    });
  }

  private async idOf(ctx: Ctx, id: string) {
    return platformId(ctx.tx, stockAdjustments, id, NOT_FOUND);
  }

  /** The form's body as the platform's input: lines from a picked stock row, or an item + bin + batch typed */
  private async input(ctx: Ctx, body: Record<string, unknown>, existingPlantId?: string): Promise<AdjustmentInput> {
    if (body.inventoryAudit) throw new CompatError(400, 'A stock count\'s adjustment is made by its stock count, not on this form');
    const out: AdjustmentInput = {};
    if (body.adjustmentType !== undefined) out.adjustmentType = text(body.adjustmentType) || undefined;
    if (body.reasonCode !== undefined) out.reasonCode = text(body.reasonCode) || undefined;
    if (body.reasonDescription !== undefined) out.reasonText = (body.reasonDescription as string | null) ?? null;
    if (body.remarks !== undefined) out.remarks = (body.remarks as string | null) ?? null;
    if (body.adjustmentDate !== undefined) out.postingDate = dayOf(body.adjustmentDate);
    let plantId = existingPlantId;
    if (Array.isArray(body.items)) {
      const lines: AdjustmentLineInput[] = [];
      for (const [i, raw] of (body.items as Record<string, unknown>[]).entries()) {
        const at = `Line ${i + 1}`;
        const l = raw || {};
        const stockId = refId(l.inventoryStock) ?? refId(l.stock);
        let key: { itemId: string; storageLocationId: string; batch: string; stockType: string };
        if (stockId) {
          const lot = await this.view.findLot(ctx, stockId);
          if (!lot) throw new CompatError(404, `${at}: stock row not found`);
          key = lot;
        } else {
          key = {
            // Only an item of the master (masters first): a typed name no item has is refused, never made here
            itemId: await resolveItem(ctx, this.items, l, { at }),
            storageLocationId: await idIn(ctx.tx, storageLocations, l.location, `${at}: storage location not found`),
            batch: text(l.batchNumber).trim(),
            stockType: 'unrestricted',
          };
        }
        const qty = Number(l.adjustmentQty ?? l.adjustmentQuantity);
        const rate = l.rate === undefined || l.rate === null || l.rate === '' ? null : Number(l.rate);
        lines.push({ ...key, quantity: qty, uom: text(l.unit) || undefined, rate, remarks: (l.remarks as string | null) ?? null });
      }
      out.lines = lines;
      if (!plantId) {
        const first = lines[0]?.storageLocationId;
        const [loc] = first ? await ctx.tx.select({ plantId: storageLocations.plantId }).from(storageLocations).where(eq(storageLocations.id, first)) : [];
        plantId = loc?.plantId;
      }
    }
    if (!existingPlantId) out.plantId = plantId ?? (await defaultOrg(ctx)).plantId;
    return out;
  }

  /** The list: ?adjustmentStatus (csv), search, reasonCode, adjustmentType, fromDate, toDate, page, limit */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const page = await read(this.db, who, async (ctx) => pageOf(q, async (p, limit) => {
      const got = await this.lists.adjustments(ctx, this.listQuery(q, { page: String(p), limit: String(limit) }), scopeOfAny(who, [READ]), { page: p, limit, offset: (p - 1) * limit });
      const data = [];
      for (const row of got.data) data.push(await this.old(ctx, row.id));
      return { data, pagination: got.pagination };
    }));
    return oldOk('Stock adjustments retrieved successfully', page);
  }

  private listQuery(q: Record<string, unknown>, paging: { page?: string; limit?: string } = {}) {
    const status = text(q.adjustmentStatus) || text(q.status);
    return {
      status: status && status !== 'all' ? status : undefined, q: text(q.search) || undefined, reasonCode: text(q.reasonCode) || undefined,
      adjustmentType: text(q.adjustmentType) || undefined, fromDate: text(q.fromDate) || undefined, toDate: text(q.toDate) || undefined, ...paging,
    };
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const counts = await read(this.db, who, (ctx) => this.lists.adjustmentCounts(ctx, { ...this.listQuery(q), status: undefined }, scopeOfAny(who, [READ])));
    return oldOk('Stock adjustment counts', counts);
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock adjustment retrieved successfully', await read(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      const adj = await this.adjustments.get(ctx, adjId);
      assertCan(who, READ, { companyId: adj.companyId, plantId: adj.plantId }, 'see this stock adjustment');
      return this.old(ctx, adjId);
    }));
  }

  @Post()
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_create')
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Stock adjustment created successfully', await run(this.db, who, async (ctx) => {
      const made = await this.adjustments.create(ctx, await this.input(ctx, body || {}), who);
      return this.old(ctx, made.id);
    }));
  }

  @Put(':id')
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Stock adjustment updated successfully', await run(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      const adj = await this.adjustments.get(ctx, adjId);
      await this.adjustments.update(ctx, adjId, await this.input(ctx, body || {}, adj.plantId), who);
      return this.old(ctx, adjId);
    }));
  }

  /** The list's Delete (?reason=): only a draft, cancelled with the reason (the platform keeps every document) */
  @Delete(':id')
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_update')
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason?: string, @Body() body?: { reason?: string }) {
    return oldOk('Stock adjustment deleted successfully', await run(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      const adj = await this.adjustments.get(ctx, adjId);
      if (adj.status !== 'draft') throw new CompatError(400, 'Only draft adjustments can be deleted');
      await this.adjustments.cancel(ctx, adjId, text(reason) || text(body?.reason) || 'No reason provided', who);
      return this.old(ctx, adjId);
    }));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_update')
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock adjustment submitted for approval', await run(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      await this.adjustments.submit(ctx, adjId, who);
      return this.old(ctx, adjId);
    }));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_approve')
  async approve(@Auth() who: Principal, @Param('id') id: string, @Body() body: { comment?: string; comments?: string }) {
    return oldOk('Stock adjustment approved successfully', await run(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      await this.adjustments.decide(ctx, who, adjId, 'approve', body?.comment ?? body?.comments).catch((e) => { throw ownWords(e); });
      return this.old(ctx, adjId);
    }));
  }

  @Post(':id/reject')
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_approve')
  async reject(@Auth() who: Principal, @Param('id') id: string, @Body() body: { reason?: string; rejectionReason?: string }) {
    return oldOk('Stock adjustment rejected', await run(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      await this.adjustments.decide(ctx, who, adjId, 'reject', body?.reason ?? body?.rejectionReason).catch((e) => { throw ownWords(e); });
      return this.old(ctx, adjId);
    }));
  }

  @Post(':id/post')
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_post')
  async post(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock adjustment posted to inventory', await run(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      await this.adjustments.post(ctx, adjId, who);
      return this.old(ctx, adjId);
    }));
  }

  /** A posted one also needs stockAdjustment_post (the platform's service checks it: its movements are reversed) */
  @Post(':id/cancel')
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  @RequirePermission('stockAdjustment_update')
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: { reason?: string }) {
    const { adj, wasPosted } = await run(this.db, who, async (ctx) => {
      const adjId = await this.idOf(ctx, id);
      const before = await this.adjustments.get(ctx, adjId);
      await this.adjustments.cancel(ctx, adjId, body?.reason || '', who);
      return { adj: await this.old(ctx, adjId), wasPosted: before.status === 'posted' };
    });
    return oldOk(wasPosted ? `${adj.adjustmentNumber} cancelled: its stock movements were reversed (1 ledger reversal).` : 'Stock adjustment cancelled', adj);
  }

  /** A cancelled adjustment amended into a new draft (the platform numbers it from its range) */
  @Post(':id/amend')
  @OldStatus({ 409: 400, 422: 400 })
  @RequirePermission('stockAdjustment_create')
  async amend(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock adjustment amended', await run(this.db, who, async (ctx) => {
      const made = await this.adjustments.amend(ctx, await this.idOf(ctx, id), who);
      return this.old(ctx, made.id);
    }));
  }
}

/**
 * The Cancelled Records report's stock adjustments (modules/reports/pages/CancelledRecords.jsx): the current app's
 * soft-deleted ones, which it can bring back. The platform deletes no document (a deleted draft is cancelled, with
 * its history) and brings none back, so there is none to list or revoke.
 */
@CompatController('inventory/stock-adjustment')
export class CompatCancelledAdjustmentsController {
  @Get()
  @RequirePermission(READ)
  async list(@Query() q: Record<string, unknown>) {
    const limit = Math.max(1, Math.floor(Number(q.limit) || 10));
    return oldOk('Stock adjustments retrieved successfully', { data: [], pagination: { total: 0, page: Math.max(1, Math.floor(Number(q.page) || 1)), limit, totalPages: 0, hasNextPage: false, hasPrevPage: Number(q.page) > 1 } });
  }

  @Put(':id')
  @RequirePermission('stockAdjustment_update')
  async revoke() {
    throw new CompatError(400, 'Bringing back a deleted stock adjustment is not on the platform: the platform keeps every adjustment (a deleted draft is cancelled)');
  }
}

/**
 * The activity timelines of stock adjustments and material issues (shared/doc/ActivityFeed.jsx: GET
 * /inventory/activity/<docType>/<id>, the current app's activity.service), as other areas add theirs under the same
 * path. An adjustment's: its change log and approvals; a material issue slip's: its change log.
 */
@CompatController('inventory/activity')
export class CompatStockActivityController {
  constructor(private readonly db: DbService, private readonly adjustments: StockAdjustmentService, private readonly audit: AuditService) {}

  @Get('adjustment/:docId')
  @RequirePermission(READ)
  async adjustment(@Auth() who: Principal, @Param('docId') docId: string) {
    if (!LEGACY_ID.test(String(docId)) && !/^[0-9a-f-]{36}$/i.test(String(docId))) throw new CompatError(400, 'Invalid document id');
    return oldOk('Activity retrieved successfully', await read(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, stockAdjustments, docId, 'Stock Adjustment not found');
      const adj = (await this.adjustments.get(ctx, id)) as PlatformAdjustment;
      assertCan(who, READ, { companyId: adj.companyId, plantId: adj.plantId }, 'see this stock adjustment');
      const log = (await this.audit.history(ctx, id)) as ChangeEntry[];
      const names = await people(ctx, log.map((e) => e.userId));
      return adjustmentActivity(adj, log, (uid) => person(names, uid), L(id) as string);
    }));
  }

  /** A material issue slip's: its change log, in the current app's words (issued, part returned, all returned, cancelled) */
  @Get('issue/:docId')
  @RequirePermission('stock_read')
  async issue(@Auth() who: Principal, @Param('docId') docId: string) {
    if (!LEGACY_ID.test(String(docId)) && !/^[0-9a-f-]{36}$/i.test(String(docId))) throw new CompatError(400, 'Invalid document id');
    return oldOk('Activity retrieved successfully', await read(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, materialIssues, docId, 'Material Issue not found');
      // Only a slip of a company and plant the user reads stock at, as the slip itself
      const [slip] = await ctx.tx.select({ companyId: materialIssues.companyId, plantId: materialIssues.plantId }).from(materialIssues).where(eq(materialIssues.id, id)).limit(1);
      if (!slip) throw new CompatError(404, 'Material Issue not found');
      assertCan(who, 'stock_read', { companyId: slip.companyId, plantId: slip.plantId }, 'see this material issue');
      const history = (await this.audit.history(ctx, id)) as HistoryRow[];
      return mongoIds(oldActivity('issue', id, history, await people(ctx, history.map((h) => h.userId))));
    }));
  }
}
