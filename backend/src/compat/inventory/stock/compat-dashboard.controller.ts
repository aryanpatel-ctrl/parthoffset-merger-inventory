import { Get } from '@nestjs/common';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { documents, grns, items, materialRequisitions, stockMovements } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { StockListsService } from '../../../modules/stock/stock-lists.service';
import { MOVEMENT_TYPES } from '../../../modules/stock/domain/movement-types';
import { companiesWith, ReorderService } from '../../../modules/stock/reorder.service';
import { inScope, scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { read } from '../shared';
import { StockViewService } from './stock-view.service';

const STOCK_READ = 'stock_read';
const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * The inventory dashboard (the current app's GET /inventory/dashboard, topbar InventoryDashboard.jsx), from the
 * platform's stock, lists and reorder levels, within the plants the user reads stock at (stock_read; the current app
 * asked inventoryDashboard_read or inventoryStock_read: the platform has no dashboard right of its own for it):
 *   stockSummary { totalValue, uniqueProducts }, pendingApprovals { materialRequisitions, purchaseOrders (none: the
 *   platform has no PO approval), stockAdjustments, total }, recentTransactions (the last 10 stock movements),
 *   lowStockCount (the reorder levels' count), stockByCategory (value by item type, with its share), todayActivity
 *   { grnsCreated, issuesCreated (stock issued to MRs), totalTransactions }, grnsPendingQC { total, draft }.
 *   The current app's monthlyTrend and jobWorkInProcess the screen does not read: left out.
 */
@CompatController('inventory/dashboard')
export class CompatInventoryDashboardController {
  constructor(
    private readonly db: DbService,
    private readonly view: StockViewService,
    private readonly lists: StockListsService,
    private readonly reorder: ReorderService,
  ) {}

  @Get()
  @RequirePermission(STOCK_READ)
  async get(@Auth() who: Principal) {
    const data = await read(this.db, who, async (ctx) => {
      const scope = scopeOfAny(who, [STOCK_READ]);
      const { lots } = await this.view.lots(ctx, scope);
      const live = lots.filter((l) => l.quantity > 1e-9);
      const totalValue = r2(live.reduce((t, l) => t + (l.value || 0), 0));
      const byType = new Map<string, { value: number; quantity: number; count: number }>();
      for (const l of live) {
        const t = byType.get(l.itemType) ?? { value: 0, quantity: 0, count: 0 };
        t.value += l.value || 0; t.quantity += l.quantity; t.count += 1;
        byType.set(l.itemType, t);
      }
      const stockByCategory = [...byType.entries()].map(([category, t]) => ({ category, value: r2(t.value), quantity: r2(t.quantity), count: t.count, percentage: totalValue > 0 ? r2((t.value / totalValue) * 100) : 0 }))
        .sort((a, b) => b.value - a.value);

      const mrPending = await this.lists.mrs(ctx, { status: 'pending_approval', deleted: 'exclude' }, scope, { page: 1, limit: 1, offset: 0 });
      const adjPending = await this.lists.adjustments(ctx, { status: 'pending_approval' }, scope, { page: 1, limit: 1, offset: 0 });
      // Purchase Requisitions wait for their one approval on Material Planning, apart from the MRs of Inventory › Review
      const [prq] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(materialRequisitions).innerJoin(documents, eq(documents.id, materialRequisitions.id))
        .where(and(inScope(scope, materialRequisitions.companyId, materialRequisitions.plantId), eq(documents.docType, 'PRQ'), eq(documents.status, 'pending_approval')));
      const pendingApprovals = { materialRequisitions: mrPending.pagination.total, purchaseRequisitions: prq.n, purchaseOrders: 0, stockAdjustments: adjPending.pagination.total };

      const recent = await ctx.tx.select({
        id: stockMovements.id, number: documents.number, movementType: stockMovements.movementType, quantity: stockMovements.quantity, uom: items.stockUom, itemName: items.name, at: stockMovements.moment,
      }).from(stockMovements).innerJoin(items, eq(items.id, stockMovements.itemId)).leftJoin(documents, eq(documents.id, stockMovements.materialDocId))
        .where(inScope(scope, stockMovements.companyId, stockMovements.plantId)).orderBy(desc(stockMovements.moment)).limit(10);

      // Today: from midnight on each company's own clock (its time zone), not the server's
      const since = (companyId: unknown) => sql`(select ((now() at time zone c.time_zone)::date)::timestamp at time zone c.time_zone from companies c where c.id = ${companyId})`;
      const grnToday = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(grns).innerJoin(documents, eq(documents.id, grns.id))
        .where(and(inScope(scope, grns.companyId, grns.plantId), gte(documents.createdAt, since(grns.companyId))));
      const moves = await ctx.tx.select({ type: stockMovements.movementType, n: sql<number>`count(distinct ${stockMovements.materialDocId})::int` }).from(stockMovements)
        .where(and(inScope(scope, stockMovements.companyId, stockMovements.plantId), gte(stockMovements.moment, since(stockMovements.companyId)))).groupBy(stockMovements.movementType);
      const grnCounts = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(grns).innerJoin(documents, eq(documents.id, grns.id))
        .where(and(inScope(scope, grns.companyId, grns.plantId), inArray(documents.status, ['draft', 'sent_to_qc']))).groupBy(documents.status);
      const countOf = (s: string) => grnCounts.find((g) => g.status === s)?.n ?? 0;

      return {
        stockSummary: { totalValue, uniqueProducts: new Set(live.map((l) => l.itemId)).size },
        pendingApprovals: { ...pendingApprovals, total: pendingApprovals.materialRequisitions + pendingApprovals.purchaseRequisitions + pendingApprovals.stockAdjustments },
        recentTransactions: recent.map((m) => ({
          _id: m.id, transactionId: m.number, transactionType: m.movementType, type: Number(m.quantity) >= 0 ? 'in' : 'out', itemName: m.itemName,
          quantity: Math.abs(Number(m.quantity)), unit: m.uom, transactionDate: m.at,
        })),
        lowStockCount: await this.reorder.count(ctx, companiesWith(who, [STOCK_READ])),
        stockByCategory,
        todayActivity: {
          grnsCreated: grnToday[0]?.n ?? 0,
          // Stock given out to be used (an issue, an issue to a job), never a return from production
          issuesCreated: moves.filter((m) => MOVEMENT_TYPES[m.type]?.issues).reduce((t, m) => t + m.n, 0),
          totalTransactions: moves.reduce((t, m) => t + m.n, 0),
        },
        grnsPendingQC: { total: countOf('sent_to_qc'), draft: countOf('draft') },
      };
    });
    return oldOk('Dashboard data retrieved successfully', mongoIds(data));
  }
}
