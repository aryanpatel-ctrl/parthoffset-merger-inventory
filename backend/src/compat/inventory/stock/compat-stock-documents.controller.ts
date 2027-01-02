import { assertFresh, versionOf } from '../../compat-version';
import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { and, asc, eq as idEq, inArray } from 'drizzle-orm';
import { parsePaging } from '../../../common/paging';
import { assertCan, can, Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { departments, documents, machines, materialIssues, materialRequisitions, mrLines, scheduleSlots, shifts, stockTransfers, storageLocations, suppliers, users, workOrderIssues, workOrderOperations } from '../../../db/schema';
import { OperationTypesService } from '../../../modules/masters/operation-types.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { unitsOf } from '../../../modules/masters/unit-views';
import { IssueLineInput, MaterialIssueService } from '../../../modules/stock/material-issue.service';
import { MrService } from '../../../modules/stock/mr.service';
import { DeskStoreService } from '../../../modules/inventory-desk/desk-store.service';
import { StockTransferService, TransferLineInput } from '../../../modules/stock/stock-transfer.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, oldOk, OldStatus } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery } from '../../compat-shapes';
import { dayOf, idIn, L, optionalIdIn, pageOf, people, person, read, refId, run } from '../shared';
import { inStockUnit } from '../mr/old-mr';
import { lotIdOf } from './lot-id';
import { itemModelOf, LOCATION_TYPE_OF_KIND } from './old-stock';
import { StockViewService } from './stock-view.service';

const READ = 'stock_read';
const POST = 'stock_post';
type Body = Record<string, unknown>;
type Transfer = Awaited<ReturnType<StockTransferService['get']>>;
type Issue = Awaited<ReturnType<MaterialIssueService['get']>>;
const text = (v: unknown) => (typeof v === 'string' ? v : v === null ? null : undefined);
const has = (b: Body, k: string) => Object.prototype.hasOwnProperty.call(b, k);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** A platform refusal as the current app answers it (400; not found 404, a missing right 403) */
const wrap = <T>(p: Promise<T>) => p.catch((e) => {
  if (e instanceof DomainError) throw new CompatError(e.httpStatus === 404 ? 404 : e.httpStatus === 403 ? 403 : 400, e.message);
  throw e;
});

/**
 * Stock transfers (the current app's /admin/inventory/stock-transfers: StockTransfer.jsx, StockTransferForm.jsx, the
 * quarantine page's release / scrap) on the platform's StockTransferService. A line names the stock row it leaves
 * (inventoryStock: the lot's id, lot-id.ts) and the quantity in the lot's stock unit. Shapes and words as the current
 * app: transferNumber, purpose, transferStatus draft / submitted / cancelled, from / to locations populated.
 */
@CompatController('inventory/stock-transfers')
export class CompatStockTransfersController {
  constructor(private readonly db: DbService, private readonly transfers: StockTransferService, private readonly view: StockViewService, private readonly desk: DeskStoreService) {}

  /** who: the people a list page names, read once for the page (else this transfer's) */
  private async old(ctx: Ctx, t: Transfer, named?: Awaited<ReturnType<typeof people>>) {
    const who = named ?? await people(ctx, [t.createdBy, t.postedBy, t.sentBy]);
    const loc = (l: Transfer['fromLocation']) => (l ? { _id: L(l.id), fullName: l.name, locationCode: l.code, locationType: LOCATION_TYPE_OF_KIND[l.kind] ?? l.kind, plantName: l.plantName } : null);
    const cancelled = t.status === 'cancelled';
    return {
      _id: L(t.id), id: L(t.id), transferNumber: t.number, purpose: t.purpose, transferStatus: t.status, docstatus: cancelled ? 2 : t.status === 'submitted' ? 1 : 0,
      fromLocation: loc(t.fromLocation), fromLocationName: t.fromLocation?.name ?? null, toLocation: loc(t.toLocation), toLocationName: t.toLocation ? `${t.toLocation.name}${t.toPlantId ? `, ${t.toLocation.plantName}` : ''}` : null, otherPlant: !!t.toPlantId,
      // Sent to a tooling vendor: who (as the challan prints it) and which count of ours there
      toVendor: t.toSupplier ? { _id: L(t.toSupplier.id), supplierName: t.toSupplier.name, address: t.toSupplier.address, city: t.toSupplier.city, pincode: t.toSupplier.pincode, gstNo: t.toSupplier.gstin, phoneNo: t.toSupplier.phone } : null, vendorStockKind: t.vendorStockKind,
      // On its way: sent, and the other place has not confirmed it yet (owner 2027-01-01)
      sentAt: t.sentAt, sentBy: person(who, t.sentBy), onWay: t.status === 'draft' && !!t.sentAt, mayBeSent: t.status === 'draft' && !t.sentAt && ['putaway', 'transfer'].includes(t.purpose) && !!t.toLocation,
      transferDate: t.transferDate, reason: t.reason,
      items: t.lines.map((l) => ({
        _id: L(l.id), inventoryStock: lotIdOf({ storageLocationId: l.storageLocationId, itemId: l.itemId, batch: l.batch, stockType: l.stockType }), itemType: l.itemType, item: L(l.itemId),
        itemModel: itemModelOf(l.itemType), itemCode: l.itemCode, itemName: l.itemName, batchNumber: l.toBatch ?? (l.batch || null), fromBatch: l.toBatch ? l.batch : null, unit: l.stockUom, quantity: l.quantity, locationName: l.locationName, remarks: l.remarks,
        // Sent: what arrived, what was found at the sender again, what is lost, and what is still in transit (0375)
        received: l.receivedQuantity, returned: l.returnedQuantity, lost: l.lostQuantity, onWay: l.onWay,
      })),
      partReceived: t.status === 'draft' && t.lines.some((l) => l.receivedQuantity + l.returnedQuantity + l.lostQuantity > 0),
      postedAt: t.postedAt, postedBy: person(who, t.postedBy), cancelledAt: cancelled ? t.updatedAt : null, createdBy: person(who, t.createdBy),
      status: t.deletedAt ? 2 : 1, createdAt: t.createdAt, updatedAt: t.updatedAt, __v: versionOf(t.updatedAt),
    };
  }

  /** The current form's body as the platform's input: lots by their stock row ids */
  private async input(ctx: Ctx, b: Body) {
    const out: Record<string, unknown> = {};
    if (has(b, 'purpose')) out.purpose = text(b.purpose) ?? undefined;
    if (has(b, 'fromLocation')) out.fromLocationId = await optionalIdIn(ctx.tx, storageLocations, b.fromLocation, 'The source bin was not found');
    if (has(b, 'toLocation')) out.toLocationId = await optionalIdIn(ctx.tx, storageLocations, b.toLocation, 'The destination bin was not found');
    if (has(b, 'toVendor')) out.toSupplierId = await optionalIdIn(ctx.tx, suppliers, b.toVendor, 'Vendor not found');
    if (has(b, 'vendorStockKind')) out.vendorStockKind = text(b.vendorStockKind);
    if (has(b, 'transferDate')) out.transferDate = dayOf(b.transferDate);
    if (has(b, 'reason')) out.reason = text(b.reason);
    if (Array.isArray(b.items)) {
      const lines: TransferLineInput[] = [];
      for (const raw of b.items as { inventoryStock?: unknown; quantity?: unknown; remarks?: unknown }[]) {
        const lot = await this.view.findLot(ctx, refId(raw?.inventoryStock));
        if (!lot) throw new CompatError(400, 'A chosen stock row no longer exists. Reload and choose again.');
        lines.push({ itemId: lot.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: lot.stockType, quantity: Number(raw?.quantity), remarks: text(raw?.remarks) ?? null });
      }
      out.lines = lines;
    }
    return out;
  }

  private async transferId(ctx: Ctx, id: string) { return idIn(ctx.tx, stockTransfers, id, 'Stock transfer not found'); }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Stock transfer counts', await read(this.db, who, (ctx) => this.transfers.counts(ctx, scopeOfAny(who, [READ]))));
  }

  /** ?transferStatus=<one or a list>, ?purpose, ?search (number, item), page, limit; the newest first */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() q: Record<string, string>) {
    return oldOk('Stock transfers', await read(this.db, who, async (ctx) => {
      const page = await pageOf({ page: q.page, limit: q.limit }, (p, limit) => this.transfers.list(ctx, { q: q.search || undefined, status: q.transferStatus || undefined, purpose: q.purpose || undefined }, scopeOfAny(who, [READ]), parsePaging({ page: p, limit })));
      const named = await people(ctx, page.data.flatMap((t) => [t.createdBy, t.postedBy, t.sentBy]));
      const data = [];
      for (const t of page.data) data.push(await this.old(ctx, t, named));
      return mongoIds({ data, pagination: { ...page.pagination, pages: page.pagination.totalPages } });
    }));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock transfer', await run(this.db, who, async (ctx) => {
      const t = await this.transfers.get(ctx, await this.transferId(ctx, id));
      if (!(t.toPlantId && can(who, READ, { companyId: t.companyId, plantId: t.toPlantId }))) assertCan(who, READ, { companyId: t.companyId, plantId: t.plantId }, 'see this stock transfer');
      return mongoIds(await this.old(ctx, t));
    }));
  }

  @Post()
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Stock transfer created', await run(this.db, who, async (ctx) => mongoIds(await this.old(ctx, await wrap(this.transfers.create(ctx, await this.input(ctx, body || {}), who))))));
  }

  @Put(':id')
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Stock transfer updated', await run(this.db, who, async (ctx) => {
      const tid = await this.transferId(ctx, id);
      // Saved on an older copy than someone else's save: refused (the form sends the __v it loaded, the current app's #63)
      await assertFresh(ctx, 'stock_transfers', tid, body, 'This stock transfer');
      return mongoIds(await this.old(ctx, await wrap(this.transfers.update(ctx, tid, await this.input(ctx, body || {}), who))));
    }));
  }

  @Delete(':id')
  @RequirePermission(POST)
  @OldStatus({ 409: 400 })
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason?: string) {
    return oldOk('Stock transfer deleted', await run(this.db, who, async (ctx) => {
      await wrap(this.transfers.remove(ctx, await this.transferId(ctx, id), reason, who));
      return { deleted: true };
    }));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock transfer posted', await run(this.db, who, async (ctx) => {
      const done = await wrap(this.transfers.submit(ctx, await this.transferId(ctx, id), who));
      await this.desk.moved(ctx, done.transfer);
      return mongoIds(await this.old(ctx, done.transfer));
    }));
  }

  /** Sent (owner 2027-01-01): the goods left and are on their way until the other place confirms them */
  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async send(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock transfer sent', await run(this.db, who, async (ctx) => mongoIds(await this.old(ctx, await wrap(this.transfers.send(ctx, await this.transferId(ctx, id), who))))));
  }

  /** The other place confirms what arrived { items: [{ itemIndex, quantity }] } (a line not given: all of it) */
  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async receive(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Stock transfer received', await run(this.db, who, async (ctx) => {
      const tid = await this.transferId(ctx, id);
      return mongoIds(await this.old(ctx, await wrap(this.desk.received(ctx, who, tid, await this.linesOf(ctx, tid, body)))));
    }));
  }

  private async linesOf(ctx: Ctx, tid: string, body: Body) {
    const t = await this.transfers.get(ctx, tid);
    return (Array.isArray(body?.items) ? body.items as { itemIndex?: unknown; quantity?: unknown }[] : []).map((x) => {
      const l = t.lines[Number(x?.itemIndex)];
      if (!l) throw new CompatError(400, `That line is not on ${t.number}. Reload the page.`);
      return { lineId: l.id, quantity: x.quantity };
    });
  }

  /** What never arrived, settled by the sender { as: found / lost, reason, items? } (a line not given: all that is missing of it) */
  @Post(':id/settle')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async settle(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk(body?.as === 'lost' ? 'Written off as lost' : 'Back in stock where it came from', await run(this.db, who, async (ctx) => {
      const tid = await this.transferId(ctx, id);
      return mongoIds(await this.old(ctx, await wrap(this.transfers.settle(ctx, tid, { as: body?.as, reason: body?.reason, lines: await this.linesOf(ctx, tid, body) }, who))));
    }));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Stock transfer cancelled', await run(this.db, who, async (ctx) => {
      const t = await wrap(this.transfers.cancel(ctx, await this.transferId(ctx, id), String(body?.reason ?? ''), who));
      return mongoIds({ ...(await this.old(ctx, t)), cancelReason: String(body?.reason ?? '').trim() });
    }));
  }
}

/**
 * Material issue slips (the current app's /admin/inventory/material-issue: MaterialIssue.jsx, MaterialIssueForm.jsx,
 * MaterialIssueDoc.jsx) on the platform's MaterialIssueService. A slip's lines are its MR's lines (mrItemIndex, or
 * mrItemId) with the quantity in the MR line's unit (the item's stock unit on the platform); returns name the slip's
 * line by its place (itemIndex). Shapes and words as the current app: issueNumber, issueStatus draft / issued /
 * partially_returned / returned / cancelled, items with issuedQty / returnedQty / stockAllocations, returns[].
 * Not kept (the current form's): jobCard (the MR's job is the slip's), issueType. A save on an older copy (its __v) is refused.
 */
@CompatController('inventory/material-issue')
export class CompatMaterialIssueController {
  constructor(private readonly db: DbService, private readonly issues: MaterialIssueService, private readonly mrs: MrService, private readonly opTypes: OperationTypesService) {}

  /**
   * What the issues name, read once for a whole list page: their MRs (head, and the lines' asked figures in line order),
   * the MRs' jobs' numbers, the departments and the people
   */
  private async facts(ctx: Ctx, list: Issue[]) {
    const uniq = (v: (string | null | undefined)[]) => [...new Set(v.filter((x): x is string => !!x))];
    const mrIds = uniq(list.map((mi) => mi.mrId));
    const heads = mrIds.length ? await ctx.tx.select({ id: materialRequisitions.id, jobDocId: materialRequisitions.jobDocId, status: documents.status })
      .from(materialRequisitions).innerJoin(documents, idEq(documents.id, materialRequisitions.id)).where(inArray(materialRequisitions.id, mrIds)) : [];
    const lines = mrIds.length ? await ctx.tx.select({ id: mrLines.id, mrId: mrLines.mrId, specification: mrLines.specification, quantity: mrLines.quantity, approvedQty: mrLines.approvedQty })
      .from(mrLines).where(inArray(mrLines.mrId, mrIds)).orderBy(asc(mrLines.lineNo)) : [];
    const jobIds = uniq(heads.map((h) => h.jobDocId));
    const jobs = jobIds.length ? await ctx.tx.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, jobIds)) : [];
    const deptIds = uniq(list.map((mi) => mi.departmentId));
    const depts = deptIds.length ? await ctx.tx.select({ id: departments.id, name: departments.name }).from(departments).where(inArray(departments.id, deptIds)) : [];
    // A work order operation's slip (Send for material issue on its Shop Floor card, 0335): its work order, the
    // operation and where it runs, so the slip says what it is for and nothing more (owner 2026-12-25)
    const ids = list.map((mi) => mi.id);
    const ops = ids.length ? await ctx.tx.select({
      issueId: workOrderIssues.issueId, woId: workOrderIssues.woId, seq: workOrderIssues.seq, woNumber: documents.number, operation: workOrderOperations.operation,
      mode: scheduleSlots.mode, machine: machines.name, shift: shifts.name, date: scheduleSlots.slotDate, sendDate: scheduleSlots.sendDate,
    }).from(workOrderIssues).innerJoin(documents, idEq(documents.id, workOrderIssues.woId))
      .innerJoin(workOrderOperations, and(idEq(workOrderOperations.woId, workOrderIssues.woId), idEq(workOrderOperations.seq, workOrderIssues.seq)))
      .leftJoin(scheduleSlots, and(idEq(scheduleSlots.woId, workOrderIssues.woId), idEq(scheduleSlots.seq, workOrderIssues.seq), idEq(scheduleSlots.status, 'assigned')))
      .leftJoin(machines, idEq(machines.id, scheduleSlots.machineId)).leftJoin(shifts, idEq(shifts.id, scheduleSlots.shiftId))
      .where(inArray(workOrderIssues.issueId, ids)) : [];
    const kinds = ops.length ? await this.opTypes.catalogue(ctx) : null;
    return {
      forOperation: new Map(ops.map((o) => [o.issueId, {
        _id: L(o.woId), number: o.woNumber, seq: o.seq, operation: kinds?.has(o.operation) ? kinds.label(o.operation) : o.operation,
        // where it runs: the machine and shift, by hand, or sent outside
        runsOn: o.mode === 'machine' ? o.machine : o.mode === 'outside' ? 'Job work (outside)' : o.mode === 'manual' ? 'By hand' : null,
        day: o.date ?? o.sendDate ?? null, shift: o.mode === 'machine' ? o.shift : null,
      }])),
      who: await people(ctx, list.flatMap((mi) => [mi.issuedTo, mi.operatorId, mi.issuedBy, mi.receivedBy, mi.createdBy, ...mi.returns.map((r) => r.returnedBy)])),
      mrs: new Map(heads.map((h) => [h.id, {
        ...h,
        lines: lines.filter((l) => l.mrId === h.id).map((l) => ({ id: l.id, specification: l.specification, quantity: Number(l.quantity), approvedQty: l.approvedQty === null ? null : Number(l.approvedQty) })),
      }])),
      jobNo: new Map(jobs.map((j) => [j.id, j.number])),
      depts: new Map(depts.map((d) => [d.id, d])),
    };
  }

  /** facts: a list page's, read once for the page (else this issue's) */
  private async old(ctx: Ctx, mi: Issue, facts?: Awaited<ReturnType<CompatMaterialIssueController['facts']>>) {
    const f = facts ?? await this.facts(ctx, [mi]);
    const who = f.who;
    const head = f.mrs.get(mi.mrId);
    if (!head) throw new CompatError(404, 'MR not found');
    const mr = { ...head, number: mi.mrNumber };
    const jobNo = mr.jobDocId ? f.jobNo.get(mr.jobDocId) : undefined;
    const dept = mi.departmentId ? f.depts.get(mi.departmentId) : undefined;
    const draft = mi.status === 'draft';
    const items = mi.lines.map((l) => {
      const mrIndex = mr.lines.findIndex((x) => x.id === l.mrLineId);
      const mrLine = mr.lines[mrIndex];
      const issued = draft ? l.quantity : l.issuedQty;
      // Where it was taken from (its lots), or for a draft where it will be (the issue location first)
      const from = draft ? l.plannedFrom ?? [] : l.lots;
      return {
        _id: L(l.id), itemType: l.itemType, item: L(l.itemId), itemModel: itemModelOf(l.itemType), itemCode: l.itemCode, itemName: l.itemName,
        specification: mrLine?.specification ?? null, requestedQty: mrLine ? mrLine.approvedQty ?? mrLine.quantity : l.quantity, issuedQty: issued, returnedQty: l.returnedQty,
        consumedQty: draft ? 0 : l.outQty, unit: l.stockUom, conversionFactor: 1, stockUom: l.stockUom, stockQty: issued, batchNumber: l.lots[0]?.batch || l.batch || null,
        fromLocation: l.lots[0] ? L(l.lots[0].storageLocationId) : l.storageLocationId ? L(l.storageLocationId) : null,
        locationName: [...new Set(from.map((x) => x.locationName))].join(' + ') || null,
        // The place the line asks (none: the item's issue location first), and a draft's plan with what it is short of
        askedLocation: l.storageLocationId ? L(l.storageLocationId) : null,
        plannedFrom: draft ? (l.plannedFrom ?? []).map((x) => ({ location: L(x.storageLocationId), locationName: x.locationName, batchNumber: x.batch || null, quantity: x.quantity })) : null,
        plannedShort: draft ? l.plannedShort ?? 0 : null,
        // What the floor confirmed arrived (owner 2026-12-13; null: not asked or not confirmed yet)
        receivedQty: l.receivedQty,
        rate: l.rate, amount: l.value, mrItemIndex: mrIndex >= 0 ? mrIndex : null, mrItemId: L(l.mrLineId), remarks: l.remarks, sentToJobWorkQty: 0,
        stockAllocations: l.lots.map((a) => ({ inventoryStock: lotIdOf({ storageLocationId: a.storageLocationId, itemId: l.itemId, batch: a.batch, stockType: 'unrestricted' }), quantity: a.quantity, returnedQty: a.returned })),
      };
    });
    const lineIndex = new Map(mi.lines.map((l, i) => [l.id, i]));
    return {
      _id: L(mi.id), id: L(mi.id), issueNumber: mi.number, issueStatus: mi.status, docstatus: mi.status === 'cancelled' ? 2 : draft ? 0 : 1,
      materialRequisition: { _id: L(mr.id), requisitionNo: mr.number, mrStatus: mr.status, jobCard: mr.jobDocId ? L(mr.jobDocId) : null },
      // The MR's Job Card with its number (the page's link and side panel read jobCard.jobCardNo)
      jobCard: mr.jobDocId ? { _id: L(mr.jobDocId), jobCardNo: jobNo ?? null } : null,
      // The work order operation it is for (null: an issue of another MR)
      workOrder: f.forOperation.get(mi.id) ?? null, issueDate: mi.issueDate, issueType: items.every((l) => l.issuedQty >= l.requestedQty) ? 'full' : 'partial',
      issuedTo: person(who, mi.issuedTo), operator: person(who, mi.operatorId), department: dept ? { _id: L(dept.id), name: dept.name } : null,
      items, totalAmount: round2(items.reduce((t, l) => t + (l.amount || 0), 0)), remarks: mi.remarks,
      // Its stock postings (one per lot issued, one per return): the side panel's "Stock movements" links read them
      inventoryTransactions: [...new Set([...mi.lines.flatMap((l) => l.lots.map((x) => x.materialDocId)), ...mi.returns.map((r) => r.materialDocId)].filter(Boolean))].map((v) => L(v as string)),
      issuedAt: mi.issuedAt, issuedBy: person(who, mi.issuedBy),
      // The floor confirms what arrived (owner 2026-12-13, setting stock.issue_receiver_confirms)
      needsReceipt: mi.needsReceipt, waitingReceipt: mi.waitingReceipt, receivedAt: mi.receivedAt, receivedBy: person(who, mi.receivedBy), receiveNote: mi.receiveNote,
      returns: mi.returns.map((r) => ({
        _id: `${L(mi.id)}-${r.returnNo}`, returnDate: r.returnDate, itemIndex: lineIndex.get(r.lineId) ?? 0, returnedQty: r.quantity, returnTo: r.returnTo, reason: r.reason,
        returnedBy: person(who, r.returnedBy), cancelled: !!r.cancelledAt, cancelledAt: r.cancelledAt, cancelReason: r.cancelReason,
      })),
      createdBy: person(who, mi.createdBy), status: mi.deletedAt ? 2 : 1, createdAt: mi.createdAt, updatedAt: mi.updatedAt, __v: versionOf(mi.updatedAt),
    };
  }

  /** The current form's body as the platform's input: the MR, who takes it, the lines by their MR line */
  private async input(ctx: Ctx, b: Body, mrId?: string) {
    const out: Record<string, unknown> = {};
    const mrGiven = refId(b.materialRequisition);
    const theMr = mrGiven ? await idIn(ctx.tx, materialRequisitions, b.materialRequisition, 'Material requisition not found') : mrId;
    if (!theMr) throw new CompatError(400, 'Choose the material requisition to issue against');
    out.mrId = theMr;
    if (has(b, 'issueDate')) out.issueDate = dayOf(b.issueDate);
    if (refId(b.issuedTo)) out.issuedTo = await idIn(ctx.tx, users, b.issuedTo, 'The person the goods are issued to was not found');
    if (has(b, 'operator')) out.operatorId = await optionalIdIn(ctx.tx, users, b.operator, 'Operator not found');
    if (has(b, 'department')) out.departmentId = await optionalIdIn(ctx.tx, departments, b.department, 'Department not found');
    if (has(b, 'remarks')) out.remarks = text(b.remarks);
    if (Array.isArray(b.items)) {
      const mr = await this.mrs.get(ctx, theMr);
      const lines: IssueLineInput[] = [];
      for (const [i, l] of (b.items as { mrItemIndex?: unknown; mrItemId?: unknown; issuedQty?: unknown; unit?: unknown; remarks?: unknown; fromLocation?: unknown; batchNumber?: unknown }[]).entries()) {
        const byId = refId(l?.mrItemId);
        const line = byId ? mr.lines.find((x) => x.id === byId || x.id.replace(/-/g, '').startsWith(byId.toLowerCase())) : mr.lines[Number(l?.mrItemIndex ?? -1)];
        if (!line) throw new CompatError(400, `Line ${i + 1} is not a line of ${mr.number}`);
        // The form sends the MR line's unit (5 Ream), a saved slip its own (the stock unit), as the MR fixed the factor
        const unit = text(l?.unit) ?? line.entryUom;
        if (unit !== line.uom && unit !== line.entryUom) throw new CompatError(400, `Line ${i + 1}: "${line.itemName}" is issued in ${line.entryUom} or ${line.uom}`);
        const quantity = unit === line.uom ? Number(l?.issuedQty) : (await unitsOf(ctx)).round(inStockUnit(line, Number(l?.issuedQty)), line.uom);
        // From: a place the store picks (none: the item's issue location first, then the other places), a batch too
        const storageLocationId = refId(l?.fromLocation) ? await optionalIdIn(ctx.tx, storageLocations, l.fromLocation, `Line ${i + 1}: the place to issue from was not found`) : null;
        lines.push({ mrLineId: line.id, quantity, storageLocationId, batch: text(l?.batchNumber) ?? null, remarks: text(l?.remarks) ?? null });
      }
      out.lines = lines;
    }
    return out;
  }

  private async issueId(ctx: Ctx, id: string) { return idIn(ctx.tx, materialIssues, id, 'Material Issue not found'); }

  @Get('stats')
  @RequirePermission(READ)
  async stats(@Auth() who: Principal) {
    return oldOk('Material issue stats', await read(this.db, who, async (ctx) => {
      const { counts: c, today } = await this.issues.stats(ctx, scopeOfAny(who, [READ]));
      const b = c.byStatus;
      return { total: c.total - (b.cancelled ?? 0), draft: b.draft, issued: b.issued, partialReturn: b.partially_returned, returned: b.returned, todayCount: today, pendingReturn: b.issued + b.partially_returned };
    }));
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Material issue counts', await read(this.db, who, (ctx) => this.issues.counts(ctx, scopeOfAny(who, [READ]))));
  }

  /**
   * Where an MR's open lines can be issued from (the form's From): per MR line (mrItemId, mrItemIndex) the item's issue
   * location and the usable stock by place
   */
  @Get('places')
  @RequirePermission(READ)
  async places(@Auth() who: Principal, @Query('materialRequisition') mr?: string) {
    return oldOk('Places to issue from', await run(this.db, who, async (ctx) => {
      const mrId = await idIn(ctx.tx, materialRequisitions, mr, 'Material requisition not found');
      const theMr = await this.mrs.get(ctx, mrId);
      assertCan(who, READ, { companyId: theMr.companyId, plantId: theMr.plantId }, `see ${theMr.number}`);
      return mongoIds((await this.issues.placesFor(ctx, mrId)).map((p) => ({
        mrItemId: L(p.mrLineId), mrItemIndex: theMr.lines.findIndex((l) => l.id === p.mrLineId), item: L(p.itemId), unit: p.uom,
        issueLocation: p.issueLocationId ? { _id: L(p.issueLocationId), name: p.issueLocationName } : null,
        places: p.places.map((x) => ({ _id: L(x.storageLocationId), name: x.locationName, quantity: x.quantity, isIssueLocation: x.storageLocationId === p.issueLocationId })),
        // Floor stock (inks, glue): used at the job's Operation Card, not issued (manufacturing D4)
        atStep: !!p.atStep,
      })));
    }));
  }

  /**
   * ?issueStatus=<one or a list> or the list buttons' filter ({"issueStatus":{"$in":[…]}}, as the other lists), ?search
   * (number, item, MR), ?materialRequisition, ?jobs=1 (a job's issues only: manufacturing's Issue Material), page, limit; the newest first
   */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() q: Record<string, string>) {
    return oldOk('Material issues fetched successfully', await read(this.db, who, async (ctx) => {
      const mrId = q.materialRequisition ? await idIn(ctx.tx, materialRequisitions, q.materialRequisition, 'Material requisition not found') : undefined;
      const st = conditionsOn(oldListQuery(q).filter, 'issueStatus');
      const filtered = st.in ?? (st.eq !== undefined ? [st.eq] : undefined);
      const status = q.issueStatus || (filtered ? filtered.map(String).join(',') : undefined);
      const page = await pageOf({ page: q.page, limit: q.limit }, (p, limit) => this.issues.list(ctx, { q: q.search || undefined, status, mrId, jobsOnly: q.jobs === '1' }, scopeOfAny(who, [READ]), parsePaging({ page: p, limit })));
      const facts = await this.facts(ctx, page.data);
      const data = [];
      for (const mi of page.data) data.push(await this.old(ctx, mi, facts));
      return mongoIds({ data, pagination: { ...page.pagination, pages: page.pagination.totalPages } });
    }));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Material issue fetched successfully', await run(this.db, who, async (ctx) => {
      const mi = await this.issues.get(ctx, await this.issueId(ctx, id));
      assertCan(who, READ, { companyId: mi.companyId, plantId: mi.plantId }, 'see this material issue');
      return mongoIds(await this.old(ctx, mi));
    }));
  }

  @Post()
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Material issue created successfully', await run(this.db, who, async (ctx) => mongoIds(await this.old(ctx, await wrap(this.issues.create(ctx, await this.input(ctx, body || {}), who))))));
  }

  @Put(':id')
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Material issue updated successfully', await run(this.db, who, async (ctx) => {
      const iid = await this.issueId(ctx, id);
      // Saved on an older copy than someone else's save: refused (the form sends the __v it loaded, as the transfer)
      await assertFresh(ctx, 'material_issues', iid, body, 'This material issue');
      const current = await this.issues.get(ctx, iid);
      return mongoIds(await this.old(ctx, await wrap(this.issues.update(ctx, iid, await this.input(ctx, body || {}, current.mrId), who))));
    }));
  }

  @Delete(':id')
  @RequirePermission(POST)
  @OldStatus({ 409: 400 })
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason?: string) {
    return oldOk('Material issue deleted successfully', await run(this.db, who, async (ctx) => {
      await wrap(this.issues.remove(ctx, await this.issueId(ctx, id), reason, who));
      return { deleted: true };
    }));
  }

  @Post(':id/issue')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async issue(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Material issued successfully', await run(this.db, who, async (ctx) => {
      const miId = await this.issueId(ctx, id);
      // The pallets the store scanned, by the slip's line (owner 2027-01-01): only those are taken
      const scanned = new Map<string, { storageLocationId: string; batch: string }[]>();
      const given = (Array.isArray(body?.scanned) ? body.scanned as { itemIndex?: unknown; lots?: unknown }[] : []).filter((x) => Array.isArray(x?.lots) && x.lots.length);
      if (given.length) {
        const mi = await this.issues.get(ctx, miId);
        for (const g of given) {
          const line = mi.lines[Number(g.itemIndex)];
          if (!line) throw new CompatError(400, `That line is not on ${mi.number}. Reload the page.`);
          const lots = (g.lots as { storageLocationId?: unknown; batch?: unknown }[]).map((l) => ({ storageLocationId: String(l?.storageLocationId ?? ''), batch: String(l?.batch ?? '') }));
          scanned.set(line.mrLineId, lots);
        }
      }
      return mongoIds(await this.old(ctx, await wrap(this.issues.issue(ctx, miId, who, scanned))));
    }));
  }

  /**
   * Confirm receipt (owner 2026-12-13): the floor says what arrived { note, items: [{ itemIndex, receivedQty }] } (a line
   * not given: all of it); what did not goes back to the store and stays open on the MR. Production's right or the store's
   */
  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission([POST, 'jobcardgenerate_update'])
  @OldStatus({ 409: 400, 422: 400 })
  async receive(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Receipt confirmed', await run(this.db, who, async (ctx) => {
      const iid = await this.issueId(ctx, id);
      const mi = await this.issues.get(ctx, iid);
      const lines = (Array.isArray(body?.items) ? body.items as { itemIndex?: unknown; receivedQty?: unknown }[] : []).map((r) => {
        const line = mi.lines[Number(r?.itemIndex)];
        if (!line) throw new CompatError(400, `Line ${Number(r?.itemIndex) + 1} is not a line of ${mi.number}`);
        return { lineId: line.id, quantity: Number(r?.receivedQty) };
      });
      return mongoIds(await this.old(ctx, await wrap(this.issues.receive(ctx, iid, { note: body?.note === undefined ? null : String(body.note), lines }, who))));
    }));
  }

  /** { returnDate, returnReason, returnTo: stock | quarantine, items: [{ itemIndex, returnQuantity }] } (the current form's) */
  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async recordReturn(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Return recorded successfully', await run(this.db, who, async (ctx) => {
      const iid = await this.issueId(ctx, id);
      const mi = await this.issues.get(ctx, iid);
      const reason = String(body?.returnReason ?? body?.reason ?? '');
      const returnTo = body?.returnTo === 'quarantine' ? 'quarantine' as const : 'stock' as const;
      // Several lines ({ items: [...] }) or one ({ itemIndex, returnedQty | returnQuantity, reason }), as the current app's validator
      const asked = Array.isArray(body?.items) ? body.items : body?.itemIndex !== undefined ? [body] : [];
      const lines = (asked as { itemIndex?: unknown; returnQuantity?: unknown; returnedQty?: unknown }[]).map((r) => {
        const line = mi.lines[Number(r?.itemIndex)];
        if (!line) throw new CompatError(400, `Line ${Number(r?.itemIndex) + 1} is not a line of ${mi.number}`);
        return { lineId: line.id, quantity: Number(r?.returnQuantity ?? r?.returnedQty), returnTo, reason };
      });
      return mongoIds(await this.old(ctx, await wrap(this.issues.recordReturn(ctx, iid, { returnDate: dayOf(body?.returnDate), lines }, who))));
    }));
  }

  /** returnIndex: the return's place in the slip's returns (the current page's row) */
  @Post(':id/returns/:returnIndex/cancel')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async cancelReturn(@Auth() who: Principal, @Param('id') id: string, @Param('returnIndex') returnIndex: string, @Body() body: Body) {
    return oldOk('Return cancelled', await run(this.db, who, async (ctx) => {
      const iid = await this.issueId(ctx, id);
      const mi = await this.issues.get(ctx, iid);
      const r = mi.returns[Number(returnIndex)];
      if (!r) throw new CompatError(404, `${mi.number} has no return ${Number(returnIndex) + 1}`);
      return mongoIds(await this.old(ctx, await wrap(this.issues.cancelReturn(ctx, iid, r.returnNo, String(body?.reason ?? ''), who))));
    }));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Material issue cancelled', await run(this.db, who, async (ctx) => mongoIds(await this.old(ctx, await wrap(this.issues.cancel(ctx, await this.issueId(ctx, id), String(body?.reason ?? ''), who))))));
  }

  @Post(':id/amend')
  @RequirePermission(POST)
  @OldStatus({ 409: 400, 422: 400 })
  async amend(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Material issue amended', await run(this.db, who, async (ctx) => mongoIds(await this.old(ctx, await wrap(this.issues.amend(ctx, await this.issueId(ctx, id), who))))));
  }
}
