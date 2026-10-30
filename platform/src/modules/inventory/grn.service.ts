import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, grnInspectionLines, grnInspections, grnLines, grns, items, storageLocations, suppliers } from '../../db/schema';
import { UNITS } from '../masters/domain/units';
import { ItemsService } from '../masters/items.service';
import { BatchService } from './batch.service';
import { receivedExpiry, unusableWhy } from './domain/batch-rules';
import { roundTo } from './domain/movement-types';
import { localToday } from './domain/posting-date';
import { checkQc, checkVariance, openOnLine, QcLineInput } from './domain/receiving-rules';
import { PoService } from './po.service';
import { OPEN_GRN, PurchaseReturnService } from './purchase-return.service';
import { StockLedgerService } from './stock-ledger.service';

export const GRN = 'GRN';
const CREATE = 'grn_create';
const QC = 'grn_qc';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const label = (s: string) => s.replace(/_/g, ' ');

/** `expiryDate`: the supplier batch's expiry (else the receipt date + the item's shelf life, when it has one) */
export interface GrnLineInput { poLineId: string; quantity: number; challanQuantity?: number | null; varianceReason?: string | null; varianceNote?: string | null; batch?: string | null; expiryDate?: string | null }
export interface GrnInput {
  poId?: string;
  storageLocationId?: string;
  receiptDate?: string | null;
  challanNo?: string | null;
  challanDate?: string | null;
  vehicleNo?: string | null;
  lrNo?: string | null;
  remarks?: string | null;
  lines?: GrnLineInput[];
}
export interface QcInput { inspectedOn?: string | null; notes?: string | null; rejectLocationId?: string | null; lines?: QcLineInput[] }

type Po = Awaited<ReturnType<PoService['get']>>;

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
  ) {}

  /** Goods are received against a sent PO: not a draft, cancelled, on hold or complete one */
  private assertReceivable(po: Po) {
    if (po.status === 'draft') throw new DomainError(`${po.label} is not sent yet: goods are received against a sent PO`, 409);
    if (po.status === 'cancelled') throw new DomainError(`${po.number} is cancelled: nothing can be received against it`, 409);
    if (po.onHold) throw new DomainError(`${po.number} is on hold: resume it first`, 409);
    if (po.status !== 'sent' && po.status !== 'partially_received') throw new DomainError(`${po.number} is ${label(po.status)}: nothing more is expected on it`, 409);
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
    return loc;
  }

  /** What other GRNs not yet checked claim on each PO line (stock units), with their numbers */
  private async inOpenGrns(ctx: Ctx, poId: string, exceptGrnId?: string) {
    const res = await ctx.tx.execute<{ po_line_id: string; q: string; numbers: string }>(sql`
      select gl.po_line_id, sum(gl.received_stock) as q, string_agg(distinct d.number, ', ') as numbers
      from grn_lines gl join grns g on g.id = gl.grn_id join documents d on d.id = g.id
      where g.po_id = ${poId} and d.status in ${OPEN_GRN} ${exceptGrnId ? sql`and g.id <> ${exceptGrnId}` : sql``}
      group by gl.po_line_id`);
    return new Map(res.rows.map((r) => [r.po_line_id, { quantity: Number(r.q), numbers: r.numbers }]));
  }

  /**
   * The lines as stored: PO lines, in their unit and in stock units, never more than each still has open; the expiry
   * each delivery comes with on `receiptDate`
   */
  private async lineValues(ctx: Ctx, po: Po, input: GrnLineInput[] | undefined, receiptDate: string, exceptGrnId?: string) {
    if (!Array.isArray(input) || !input.length) throw new DomainError('A GRN needs at least one line', 422);
    if (input.length > 200) throw new DomainError('A GRN has at most 200 lines', 422);
    const claimed = await this.inOpenGrns(ctx, po.id, exceptGrnId);
    const seen = new Map<string, number>();
    const out = [];
    for (const [i, l] of input.entries()) {
      const at = `Line ${i + 1}`;
      const pl = po.lines.find((x) => x.id === l?.poLineId);
      if (!pl) throw new DomainError(`${at} is not a line of ${po.number}`, 422);
      if (seen.has(pl.id)) throw new DomainError(`${at} repeats line ${seen.get(pl.id)} (the same PO line): change the quantity there instead`, 422);
      seen.set(pl.id, i + 1);
      if (pl.status === 'cancelled') throw new DomainError(`${at}: line ${pl.lineNo} of ${po.number} is cancelled`, 409);
      if (!(typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0)) throw new DomainError(`${at}: the quantity received must be more than 0`, 422);
      const decimals = UNITS[pl.stockUom].decimals;
      const receivedStock = roundTo(await this.items.toStockUnits(ctx, pl.itemId, l.quantity, pl.uom), decimals);
      if (receivedStock <= 0) throw new DomainError(`${at}: ${l.quantity} ${pl.uom} is less than one ${pl.stockUom}`, 422);
      const other = claimed.get(pl.id);
      const open = openOnLine(pl, other?.quantity ?? 0);
      if (roundTo(receivedStock - open, 3) > 0) {
        throw new DomainError(`${at}: only ${open} ${pl.stockUom} ${open === 1 ? 'is' : 'are'} still open on ${po.number}${other ? ` (${other.quantity} ${pl.stockUom} in ${other.numbers}, not checked yet)` : ''}`, 409);
      }
      const varianceReason = checkVariance(at, { quantity: l.quantity, challanQuantity: l.challanQuantity, varianceReason: l.varianceReason });
      const supplierBatch = (l.batch || '').trim();
      if (supplierBatch.length > 60) throw new DomainError(`${at}: the batch is at most 60 characters`, 422);
      // A supplier batch already in stock has its expiry date; a batch named after this GRN is new
      const known = supplierBatch ? await this.batches.record(ctx, po.companyId, pl.itemId, supplierBatch) : null;
      const item = await this.items.get(ctx, pl.itemId);
      const expiry = receivedExpiry(at, { entered: l.expiryDate, receiptDate, shelfLifeDays: item.shelfLifeDays, batch: known?.state ?? null });
      out.push({
        lineNo: i + 1, poLineId: pl.id, itemId: pl.itemId, quantity: l.quantity, uom: pl.uom, receivedStock,
        challanQuantity: l.challanQuantity ?? null, varianceReason, varianceNote: varianceReason ? (l.varianceNote?.trim() || null) : null, supplierBatch,
        expiryDate: expiry.expiryDate, expiryFrom: expiry.from,
      });
    }
    return out;
  }

  /**
   * The header, checked. The receipt date: not in the future, not before the PO was sent (goods come against a sent
   * order), not in a closed stock period
   */
  private async header(ctx: Ctx, po: Po, input: GrnInput) {
    const location = await this.storeOf(ctx, input.storageLocationId, po.plantId);
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, po.companyId));
    const today = localToday(c.timeZone);
    const receiptDate = this.date(input.receiptDate, 'The receipt date', today) ?? today;
    const sentOn = po.sentAt ? localToday(c.timeZone, new Date(po.sentAt)) : null;
    if (sentOn && receiptDate < sentOn) throw new DomainError(`The receipt date ${receiptDate} is before ${po.number} was sent (${sentOn}): goods are received against a sent order; check the date on the challan`, 422);
    const openFrom = await this.ledger.openFrom(ctx, po.companyId);
    if (receiptDate < openFrom) throw new DomainError(`The receipt date ${receiptDate} is in a closed stock period (open from ${openFrom})`, 422);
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

  async create(ctx: Ctx, input: GrnInput, actor?: Principal) {
    if (!input.poId) throw new DomainError('Which PO are the goods for?', 422);
    const po = await this.pos.lock(ctx, input.poId);
    if (actor) assertCan(actor, CREATE, { companyId: po.companyId, plantId: po.plantId }, `receive goods on ${po.number}`);
    this.assertReceivable(po);
    const head = await this.header(ctx, po, input);
    const lines = await this.lineValues(ctx, po, input.lines, head.receiptDate);
    const id = randomUUID();
    const { label: number } = await this.docs.register(ctx, { id, docType: GRN, companyId: po.companyId, plantId: po.plantId, from: { id: po.id, relation: 'received_as' } });
    await ctx.tx.insert(grns).values({ id, tenantId: ctx.tenantId, companyId: po.companyId, plantId: po.plantId, poId: po.id, supplierId: po.supplierId, ...head, createdBy: ctx.userId });
    await this.insertLines(ctx, id, number, lines);
    return this.get(ctx, id);
  }

  private async insertLines(ctx: Ctx, grnId: string, number: string, lines: Awaited<ReturnType<GrnService['lineValues']>>) {
    await ctx.tx.insert(grnLines).values(lines.map((l) => ({
      tenantId: ctx.tenantId, grnId, lineNo: l.lineNo, poLineId: l.poLineId, itemId: l.itemId, quantity: String(l.quantity), uom: l.uom, receivedStock: String(l.receivedStock),
      challanQuantity: l.challanQuantity === null ? null : String(l.challanQuantity), varianceReason: l.varianceReason, varianceNote: l.varianceNote,
      supplierBatch: l.supplierBatch, batch: l.supplierBatch || number, expiryDate: l.expiryDate, expiryFrom: l.expiryFrom,
    })));
  }

  /** The GRN with its PO locked first (every path that moves receipt quantities takes the PO lock, then reads) */
  private async locked(ctx: Ctx, grnId: string) {
    const [h] = await ctx.tx.select({ poId: grns.poId }).from(grns).where(eq(grns.id, grnId)).limit(1);
    if (!h) throw new DomainError('GRN not found', 404);
    const po = await this.pos.lock(ctx, h.poId);
    return { po, grn: await this.get(ctx, grnId) };
  }

  /** A draft only: header and lines replaced, quantities checked again against the PO */
  async update(ctx: Ctx, grnId: string, input: GrnInput, actor?: Principal) {
    const { po, grn } = await this.locked(ctx, grnId);
    if (actor) assertCan(actor, CREATE, { companyId: grn.companyId, plantId: grn.plantId }, `edit ${grn.number}`);
    if (grn.status !== 'draft') throw new DomainError(`${grn.number} is ${label(grn.status)}: only a draft GRN is edited`, 409);
    if (input.poId && input.poId !== grn.poId) throw new DomainError('A GRN\'s PO can\'t change', 422);
    this.assertReceivable(po);
    const head = await this.header(ctx, po, { ...grn, ...input });
    const changes = [];
    for (const field of Object.keys(head) as (keyof typeof head)[]) {
      if ((grn as Record<string, unknown>)[field] !== head[field]) changes.push({ field, from: (grn as Record<string, unknown>)[field], to: head[field] });
    }
    await ctx.tx.update(grns).set({ ...head, updatedAt: new Date() }).where(eq(grns.id, grnId));
    // The lines again when they or the receipt date change (a shelf-life expiry follows the receipt date)
    const lineInput = input.lines ?? (head.receiptDate !== grn.receiptDate
      ? grn.lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, challanQuantity: l.challanQuantity, varianceReason: l.varianceReason, varianceNote: l.varianceNote, batch: l.supplierBatch, expiryDate: l.expiryFrom === 'supplier' ? l.expiryDate : null }))
      : undefined);
    if (lineInput) {
      const lines = await this.lineValues(ctx, po, lineInput, head.receiptDate, grnId);
      const before = grn.lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, batch: l.supplierBatch, expiryDate: l.expiryDate }));
      const after = lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, batch: l.supplierBatch, expiryDate: l.expiryDate }));
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'lines', from: before, to: after });
      await ctx.tx.delete(grnLines).where(eq(grnLines.grnId, grnId));
      await this.insertLines(ctx, grnId, grn.number, lines);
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
    const { po, grn } = await this.locked(ctx, grnId);
    if (actor) assertCan(actor, CREATE, { companyId: grn.companyId, plantId: grn.plantId }, `send ${grn.number} to QC`);
    if (grn.status !== 'draft') throw new DomainError(`${grn.number} is ${label(grn.status)}: only a draft GRN is sent to QC`, 409);
    this.assertReceivable(po);
    await this.lineValues(ctx, po, grn.lines.map((l) => ({ poLineId: l.poLineId, quantity: l.quantity, challanQuantity: l.challanQuantity, varianceReason: l.varianceReason, batch: l.supplierBatch })), grn.receiptDate, grnId);
    // Deliveries of the same supplier batch may be in quality inspection together: they share its lot, and what
    // leaves it (accepted, rejected, a cancelled GRN) leaves at the lot's moving average
    const landed = await this.pos.landedRates(ctx, po);
    const posted = await this.ledger.post(ctx, {
      postingDate: grn.receiptDate, reference: { docId: grnId }, idempotencyKey: `GRN:${grnId}:receipt`, reason: `${grn.number}: received from ${grn.supplierName} on ${po.number}, in quality inspection`,
      // The expiry the delivery brings goes on its batch (one the batch already had is its own)
      lines: grn.lines.map((l) => ({
        movementType: 'receipt', itemId: l.itemId, storageLocationId: grn.storageLocationId, batch: l.batch, stockType: 'quality', quantity: l.receivedStock, uom: l.stockUom,
        rate: landed.get(l.poLineId) as number, expiryDate: l.expiryFrom === 'batch' ? null : l.expiryDate,
      })),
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
      return loc.id;
    }
    const [quarantine] = await ctx.tx.select({ id: storageLocations.id }).from(storageLocations)
      .where(and(eq(storageLocations.plantId, grn.plantId), eq(storageLocations.kind, 'quarantine'), eq(storageLocations.status, 1))).orderBy(asc(storageLocations.code)).limit(1);
    return quarantine?.id ?? grn.storageLocationId;
  }

  /**
   * The quality check, by an inspector (grn_qc; the person who received or sent the GRN needs grn_qc_own): every
   * line's accepted + rejected = received. Accepted goods move quality → usable and count as received on the PO;
   * rejected goods move quality → blocked (batch QC-<GRN>) and into a purchase return made now. Frozen once recorded
   */
  async recordQc(ctx: Ctx, actor: Principal, grnId: string, input: QcInput) {
    const { po, grn } = await this.locked(ctx, grnId);
    const org = { companyId: grn.companyId, plantId: grn.plantId };
    assertCan(actor, QC, org, `record the QC of ${grn.number}`);
    if (grn.status === 'draft') throw new DomainError(`${grn.number} is still a draft: send it to QC first`, 409);
    if (grn.status === 'qc_done') throw new DomainError(`${grn.number} was already checked${grn.inspection ? ` on ${grn.inspection.inspectedOn}` : ''}`, 409);
    if (grn.status !== 'sent_to_qc') throw new DomainError(`${grn.number} is ${label(grn.status)}`, 409);
    if ([grn.createdBy, grn.sentToQcBy].includes(actor.userId) && !can(actor, `${QC}_own`, org)) {
      throw new DomainError(`You received ${grn.number}: recording its QC needs the right ${QC}_own (the receiver is not the inspector)`, 403);
    }
    // A held PO takes no new deliveries; goods already received are checked as usual (SAP / Dynamics 365: a hold
    // stops new commitments and receipts, not the handling of stock in hand)
    const today = await this.today(ctx, grn.companyId);
    const inspectedOn = this.date(input.inspectedOn, 'The QC date', today) ?? today;
    if (inspectedOn < grn.receiptDate) throw new DomainError(`The QC of ${grn.number} can't be dated ${inspectedOn}: the goods were received on ${grn.receiptDate}`, 422);
    const results = checkQc(grn.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, receivedStock: l.receivedStock, uom: l.stockUom, decimals: UNITS[l.stockUom].decimals })), input.lines || []);
    // Expired goods, or a batch a failed retest blocked, are rejected, never accepted
    for (const l of grn.lines.filter((x) => (results.get(x.id) as { accepted: number }).accepted > 0)) {
      const why = unusableWhy(l.itemName, (await this.batches.record(ctx, grn.companyId, l.itemId, l.batch))?.state ?? null, inspectedOn);
      if (why) throw new DomainError(`Line ${l.lineNo}: ${why}: it can't be accepted (reject it)`, 409);
    }
    const anyRejected = [...results.values()].some((r) => r.rejected > 0);
    const rejectLocationId = anyRejected ? await this.rejectLocation(ctx, grn, input.rejectLocationId) : null;
    const blockedBatch = `QC-${grn.number}`;

    const postings = [];
    for (const l of grn.lines) {
      const r = results.get(l.id) as NonNullable<ReturnType<typeof results.get>>;
      const from = { itemId: l.itemId, storageLocationId: grn.storageLocationId, batch: l.batch, stockType: 'quality' };
      if (r.accepted > 0) postings.push({ movementType: 'transfer', ...from, quantity: r.accepted, uom: l.stockUom, toStockType: 'unrestricted' });
      if (r.rejected > 0) postings.push({ movementType: 'transfer', ...from, quantity: r.rejected, uom: l.stockUom, toStorageLocationId: rejectLocationId as string, toBatch: blockedBatch, toStockType: 'blocked' });
    }
    const posted = await this.ledger.post(ctx, {
      postingDate: inspectedOn, reference: { docId: grnId }, idempotencyKey: `GRN:${grnId}:qc`, reason: `${grn.number}: quality check`, lines: postings,
    }, { fromDocument: true });
    const [inspection] = await ctx.tx.insert(grnInspections).values({
      tenantId: ctx.tenantId, grnId, inspectedBy: actor.userId, inspectedOn, notes: input.notes?.trim() || null, rejectLocationId, materialDocId: posted.id,
    }).returning({ id: grnInspections.id, seq: grnInspections.seq });
    await ctx.tx.insert(grnInspectionLines).values(grn.lines.map((l) => {
      const r = results.get(l.id) as NonNullable<ReturnType<typeof results.get>>;
      return { tenantId: ctx.tenantId, inspectionId: inspection.id, grnLineId: l.id, acceptedStock: String(r.accepted), rejectedStock: String(r.rejected), rejectionReason: r.reason, rejectionNote: r.note, remarks: r.remarks };
    }));
    await this.docs.transition(ctx, { id: grnId, action: 'record_qc' });

    const accepted = grn.lines.map((l) => ({ lineId: l.poLineId, quantity: (results.get(l.id) as { accepted: number }).accepted })).filter((a) => a.quantity > 0);
    if (accepted.length) await this.pos.receive(ctx, po.id, accepted, `${grn.number}: accepted at QC`);
    let purchaseReturnId: string | null = null;
    if (anyRejected) {
      purchaseReturnId = await this.returns.createFromQc(ctx, {
        grn: { id: grn.id, number: grn.number, companyId: grn.companyId, plantId: grn.plantId, poId: po.id, supplierId: grn.supplierId, storageLocationId: grn.storageLocationId },
        seq: inspection.seq, rejectLocationId: rejectLocationId as string, blockedBatch,
        lines: grn.lines.filter((l) => (results.get(l.id) as { rejected: number }).rejected > 0).map((l) => {
          const r = results.get(l.id) as NonNullable<ReturnType<typeof results.get>>;
          return { grnLineId: l.id, poLineId: l.poLineId, itemId: l.itemId, rejected: r.rejected, reason: r.reason as string, keepBatch: l.batch };
        }),
      });
    }
    // This delivery may replace goods an earlier return is waiting for (replacement counts last)
    const replacementsClosed = await this.returns.settleReplacements(ctx, po.id, `replacement received (${grn.number})`);
    return { grn: await this.get(ctx, grnId), materialDocument: posted, purchaseReturnId, replacementsClosed };
  }

  /** Before its QC only: a GRN sent to QC has its posting into quality inspection reversed */
  async cancel(ctx: Ctx, grnId: string, reason: string, actor?: Principal) {
    const { grn } = await this.locked(ctx, grnId);
    if (actor) assertCan(actor, CREATE, { companyId: grn.companyId, plantId: grn.plantId }, `cancel ${grn.number}`);
    if (grn.status === 'qc_done') throw new DomainError(`${grn.number} was checked: it can't be cancelled (its goods are in stock or in its purchase return)`, 409);
    if (!reason?.trim()) throw new DomainError(`A reason is required to cancel ${grn.number}`, 422);
    let reversalDocId: string | null = null;
    if (grn.status === 'sent_to_qc' && grn.receiptDocId) reversalDocId = (await this.ledger.reverse(ctx, grn.receiptDocId, `${grn.number} cancelled: ${reason.trim()}`)).id;
    await this.docs.transition(ctx, { id: grnId, action: 'cancel', reason });
    if (reversalDocId) await ctx.tx.update(grns).set({ reversalDocId, updatedAt: new Date() }).where(eq(grns.id, grnId));
    return this.get(ctx, grnId);
  }

  async get(ctx: Ctx, grnId: string) {
    const doc = await this.docs.get(ctx, grnId);
    const [h] = await ctx.tx.select().from(grns).where(eq(grns.id, grnId)).limit(1);
    if (!h) throw new DomainError('GRN not found', 404);
    const [poDoc, [s], [loc]] = await Promise.all([
      this.docs.get(ctx, h.poId),
      ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, h.supplierId)),
      ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, h.storageLocationId)),
    ]);
    const lines = await ctx.tx.select({ l: grnLines, itemName: items.name, stockUom: items.stockUom, qc: grnInspectionLines }).from(grnLines)
      .innerJoin(items, eq(items.id, grnLines.itemId)).leftJoin(grnInspectionLines, eq(grnInspectionLines.grnLineId, grnLines.id))
      .where(eq(grnLines.grnId, grnId)).orderBy(asc(grnLines.lineNo));
    const [inspection] = await ctx.tx.select().from(grnInspections).where(eq(grnInspections.grnId, grnId)).limit(1);
    return {
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, poId: h.poId, poNumber: poDoc.label, supplierId: h.supplierId,
      supplierName: s.name, storageLocationId: h.storageLocationId, storageLocation: loc.name, receiptDate: h.receiptDate, challanNo: h.challanNo, challanDate: h.challanDate,
      vehicleNo: h.vehicleNo, lrNo: h.lrNo, remarks: h.remarks, createdBy: h.createdBy, sentToQcAt: h.sentToQcAt, sentToQcBy: h.sentToQcBy, receiptDocId: h.receiptDocId,
      reversalDocId: h.reversalDocId,
      inspection: inspection ? { inspectedBy: inspection.inspectedBy, inspectedOn: inspection.inspectedOn, notes: inspection.notes, rejectLocationId: inspection.rejectLocationId, materialDocId: inspection.materialDocId } : null,
      lines: lines.map(({ l, itemName, stockUom, qc }) => ({
        id: l.id, lineNo: l.lineNo, poLineId: l.poLineId, itemId: l.itemId, itemName, stockUom, quantity: Number(l.quantity), uom: l.uom, receivedStock: Number(l.receivedStock),
        challanQuantity: l.challanQuantity === null ? null : Number(l.challanQuantity), varianceReason: l.varianceReason, varianceNote: l.varianceNote,
        supplierBatch: l.supplierBatch, batch: l.batch, expiryDate: l.expiryDate, expiryFrom: l.expiryFrom,
        // The QC result as recorded (frozen)
        qc: qc ? { accepted: Number(qc.acceptedStock), rejected: Number(qc.rejectedStock), reason: qc.rejectionReason, note: qc.rejectionNote, remarks: qc.remarks } : null,
      })),
    };
  }
}
