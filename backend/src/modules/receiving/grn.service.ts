import { randomUUID } from 'node:crypto';
import { activeReasonsOf, reasonCodeSql, reasonIdOf } from '../masters/reason-views';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { assertNotGroup } from '../../core/org/location-tree';
import { Ctx } from '../../db/db.service';
import { companies, grnInspectionLines, grnInspections, grnLines, grns, items, poLines, purchaseOrders, storageLocations, suppliers } from '../../db/schema';
import type { UnitBook } from '../masters/domain/units';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { BatchService } from '../stock/batch.service';
import { receivedExpiry, unusableWhy } from '../stock/domain/batch-rules';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { checkCount, checkQc, checkVariance, NOT_POSTED, QcLineInput } from './domain/receiving-rules';
import { grnRejectReasons } from './grn-reject-views';
import { openWithTolerance } from '../purchasing/domain/po-receipt-rules';
import { PoService } from '../purchasing/po.service';
import { VendorStockHooks } from '../stock/vendor-stock-hooks';
import { StepKind, vendorStockKindOf } from '../process-steps/domain/process-step-rules';
import { PurchaseReturnService } from './purchase-return.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { HoldHistoryService } from '../stock/hold-history.service';
import { StoragePolicyService } from '../stock/storage-policy.service';
import { SettingsService } from '../../core/settings/settings.service';
import { GateEntryService } from './gate-entry.service';

export const GRN = 'GRN';
const CREATE = 'grn_create';
const QC = 'grn_qc';
/** Posting a GRN's QC to stock (the current app's grn_post): with the QC itself, or later by someone who holds it */
export const POST = 'grn_post';
/** Settings (the current app's over_receipt_tolerance_percent and require_batch_number) */
export const OVER_RECEIPT_PERCENT = 'receiving.over_receipt_percent';
export const BATCH_REQUIRED = 'receiving.batch_required';
/** How far a delivery's count may be from what its weight gives (%) before it is refused as a typing mistake */
export const COUNT_TOLERANCE_PERCENT = 'receiving.count_tolerance_percent';
/**
 * The right to receive beyond the over-receipt allowance (item or plant), with a reason (report 2026-12-01 item 20;
 * ERPNext: Stock Settings' Role Allowed to Over Deliver/Receive: one right for both)
 */
export const OVER_RECEIVE_RIGHT = 'overDeliveryReceipt_allow';
/** At most this many POs on one GRN */
const MAX_POS = 20;
/** A GRN whose QC is not posted yet: its goods are still in quality inspection (not received on the PO) */
export { NOT_POSTED };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const label = (s: string) => s.replace(/_/g, ' ');
const NO_ID = '00000000-0000-0000-0000-000000000000';

/** `expiryDate`: the supplier batch's expiry (else the receipt date + the item's shelf life, when it has one) */
export interface GrnLineInput {
  poLineId: string; quantity: number; challanQuantity?: number | null; varianceReason?: string | null; varianceNote?: string | null; batch?: string | null; expiryDate?: string | null;
  /** Counted in stock units, for a line bought in another unit (paper by the Kg, its sheets counted): optional */
  countedQuantity?: number | null;
}
export interface GrnInput {
  /** The PO the receipt is started from (the first); its lines may also be other POs' of the supplier and plant */
  poId?: string;
  /** Why it receives beyond the over-receipt allowance (only with the right overDeliveryReceipt_allow) */
  overReceiptReason?: string | null;
  storageLocationId?: string;
  receiptDate?: string | null;
  challanNo?: string | null;
  challanDate?: string | null;
  vehicleNo?: string | null;
  lrNo?: string | null;
  remarks?: string | null;
  /** The gate entry the goods came in by: the GRN takes it (one GRN at a time), its challan fills what is not given */
  gateEntryId?: string | null;
  lines?: GrnLineInput[];
  /** Counted pallet by pallet (owner 2027-01-01): a PO line may come on several lines, each pallet its own batch (<GRN number>-P<line>) */
  pallets?: boolean;
}
export interface QcInput { inspectedOn?: string | null; notes?: string | null; rejectLocationId?: string | null; lines?: QcLineInput[] }

type Po = Awaited<ReturnType<PoService['get']>>;
/** What the caller may do beyond the rules: receive more than the allowance there (right overDeliveryReceipt_allow) */
export interface GrnRights { mayOverReceive?: (org: { companyId: string; plantId: string }) => boolean }
/**
 * The POs of one delivery (report 2026-12-01 item 18; ERPNext: a Purchase Receipt from several Purchase Orders): the
 * first (the GRN's po_id) and every PO its lines are on, of one supplier, plant and company; `of`: a PO line's PO
 */
interface Pos { first: Po; all: Po[]; of: (poLineId: string) => Po | undefined }

/** A QC result in the GRN line's unit: as recorded, else (a QC recorded before it was kept) from the stock figures */
const qcInLineUnit = (l: { quantity: number; receivedStock: number; uom: string }, qc: { acceptedQty: string | null; rejectedQty: string | null; rejectedStock: string }, units: UnitBook) => {
  if (qc.acceptedQty !== null && qc.rejectedQty !== null) return { acceptedQty: Number(qc.acceptedQty), rejectedQty: Number(qc.rejectedQty) };
  const rejectedQty = l.receivedStock > 0 ? units.round((l.quantity * Number(qc.rejectedStock)) / l.receivedStock, l.uom) : 0;
  return { acceptedQty: units.round(l.quantity - rejectedQty, l.uom), rejectedQty };
};

/**
 * Goods receipts, as agreed for the current app (SAP: 101 into quality inspection stock, then the usage decision):
 * made against a sent PO, its lines are PO lines, never more than a line still has open; two steps on the GRN itself:
 * Create (a draft, editable) → Sent to QC, which posts the goods into quality inspection stock at a store location
 * (batch: the supplier's, else the GRN number), valued at the PO line's taxable value per stock unit (GST excluded,
 * the PO discount included; charges not allocated yet). The QC is its own step and right (grn_qc; the receiver needs
 * grn_qc_own): accepted goods become usable and count as received on the PO, rejected goods go to blocked stock and
 * into a purchase return made at once. Cancelled before its QC only (its posting reversed). Each line keeps the expiry
 * its delivery came with (the supplier batch's, else the receipt date + the item's shelf life); an expired batch, or
 * one a failed retest blocked, is never accepted.
 */
@Injectable()
export class GrnService {
  constructor(
    private readonly docs: DocumentService,
    private readonly pos: PoService,
    private readonly items: ItemsService,
    private readonly ledger: StockLedgerService,
    private readonly returns: PurchaseReturnService,
    private readonly audit: AuditService,
    private readonly batches: BatchService,
    private readonly settings: SettingsService,
    private readonly gates: GateEntryService,
    private readonly vendorStock: VendorStockHooks,
    private readonly holds: HoldHistoryService,
    private readonly storage: StoragePolicyService,
  ) {}

  /** Goods are received against a sent PO: not a draft, cancelled, on hold or complete one */
  private assertReceivable(po: Po) {
    if (['draft', 'pending_approval', 'approved'].includes(po.status)) throw new DomainError(`${po.label} is not sent yet: goods are received against a sent PO`, 409);
    if (po.status === 'cancelled') throw new DomainError(`${po.number} is cancelled: nothing can be received against it`, 409);
    // The current app's words: why it is held, and that nothing is received until it is resumed
    if (po.onHold) throw new DomainError(`${po.number} is on hold${po.holdReason ? ` (${po.holdReason})` : ''}; goods cannot be received against it until it is resumed.`, 409);
    if (po.status !== 'sent' && po.status !== 'partially_received') throw new DomainError(`${po.number} is ${label(po.status)}: nothing more is expected on it`, 409);
  }

  /**
   * The POs of a delivery, locked in a fixed order (receiving locks a PO before it reads it): the first, and the POs
   * its lines are on. One supplier, plant and company; each one goods are received against
   */
  private async posOf(ctx: Ctx, firstId: string, poLineIds: string[], check = true): Promise<Pos> {
    const ofLines = poLineIds.length ? (await ctx.tx.select({ poId: poLines.poId }).from(poLines).where(inArray(poLines.id, poLineIds))).map((r) => r.poId) : [];
    const ids = [...new Set([firstId, ...ofLines])];
    if (ids.length > MAX_POS) throw new DomainError(`One GRN takes at most ${MAX_POS} POs`, 422);
    const locked = new Map<string, Po>();
    for (const id of [...ids].sort()) locked.set(id, await this.pos.lock(ctx, id));
    const all = ids.map((id) => locked.get(id) as Po);
    const first = all[0];
    for (const po of all.slice(1)) {
      if (po.supplierId !== first.supplierId) throw new DomainError(`${po.label} is ${po.supplierName}'s, not ${first.supplierName}'s: one GRN takes the POs of one supplier`, 422);
      if (po.plantId !== first.plantId || po.companyId !== first.companyId) throw new DomainError(`${po.label} is for another plant than ${first.label}: one GRN takes the POs of one plant`, 422);
    }
    if (check) for (const po of all) this.assertReceivable(po);
    const byLine = new Map(all.flatMap((po) => po.lines.map((l) => [l.id, po] as const)));
    return { first, all, of: (id) => byLine.get(id) };
  }

  /** The POs' names for a message: "PO-1" or "PO-1, PO-2" */
  private namesOf(p: Pos) {
    return p.all.map((po) => po.number ?? po.label).join(', ');
  }

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  private date(value: string | null | undefined, what: string, today: string): string | null {
    if (!value) return null;
    if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new DomainError(`${what} is a date like ${today} ("${value}")`, 422);
    if (value > today) throw new DomainError(`${what} can't be in the future (${value})`, 422);
    return value;
  }

  /** A store location of the PO's plant (accepted goods are usable there; quarantine and scrap locations are not) */
  private async storeOf(ctx: Ctx, id: string | undefined, plantId: string) {
    if (!id) throw new DomainError('Where are the goods put? (storage location)', 422);
    const [loc] = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, id)).limit(1);
    if (!loc) throw new DomainError('Storage location not found', 404);
    if (loc.plantId !== plantId) throw new DomainError(`${loc.name} is not at the PO's plant`, 422);
    if (loc.status !== 1) throw new DomainError(`${loc.name} is not active`, 422);
    if (loc.kind !== 'store') throw new DomainError(`${loc.name} is a ${loc.kind} location: goods are received into a store location`, 422);
    assertNotGroup(loc);
    return loc;
  }

  /** Each item received only where it may be kept (its Storage Policy's allowed places, when it lists any) */
  private async assertKept(ctx: Ctx, plantId: string, locationId: string, itemIds: string[]) {
    const ids = [...new Set(itemIds)];
    if (!ids.length) return;
    const [loc] = await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, kind: storageLocations.kind }).from(storageLocations).where(eq(storageLocations.id, locationId)).limit(1);
    const rows = await ctx.tx.select({ id: items.id, itemType: items.itemType, name: items.name }).from(items).where(inArray(items.id, ids));
    for (const item of rows) await this.storage.assertMayKeep(ctx, { plantId, item, location: loc }, item.name);
  }

  /** What is here already on these POs and not received yet: their open GRNs by line, and the POs with an open gate entry */
  async arrivedOn(ctx: Ctx, poIds: string[]) {
    if (!poIds.length) return { lines: new Map<string, number>(), atGate: new Set<string>() };
    const lines = await ctx.tx.execute<{ id: string; q: string }>(sql`
      select gl.po_line_id as id, sum(gl.received_stock) as q from grn_lines gl join documents d on d.id = gl.grn_id join po_lines pl on pl.id = gl.po_line_id
      where pl.po_id in ${poIds} and d.status in ${NOT_POSTED} group by gl.po_line_id`);
    const gates = await ctx.tx.execute<{ id: string }>(sql`
      select g.po_id as id from gate_entries g join documents d on d.id = g.id where d.status = 'open' and g.po_id in ${poIds}
      union select pl.po_id from gate_entry_lines gl join documents d on d.id = gl.gate_entry_id join po_lines pl on pl.id = gl.po_line_id where d.status = 'open' and pl.po_id in ${poIds}`);
    return { lines: new Map(lines.rows.map((r) => [r.id, Number(r.q)])), atGate: new Set(gates.rows.map((r) => r.id)) };
  }

  /** What other GRNs not yet checked claim on each PO line (stock units, and the PO line's unit), with their numbers */
  private async inOpenGrns(ctx: Ctx, poLineIds: string[], exceptGrnId?: string) {
    if (!poLineIds.length) return new Map<string, { quantity: number; orderQuantity: number; numbers: string }>();
    const res = await ctx.tx.execute<{ po_line_id: string; q: string; oq: string; numbers: string }>(sql`
      select gl.po_line_id, sum(gl.received_stock) as q, sum(gl.quantity) as oq, string_agg(distinct d.number, ', ') as numbers
      from grn_lines gl join grns g on g.id = gl.grn_id join documents d on d.id = g.id
      where gl.po_line_id in ${poLineIds} and d.status in ${NOT_POSTED} ${exceptGrnId ? sql`and g.id <> ${exceptGrnId}` : sql``}
      group by gl.po_line_id`);
    return new Map(res.rows.map((r) => [r.po_line_id, { quantity: Number(r.q), orderQuantity: Number(r.oq), numbers: r.numbers }]));
  }

  /**
   * The lines as stored: PO lines, in their unit and in stock units, never more than each still has open; the expiry
   * each delivery comes with on `receiptDate`
   */
  private async lineValues(ctx: Ctx, pos: Pos, input: GrnLineInput[] | undefined, receiptDate: string, exceptGrnId?: string, beyond: { allowed: boolean; reason: string | null } = { allowed: false, reason: null }, pallets = false) {
    if (!Array.isArray(input) || !input.length) throw new DomainError('A GRN needs at least one line', 422);
    if (input.length > 200) throw new DomainError('A GRN has at most 200 lines', 422);
    const po = pos.first;
    const claimed = await this.inOpenGrns(ctx, pos.all.flatMap((p) => p.lines.map((l) => l.id)), exceptGrnId);
    const overOf = await this.overReceiptOf(ctx, po, pos.all.flatMap((p) => p.lines.map((l) => l.itemId)));
    const exceeded: string[] = [];
    const batchRequired = (await this.settings.get<boolean>(ctx, BATCH_REQUIRED, { companyId: po.companyId, plantId: po.plantId })).value;
    const countTolerance = (await this.settings.get<number>(ctx, COUNT_TOLERANCE_PERCENT, { companyId: po.companyId, plantId: po.plantId })).value;
    const seen = new Map<string, number>();
    const out = [];
    // The quantity-difference reasons: the Reasons master's (owner 2026-11-21)
    const varianceCodes = (await activeReasonsOf(ctx, 'grn_variance')).map((r) => r.code);
    for (const [i, l] of input.entries()) {
      const at = `Line ${i + 1}`;
      const linePo = l?.poLineId ? pos.of(l.poLineId) : undefined;
      const pl = linePo?.lines.find((x) => x.id === l?.poLineId);
      if (!pl || !linePo) throw new DomainError(`${at} is not a line of ${this.namesOf(pos)}`, 422);
      const before = roundTo(input.slice(0, i).filter((x) => x?.poLineId === pl.id).reduce((t, x) => t + x.quantity, 0), 3);
      if (seen.has(pl.id) && !pallets) throw new DomainError(`${at} repeats line ${seen.get(pl.id)} (the same PO line): change the quantity there instead`, 422);
      seen.set(pl.id, i + 1);
      if (pl.status === 'cancelled') throw new DomainError(`${at}: line ${pl.lineNo} of ${linePo.number} is cancelled`, 409);
      if (!(typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0)) throw new DomainError(`${at}: the quantity received must be more than 0`, 422);
      const units = await unitsOf(ctx);
      units.assertQuantity(l.quantity, pl.uom, at);
      const decimals = units.decimals(pl.stockUom);
      // In the PO line's own conversion (SAP: the PO item's), not the item's as it may be now
      const receivedStock = roundTo(l.quantity * pl.factor, decimals);
      if (receivedStock <= 0) throw new DomainError(`${at}: ${l.quantity} ${pl.uom} is less than one ${pl.stockUom}`, 422);
      // In the PO line's own unit (SAP: a receipt is checked against the PO's open quantity in the order unit)
      const other = claimed.get(pl.id);
      // The item's own over-receipt allowance, else the plant's (report 2026-12-01 item 20); beyond it only with the
      // right overDeliveryReceipt_allow and a reason (never more than was ordered with nothing at all open is a typing check)
      const over = overOf(pl.itemId);
      const open = openWithTolerance(pl, other?.orderQuantity ?? 0, over);
      if (roundTo(before + l.quantity - open, 3) > 0) {
        const said = `${at}: only ${open} ${pl.uom} ${open === 1 ? 'is' : 'are'} still open on ${linePo.number}${over > 0 ? ` (with ${over}% over-receipt allowed)` : ''}${other ? ` (${other.orderQuantity} ${pl.uom} in ${other.numbers}, not checked yet)` : ''}`;
        if (!beyond.allowed) throw new DomainError(beyond.reason !== null ? `${said}. Receiving more needs the right ${OVER_RECEIVE_RIGHT}` : said, 409);
        if (!beyond.reason) throw new DomainError(`${said}: say why more is received (the over-receipt reason)`, 422);
        exceeded.push(`${linePo.number} line ${pl.lineNo}: ${roundTo(before + l.quantity, 3)} ${pl.uom} (${open} open)`);
      }
      const varianceReason = checkVariance(at, { quantity: l.quantity, challanQuantity: l.challanQuantity, varianceReason: l.varianceReason }, varianceCodes);
      const countedStock = checkCount(at, { counted: l.countedQuantity, expected: receivedStock, boughtIn: pl.uom, stockUom: pl.stockUom, decimals, tolerancePercent: countTolerance });
      const supplierBatch = (l.batch || '').trim();
      if (batchRequired && !supplierBatch) throw new DomainError(`${at}: a batch / lot number is required on every receipt (setting ${BATCH_REQUIRED})`, 422);
      if (supplierBatch.length > 60) throw new DomainError(`${at}: the batch is at most 60 characters`, 422);
      // A supplier batch already in stock has its expiry date; a batch named after this GRN is new
      const known = supplierBatch ? await this.batches.record(ctx, linePo.companyId, pl.itemId, supplierBatch) : null;
      const item = await this.items.get(ctx, pl.itemId);
      const expiry = receivedExpiry(at, { entered: l.expiryDate, receiptDate, shelfLifeDays: item.shelfLifeDays, batch: known?.state ?? null });
      out.push({
        lineNo: i + 1, poLineId: pl.id, itemId: pl.itemId, quantity: l.quantity, uom: pl.uom, receivedStock, countedStock,
        challanQuantity: l.challanQuantity ?? null, varianceReason, varianceNote: varianceReason ? (l.varianceNote?.trim() || null) : null, supplierBatch,
        expiryDate: expiry.expiryDate, expiryFrom: expiry.from,
      });
    }
    return Object.assign(out, { exceeded });
  }

  /**
   * The header, checked. The receipt date: not in the future, not before the PO was sent (goods come against a sent
   * order), not in a closed stock period
   */
  private async header(ctx: Ctx, pos: Pos, input: GrnInput) {
    const po = pos.first;
    const location = await this.storeOf(ctx, input.storageLocationId, po.plantId);
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, po.companyId));
    const today = localToday(c.timeZone);
    const receiptDate = this.date(input.receiptDate, 'The receipt date', today) ?? today;
    for (const p of pos.all) {
      const sentOn = p.sentAt ? localToday(c.timeZone, new Date(p.sentAt)) : null;
      if (sentOn && receiptDate < sentOn) throw new DomainError(`The receipt date ${receiptDate} is before ${p.number} was sent (${sentOn}): goods are received against a sent order; check the date on the challan`, 422);
    }
    // Stock Settings: not in frozen stock (unless the user may edit frozen stock)
    await this.ledger.checkPostingDate(ctx, { companyId: po.companyId, plantIds: [po.plantId] }, receiptDate).catch((e) => {
      if (e instanceof DomainError) throw new DomainError(`The receipt date ${receiptDate}: ${e.message}`, e.httpStatus);
      throw e;
    });
    return {
      storageLocationId: location.id,
      receiptDate,
      challanNo: input.challanNo?.trim() || null,
      challanDate: this.date(input.challanDate, 'The challan date', today),
      vehicleNo: input.vehicleNo?.trim() || null,
      lrNo: input.lrNo?.trim() || null,
      remarks: input.remarks?.trim() || null,
    };
  }

  async create(ctx: Ctx, input: GrnInput, actor?: Principal, rights: GrnRights = {}) {
    if (!input.poId) throw new DomainError('Which PO are the goods for?', 422);
    const first = await this.pos.get(ctx, input.poId);
    if (actor) assertCan(actor, CREATE, { companyId: first.companyId, plantId: first.plantId }, `receive goods on ${first.number}`);
    this.assertReceivable(first);
    const pos = await this.posOf(ctx, input.poId, (input.lines ?? []).map((l) => l?.poLineId).filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)));
    const po = pos.first;
    const id = randomUUID();
    // The gate entry is taken first (locked: two GRNs from one entry at once, one wins); its challan fills the rest
    const gate = input.gateEntryId ? await this.gates.claimForGrn(ctx, input.gateEntryId, pos.all.map((p) => p.id), id) : null;
    const filled: GrnInput = gate ? {
      ...input,
      challanNo: input.challanNo ?? gate.challanNo, challanDate: input.challanDate ?? gate.challanDate, vehicleNo: input.vehicleNo ?? gate.vehicleNo, lrNo: input.lrNo ?? gate.lrNo,
      lines: input.lines?.map((l) => ({ ...l, challanQuantity: l.challanQuantity ?? gate.challanByLine.get(l.poLineId) ?? null })),
    } : input;
    const head = await this.header(ctx, pos, filled);
    const beyond = this.beyondOf(input, po, rights);
    const lines = await this.lineValues(ctx, pos, filled.lines, head.receiptDate, undefined, beyond, input.pallets === true);
    await this.assertKept(ctx, po.plantId, head.storageLocationId, lines.map((l) => l.itemId));
    const { label: number } = await this.docs.register(ctx, { id, docType: GRN, companyId: po.companyId, plantId: po.plantId, from: { id: po.id, relation: 'received_as' } });
    // Every other PO on it links to it too (document flow)
    for (const other of pos.all.slice(1)) await this.docs.link(ctx, { fromId: other.id, toId: id, relation: 'received_as' });
    await ctx.tx.insert(grns).values({
      id, tenantId: ctx.tenantId, companyId: po.companyId, plantId: po.plantId, poId: po.id, supplierId: po.supplierId, ...head, gateEntryId: gate?.id ?? null, createdBy: ctx.userId,
      ...(lines.exceeded.length ? { overReceiptReason: beyond.reason, overReceiptBy: ctx.userId } : {}),
    });
    if (gate) await this.gates.linkGrn(ctx, gate.id, id);
    await this.insertLines(ctx, id, number, lines, input.pallets === true);
    if (lines.exceeded.length) await this.audit.record(ctx, { docType: GRN, docId: id, action: 'update', changes: [{ field: 'over-receipt', from: null, to: lines.exceeded }], reason: beyond.reason });
    return this.get(ctx, id);
  }

  /** May this GRN go beyond the over-receipt allowance: the right there, and the reason given (null: none given) */
  private beyondOf(input: GrnInput, po: { companyId: string; plantId: string }, rights: GrnRights) {
    const reason = typeof input.overReceiptReason === 'string' && input.overReceiptReason.trim() ? input.overReceiptReason.trim().slice(0, 500) : null;
    return { allowed: !!rights.mayOverReceive?.({ companyId: po.companyId, plantId: po.plantId }), reason };
  }

  private async insertLines(ctx: Ctx, grnId: string, number: string, lines: Awaited<ReturnType<GrnService['lineValues']>>, pallets = false) {
    await ctx.tx.insert(grnLines).values(lines.map((l) => ({
      tenantId: ctx.tenantId, grnId, lineNo: l.lineNo, poLineId: l.poLineId, itemId: l.itemId, quantity: String(l.quantity), uom: l.uom, receivedStock: String(l.receivedStock),
      countedStock: l.countedStock === null ? null : String(l.countedStock), challanQuantity: l.challanQuantity === null ? null : String(l.challanQuantity), varianceReason: l.varianceReason, varianceNote: l.varianceNote,
      supplierBatch: l.supplierBatch, batch: l.supplierBatch || (pallets ? `${number}-P${l.lineNo}` : number), expiryDate: l.expiryDate, expiryFrom: l.expiryFrom,
    })));
  }

  /** The GRN with its PO locked first (every path that moves receipt quantities takes the PO lock, then reads) */
  private async locked(ctx: Ctx, grnId: string) {
    const [h] = await ctx.tx.select({ poId: grns.poId }).from(grns).where(eq(grns.id, grnId)).limit(1);
    if (!h) throw new DomainError('GRN not found', 404);
    const lineIds = (await ctx.tx.select({ id: grnLines.poLineId }).from(grnLines).where(eq(grnLines.grnId, grnId))).map((r) => r.id);
    const pos = await this.posOf(ctx, h.poId, lineIds, false);
    return { po: pos.first, pos, grn: await this.get(ctx, grnId) };
  }

  /** A draft only: header and lines replaced, quantities checked again against the PO */
  async update(ctx: Ctx, grnId: string, input: GrnInput, actor?: Principal, rights: GrnRights = {}) {
    const { po, grn } = await this.locked(ctx, grnId);
    if (actor) assertCan(actor, CREATE, { companyId: grn.companyId, plantId: grn.plantId }, `edit ${grn.number}`);
    if (grn.status !== 'draft') throw new DomainError(`${grn.number} is ${label(grn.status)}: only a draft GRN is edited`, 409);
    if (input.poId && input.poId !== grn.poId) throw new DomainError('A GRN\'s PO can\'t change', 422);
    // Its POs as its lines will be (other POs of the supplier may come in or go)
    const pos = await this.posOf(ctx, po.id, (input.lines ?? grn.lines).map((l) => l?.poLineId).filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)));
    const head = await this.header(ctx, pos, { ...grn, ...input });
    const changes = [];
    for (const field of Object.keys(head) as (keyof typeof head)[]) {
      if ((grn as Record<string, unknown>)[field] !== head[field]) changes.push({ field, from: (grn as Record<string, unknown>)[field], to: head[field] });
    }
    await ctx.tx.update(grns).set({ ...head, updatedAt: new Date() }).where(eq(grns.id, grnId));
    // The lines again when they or the receipt date change (a shelf-life expiry follows the receipt date)
    const lineInput = input.lines ?? (head.receiptDate !== grn.receiptDate
      // The sheets counted kept (a catch-weight count is not lost when only the date changes)
      ? grn.lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, countedQuantity: l.countedStock, challanQuantity: l.challanQuantity, varianceReason: l.varianceReason, varianceNote: l.varianceNote, batch: l.supplierBatch, expiryDate: l.expiryFrom === 'supplier' ? l.expiryDate : null }))
      : undefined);
    if (!lineInput && head.storageLocationId !== grn.storageLocationId) await this.assertKept(ctx, po.plantId, head.storageLocationId, grn.lines.map((l) => l.itemId));
    if (lineInput) {
      const beyond = this.beyondOf({ overReceiptReason: input.overReceiptReason ?? grn.overReceiptReason }, po, rights);
      // A delivery taken pallet by pallet stays so (each of its lines its own batch)
      const pallets = input.pallets ?? grn.lines.some((l) => l.batch === `${grn.number}-P${l.lineNo}`);
      const lines = await this.lineValues(ctx, pos, lineInput, head.receiptDate, grnId, beyond, pallets);
      if (lines.exceeded.length) {
        await ctx.tx.update(grns).set({ overReceiptReason: beyond.reason, overReceiptBy: ctx.userId }).where(eq(grns.id, grnId));
        changes.push({ field: 'over-receipt', from: null, to: lines.exceeded });
      } else if (grn.overReceiptReason) await ctx.tx.update(grns).set({ overReceiptReason: null, overReceiptBy: null }).where(eq(grns.id, grnId));
      const linked = new Set(grn.poIds);
      for (const other of pos.all.filter((p) => !linked.has(p.id))) await this.docs.link(ctx, { fromId: other.id, toId: grnId, relation: 'received_as' });
      await this.assertKept(ctx, po.plantId, head.storageLocationId, lines.map((l) => l.itemId));
      const before = grn.lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, batch: l.supplierBatch, expiryDate: l.expiryDate }));
      const after = lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, batch: l.supplierBatch, expiryDate: l.expiryDate }));
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'lines', from: before, to: after });
      await ctx.tx.delete(grnLines).where(eq(grnLines.grnId, grnId));
      await this.insertLines(ctx, grnId, grn.number, lines, pallets);
    }
    if (changes.length) await this.audit.record(ctx, { docType: GRN, docId: grnId, action: 'update', changes });
    return this.get(ctx, grnId);
  }

  /**
   * Sent to QC: the goods are posted into quality inspection stock at the GRN's store location, valued at the PO
   * line's landed cost per stock unit (taxable value + its share of the PO's charges + GST that can't be claimed
   * back). Quantities are checked against the PO once more
   */
  async sendToQc(ctx: Ctx, grnId: string, actor?: Principal) {
    const { pos, grn } = await this.locked(ctx, grnId);
    if (actor) assertCan(actor, CREATE, { companyId: grn.companyId, plantId: grn.plantId }, `send ${grn.number} to QC`);
    if (grn.status !== 'draft') throw new DomainError(`${grn.number} is ${label(grn.status)}: only a draft GRN is sent to QC`, 409);
    for (const p of pos.all) this.assertReceivable(p);
    // Checked again; one let beyond its allowance (a reason and the right, when it was saved) stays so
    await this.lineValues(ctx, pos, grn.lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, challanQuantity: l.challanQuantity, varianceReason: l.varianceReason, batch: l.supplierBatch })), grn.receiptDate, grnId,
      { allowed: !!grn.overReceiptReason, reason: grn.overReceiptReason }, new Set(grn.lines.map((l) => l.poLineId)).size < grn.lines.length);
    // Deliveries of the same supplier batch may be in quality inspection together: they share its lot, and what
    // leaves it (accepted, rejected, a cancelled GRN) leaves at the lot's moving average
    const landed = new Map<string, number>();
    for (const p of pos.all) for (const [k, v] of await this.pos.landedRates(ctx, p)) landed.set(k, v);
    const posted = await this.ledger.post(ctx, {
      postingDate: grn.receiptDate, reference: { docId: grnId }, idempotencyKey: `GRN:${grnId}:receipt`, reason: `${grn.number}: received from ${grn.supplierName} on ${this.namesOf(pos)}, in quality inspection`,
      // The expiry the delivery brings goes on its batch (one the batch already had is its own)
      lines: grn.lines.map((l) => {
        // Valued at what the PO charges for the quantity received in its own unit (100.123 Kg × the Kg's landed cost),
        // whatever the rounding to whole sheets (SAP: the receipt's value is order quantity × price)
        const pl = (pos.of(l.poLineId) as Po).lines.find((x) => x.id === l.poLineId) as Po['lines'][number];
        const unitCost = landed.get(l.poLineId) as number;
        const rate = pl.uom === l.stockUom || !(l.receivedStock > 0 && pl.quantity > 0) ? unitCost : (unitCost * pl.quantityStock * (l.quantity / pl.quantity)) / l.receivedStock;
        return {
          movementType: 'receipt', itemId: l.itemId, storageLocationId: grn.storageLocationId, batch: l.batch, stockType: 'quality', quantity: l.receivedStock, uom: l.stockUom,
          rate, expiryDate: l.expiryFrom === 'batch' ? null : l.expiryDate, source: { docType: GRN, lineId: l.id },
        };
      }),
    }, { fromDocument: true });
    await this.docs.transition(ctx, { id: grnId, action: 'send_to_qc' });
    await ctx.tx.update(grns).set({ sentToQcAt: new Date(), sentToQcBy: ctx.userId, receiptDocId: posted.id, updatedAt: new Date() }).where(eq(grns.id, grnId));
    return { grn: await this.get(ctx, grnId), materialDocument: posted };
  }

  /** Rejected goods go to blocked stock: the location named (the GRN's own or a quarantine location of its plant), else the plant's quarantine, else the GRN's own */
  private async rejectLocation(ctx: Ctx, grn: { storageLocationId: string; plantId: string }, id: string | null | undefined) {
    if (id) {
      const [loc] = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, id)).limit(1);
      if (!loc) throw new DomainError('Storage location for rejected goods not found', 404);
      if (loc.plantId !== grn.plantId || loc.status !== 1) throw new DomainError(`${loc.name} is not an active location of the GRN's plant`, 422);
      if (loc.id !== grn.storageLocationId && loc.kind !== 'quarantine') throw new DomainError(`Rejected goods stay where they were received or go to a quarantine location (${loc.name} is a ${loc.kind} location)`, 422);
      assertNotGroup(loc, 'Rejected goods');
      return loc.id;
    }
    // (a quarantine that is a group of racks and bins holds no stock itself: one of its bins)
    const [quarantine] = await ctx.tx.select({ id: storageLocations.id }).from(storageLocations)
      .where(and(eq(storageLocations.plantId, grn.plantId), eq(storageLocations.kind, 'quarantine'), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false))).orderBy(asc(storageLocations.code)).limit(1);
    return quarantine?.id ?? grn.storageLocationId;
  }

  /**
   * The quality check, by an inspector (grn_qc; the person who received or sent the GRN needs grn_qc_own): every
   * line's accepted + rejected = received, recorded as the inspector found it (frozen). When the inspector may also
   * post to stock (grn_post) the QC is posted at once (the current app's postAfterQc); otherwise, or when the posting
   * is refused (a closed period …), the GRN waits as QC passed / QC failed for someone who may post it (post), and the
   * answer says why (postError)
   */
  async recordQc(ctx: Ctx, actor: Principal, grnId: string, input: QcInput) {
    const { grn } = await this.locked(ctx, grnId);
    const org = { companyId: grn.companyId, plantId: grn.plantId };
    assertCan(actor, QC, org, `record the QC of ${grn.number}`);
    if (grn.status === 'draft') throw new DomainError(`${grn.number} is still a draft: send it to QC first`, 409);
    if (['qc_done', 'qc_passed', 'qc_failed'].includes(grn.status)) throw new DomainError(`${grn.number} was already checked${grn.inspection ? ` on ${grn.inspection.inspectedOn}` : ''}`, 409);
    if (grn.status !== 'sent_to_qc') throw new DomainError(`${grn.number} is ${label(grn.status)}`, 409);
    if ([grn.createdBy, grn.sentToQcBy].includes(actor.userId) && !can(actor, `${QC}_own`, org)) {
      throw new DomainError(`You received ${grn.number}: recording its QC needs the right ${QC}_own (the receiver is not the inspector)`, 403);
    }
    // A held PO takes no new deliveries; goods already received are checked as usual (SAP / Dynamics 365: a hold
    // stops new commitments and receipts, not the handling of stock in hand)
    const today = await this.today(ctx, grn.companyId);
    const inspectedOn = this.date(input.inspectedOn, 'The QC date', today) ?? today;
    if (inspectedOn < grn.receiptDate) throw new DomainError(`The QC of ${grn.number} can't be dated ${inspectedOn}: the goods were received on ${grn.receiptDate}`, 422);
    const units = await unitsOf(ctx);
    const results = checkQc(grn.lines.map((l) => ({
      id: l.id, lineNo: l.lineNo, receivedStock: l.receivedStock, uom: l.stockUom, decimals: units.decimals(l.stockUom), quantity: l.quantity, entryUom: l.uom, entryDecimals: units.decimals(l.uom),
    })), input.lines || [], await grnRejectReasons(ctx));
    // Expired goods, or a batch a failed retest blocked, are rejected, never accepted
    for (const l of grn.lines.filter((x) => (results.get(x.id) as { accepted: number }).accepted > 0)) {
      const why = unusableWhy(l.itemName, (await this.batches.record(ctx, grn.companyId, l.itemId, l.batch))?.state ?? null, inspectedOn);
      if (why) throw new DomainError(`Line ${l.lineNo}: ${why}: it can't be accepted (reject it)`, 409);
    }
    // A counted delivery's accepted goods take the count: a shortfall comes out of them, so it can't be more
    for (const l of grn.lines.filter((x) => x.countedStock !== null)) {
      const short = roundTo(l.receivedStock - (l.countedStock as number), 3);
      const accepted = (results.get(l.id) as { accepted: number }).accepted;
      if (short > 0 && short >= accepted) {
        throw new DomainError(`Line ${l.lineNo}: the count is ${short} ${l.stockUom} short of what the weight gives, and that comes out of the accepted goods: accept more than ${short} ${l.stockUom}, or check the count`, 422);
      }
    }
    const anyRejected = [...results.values()].some((r) => r.rejected > 0);
    const rejectLocationId = anyRejected ? await this.rejectLocation(ctx, grn, input.rejectLocationId) : null;
    const [inspection] = await ctx.tx.insert(grnInspections).values({
      tenantId: ctx.tenantId, grnId, inspectedBy: actor.userId, inspectedOn, notes: input.notes?.trim() || null, rejectLocationId, materialDocId: null, round: grn.qcRound,
    }).returning({ id: grnInspections.id, seq: grnInspections.seq });
    // Each reject reason kept by its id (the Reasons master's, kind grn_reject)
    const reasonIds = new Map<string, string>();
    for (const code of new Set([...results.values()].map((r) => r.reason).filter((c): c is string => !!c))) reasonIds.set(code, await reasonIdOf(ctx, 'grn_reject', code));
    await ctx.tx.insert(grnInspectionLines).values(grn.lines.map((l) => {
      const r = results.get(l.id) as NonNullable<ReturnType<typeof results.get>>;
      return {
        tenantId: ctx.tenantId, inspectionId: inspection.id, grnLineId: l.id, acceptedStock: String(r.accepted), rejectedStock: String(r.rejected), acceptedQty: String(r.acceptedQty), rejectedQty: String(r.rejectedQty),
        rejectionReasonId: r.reason ? reasonIds.get(r.reason) ?? null : null, rejectionNote: r.note, remarks: r.remarks,
      };
    }));
    const passed = [...results.values()].some((r) => r.accepted > 0);
    const waits = async (postError: string) => {
      await this.docs.transition(ctx, { id: grnId, action: passed ? 'record_qc_passed' : 'record_qc_failed' });
      return { grn: await this.get(ctx, grnId), materialDocument: null, purchaseReturnId: null, replacementsClosed: [] as string[], posted: false, postError };
    };
    if (!can(actor, POST, org)) return waits('QC is saved; someone with the "post to stock" right posts it to stock.');
    try {
      // A savepoint: a posting refused (a closed period …) leaves the QC as recorded, waiting to be posted
      return { ...(await ctx.tx.transaction((tx) => this.postQc({ ...ctx, tx }, grnId, 'record_qc')) ), posted: true, postError: null };
    } catch (e) {
      if (e instanceof DomainError) return waits(e.message);
      throw e;
    }
  }

  /**
   * Post to stock (the current app's Post; SAP: the usage decision's stock posting): a GRN whose QC is recorded but
   * not posted (QC passed / QC failed), by someone with grn_post: its accepted goods become usable and count as
   * received on the PO, its rejected goods go to blocked stock and a purchase return
   */
  async post(ctx: Ctx, actor: Principal, grnId: string) {
    const { grn } = await this.locked(ctx, grnId);
    assertCan(actor, POST, { companyId: grn.companyId, plantId: grn.plantId }, `post ${grn.number} to stock`);
    if (grn.status === 'qc_done') throw new DomainError(`${grn.number} is already completed and its goods are in stock`, 409);
    if (grn.status === 'cancelled') throw new DomainError(`${grn.number} is cancelled`, 409);
    if (grn.status !== 'qc_passed' && grn.status !== 'qc_failed') throw new DomainError(`Finish the quality check of ${grn.number} first.`, 409);
    return this.postQc(ctx, grnId, 'post');
  }

  /**
   * The QC's stock posting: accepted goods move quality → usable and count as received on the PO; rejected goods move
   * quality → blocked (batch QC-<GRN>) and into a purchase return made now; deliveries may replace an earlier return's
   * goods (replacement counts last). Posted on the QC's date
   */
  private async postQc(ctx: Ctx, grnId: string, action: 'record_qc' | 'post') {
    const { pos, grn } = await this.locked(ctx, grnId);
    const [inspection] = await ctx.tx.select().from(grnInspections).where(and(eq(grnInspections.grnId, grnId), eq(grnInspections.round, grn.qcRound))).limit(1);
    if (!inspection) throw new DomainError(`${grn.number} has no QC recorded`, 409);
    const result = (l: (typeof grn.lines)[number]) => l.qc as NonNullable<(typeof grn.lines)[number]['qc']>;
    const blockedBatch = `QC-${grn.number}`;
    const rejectLocationId = inspection.rejectLocationId;
    const postings = [];
    for (const l of grn.lines) {
      const r = result(l);
      const source = { docType: GRN, lineId: l.id };
      const from = { itemId: l.itemId, storageLocationId: grn.storageLocationId, batch: l.batch, stockType: 'quality', source };
      if (r.accepted > 0) postings.push({ movementType: 'transfer', ...from, quantity: r.accepted, uom: l.stockUom, toStockType: 'unrestricted' });
      if (r.rejected > 0) postings.push({ movementType: 'transfer', ...from, quantity: r.rejected, uom: l.stockUom, toStorageLocationId: rejectLocationId as string, toBatch: blockedBatch, toStockType: 'blocked' });
      // Counted (catch weight): the accepted goods take the count, quantity only (their value stays the weight's); with
      // nothing accepted nothing takes it, and the delivery goes back at the weight's figure
      const difference = l.countedStock === null || r.accepted <= 0 ? 0 : roundTo(l.countedStock - l.receivedStock, 3);
      if (difference !== 0) {
        postings.push({
          movementType: difference > 0 ? 'receipt_count_more' : 'receipt_count_less', itemId: l.itemId, storageLocationId: grn.storageLocationId, batch: l.batch,
          stockType: 'unrestricted', quantity: Math.abs(difference), uom: l.stockUom, source,
        });
      }
    }
    // Goods of a PO delivered to a tooling vendor are not for our jobs: they go on into the vendor's count below
    const toVendor = pos.all.filter((p) => p.deliverToSupplierId && p.deliverToKind).map((p) => ({
      supplierId: p.deliverToSupplierId as string, kind: vendorStockKindOf(p.deliverToKind), name: p.deliverTo?.name ?? 'the vendor',
      lines: grn.lines.filter((l) => pos.of(l.poLineId)?.id === p.id && result(l).accepted > 0).map((l) => ({ l, quantity: l.countedStock === null ? result(l).accepted : roundTo(result(l).accepted + l.countedStock - l.receivedStock, 3) })),
    })).filter((v) => v.lines.length);
    const vendorLines = new Set(toVendor.flatMap((v) => v.lines.map((x) => x.l.id)));
    // The jobs its goods were bought for get them (their own) or anyone short does: the hold history says so (owner 2026-11-17)
    await this.holds.touch(ctx, grn.lines.filter((l) => result(l).accepted > 0 && !vendorLines.has(l.id)).map((l) => ({ itemId: l.itemId, plantId: grn.plantId })), { kind: 'received', act: `Posted ${grn.number}`, by: { id: grnId, label: grn.number as string } });
    const posted = await this.ledger.post(ctx, {
      postingDate: inspection.inspectedOn, reference: { docId: grnId }, idempotencyKey: `GRN:${grnId}:qc`, reason: `${grn.number}: quality check`, lines: postings,
    }, { fromDocument: true });
    await ctx.tx.update(grns).set({ postedDocId: posted.id, vendorDocId: await this.sendToVendors(ctx, grn, inspection.inspectedOn, toVendor), postedAt: new Date(), postedBy: ctx.userId, updatedAt: new Date() }).where(eq(grns.id, grnId));
    await this.docs.transition(ctx, { id: grnId, action });
    // Each PO receives its own lines' accepted goods (report 2026-12-01 item 18), within each item's allowance (or
    // beyond it, when the GRN was let through with a reason and the right)
    const overOf = grn.overReceiptReason ? () => 1e6 : await this.overReceiptOf(ctx, pos.first, grn.lines.map((l) => l.itemId));
    const itemOfLine = new Map(pos.all.flatMap((p) => p.lines.map((l) => [l.id, l.itemId] as const)));
    let purchaseReturnId: string | null = null;
    const purchaseReturnIds: string[] = [];
    const replacementsClosed: string[] = [];
    for (const po of pos.all) {
      const mine = grn.lines.filter((l) => pos.of(l.poLineId)?.id === po.id);
      const accepted = mine.map((l) => ({ lineId: l.poLineId, quantity: result(l).accepted, orderQuantity: result(l).acceptedQty })).filter((a) => a.quantity > 0);
      if (accepted.length) await this.pos.receive(ctx, po.id, accepted, `${grn.number}: accepted at QC`, (lineId) => overOf(itemOfLine.get(lineId) as string));
      // Rejected goods: one purchase return per PO (its debit note bills that PO)
      if (mine.some((l) => result(l).rejected > 0)) {
        const prId = await this.returns.createFromQc(ctx, {
          grn: { id: grn.id, number: grn.number, companyId: grn.companyId, plantId: grn.plantId, poId: po.id, supplierId: grn.supplierId, storageLocationId: grn.storageLocationId },
          seq: inspection.seq, rejectLocationId: rejectLocationId as string, blockedBatch,
          lines: mine.filter((l) => result(l).rejected > 0).map((l) => {
            const r = result(l);
            return { grnLineId: l.id, poLineId: l.poLineId, itemId: l.itemId, rejected: r.rejected, rejectedQty: r.rejectedQty, reason: r.reason as string, keepBatch: l.batch };
          }),
        });
        purchaseReturnIds.push(prId);
        purchaseReturnId ??= prId;
      }
      // This delivery may replace goods an earlier return is waiting for (replacement counts last)
      replacementsClosed.push(...await this.returns.settleReplacements(ctx, po.id, `replacement received (${grn.number})`));
    }
    return { grn: await this.get(ctx, grnId), materialDocument: posted, purchaseReturnId, purchaseReturnIds, replacementsClosed };
  }

  /**
   * The accepted goods of a PO delivered straight to a tooling vendor (owner 2026-12-26): never in our store, so they
   * leave our stock in the same act, into the count kept at the vendor
   */
  private async sendToVendors(ctx: Ctx, grn: { id: string; number: string | null; storageLocationId: string }, postingDate: string, vendors: { supplierId: string; kind: StepKind; name: string; lines: { l: { id: string; itemId: string; batch: string; stockUom: string }; quantity: number }[] }[]) {
    if (!vendors.length) return null;
    const doc = { id: grn.id, number: grn.number as string };
    const to = vendors.map((v) => v.name).join(', ');
    const out = await this.ledger.post(ctx, {
      postingDate, reference: { docId: grn.id }, idempotencyKey: `GRN:${grn.id}:vendor`, reason: `${doc.number}: delivered to ${to}`,
      lines: vendors.flatMap((v) => v.lines.map(({ l, quantity }) => ({
        movementType: 'to_tool_vendor', itemId: l.itemId, storageLocationId: grn.storageLocationId, batch: l.batch, stockType: 'unrestricted', quantity, uom: l.stockUom, source: { docType: GRN, lineId: l.id },
      }))),
    }, { fromDocument: true });
    for (const v of vendors) {
      const lines = new Set(v.lines.map((x) => x.l.id));
      const value = -out.movements.filter((m) => m.sourceLineId && lines.has(m.sourceLineId)).reduce((t, m) => t + m.value, 0);
      await this.vendorStock.add(ctx, doc, v, v.lines.reduce((t, x) => t + x.quantity, 0), `${doc.number}: delivered by the supplier`, value);
    }
    return out.id;
  }

  /**
   * Reset QC (the current app's; SAP: the usage decision changed before its stock posting): a QC recorded and not
   * posted yet is set aside (kept as it was recorded, its round closed) and the GRN waits for its QC again
   */
  async resetQc(ctx: Ctx, actor: Principal, grnId: string, reason?: string | null) {
    const { grn } = await this.locked(ctx, grnId);
    assertCan(actor, QC, { companyId: grn.companyId, plantId: grn.plantId }, `reset the QC of ${grn.number}`);
    if (grn.status === 'qc_done') throw new DomainError('Cannot reset QC for GRN that is already posted to inventory', 409);
    if (grn.status !== 'qc_passed' && grn.status !== 'qc_failed') throw new DomainError(`Cannot reset QC of ${grn.number}: it is ${label(grn.status)}. Only QC passed/failed GRNs can be reset.`, 409);
    await ctx.tx.update(grns).set({ qcRound: grn.qcRound + 1, updatedAt: new Date() }).where(eq(grns.id, grnId));
    await this.docs.transition(ctx, { id: grnId, action: 'reset_qc', reason: reason?.trim() || undefined });
    await this.audit.record(ctx, { docType: GRN, docId: grnId, action: 'update', changes: [{ field: 'qc round', from: grn.qcRound, to: grn.qcRound + 1 }], reason: reason?.trim() || 'QC reset' });
    return this.get(ctx, grnId);
  }

  /** The over-receipt allowed on the PO's lines (setting receiving.over_receipt_percent, the current app's tolerance) */
  async overReceiptPercent(ctx: Ctx, po: { companyId: string; plantId: string }): Promise<number> {
    return (await this.settings.get<number>(ctx, OVER_RECEIPT_PERCENT, { companyId: po.companyId, plantId: po.plantId })).value;
  }

  /**
   * Each item's over-receipt allowance (report 2026-12-01 item 20; ERPNext: Item over_delivery_receipt_allowance): its
   * own %, else the plant's setting
   */
  async overReceiptOf(ctx: Ctx, po: { companyId: string; plantId: string }, itemIds: string[]): Promise<(itemId: string) => number> {
    const plant = await this.overReceiptPercent(ctx, po);
    const ids = [...new Set(itemIds)];
    const own = ids.length ? await ctx.tx.select({ id: items.id, pct: items.overDeliveryReceiptAllowance }).from(items).where(inArray(items.id, ids)) : [];
    const byItem = new Map(own.filter((r) => r.pct !== null).map((r) => [r.id, Number(r.pct)]));
    return (itemId) => byItem.get(itemId) ?? plant;
  }

  /**
   * Before its QC is posted only: a GRN in quality inspection (sent to QC, or its QC recorded and not posted) has its
   * posting into quality inspection reversed; its gate entry is open again
   */
  async cancel(ctx: Ctx, grnId: string, reason: string, actor?: Principal) {
    const { grn } = await this.locked(ctx, grnId);
    if (actor) assertCan(actor, CREATE, { companyId: grn.companyId, plantId: grn.plantId }, `cancel ${grn.number}`);
    if (!reason?.trim()) throw new DomainError(`A reason is required to cancel ${grn.number}`, 422);
    if (grn.status === 'qc_done') return this.cancelPosted(ctx, grnId, reason.trim(), actor);
    let reversalDocId: string | null = null;
    if (grn.status !== 'draft' && grn.receiptDocId) reversalDocId = (await this.ledger.reverse(ctx, grn.receiptDocId, `${grn.number} cancelled: ${reason.trim()}`, { fromDocument: true })).id;
    await this.docs.transition(ctx, { id: grnId, action: 'cancel', reason });
    if (reversalDocId) await ctx.tx.update(grns).set({ reversalDocId, updatedAt: new Date() }).where(eq(grns.id, grnId));
    if (grn.gateEntryId) await this.gates.releaseFromGrn(ctx, grn.gateEntryId, grnId);
    return this.get(ctx, grnId);
  }

  /**
   * A posted GRN cancelled (the current app's; SAP 102, the receipt reversed): needs the post right as well; its QC
   * posting and its receipt are reversed (refused when its goods were issued, used or are reserved for other jobs since:
   * bring them back first), what it received is due again on the PO, its draft return is cancelled with it, its gate
   * entry is open again. Refused once its rejected goods were dealt with, or when it replaced another return's goods
   */
  private async cancelPosted(ctx: Ctx, grnId: string, reason: string, actor?: Principal) {
    const { pos, grn } = await this.locked(ctx, grnId);
    if (actor && !can(actor, POST, { companyId: grn.companyId, plantId: grn.plantId })) {
      throw new DomainError(`${grn.number} is posted: cancelling it takes its goods back out of stock, which needs the "post to stock" right.`, 403);
    }
    const returns = await this.returns.assertGrnCancellable(ctx, grn);
    const why = `${grn.number} cancelled: ${reason}`;
    const own = [...new Set(pos.all.flatMap((p) => p.lines.map((l) => l.mrLineId)).filter((v): v is string => !!v))];
    // A wrong receipt taken back takes what jobs not yet submitted held of it: the hold history says what each lost (INV-09)
    await this.holds.touch(ctx, grn.lines.map((l) => ({ itemId: l.itemId, plantId: grn.plantId })), {
      kind: 'lost', act: `Reversed ${grn.number} (a wrong receipt)`, what: `${grn.number} was reversed (a wrong receipt)`, by: { id: grnId, label: grn.number as string }, reason,
    });
    const reverse = async (docId: string | null | undefined) => {
      if (!docId) return;
      await this.ledger.reverse(ctx, docId, why, { forMrLineIds: own, receiptReversal: true, fromDocument: true }).catch((e) => {
        if (e instanceof DomainError) throw new DomainError(`${grn.number} cannot be cancelled: ${e.message}. Part of its goods was already issued, used or reserved; bring it back to stock first.`, 409);
        throw e;
      });
    };
    // Delivered to a tooling vendor: out of its count first (refused once it used them)
    await this.vendorStock.takeBack(ctx, { id: grnId, number: grn.number as string }, why);
    await reverse(grn.vendorDocId);
    await reverse(grn.postedDocId ?? grn.inspection?.materialDocId);
    await reverse(grn.receiptDocId);
    for (const po of pos.all) {
      const accepted = grn.lines.filter((l) => pos.of(l.poLineId)?.id === po.id).map((l) => ({ lineId: l.poLineId, quantity: l.qc?.accepted ?? 0, orderQuantity: l.qc?.acceptedQty })).filter((x) => x.quantity > 0);
      if (accepted.length) await this.pos.unreceive(ctx, po.id, accepted, why);
    }
    for (const pr of returns) await this.returns.cancelWithGrn(ctx, pr.id, why);
    await this.docs.transition(ctx, { id: grnId, action: 'cancel_posted', reason });
    if (grn.gateEntryId) await this.gates.releaseFromGrn(ctx, grn.gateEntryId, grnId);
    return this.get(ctx, grnId);
  }

  /**
   * A cancelled GRN amended (the current app's Amend; SAP: a new receipt for the same delivery): a new draft with the
   * same delivery (header, PO lines, quantities, batches, the supplier's expiry dates), linked from the cancelled one in
   * the document flow, checked against the PO as any new receipt; it takes the same gate entry again (refused when the
   * entry was used by another GRN, sent back or cancelled meanwhile)
   */
  async amend(ctx: Ctx, grnId: string, actor?: Principal) {
    const original = await this.get(ctx, grnId);
    if (actor) assertCan(actor, CREATE, { companyId: original.companyId, plantId: original.plantId }, `amend ${original.number}`);
    if (original.status !== 'cancelled') throw new DomainError(`Only a cancelled GRN is amended: ${original.number} is ${label(original.status)}`, 409);
    const made = await this.create(ctx, {
      poId: original.poId, storageLocationId: original.storageLocationId, receiptDate: original.receiptDate, challanNo: original.challanNo, challanDate: original.challanDate,
      vehicleNo: original.vehicleNo, lrNo: original.lrNo, remarks: original.remarks, gateEntryId: original.gateEntryId, pallets: original.lines.some((l) => l.batch === `${original.number}-P${l.lineNo}`),
      lines: original.lines.map((l) => ({
        poLineId: l.poLineId, quantity: l.quantity, countedQuantity: l.countedStock, challanQuantity: l.challanQuantity, varianceReason: l.varianceReason, varianceNote: l.varianceNote, batch: l.supplierBatch,
        expiryDate: l.expiryFrom === 'supplier' ? l.expiryDate : null,
      })),
    }, actor);
    await this.docs.link(ctx, { fromId: grnId, toId: made.id, relation: 'amended_as' });
    return made;
  }

  async get(ctx: Ctx, grnId: string) {
    const doc = await this.docs.get(ctx, grnId);
    const [h] = await ctx.tx.select().from(grns).where(eq(grns.id, grnId)).limit(1);
    if (!h) throw new DomainError('GRN not found', 404);
    // The supplier as on its PO when sent (point in time: a supplier renamed later keeps its old name here), else today's
    // Its POs: the first, then every other its lines are on (one GRN may take several of the supplier's POs)
    const poRows = (await ctx.tx.execute<{ po_id: string; number: string | null }>(sql`
      select p.id as po_id, d.number from purchase_orders p join documents d on d.id = p.id
      where p.id = ${h.poId} or p.id in (select pl.po_id from grn_lines gl join po_lines pl on pl.id = gl.po_line_id where gl.grn_id = ${grnId})
      order by (p.id = ${h.poId}) desc, d.number`)).rows;
    const [poDoc, [s], [loc]] = await Promise.all([
      this.docs.get(ctx, h.poId),
      ctx.tx.select({ name: sql<string>`coalesce(${purchaseOrders.supplierSnapshot} ->> 'name', ${suppliers.name})` }).from(suppliers)
        .leftJoin(purchaseOrders, eq(purchaseOrders.id, h.poId)).where(eq(suppliers.id, h.supplierId)),
      ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, h.storageLocationId)),
    ]);
    // The GRN's own QC: its current round (a reset set the earlier ones aside, kept as recorded)
    const [inspection] = await ctx.tx.select().from(grnInspections).where(and(eq(grnInspections.grnId, grnId), eq(grnInspections.round, h.qcRound))).limit(1);
    const lines = await ctx.tx.select({ l: grnLines, itemName: items.name, stockUom: items.stockUom, qc: grnInspectionLines, rejectCode: reasonCodeSql(grnInspectionLines.rejectionReasonId) }).from(grnLines)
      .innerJoin(items, eq(items.id, grnLines.itemId))
      .leftJoin(grnInspectionLines, and(eq(grnInspectionLines.grnLineId, grnLines.id), eq(grnInspectionLines.inspectionId, inspection?.id ?? NO_ID)))
      .where(eq(grnLines.grnId, grnId)).orderBy(asc(grnLines.lineNo));
    const units = await unitsOf(ctx);
    // The tooling vendor its goods go straight to: as posted, else as its POs say now
    const vendors = (await ctx.tx.execute<{ id: string; name: string; kind: string; quantity: number | null }>(h.vendorDocId
      ? sql`select s.id, s.name, m.kind, sum(m.quantity)::int as quantity from vendor_tool_stock_moves m join suppliers s on s.id = m.supplier_id where m.doc_id = ${grnId} and m.what = 'added' group by s.id, s.name, m.kind order by s.name, m.kind`
      : sql`select distinct s.id, s.name, p.deliver_to_kind as kind, null::int as quantity from purchase_orders p join suppliers s on s.id = p.deliver_to_supplier_id where p.id in ${poRows.map((r) => r.po_id)} and ${doc.status !== 'qc_done'} order by s.name, kind`)).rows;
    // Which lines: posted, those that left for the vendor (its PO may deliver elsewhere since); before, those of a PO delivered there
    const lineVendors = new Map((await ctx.tx.execute<{ id: string; name: string | null }>(h.vendorDocId
      ? sql`select distinct gl.id, case when ${vendors.length} = 1 then ${vendors[0]?.name ?? null}::text else s.name end as name from grn_lines gl
          join stock_movements m on m.material_doc_id = ${h.vendorDocId} and m.source_line_id = gl.id
          join po_lines pl on pl.id = gl.po_line_id join purchase_orders p on p.id = pl.po_id left join suppliers s on s.id = p.deliver_to_supplier_id where gl.grn_id = ${grnId}`
      : sql`select gl.id, s.name from grn_lines gl join po_lines pl on pl.id = gl.po_line_id join purchase_orders p on p.id = pl.po_id
          join suppliers s on s.id = p.deliver_to_supplier_id where gl.grn_id = ${grnId} and ${doc.status !== 'qc_done'}`)).rows.map((r) => [r.id, r.name]));
    return {
      vendorDocId: h.vendorDocId, vendors,
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, poId: h.poId, poIds: poRows.map((r) => r.po_id),
      // Every PO's number, comma-joined (the first one's alone for a GRN of one PO)
      poNumber: poRows.length > 1 ? poRows.map((r) => r.number ?? 'Draft PO').join(', ') : poDoc.label, poNumbers: poRows.map((r) => r.number), supplierId: h.supplierId,
      overReceiptReason: h.overReceiptReason, overReceiptBy: h.overReceiptBy,
      supplierName: s.name, storageLocationId: h.storageLocationId, storageLocation: loc.name, receiptDate: h.receiptDate, challanNo: h.challanNo, challanDate: h.challanDate,
      vehicleNo: h.vehicleNo, lrNo: h.lrNo, remarks: h.remarks, createdBy: h.createdBy, sentToQcAt: h.sentToQcAt, sentToQcBy: h.sentToQcBy, receiptDocId: h.receiptDocId,
      reversalDocId: h.reversalDocId, gateEntryId: h.gateEntryId, postedDocId: h.postedDocId, postedAt: h.postedAt, postedBy: h.postedBy, qcRound: h.qcRound,
      inspection: inspection ? { inspectedBy: inspection.inspectedBy, inspectedOn: inspection.inspectedOn, notes: inspection.notes, rejectLocationId: inspection.rejectLocationId, materialDocId: inspection.materialDocId ?? h.postedDocId, recordedAt: inspection.createdAt } : null,
      lines: lines.map(({ l, itemName, stockUom, qc, rejectCode }) => ({
        id: l.id, lineNo: l.lineNo, poLineId: l.poLineId, deliveredTo: lineVendors.get(l.id) ?? null, itemId: l.itemId, itemName, stockUom, quantity: Number(l.quantity), uom: l.uom, receivedStock: Number(l.receivedStock),
        countedStock: l.countedStock === null ? null : Number(l.countedStock),
        challanQuantity: l.challanQuantity === null ? null : Number(l.challanQuantity), varianceReason: l.varianceReason, varianceNote: l.varianceNote,
        supplierBatch: l.supplierBatch, batch: l.batch, expiryDate: l.expiryDate, expiryFrom: l.expiryFrom,
        // The QC result as recorded (frozen): in stock units, and in the line's unit as the inspector gave it
        qc: qc ? {
          accepted: Number(qc.acceptedStock), rejected: Number(qc.rejectedStock), reason: rejectCode, note: qc.rejectionNote, remarks: qc.remarks,
          ...qcInLineUnit({ quantity: Number(l.quantity), receivedStock: Number(l.receivedStock), uom: l.uom }, qc, units),
        } : null,
      })),
    };
  }

  /** PO line → what the PO's GRNs not yet posted (a draft or at QC) are receiving, in stock units (purchasing asks: ReceiptHooks) */
  async openGrnQuantities(ctx: Ctx, poId: string): Promise<Map<string, number>> {
    const res = await ctx.tx.execute<{ po_line_id: string; qty: string }>(sql`
      select gl.po_line_id, sum(gl.received_stock) as qty from grn_lines gl join grns g on g.id = gl.grn_id join documents d on d.id = g.id join po_lines pl on pl.id = gl.po_line_id
      where pl.po_id = ${poId} and d.status in ${NOT_POSTED} group by gl.po_line_id`);
    return new Map(res.rows.map((r) => [r.po_line_id, Number(r.qty)]));
  }
}
