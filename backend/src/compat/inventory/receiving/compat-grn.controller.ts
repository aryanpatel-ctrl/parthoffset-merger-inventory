import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { parsePaging } from '../../../common/paging';
import { assertCan, can, Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { gateEntries, grns, purchaseOrders, storageLocations, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { GrnInput, GrnRights, GrnService, OVER_RECEIVE_RIGHT } from '../../../modules/receiving/grn.service';
import { ReceivingListsService } from '../../../modules/receiving/receiving-lists.service';
import { PoService } from '../../../modules/purchasing/po.service';
import type { UnitBook } from '../../../modules/masters/domain/units';
import { unitsOf } from '../../../modules/masters/unit-views';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, NO_PERMISSION, oldOk, OldStatus } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery, oldPage } from '../../compat-shapes';
import { dayOf, idIn, pageOf, read, refId, run } from '../shared';
import { emptyPage, GRN_STATUS_IN, GRN_STATUS_OLD, mergedPo, oldGrnCounts, oldGrnMessage, oldGrnRow, platformStatuses, Po, postedMessage } from './old-receiving';
import { ReceivingReader } from './receiving-reader';
import { DeskReceivingService, MORE_THAN_ORDERED, PalletRow } from '../../../modules/inventory-desk/desk-receiving.service';
import { FilesService } from '../../../integration/files/files.service';
import { attachUploads } from '../../admin/compat-upload.controller';

const READ = 'grn_read';
const CREATE = 'grn_create';
const QC = 'grn_qc';
/**
 * Who reaches the QC route: the inspector (grn_qc), and the receiver (grn_create), who is told why his own receipt is
 * refused (the current app's QC route also takes the receiver's grn_update, then refuses his own receipt in words)
 */
export const QC_OR_RECEIVER = [QC, CREATE];
type Body = Record<string, unknown>;
type OldLine = { poItemIndex?: unknown; poItemId?: unknown; receivedQty?: unknown; challanQty?: unknown; varianceReason?: { code?: string; text?: string } | null; batchNumber?: unknown; expiryDate?: unknown; storageLocation?: unknown; countedStockQty?: unknown; inSheets?: unknown; challanSheets?: unknown; countedSheets?: unknown };
type OldQcLine = { itemIndex?: unknown; acceptedQty?: unknown; rejectedQty?: unknown; rejectionReasonCode?: unknown; rejectionReason?: unknown; qcRemarks?: unknown; acceptedStockQty?: unknown; rejectedStockQty?: unknown };

const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
const text = (v: unknown) => (typeof v === 'string' ? v : v === null ? null : undefined);
const has = (b: Body, k: string) => Object.prototype.hasOwnProperty.call(b, k);
const statusWords = (s: string) => (GRN_STATUS_OLD[s] ?? s).replace(/_/g, ' ');

/** A platform refusal in the current app's words (the item named, quantities in the PO's unit); its code kept */
const reworded = (error: unknown, context: Parameters<typeof oldGrnMessage>[1]) => {
  if (error instanceof DomainError) return new CompatError(error.httpStatus === 422 || error.httpStatus === 409 ? 400 : error.httpStatus, oldGrnMessage(error.message, context));
  return error;
};
/** May the caller receive beyond the over-receipt allowance there (right overDeliveryReceipt_allow, with a reason)? */
const overRights = (who: Principal): GrnRights => ({ mayOverReceive: (org) => can(who, OVER_RECEIVE_RIGHT, org) });
const poLinesContext = (po: Po, lineIds: string[], units: UnitBook) => ({
  lines: lineIds.map((id) => po.lines.find((l) => l.id === id)).filter((l): l is Po['lines'][number] => !!l).map((l) => ({
    itemName: l.itemName, uom: l.uom, decimals: units.decimals(l.uom), factor: l.quantity > 0 ? l.quantityStock / l.quantity : 1, ordered: l.quantity, receivedStock: l.receivedStock, closedShortStock: l.closedShortStock,
    receivedQty: l.receivedQty, closedShortQty: l.closedShortQty,
  })),
});

/**
 * GRNs and the Quality Check list / page, as the current app's /admin/inventory/grn routes, on the platform's GRN
 * service. A GRN line is a PO line (poItemIndex: its place on the PO; poItemId: its id); the platform's GRN puts all
 * its goods in one storage location (the lines' storageLocation, else receivingWarehouse). The platform posts the
 * accepted goods when the QC is recorded (complete-qc): a GRN goes draft → pending_qc → posted, never "QC done, not
 * posted"; POST /:id/post answers the GRN as it stands once its QC is done (its goods are in stock: never posted
 * twice). Reset QC, amend a cancelled GRN and a GRN from a gate entry are the platform's. Not on the platform (400):
 * skip QC (every receipt is inspected), restoring a cancelled GRN (Cancelled Records' PUT). Kept by the platform's GRN: receipt / challan date, challan number, vehicle,
 * LR number, remarks, per line the quantity, challan quantity and variance, batch and expiry; the current form's
 * transporter, driver, supplier invoice, lot number and packages are not kept.
 */
@CompatController('inventory/grn')
export class CompatGrnController {
  constructor(
    private readonly db: DbService,
    private readonly grns: GrnService,
    private readonly pos: PoService,
    private readonly lists: ReceivingListsService,
    private readonly reader: ReceivingReader,
    private readonly files: FilesService,
    private readonly desk: DeskReceivingService,
  ) {}

  /** The GRN and Quality Check lists' button counts: { total, byStatus, retestPending, sentToQc } */
  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('GRN counts', await read(this.db, who, async (ctx) => {
      const scope = scopeOfAny(who, [READ]);
      return oldGrnCounts(await this.lists.grnCounts(ctx, {}, scope), await this.lists.grnCounts(ctx, { inQc: 'true' }, scope));
    }));
  }

  /**
   * The GRN list and the Quality Check list (the same endpoint): the filter's grnStatus ($in / eq), its
   * qcSubmittedAt (sent to QC: the Quality Check list), retestPending (the Retest button), purchaseOrder and supplier
   * (eq), search; other conditions are not read. Rows: the platform's list order (latest receipt first)
   */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const q = oldListQuery(query);
    const filterText = JSON.stringify(q.filter ?? {});
    const st = conditionsOn(q.filter, 'grnStatus');
    let statuses = platformStatuses(st.in ?? (st.eq !== undefined ? [st.eq] : undefined), GRN_STATUS_IN);
    if (/"retestPending":true/.test(filterText)) statuses = ['retest'];
    if (statuses && !statuses.length) return oldOk('GRNs retrieved successfully', emptyPage(q.page, q.limit));
    return oldOk('GRNs retrieved successfully', await read(this.db, who, async (ctx) => {
      const po = refId(conditionsOn(q.filter, 'purchaseOrder').eq);
      const supplier = refId(conditionsOn(q.filter, 'supplier').eq);
      const platformQuery = {
        q: q.search || undefined, status: statuses?.join(','), inQc: /qcSubmittedAt/.test(filterText) ? 'true' : undefined,
        poId: po ? await idIn(ctx.tx, purchaseOrders, po, 'Purchase Order not found') : undefined,
        supplierId: supplier ? await idIn(ctx.tx, suppliers, supplier, 'Supplier not found') : undefined,
      };
      const scope = scopeOfAny(who, [READ]);
      const page = await pageOf({ page: q.page, limit: q.limit }, (p, limit) => this.lists.grns(ctx, platformQuery, scope, parsePaging({ page: p, limit })));
      const lines = await this.reader.grnRowItems(ctx, page.data.map((r) => r.id));
      const gates = await this.reader.gateEntriesOf(ctx, page.data.map((r) => r.id));
      return mongoIds(oldPage(page, (r) => ({ ...oldGrnRow(r as Record<string, unknown>, lines.get(r.id) ?? []), gateEntry: gates.get(r.id) ?? null })));
    }));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('GRN retrieved successfully', await run(this.db, who, async (ctx) => {
      const { grn, old } = await this.reader.grn(ctx, await idIn(ctx.tx, grns, id, 'GRN not found'));
      assertCan(who, READ, { companyId: grn.companyId, plantId: grn.plantId }, 'see this GRN');
      return mongoIds(old);
    }));
  }

  /** The current form's body as the platform's GrnInput (only the fields it sent: an edit changes what it names) */
  /** The POs as one: the first, then the others (report 2026-12-01 item 18: one GRN for several POs of the supplier) */
  private async posOf(ctx: Ctx, ids: string[]): Promise<Po> {
    return mergedPo(await Promise.all([...new Set(ids)].map((id) => this.pos.get(ctx, id))));
  }

  /** The other POs the form chose (Get items from POs): purchaseOrders [ids] */
  private async morePos(ctx: Ctx, body: Body): Promise<string[]> {
    const list = Array.isArray(body?.purchaseOrders) ? (body.purchaseOrders as unknown[]) : [];
    return Promise.all(list.filter((x) => refId(x)).map((x) => idIn(ctx.tx, purchaseOrders, x, 'Purchase Order not found')));
  }

  private async input(ctx: Ctx, body: Body, po: Po, firstId: string = po.id, grnId?: string): Promise<GrnInput> {
    const out: GrnInput = { poId: firstId };
    // Beyond the over-receipt allowance: why (only with the right overDeliveryReceipt_allow; report 2026-12-01 item 20)
    if (has(body, 'overReceiptReason')) out.overReceiptReason = text(body.overReceiptReason);
    if (refId(body.gateEntry)) out.gateEntryId = await idIn(ctx.tx, gateEntries, body.gateEntry, 'Gate entry not found');
    if (has(body, 'receiptDate')) out.receiptDate = dayOf(body.receiptDate);
    if (has(body, 'challanNumber')) out.challanNo = text(body.challanNumber);
    if (has(body, 'challanDate')) out.challanDate = dayOf(body.challanDate);
    if (has(body, 'vehicleNumber')) out.vehicleNo = text(body.vehicleNumber);
    if (has(body, 'lrNumber')) out.lrNo = text(body.lrNumber);
    if (has(body, 'remarks')) out.remarks = text(body.remarks);
    const lines = Array.isArray(body.items) ? (body.items as OldLine[]) : null;
    // The lines' locations (the form's); the receiving warehouse when no line names one
    const lineLocations = [...new Set((lines ?? []).map((l) => refId(l?.storageLocation)).filter((v): v is string => !!v))];
    if (lineLocations.length > 1) throw new CompatError(400, 'On the platform a GRN puts all its goods in one storage location: choose the same location on every line');
    const location = lineLocations[0] ?? refId(body.receivingWarehouse);
    if (location) out.storageLocationId = await idIn(ctx.tx, storageLocations, location, 'Storage location not found');
    if (lines) {
      const pallets: PalletRow[] = [];
      const others: NonNullable<GrnInput['lines']> = [];
      for (const [i, l] of lines.entries()) {
        const byId = refId(l?.poItemId);
        const pl = byId ? po.lines.find((x) => x.id === byId || x.id.replace(/-/g, '').startsWith(byId.toLowerCase())) : po.lines[Number(l?.poItemIndex ?? i)];
        if (!pl) throw new CompatError(400, `Line ${i + 1} is not a line of ${po.label}`);
        // Paper, counted pallet by pallet in sheets (owner 2027-01-01): the PO's Kg follows the sheets
        if (l.inSheets === true) {
          pallets.push({ poLineId: pl.id, challan: l.challanSheets, counted: l.countedSheets, batch: text(l.batchNumber) ?? null, expiryDate: dayOf(l.expiryDate) });
          continue;
        }
        others.push({
          poLineId: pl.id, quantity: num(l.receivedQty) as number, challanQuantity: num(l.challanQty) ?? null, varianceReason: l.varianceReason?.code || null,
          varianceNote: l.varianceReason?.text || null, batch: text(l.batchNumber) ?? null, expiryDate: dayOf(l.expiryDate),
          // Paper bought by the Kg, its sheets counted (catch weight, owner 2026-11-03): optional, in the stock unit
          countedQuantity: num(l.countedStockQty) ?? null,
        });
      }
      if (pallets.length) {
        const made = await this.desk.palletLines(ctx, po.lines, pallets, grnId);
        out.lines = [...made.lines, ...others];
        out.pallets = true;
        if (made.extra && !out.overReceiptReason?.trim()) out.overReceiptReason = MORE_THAN_ORDERED;
      } else out.lines = others;
    }
    return out;
  }

  @Post()
  @RequirePermission(CREATE)
  @OldStatus({ 409: 400 })
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('GRN created successfully', await run(this.db, who, async (ctx) => {
      const firstId = await idIn(ctx.tx, purchaseOrders, body?.purchaseOrder, 'Purchase Order not found');
      const po = await this.posOf(ctx, [firstId, ...await this.morePos(ctx, body)]);
      const input = await this.input(ctx, body || {}, po, firstId);
      const units = await unitsOf(ctx);
      const made = await this.grns.create(ctx, input, who, overRights(who)).catch((e) => { throw reworded(e, poLinesContext(po, (input.lines ?? []).map((l) => l.poLineId), units)); });
      // The challan and papers uploaded before the GRN was saved (POST /upload)
      await attachUploads(this.files, ctx, who, made.id, body?.attachments, body?.dcChallan);
      return mongoIds((await this.reader.grn(ctx, made.id, made)).old);
    }));
  }

  /** A draft's receipt edited (Cancelled Records' restore of a cancelled GRN is not on the platform) */
  @Put(':id')
  @RequirePermission(CREATE)
  @OldStatus({ 409: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('GRN updated successfully', await run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const current = await this.grns.get(ctx, grnId);
      if (current.status === 'cancelled' && !Array.isArray(body?.items)) throw new CompatError(400, `${current.number} is cancelled: restoring a cancelled GRN is not on the platform (make a new GRN on the PO)`);
      const po = await this.posOf(ctx, [current.poId, ...current.poIds, ...await this.morePos(ctx, body)]);
      const input = await this.input(ctx, body || {}, po, current.poId, grnId);
      const units = await unitsOf(ctx);
      const done = await this.grns.update(ctx, grnId, input, who, overRights(who)).catch((e) => { throw reworded(e, poLinesContext(po, (input.lines ?? current.lines).map((l) => l.poLineId), units)); });
      await attachUploads(this.files, ctx, who, grnId, body?.attachments, body?.dcChallan);
      return mongoIds((await this.reader.grn(ctx, grnId, done)).old);
    }));
  }

  /** The list's Delete (?reason): a draft only, as the current app (the platform cancels it: its number is kept) */
  @Delete(':id')
  @RequirePermission(CREATE)
  @OldStatus({ 409: 400 })
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason?: string) {
    return oldOk('GRN deleted successfully', await run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const grn = await this.grns.get(ctx, grnId);
      if (grn.status !== 'draft') throw new CompatError(400, `Only a draft GRN can be deleted. ${grn.number} is ${statusWords(grn.status)}${grn.status === 'qc_done' ? ' and its goods are in stock' : '; cancel it instead'}.`);
      const done = await this.grns.cancel(ctx, grnId, reason?.trim() || 'No reason provided', who);
      return mongoIds((await this.reader.grn(ctx, grnId, done)).old);
    }));
  }

  @Post(':id/submit-qc')
  @HttpCode(200)
  @RequirePermission(CREATE)
  @OldStatus({ 409: 400 })
  async submitQc(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('GRN submitted for quality check', await run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const before = await this.grns.get(ctx, grnId);
      const po = await this.posOf(ctx, before.poIds);
      const units = await unitsOf(ctx);
      const { grn } = await this.grns.sendToQc(ctx, grnId, who).catch((e) => { throw reworded(e, poLinesContext(po, before.lines.map((l) => l.poLineId), units)); });
      return mongoIds((await this.reader.grn(ctx, grnId, grn)).old);
    }));
  }

  /**
   * The inspector's result: items [{ itemIndex, acceptedQty, rejectedQty, rejectionReasonCode, rejectionReason,
   * qcRemarks }] in the line's unit, qualityCheckNotes, qualityCheckDate. Recorded in stock units; the platform posts
   * at once (accepted goods to stock, rejected to blocked stock and a purchase return), so it answers posted: true
   */
  @Post(':id/complete-qc')
  @HttpCode(200)
  @RequirePermission(QC_OR_RECEIVER)
  @OldStatus({ 409: 400 })
  async completeQc(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const grn = await this.grns.get(ctx, grnId);
      if (!can(who, QC, { companyId: grn.companyId, plantId: grn.plantId })) {
        // The receiver without the QC right: his own receipt is refused in the current words; anyone else plainly
        if ([grn.createdBy, grn.sentToQcBy].includes(who.userId)) throw new CompatError(403, oldGrnMessage(`You received ${grn.number}: recording its QC needs the right grn_qc_own`, { lines: [] }));
        throw new CompatError(403, NO_PERMISSION);
      }
      const given = Array.isArray(body?.items) ? (body.items as OldQcLine[]) : [];
      const byLine = new Map<number, OldQcLine>(given.map((g, i) => [Number(g?.itemIndex ?? i), g]));
      const lines = given.map((g, i) => {
        const l = grn.lines[Number(g?.itemIndex ?? i)];
        if (!l) throw new CompatError(400, `Line ${Number(g?.itemIndex ?? i) + 1} is not a line of ${grn.number}`);
        // As the inspector typed them, in the GRN's (the PO's) unit: the platform makes the stock figures from them. Paper
        // is checked in sheets (owner 2027-01-01): those are the stock figures themselves
        const inStock = num(g.acceptedStockQty) !== undefined || num(g.rejectedStockQty) !== undefined;
        return {
          lineId: l.id, ...(inStock ? { accepted: num(g.acceptedStockQty), rejected: num(g.rejectedStockQty) } : { acceptedQuantity: num(g.acceptedQty), rejectedQuantity: num(g.rejectedQty) }), reason: text(g.rejectionReasonCode) ?? undefined,
          note: text(g.rejectionReason) ?? undefined, remarks: text(g.qcRemarks) ?? undefined,
        };
      });
      const units = await unitsOf(ctx);
      const context = {
        number: grn.number, lines: grn.lines.map((l) => ({ itemName: l.itemName, uom: l.uom, decimals: units.decimals(l.uom), factor: l.quantity > 0 ? l.receivedStock / l.quantity : 1 })),
        qc: grn.lines.map((l, i) => ({ accepted: num(byLine.get(i)?.acceptedQty) ?? null, rejected: num(byLine.get(i)?.rejectedQty) ?? null, received: l.quantity })),
      };
      const done = await this.grns.recordQc(ctx, who, grnId, { inspectedOn: dayOf(body?.qualityCheckDate), notes: text(body?.qualityCheckNotes) ?? null, lines })
        .catch((e) => { throw reworded(e, context); });
      if (done.posted) await this.desk.arrived(ctx, grnId);
      // The inspection photos and reports uploaded with the result (the inspector's grn_qc may add a GRN's files)
      await attachUploads(this.files, ctx, who, grnId, body?.attachments);
      const { old, pr } = await this.reader.grn(ctx, grnId, done.grn);
      if (!done.posted) return oldOk(`Quality check completed. Not posted to stock yet: ${done.postError}`, mongoIds({ ...old, posted: false, postError: done.postError }));
      return oldOk(postedMessage(old, pr?.number ?? null), mongoIds({ ...old, replaced: [], posted: true }));
    });
  }

  /** Post to stock (grn_post): a GRN whose QC is recorded and not posted (qc_passed / qc_failed) */
  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('grn_post')
  @OldStatus({ 409: 400 })
  async post(@Auth() who: Principal, @Param('id') id: string) {
    return run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const done = await this.grns.post(ctx, who, grnId);
      await this.desk.arrived(ctx, grnId);
      const { old, pr } = await this.reader.grn(ctx, grnId, done.grn);
      return oldOk(postedMessage(old, pr?.number ?? null), mongoIds({ ...old, purchaseReturn: old.purchaseReturn, replaced: [] }));
    });
  }

  /**
   * Skip QC: the current app's GRNs that need no quality check (qualityCheckRequired false, set with grn_skip_qc). The
   * platform inspects every receipt (grn_skip_qc is read in as grn_qc): refused in the current app's words
   */
  @Post(':id/skip-qc')
  @HttpCode(200)
  @RequirePermission(QC)
  async skipQc(@Auth() who: Principal, @Param('id') id: string) {
    return run(this.db, who, async (ctx) => {
      const grn = await this.grns.get(ctx, await idIn(ctx.tx, grns, id, 'GRN not found'));
      throw new CompatError(400, `${grn.number} needs a quality check; it cannot be skipped. Complete the quality check instead.`);
    });
  }

  /** A QC recorded and not posted, set aside: the GRN waits for its QC again (the current app's words) */
  @Post(':id/reset-qc')
  @HttpCode(200)
  @RequirePermission(QC)
  @OldStatus({ 409: 400 })
  async resetQc(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('GRN QC reset successfully', await run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const before = await this.grns.get(ctx, grnId);
      if (!['qc_passed', 'qc_failed', 'qc_done'].includes(before.status)) throw new CompatError(400, `Cannot reset QC for GRN in '${statusWords(before.status).replace(/ /g, '_')}' status. Only QC passed/failed GRNs can be reset.`);
      const done = await this.grns.resetQc(ctx, who, grnId);
      return mongoIds((await this.reader.grn(ctx, grnId, done)).old);
    }));
  }

  /** Amend a cancelled GRN: a new draft for the same delivery (the platform numbers it from its range) */
  @Post(':id/amend')
  @RequirePermission(CREATE)
  @OldStatus({ 409: 400 })
  async amend(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('GRN amended', await run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const original = await this.grns.get(ctx, grnId);
      const po = await this.posOf(ctx, original.poIds);
      const units = await unitsOf(ctx);
      const made = await this.grns.amend(ctx, grnId, who).catch((e) => { throw reworded(e, poLinesContext(po, original.lines.map((l) => l.poLineId), units)); });
      return mongoIds((await this.reader.grn(ctx, made.id, made)).old);
    }));
  }

  /**
   * Before its QC is posted (its posting into quality inspection reversed), or posted (S5b: its receipt reversed; the
   * post right too, else the current app's plain refusal)
   */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(CREATE)
  @OldStatus({ 409: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('GRN cancelled', await run(this.db, who, async (ctx) => {
      const grnId = await idIn(ctx.tx, grns, id, 'GRN not found');
      const before = await this.grns.get(ctx, grnId);
      if (before.status === 'qc_done' && !can(who, 'grn_post', { companyId: before.companyId, plantId: before.plantId })) throw new CompatError(403, NO_PERMISSION);
      const done = await this.grns.cancel(ctx, grnId, typeof body?.reason === 'string' ? body.reason : '', who);
      return mongoIds((await this.reader.grn(ctx, grnId, done)).old);
    }));
  }
}
