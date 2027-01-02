import { itemChoices } from '../item-choices';
import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Principal, scopesFor } from '../../../core/authz/authz';
import type { Ctx } from '../../../db/db.service';
import { BatchQualityService } from '../../../modules/stock/batch-quality.service';
import { BatchTraceService, TraceDoc, TraceLine } from '../../../modules/reports/batch-trace.service';
import { isManufacturingPlace } from '../../../core/org/location-kinds';
import { OrgService } from '../../../core/org/org.service';
import { DbService } from '../../../db/db.service';
import { documents, itemGroups, items, storageLocations } from '../../../db/schema';
import { itemIdsIn } from '../../../modules/masters/item-groups.service';
import { Auth, RequirePermission, SignedIn } from '../../../modules/auth/auth.guard';
import { ProjectedStockService } from '../../../modules/stock/projected-stock.service';
import { PurchaseReturnService } from '../../../modules/receiving/purchase-return.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { LEDGER_CHECK_READ, StockReportsService } from '../../../modules/reports/stock-reports.service';
import { pushTo } from '../../../common/collections';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { LEGACY_ID, platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { defaultOrg, idIn, itemByName, L, optionalIdIn, people, person, read, run } from '../shared';
import { lotIdOf } from './lot-id';
import {
  matches, oldItemLot, oldItemRow, oldLocation, oldMovementType, oldSectionRow, oldStockRow, pageOfRows, REFERENCE_TYPE, round2, round3, sectionOfLot, ViewLot,
} from './old-stock';
import { StockSection, stockSectionOf } from '../../../modules/masters/domain/item-types';
import { StockViewService } from './stock-view.service';
import { HeldInService } from '../../../modules/stock/held-in.service';
import { paperSpecs } from '../../../modules/inventory-desk/item-views';

const STOCK_READ = 'stock_read';

/** A document a trace names, with its id in the current app's form */
const traceDoc = (d: TraceDoc | { id: string | null; type: string | null; number: string | null } | null) => (d?.id ? { _id: L(d.id), type: d.type, number: d.number } : null);
/** A trace line with its ids in the current app's form */
const traceLine = (l: TraceLine) => ({
  ...l, document: traceDoc(l.document), purchaseOrder: traceDoc(l.purchaseOrder), requisition: traceDoc(l.requisition), job: traceDoc(l.job),
  supplier: l.supplier ? { _id: L(l.supplier.id), name: l.supplier.name } : null,
  order: traceDoc(l.order), client: l.client ? { _id: L(l.client.id), name: l.client.name } : null,
});
const NO_STOCK_EVER = 'No stock has ever been recorded for this item.';
const text = (v: unknown) => (typeof v === 'string' ? v : '');
/** The Stock Balance section asked for: Store Inventory, Floor Inventory, or (none) the whole item */
const sectionAsked = (v: unknown): StockSection | undefined => (text(v) ? stockSectionOf(text(v)) : undefined);
const days = (since: Date | null) => (since ? Math.floor((Date.now() - since.getTime()) / 864e5) : null);
/**
 * Low stock on the Stock Balance (its tile and its tab, one test): an item with a minimum whose usable stock on hand is
 * at or below it, none left included. On hand only: the Low stock list (ReorderService) also counts what is coming
 */
const isLowRow = (r: { minLevel: number; allQuantity: number }) => r.minLevel > 0 && r.allQuantity <= r.minLevel + 1e-9;

/**
 * Stock as the current screens read it (backend routes/stock.routes.js), from the platform's lots and ledger: the
 * stock rows (one per lot, with each item's reservation shared over its usable lots and itemTotal), one row, an
 * item's rows, the Stock Balance (one row per item) and its KPIs, the item page (lots, holders, what is coming in,
 * every movement), quarantine (held lots with their source and the returns holding them) and the daily ledger check.
 * Quality-inspection stock (a GRN in QC) is not a stock row here: the current app has none for goods not through QC.
 * Rights: the platform's stock_read (the current app's inventoryStock_read), every company and plant the user holds it at.
 */
@CompatController('inventory/stock')
export class CompatStockController {
  constructor(
    private readonly db: DbService,
    private readonly view: StockViewService,
    private readonly reports: StockReportsService,
    private readonly returns: PurchaseReturnService,
    private readonly projected: ProjectedStockService,
    private readonly batchQuality: BatchQualityService,
    private readonly trace: BatchTraceService,
    private readonly heldIn: HeldInService,
  ) {}

  /**
   * The batch of a lot as the item page names it (the owner's list 2026-10-26: "Retest / Extend expiry with a QC
   * result"; the backend had it, no screen did): its item (master id, or "~" + name, as the page's address), the lot's
   * bin (its plant) and its batch
   */
  private async batchOf(ctx: Ctx, b: { itemType?: string; ref?: string; location?: string; batch?: string }) {
    const itemId = await this.itemOf(ctx, b?.itemType, b?.ref);
    const locationId = await idIn(ctx.tx, storageLocations, b?.location, 'Bin not found');
    const [loc] = await ctx.tx.select({ plantId: storageLocations.plantId }).from(storageLocations).where(eq(storageLocations.id, locationId)).limit(1);
    const batch = String(b?.batch ?? '').trim();
    if (!batch) throw new CompatError(400, 'This lot has no batch: only a batch is retested or has its expiry extended');
    return { plantId: loc.plantId, itemId, batch };
  }

  /** The item as the item page names it: its master id (24 hex), or "~" + its name */
  private async itemOf(ctx: Ctx, itemType: unknown, ref: unknown) {
    let raw = String(ref ?? '');
    try { raw = decodeURIComponent(raw); } catch { /* a name with % in it */ }
    const itemId = LEGACY_ID.test(raw) || /^[0-9a-f-]{36}$/i.test(raw)
      ? await platformId(ctx.tx, items, raw, 'Item not found')
      : (await itemByName(ctx, String(itemType ?? ''), raw.replace(/^~/, '').replace(/\s+/g, ' ').trim()))?.id;
    if (!itemId) throw new CompatError(404, 'Item not found');
    return itemId;
  }

  /**
   * Batch trace (gap 2 of the inventory fit-gap, 2026-11-03; the reports module's BatchTraceService): the batches and
   * jobs a text names (our batch, the supplier's batch, a GRN number, a Job Card number)
   */
  @Get('batch-trace/search')
  @RequirePermission(STOCK_READ)
  async batchTraceSearch(@Auth() who: Principal, @Query('q') q: string) {
    const found = await read(this.db, who, (ctx) => this.trace.search(ctx, scopeOfAny(who, [STOCK_READ]), q));
    return oldOk('Batches and jobs found', {
      batches: found.batches.map(({ itemId, ...b }) => ({ ...b, item: L(itemId) })),
      jobs: found.jobs.map((j) => ({ _id: L(j.id), type: j.type, number: j.number })),
    });
  }

  /** Backward from a job (its id, 24 hex): the batches its MRs were issued and where each came from */
  @Get('batch-trace/job/:id')
  @RequirePermission(STOCK_READ)
  async batchTraceJob(@Auth() who: Principal, @Param('id') id: string) {
    const data = await read(this.db, who, async (ctx) => {
      const used = await this.trace.job(ctx, scopeOfAny(who, [STOCK_READ]), await platformId(ctx.tx, documents, id, 'Job not found'));
      return {
        job: traceDoc(used.job),
        materials: used.materials.map(({ itemId, origin, ...m }) => ({ ...m, item: L(itemId), origin: origin.map(traceLine) })),
      };
    });
    return oldOk('Materials of the job', data);
  }

  /** One batch traced both ways: ?itemType, ref (the item page's), batch */
  @Get('batch-trace')
  @RequirePermission(STOCK_READ)
  async batchTrace(@Auth() who: Principal, @Query() q: { itemType?: string; ref?: string; batch?: string }) {
    const data = await read(this.db, who, async (ctx) => {
      const t = await this.trace.trace(ctx, scopeOfAny(who, [STOCK_READ]), await this.itemOf(ctx, q.itemType, q.ref), String(q.batch ?? ''));
      const names = await people(ctx, t.movements.map((m) => m.by));
      return {
        item: { _id: L(t.item.id), itemType: t.item.itemType, itemName: t.item.name, unit: t.item.uom }, batch: t.batch, cut: t.cut,
        batches: t.batches.map((b) => ({
          ...b, cameFrom: b.cameFrom.map(traceLine), wentTo: b.wentTo.map(traceLine),
          now: b.now.map((n) => ({ location: { _id: L(n.storageLocationId), name: n.location }, plant: L(n.plantId), stockType: n.stockType, quantity: n.quantity })),
        })),
        movements: t.movements.map((m) => ({
          _id: L(m.id), at: m.at ? new Date(m.at).toISOString() : null, postingDate: m.postingDate, movementType: m.movementType, stockType: m.stockType, quantity: m.quantity,
          location: { _id: L(m.storageLocationId), name: m.location }, document: traceDoc(m.document), reference: traceDoc(m.reference), otherBatch: m.otherBatch,
          isReversal: !!m.reversalOf, reason: m.reason ?? '', by: person(names, m.by)?.name ?? '',
        })),
      };
    });
    return oldOk('Batch trace', data);
  }

  /** A batch retested by QC: pass (a new expiry date; a batch a failed retest blocked is released) or fail (blocked) */
  @Post('batch/retest')
  @HttpCode(200)
  @RequirePermission('grn_qc')
  async retest(@Auth() who: Principal, @Body() b: { itemType?: string; ref?: string; location?: string; batch?: string; result?: string; newExpiryDate?: string | null; inspectedOn?: string | null; notes?: string | null }) {
    return oldOk('Batch retested', await run(this.db, who, async (ctx) => this.batchQuality.retest(ctx, who, {
      ...(await this.batchOf(ctx, b)), result: b?.result, newExpiryDate: b?.newExpiryDate ?? null, inspectedOn: b?.inspectedOn ?? null, notes: b?.notes ?? null,
    })));
  }

  /** A batch's expiry extended by QC, with the reason and the QC result */
  @Post('batch/extend-expiry')
  @HttpCode(200)
  @RequirePermission('grn_qc')
  async extendExpiry(@Auth() who: Principal, @Body() b: { itemType?: string; ref?: string; location?: string; batch?: string; newExpiryDate?: string | null; reason?: string | null; qcResult?: string | null; inspectedOn?: string | null }) {
    return oldOk('Expiry extended', await run(this.db, who, async (ctx) => this.batchQuality.extendExpiry(ctx, who, {
      ...(await this.batchOf(ctx, b)), newExpiryDate: b?.newExpiryDate ?? null, reason: b?.reason ?? null, qcResult: b?.qcResult ?? null, inspectedOn: b?.inspectedOn ?? null,
    })));
  }

  /** An item group's branch or a template asked of a list (?itemGroup=, ?template=: its variants; report 2026-12-01): its items, or null */
  private async itemsAsked(ctx: Ctx, q: Record<string, unknown>) {
    return itemIdsIn(ctx, {
      groupId: await optionalIdIn(ctx.tx, itemGroups, text(q.itemGroup) || null, 'Item group not found'),
      templateId: await optionalIdIn(ctx.tx, items, text(q.template) || null, 'Template not found'),
    });
  }

  /** Stock rows: ?search (item name, code, batch), itemType, itemGroup (its branch), template (its variants), zero=hide, location (a bin), page, limit (default 10) */
  @Get()
  @RequirePermission(STOCK_READ)
  async list(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const page = await read(this.db, who, async (ctx) => {
      const location = await optionalIdIn(ctx.tx, storageLocations, text(q.location) || null, 'Location not found');
      const only = await this.itemsAsked(ctx, q);
      const { lots, allocations } = await this.view.lots(ctx, scopesFor(who, STOCK_READ), { storageLocationId: location ?? undefined });
      // itemTotal: the item over every bin (the lots read here, unless only one bin was asked for)
      const totals = await this.itemTotals(ctx, who, lots, !location);
      const itemType = text(q.itemType);
      const chosen = lots
        .filter((l) => !itemType || itemType === 'all' || l.itemType === itemType)
        .filter((l) => !only || only.has(l.itemId))
        .filter((l) => matches({ itemName: l.itemName, itemCode: l.itemCode, batchNumber: l.batch }, ['itemName', 'itemCode', 'batchNumber'], text(q.search)));
      // The page first, then only its rows in the current app's shape (not every lot of the factory)
      const one = pageOfRows(chosen, q);
      const specs = await paperSpecs(ctx, one.data.map((l) => l.itemId));
      return { ...one, data: one.data.map((l) => ({ ...oldStockRow(l, { itemTotal: totals.get(l.itemId), holders: allocations.get(`${l.itemId}|${l.plantId}`)?.holders }), specification: specs.get(l.itemId) || null })) };
    });
    return oldOk('Stock entries fetched successfully', page);
  }

  /** Each item's quantity over all its lots (live ones), for itemTotal */
  private async itemTotals(ctx: Parameters<StockViewService['lots']>[0], who: Principal, lots: ViewLot[], complete: boolean) {
    const all = complete || !lots.length ? lots : (await this.view.lots(ctx, scopesFor(who, STOCK_READ), { itemIds: [...new Set(lots.map((l) => l.itemId))] })).lots;
    const out = new Map<string, number>();
    for (const l of all) out.set(l.itemId, round3((out.get(l.itemId) ?? 0) + l.quantity));
    return out;
  }

  /** Any item of the master, in stock or never yet: what a found or opening stock line may be (Stock Reconciliation) */
  @Get('all-items')
  @RequirePermission(STOCK_READ)
  async allItems(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    return oldOk('Items', await read(this.db, who, async (ctx) => mongoIds(await itemChoices(ctx, { q: text(q.search), limit: Number(q.limit) || undefined }))));
  }

  /** Stock Balance: one row per item. ?search, itemType, itemGroup (its branch), template (its variants), section (store or floor: that inventory only), zero=hide, low=1, sort, page, limit */
  @Get('items')
  @RequirePermission(STOCK_READ)
  async items(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const page = await read(this.db, who, async (ctx) => {
      const only = await this.itemsAsked(ctx, q);
      const rows = await this.itemRows(ctx, who, { itemType: text(q.itemType), withEmpty: text(q.zero) !== 'hide', section: sectionAsked(q.section), itemIds: only ? (only.size ? [...only] : ['00000000-0000-0000-0000-000000000000']) : undefined });
      let list = rows.filter((r) => matches(r, ['itemName', 'itemCode'], text(q.search)));
      if (text(q.zero) === 'hide') list = list.filter((r) => r.sectionTotal > 1e-9 || r.reserved > 1e-9);
      if (text(q.low) === '1' || text(q.low) === 'true') list = list.filter(isLowRow);
      const first = text(q.sort).split(',')[0] || 'itemName';
      const desc = first.startsWith('-');
      const field = first.replace(/^-/, '');
      const get = (r: (typeof list)[number]): string | number => {
        const v = field === 'reservedQty' ? r.reserved : field === 'availableQty' ? r.free : field === 'updatedAt' ? r.lastMovementAt : (r as Record<string, unknown>)[field];
        if (field === 'lastMovementAt' || field === 'updatedAt') return v ? new Date(String(v)).getTime() : 0;
        return typeof v === 'number' ? v : String(v ?? r.itemName).toLowerCase();
      };
      list.sort((a, b) => {
        const x = get(a); const y = get(b);
        const cmp = x < y ? -1 : x > y ? 1 : 0;
        return (desc ? -cmp : cmp) || a.itemName.toLowerCase().localeCompare(b.itemName.toLowerCase());
      });
      return pageOfRows(list, q);
    });
    return oldOk('Stock per item', page);
  }

  private async itemRows(ctx: Parameters<StockViewService['lots']>[0], who: Principal, f: { itemType?: string; withEmpty?: boolean; itemIds?: string[]; section?: StockSection }) {
    const scope = scopesFor(who, STOCK_READ);
    const { lots, allocations } = await this.view.lots(ctx, scope, { itemIds: f.itemIds });
    const type = f.itemType && f.itemType !== 'all' ? f.itemType : '';
    // Each item's lots grouped once (in the lots' order), not looked for over every lot per item
    const lotsOf = new Map<string, ViewLot[]>();
    for (const l of lots) if (!type || l.itemType === type) pushTo(lotsOf, l.itemId, l);
    const ids = [...lotsOf.keys()];
    if (f.withEmpty) {
      const asked = f.itemIds ? new Set(f.itemIds) : null;
      ids.push(...(await this.view.emptyItems(ctx, scope, type || undefined)).filter((id) => !lotsOf.has(id) && (!asked || asked.has(id))));
    }
    const facts = await this.view.itemFacts(ctx, ids, allocations);
    const known = ids.filter((id) => facts.has(id));
    const specs = await paperSpecs(ctx, known);
    const specOf = (id: string) => ({ specification: specs.get(id) || null });
    if (!f.section) return known.map((id) => ({ ...oldItemRow(facts.get(id)!, lotsOf.get(id) ?? []), ...specOf(id) }));
    const { section, withEmpty } = f;
    // A section lists the items standing in it; with the empty ones, the store's every item and the floor's its floor items
    const listed = known.filter((id) => (lotsOf.get(id) ?? []).some((l) => sectionOfLot(l) === section) || (withEmpty && (section === 'store' || facts.get(id)!.stockSection === 'floor')));
    return listed.map((id) => ({ ...oldSectionRow(facts.get(id)!, lotsOf.get(id) ?? [], section, (plantId) => allocations.get(`${id}|${plantId}`)?.holders ?? []), ...specOf(id) }));
  }

  /**
   * Each item's stock per warehouse (owner 2026-12-02: the Job Sheet's paper popup shows where each paper stands): one
   * row per item with its usable lots summed by storage location (quantity, held for jobs, free), and the item's totals.
   * ?itemType (paper, ink …). Items with no stock are not listed
   */
  @Get('by-location')
  @RequirePermission(STOCK_READ)
  async byLocation(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const data = await read(this.db, who, async (ctx) => {
      const { lots } = await this.view.lots(ctx, scopesFor(who, STOCK_READ), {});
      const type = text(q.itemType);
      const out = new Map<string, { itemCode: string; itemName: string; uom: string; quantity: number; reserved: number; free: number; locations: Map<string, { name: string; code: string; plant: string; quantity: number; reserved: number; free: number; held: number }> }>();
      for (const l of lots) {
        if (type && type !== 'all' && l.itemType !== type) continue;
        if (l.quantity <= 1e-9) continue;
        const row = out.get(l.itemId) ?? { itemCode: l.itemCode, itemName: l.itemName, uom: l.uom, quantity: 0, reserved: 0, free: 0, locations: new Map() };
        const at = row.locations.get(l.storageLocationId) ?? { name: l.locationName, code: l.locationCode, plant: l.plantName, quantity: 0, reserved: 0, free: 0, held: 0 };
        // A lot in QC, on hold or expired counts where it stands, but is neither held for a job nor free
        const usable = l.state === 'usable';
        at.quantity = round3(at.quantity + l.quantity);
        at.reserved = round3(at.reserved + (usable ? l.reserved : 0));
        at.free = round3(at.free + (usable ? l.available : 0));
        at.held = round3(at.held + (usable ? 0 : l.quantity));
        row.locations.set(l.storageLocationId, at);
        row.quantity = round3(row.quantity + l.quantity);
        row.reserved = round3(row.reserved + (usable ? l.reserved : 0));
        row.free = round3(row.free + (usable ? l.available : 0));
        out.set(l.itemId, row);
      }
      return [...out.values()].map((r) => ({ ...r, locations: [...r.locations.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name)) }));
    });
    return oldOk('Stock per warehouse', data);
  }

  /** The item page: ref is the item's id (24 hex) or ~ + its name (an older link) */
  @Get('items/:itemType/:ref')
  @RequirePermission(STOCK_READ)
  async item(@Auth() who: Principal, @Param('itemType') itemType: string, @Param('ref') ref: string) {
    const data = await read(this.db, who, async (ctx) => {
      let raw = String(ref || '');
      try { raw = decodeURIComponent(raw); } catch { /* a name with % in it is not an encoding */ }
      let itemId: string | null = null;
      if (LEGACY_ID.test(raw) || /^[0-9a-f-]{36}$/i.test(raw)) itemId = await platformId(ctx.tx, items, raw, NO_STOCK_EVER);
      else {
        const name = raw.replace(/^~/, '').replace(/\s+/g, ' ').trim();
        if (!name) throw new CompatError(400, 'Which item? Give its master id or its name.');
        itemId = (await itemByName(ctx, itemType, name))?.id ?? null;
      }
      if (!itemId) throw new CompatError(404, NO_STOCK_EVER);
      const moved = await ctx.tx.execute(sql`select 1 from stock_movements where item_id = ${itemId} limit 1`);
      if (!moved.rows.length) throw new CompatError(404, NO_STOCK_EVER);
      const scope = scopesFor(who, STOCK_READ);
      const { lots, allocations } = await this.view.lots(ctx, scope, { itemIds: [itemId], includeQc: true });
      const stockLots = lots.filter((l) => l.state !== 'in_qc');
      const facts = (await this.view.itemFacts(ctx, [itemId], allocations)).get(itemId)!;
      const summary = { ...oldItemRow(facts, stockLots), specification: (await paperSpecs(ctx, [itemId])).get(itemId) || null };
      const holders = facts.holders;
      const lines = await this.view.holderLines(ctx, holders.map((h) => h.lineId));
      // Where each hold sits (owner 2026-11-17, derived): its own received lots, then the free stock it would take
      const sits = await this.heldIn.of(ctx, [itemId], [...new Set(stockLots.map((l) => l.plantId))]);
      const lotOut = (p: { storageLocationId: string; locationName: string; batch: string; quantity: number; boughtFor: string | null }) => ({
        lotId: lotIdOf({ storageLocationId: p.storageLocationId, itemId: itemId as string, batch: p.batch, stockType: 'unrestricted' }), location: { _id: L(p.storageLocationId), name: p.locationName },
        batchNumber: p.batch, quantity: p.quantity, boughtFor: p.boughtFor,
      });
      const reservedFor = holders.map((h) => {
        const line = lines.get(h.lineId);
        const at = sits.get(h.lineId);
        return {
          mrId: L(h.mrId), requisitionNo: h.requisitionNo, mrStatus: line?.status ?? null, approvedAt: line?.decidedAt?.toISOString() ?? null, jobCardId: L(h.jobCardId ?? null), jobCardNo: h.jobCardNo ?? null,
          lineQty: line?.quantity ?? 0, issuedQty: line?.issued ?? 0, unit: facts.uom, reserved: h.reserved,
          heldIn: at ? { ownLots: at.own.map(lotOut), ownQty: at.ownQty, fromFree: { quantity: at.fromFree.quantity, likelyLots: at.fromFree.lots.map(lotOut) } } : null,
        };
      });
      // Coming in: open POs and RFQs (the projection's documents), receipts in quality inspection (their lots)
      const org = await defaultOrg(ctx);
      const p = (await this.projected.projectedFor(ctx, org.companyId, [itemId])).get(itemId);
      const inQc = lots.filter((l) => l.state === 'in_qc');
      const sources = await this.view.lastInflows(ctx, inQc);
      // Each open PO's supplier, delivery date and its lines of this item (ordered and received, stock units)
      const onPos = [...new Map([...(p?.docs.onOrder ?? []), ...(p?.docs.late ?? [])].map((d) => [d.docId, { docId: d.docId, number: d.number }])).values()];
      const qtyIn = (list: { docId: string; qty: number }[] | undefined, id: string) => list?.find((d) => d.docId === id)?.qty ?? 0;
      const poIds = onPos.map((d) => d.docId);
      const poFacts = new Map((poIds.length ? (await ctx.tx.execute<{ id: string; supplier: string; expected: string | null; ordered: string; received: string }>(sql`
        select po.id, s.name as supplier, min(coalesce(l.delivery_date, po.delivery_date))::text as expected, sum(l.quantity_stock) as ordered, sum(l.received_stock) as received
        from purchase_orders po join suppliers s on s.id = po.supplier_id join po_lines l on l.po_id = po.id and l.item_id = ${itemId} and l.status <> 'cancelled'
        where po.id in ${poIds} group by po.id, s.name, po.delivery_date`)).rows : []).map((r) => [r.id, r]));
      const comingIn = {
        purchaseOrders: onPos.map((d) => {
          const late = qtyIn(p?.docs.late, d.docId);
          const f = poFacts.get(d.docId);
          return { id: L(d.docId), number: d.number, status: null, supplier: f?.supplier ?? '', expected: f?.expected ?? null, ordered: f ? round3(Number(f.ordered)) : null, received: f ? round3(Number(f.received)) : null, inGrn: 0, pending: round3(qtyIn(p?.docs.onOrder, d.docId) + late), late };
        }),
        grns: inQc.map((l) => {
          const s = sources.get(l.lotId);
          return { id: L(s?.ref_id ?? null), number: s?.ref_number ?? l.batch, status: 'pending_qc', supplier: '', date: s?.moment ? new Date(s.moment).toISOString() : null, received: l.quantity, accepted: 0, rejected: 0 };
        }),
        rfqs: (p?.docs.inRfq ?? []).map((d) => ({ id: L(d.docId), number: d.number, status: null, validUntil: null, quantity: d.qty })),
      };
      // The current app has no quality-inspection stock (a receipt goes to stock at its posting): a receipt's own legs
      // into and out of quality inspection are not its movements (the goods still in QC are under comingIn.grns)
      const moves = (await this.view.movements(ctx, itemId)).filter((m) => m.stock_type !== 'quality');
      const names = await people(ctx, moves.map((m) => m.user_id));
      const movements = moves.map((m) => {
        const quantity = Number(m.quantity);
        const value = round2(Number(m.value));
        const ref = m.ref_type ? REFERENCE_TYPE[m.ref_type] ?? m.ref_type : m.movement_type === 'opening' ? 'Opening' : null;
        return {
          _id: L(m.id), transactionId: m.matdoc_number, at: m.moment ? new Date(m.moment).toISOString() : null, postingDate: m.posting_date, enteredAt: m.created_at ? new Date(m.created_at).toISOString() : null,
          movementType: oldMovementType({ movementType: String(m.movement_type), quantity, stockType: String(m.stock_type), locationKind: String(m.kind), pairStockType: m.pair_stock_type, pairLocationKind: m.pair_kind }),
          transactionType: m.movement_type, stockType: m.stock_type, quantity, unit: facts.uom, docQty: Number(m.entry_quantity), docUom: m.entry_uom, lotBalanceAfter: Number(m.balance),
          rate: quantity ? round2(Math.abs(Number(m.value) / quantity)) : 0, value, referenceType: ref, referenceId: L(m.ref_id), referenceNumber: m.ref_number ?? m.matdoc_number ?? '',
          bin: m.bin ?? '', batchNumber: m.batch ?? '', by: person(names, m.user_id)?.name ?? '', isCancelled: String(m.reversed) === 'true', reversalOf: L(m.reversal_of), remarks: m.reason ?? '',
        };
      });
      const lotRows = stockLots.map(oldItemLot).sort((a, b) => Number(b.quantity > 1e-9) - Number(a.quantity > 1e-9) || String(a.receivedOn ?? '').localeCompare(String(b.receivedOn ?? '')));
      const { reservedFor: _held, ...item } = summary;
      return { item, lots: lotRows, reservedFor, comingIn, movements };
    });
    return oldOk('Item stock', data);
  }

  /** Goods held in quarantine (held lots with stock): how long, what put them there, the returns holding them */
  @Get('quarantine')
  @RequirePermission(STOCK_READ)
  async quarantine(@Auth() who: Principal) {
    const data = await read(this.db, who, async (ctx) => {
      const held = (await this.view.lots(ctx, scopesFor(who, STOCK_READ))).lots.filter((l) => l.state === 'quarantine' && l.quantity > 0);
      // Where each came from and the returns holding each: one query for every lot, each
      const sources = await this.view.lastInflows(ctx, held);
      const holdings = await this.returns.heldInLots(ctx, held);
      // The returns' ids, looked up once for every lot
      const ids = await this.view.docIdsByNumber(ctx, 'PR', [...new Set(holdings.flatMap((h) => h.numbers))]);
      const specs = await paperSpecs(ctx, held.map((l) => l.itemId));
      const rows = [];
      for (const [i, l] of held.entries()) {
        const s = sources.get(l.lotId);
        const holding = holdings[i];
        const since = s?.moment ? new Date(s.moment) : l.lastIn;
        rows.push({
          stockId: l.lotId, itemType: l.itemType, item: L(l.itemId), itemName: l.itemName, specification: specs.get(l.itemId) || null, batchNumber: l.batch || null,
          supplierLot: s?.source_batch && s.source_batch !== l.batch ? s.source_batch : null, unit: l.uom, quantity: l.quantity, rate: l.rate, value: round2(l.value),
          location: L(l.storageLocationId), locationName: l.locationName, since: since ? since.toISOString() : null, ageDays: days(since),
          source: s ? { type: s.ref_type ? REFERENCE_TYPE[s.ref_type] ?? s.ref_type : null, number: s.ref_number ?? s.matdoc_number, id: L(s.ref_id), movementType: s.movement_type, remarks: s.reason } : null,
          heldBy: holding.numbers.map((n) => ({ id: L(ids.get(n) ?? null), returnNumber: n, qty: holding.numbers.length === 1 ? holding.quantity : null })),
          releasable: Math.max(0, round3(l.quantity - holding.quantity)),
        });
      }
      return { rows, totalQty: round3(rows.reduce((t, r) => t + r.quantity, 0)), totalValue: round2(rows.reduce((t, r) => t + r.value, 0)) };
    });
    return oldOk('Quarantine', data);
  }

  /** The daily integrity check: every lot against its ledger (the platform's ledger check) */
  @Get('reconcile')
  @RequirePermission(LEDGER_CHECK_READ)
  async reconcile(@Auth() who: Principal) {
    const result = await read(this.db, who, async (ctx) => this.oldReconcile(await this.reports.ledgerCheck(ctx, scopeOfAny(who, [LEDGER_CHECK_READ]))));
    const issues = result.issueMismatches.length ? `; ${result.issueMismatches.length} MR line${result.issueMismatches.length === 1 ? '' : 's'} issued a quantity the stock ledger does not show` : '';
    const message = result.mismatches.length
      ? `${result.mismatches.length} of ${result.stockRows} stock rows differ from the stock ledger${issues}`
      : `All ${result.stockRows} stock rows match the stock ledger${issues}`;
    return oldOk(message, result);
  }

  private oldReconcile(r: Awaited<ReturnType<StockReportsService['ledgerCheck']>>) {
    const mismatches = r.mismatches.map((m) => ({
      stockId: lotIdOf({ storageLocationId: m.storageLocationId, itemId: m.itemId, batch: m.batch, stockType: m.stockType }), itemName: m.itemName, batchNumber: m.batch || null,
      locationName: m.locationName, stockType: m.stockType, unit: m.unit, storedQty: m.balanceQty ?? 0, ledgerQty: m.ledgerQty, difference: round3((m.balanceQty ?? 0) - m.ledgerQty),
      storedValue: m.balanceValue, ledgerValue: m.ledgerValue,
    }));
    // MR lines whose issued figure differs from what the ledger issued on them (the line, its two figures)
    const issueMismatches = r.issueMismatches.map((d) => ({
      mrId: L(d.mrId), mrNumber: d.mrNumber, lineNo: d.lineNo, itemName: d.itemName, unit: d.unit, issuedQty: d.issuedQty, ledgerQty: d.ledgerQty, difference: d.difference,
    }));
    return { checkedAt: r.checkedAt, stockRows: r.stockRows, matched: r.stockRows - mismatches.length, mismatches, issueMismatches };
  }

  /** The Stock Balance KPIs: items with usable stock, the value, low and out of stock (counted per item) */
  @Get('summary')
  @RequirePermission(STOCK_READ)
  async summary(@Auth() who: Principal, @Query('itemType') itemType?: string, @Query('section') section?: string) {
    const data = await read(this.db, who, async (ctx) => {
      const rows = await this.itemRows(ctx, who, { itemType, withEmpty: true, section: sectionAsked(section) });
      return {
        totalItems: rows.filter((r) => r.quantity > 1e-9).length,
        totalValue: round2(rows.reduce((t, r) => t + r.value, 0)),
        lowStockCount: rows.filter(isLowRow).length,
        outOfStockCount: rows.filter((r) => r.allQuantity <= 1e-9).length,
      };
    });
    return oldOk('Stock summary fetched', data);
  }

  /** One item's stock rows (the Job Card form): its lots with their reservation share; none when the item is unknown */
  @Get('item/:itemType/:itemId')
  @RequirePermission(STOCK_READ)
  async byItem(@Auth() who: Principal, @Param('itemId') itemId: string) {
    const rows = await read(this.db, who, async (ctx) => {
      let id: string;
      try { id = await platformId(ctx.tx, items, itemId); } catch { return []; }
      const { lots, allocations } = await this.view.lots(ctx, scopesFor(who, STOCK_READ), { itemIds: [id] });
      const total = round3(lots.reduce((t, l) => t + l.quantity, 0));
      return lots.map((l) => oldStockRow(l, { itemTotal: total, holders: allocations.get(`${l.itemId}|${l.plantId}`)?.holders }));
    });
    return oldOk('Stock by item fetched', rows);
  }

  /** One stock row (a lot), quality-inspection stock too */
  @Get(':id')
  @RequirePermission(STOCK_READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const row = await read(this.db, who, async (ctx) => {
      const key = await this.view.findLot(ctx, id);
      if (!key) throw new CompatError(404, 'InventoryStock not found');
      const { lots, allocations } = await this.view.lots(ctx, scopesFor(who, STOCK_READ), { itemIds: [key.itemId], includeQc: true });
      const lot = lots.find((l) => l.lotId === lotIdOf(key));
      if (!lot) throw new CompatError(404, 'InventoryStock not found');
      const total = round3(lots.filter((l) => l.state !== 'in_qc').reduce((t, l) => t + l.quantity, 0));
      return oldStockRow(lot, { itemTotal: total, holders: allocations.get(`${lot.itemId}|${lot.plantId}`)?.holders });
    });
    return oldOk('Stock entry fetched successfully', row);
  }

  /**
   * The current app's repair of one stock row from its ledger. On the platform a balance changes only with its
   * postings, in the same transaction, so there is nothing to rebuild: a lot that matches says so; one that does not
   * (never expected) is refused, nothing is changed
   */
  @Post(':id/rebuild')
  @HttpCode(200)
  @RequirePermission(LEDGER_CHECK_READ)
  async rebuild(@Auth() who: Principal, @Param('id') id: string) {
    const result = await read(this.db, who, async (ctx) => {
      const key = await this.view.findLot(ctx, id);
      if (!key) throw new CompatError(404, 'InventoryStock not found');
      const check = this.oldReconcile(await this.reports.ledgerCheck(ctx, scopeOfAny(who, [LEDGER_CHECK_READ])));
      const [lot] = await ctx.tx.execute<{ name: string; uom: string; quantity: string }>(sql`
        select i.name, i.stock_uom as uom, b.quantity from stock_balances b join items i on i.id = b.item_id
        where b.storage_location_id = ${key.storageLocationId} and b.item_id = ${key.itemId} and b.batch = ${key.batch} and b.stock_type = ${key.stockType} and b.special_stock = ''`).then((r) => r.rows);
      if (check.mismatches.some((m) => m.stockId === lotIdOf(key))) {
        throw new CompatError(400, `${lot.name}: its stock differs from the stock ledger. The platform never sets a stock balance by hand (balances change only with their postings): report it.`);
      }
      const qty = Number(lot.quantity);
      return { changed: false, stockId: lotIdOf(key), itemName: lot.name, before: qty, after: qty, unit: lot.uom };
    });
    return oldOk(`${result.itemName} already matches the stock ledger`, result);
  }
}

/**
 * Storage locations as the current app's bins (backend routes/location.routes.js): the list (every plant's) and the
 * dropdown (the active ones of the default plant, the plant the current app's documents go to). The platform reads
 * its organisation structure for anyone signed in (GET /admin/org/structure, @SignedIn), as the current dropdown
 * ('authenticated').
 */
@CompatController('inventory/locations')
export class CompatLocationsController {
  constructor(private readonly db: DbService, private readonly org: OrgService) {}

  @Get('dropdown')
  @SignedIn()
  async dropdown(@Auth() who: Principal) {
    const rows = await read(this.db, who, async (ctx) => {
      const { plantId } = await defaultOrg(ctx);
      // The places stock is kept in (racks and bins: never a group), each named by its path (Main store › Rack A › Bin 3)
      const list = await this.org.stockPlaces(ctx, { plantId });
      const [plant] = (await this.org.structure(ctx)).flatMap((c) => c.plants).filter((p) => p.id === plantId);
      // The current screens know no manufacturing place (work in process, finished goods, a job worker's)
      return list.filter((l) => !isManufacturingPlace(l.kind)).map((l) => {
        const b = oldLocation({ ...l, plantName: plant?.name ?? null });
        return { _id: b._id, locationCode: b.locationCode, fullName: b.fullName, warehouse: b.warehouse, locationType: b.locationType };
      });
    });
    return oldOk('Active locations fetched', rows);
  }

  /** Every bin (the current app answers its list as a plain array): the places stock is kept in, by path; a group of racks and bins is not one */
  @Get()
  @SignedIn()
  async list(@Auth() who: Principal) {
    const rows = await read(this.db, who, async (ctx) => (await this.org.structure(ctx))
      .flatMap((c) => c.plants.flatMap((p) => p.storageLocations.filter((l) => !isManufacturingPlace(l.kind) && !l.isGroup).map((l) => oldLocation({ ...l, plantName: p.name }))))
      .sort((a, b) => a.fullName.localeCompare(b.fullName)));
    return oldOk('Locations fetched successfully', mongoIds(rows));
  }
}
