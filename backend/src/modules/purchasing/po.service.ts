import { randomUUID } from 'node:crypto';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { deliverToChecked } from './deliver-to';
import { paymentTermsChecked, transportModeChecked } from './terms-views';
import { OutboxService } from '../../core/events/outbox.service';
import { calculateDocument } from '../../core/money/gst-engine';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { approvalRequests, companies, items, outboxEvents, poLines, poVersions, purchaseOrders, rfqs, suppliers } from '../../db/schema';
import { WorkflowService } from '../../core/workflow/workflow.service';
import type { UnitBook } from '../masters/domain/units';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { itcEligible, landedLines } from './domain/landed-cost';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { overdueOf, poLineStatus, poReceiptAction, poReopenAction, poStatusWord, stillDue, WITH_SUPPLIER } from './domain/po-receipt-rules';
import { MrService } from '../stock/mr.service';
import { ReceiptHooks } from './receipt-hooks';
import { VendorStockHooks } from '../stock/vendor-stock-hooks';

export const PO = 'PO';
/**
 * The supplier reminded of goods still due after the delivery date (the current app's "Remind supplier" on an overdue
 * PO): { number, dueDate, daysLate, pending: [{ itemName, quantity, uom }], note, via }. The mailer sends it the way
 * the PO reached the supplier
 */
export const PO_DELIVERY_REMINDER = 'PO.delivery_reminder';
/** A delivery reminder by hand is refused within this time of the last one (the current app's 10 minutes for reminders) */
export const DELIVERY_REMINDER_GAP_MS = 10 * 60 * 1000;
/** The setting: the mode of transport a PO made without one takes when its supplier has no earlier PO's */
export const DEFAULT_TRANSPORT = 'purchasing.default_mode_of_transport';
/**
 * The sources whose lines the buyer prices and sizes (no quote behind them): a direct PO, a draft the server
 * proposed (Create PO on the RFQ list: last purchase / supplier master) and the current app's own (manual, rate
 * contract) moved over
 */
export const BUYER_PRICED_SOURCES = ['direct', 'manual', 'rate_contract', 'last_purchase', 'supplier_master'];
/** Settings: stock valued with the PO's charges (freight, packing, other); GST on purchases claimed back (input tax credit) */
export const VALUE_INCLUDES_CHARGES = 'stock.value_includes_po_charges';
export const GST_INPUT_CREDIT = 'stock.gst_input_credit';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The CC of a PO's email: up to 10 addresses, each once (any case), never the supplier's own */
const ccOf = (value: unknown, own: (string | null)[]): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new DomainError('CC is a list of email addresses', 422);
  const skip = new Set(own.filter(Boolean).map((e) => (e as string).trim().toLowerCase()));
  const out: string[] = [];
  for (const raw of value) {
    const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!EMAIL.test(email)) throw new DomainError(`Not an email address for CC: "${String(raw)}"`, 422);
    if (!skip.has(email) && !out.includes(email)) out.push(email);
  }
  if (out.length > 10) throw new DomainError('At most 10 addresses in CC', 422);
  return out;
};
/** The steps a PO can be held at (it keeps its step while held) */
const HOLDABLE = ['draft', 'pending_approval', 'approved', 'sent', 'partially_received'];

/**
 * The PO's buyer (owner decision 2026-10-31: who hears a supplier's WhatsApp reply about it): the buyer who sent its
 * RFQ when it came from an RFQ through the quotation review, else whoever made it (a PO from an earlier quote: the
 * buyer who made it), never the reviewer who pressed Send for PO. null: the PO is not found
 */
export const poBuyerOf = async (ctx: Ctx, poId: string): Promise<string | null> => {
  const [po] = await ctx.tx.select({ source: purchaseOrders.source, createdBy: purchaseOrders.createdBy, rfqSentBy: rfqs.sentBy }).from(purchaseOrders)
    .leftJoin(rfqs, eq(rfqs.id, purchaseOrders.rfqId)).where(eq(purchaseOrders.id, poId)).limit(1);
  if (!po) return null;
  return (po.source === 'rfq' ? po.rfqSentBy : null) ?? po.createdBy ?? null;
};

/** A change of what a PO line received or closed short: `quantity` in stock units, `orderQuantity` in the line's unit */
export interface PoQuantityChange { lineId: string; quantity: number; orderQuantity?: number }

/** A change's quantity in the line's own unit: as given, else the stock figure by the line's factor, to its decimals */
const orderQuantityOf = (line: { uom: string; factor: number }, change: PoQuantityChange, units: UnitBook) =>
  change.orderQuantity ?? (line.factor > 0 ? units.round(change.quantity / line.factor, line.uom) : change.quantity);

/** `quantity`: in `uom` as the reviewer chose it (else the stock quantity in that unit, to 3 places) */
export interface PoFromReviewLine { itemId: string; mrLineId: string; rfqLineId: string; quantityStock: number; quantity?: number; uom: string; rate: number; discountPercent: number; gstPercent: number }

export interface PoUpdate {
  /** Delivered straight to a tooling vendor (null: our own plant), and which count of ours there it adds to */
  deliverToSupplierId?: string | null;
  deliverToKind?: string | null;
  deliveryDate?: string | null;
  modeOfTransport?: string | null;
  remarks?: string | null;
  freightCharges?: number;
  packingCharges?: number;
  otherCharges?: number;
  /** Lower a line (never above what it was made with); a line's own delivery date (none given: as it is) */
  lines?: { lineId: string; quantity?: number; deliveryDate?: string | null }[];
  /**
   * Lines taken off a draft (S5c, the current app's Delete row on the draft PO): one line stays at least; from a
   * review, that line's award is open again (Send for PO there makes a draft for it)
   */
  removeLineIds?: string[];
  /** The supplier's contact for this order (the current app's PO contact person and phone; null: the supplier master's) */
  contactPerson?: string | null;
  contactPhone?: string | null;
  /** A direct PO's own terms and discount (a PO from a quote: locked, refused when changed) */
  paymentTerms?: string;
  discountPercent?: number;
}

/**
 * Purchase orders: made as drafts with no number yet (from a quotation review, or for an MR line from an earlier
 * quote: the quoted rates, units and the RFQ's terms are locked), completed by the buyer (delivery date, mode of
 * transport, charges; a line lowered, never raised above its award), numbered and sent with the supplier's and our
 * company's details frozen in it, held and resumed at any open step, cancelled before anything is received. No
 * approval and no supplier confirmation (user decisions).
 */
/** The MR lines behind the PO lines that changed */
const linesOfMrs = (lines: { id: string; mrLineId: string | null }[], changes: PoQuantityChange[]) =>
  [...new Set(changes.filter((c) => c.quantity > 0).map((c) => lines.find((l) => l.id === c.lineId)?.mrLineId).filter((id): id is string => !!id))];

@Injectable()
export class PoService {
  constructor(
    private readonly docs: DocumentService,
    private readonly items: ItemsService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly receipts: ReceiptHooks,
    private readonly vendorStock: VendorStockHooks,
    private readonly mrs: MrService,
    private readonly workflow: WorkflowService,
  ) {}

  /**
   * What each line's goods are worth in stock, per stock unit (landed cost, as the current app): its taxable value,
   * its share of the PO's charges, and its GST when it can't be claimed back (the supplier as the PO was sent:
   * composition, unregistered or overseas; or the setting says no input tax credit)
   */
  async landedRates(ctx: Ctx, po: Awaited<ReturnType<PoService['get']>>): Promise<Map<string, number>> {
    const scope = { companyId: po.companyId, plantId: po.plantId };
    const includeCharges = (await this.settings.get<boolean>(ctx, VALUE_INCLUDES_CHARGES, scope)).value;
    const credit = (await this.settings.get<boolean>(ctx, GST_INPUT_CREDIT, scope)).value;
    let registration = po.supplierSnapshot?.gstRegistrationType as string | undefined;
    if (!registration) [{ registration }] = await ctx.tx.select({ registration: suppliers.gstRegistrationType }).from(suppliers).where(eq(suppliers.id, po.supplierId));
    const live = po.lines.filter((l) => l.status !== 'cancelled');
    const landed = landedLines(live.map((l) => ({ quantity: l.quantityStock, taxable: l.taxableAmount, gst: l.gstAmount })), {
      charges: po.freightCharges + po.packingCharges + po.otherCharges, includeCharges, gstCreditable: credit && itcEligible(registration),
    });
    return new Map(live.map((l, i) => [l.id, landed[i].unitCost]));
  }

  /** A draft PO for one supplier from the reviewer's awards (called by the quotation review) */
  async createFromReview(ctx: Ctx, input: {
    reviewId: string; rfqId: string; companyId: string; plantId: string; supplierId: string; paymentTerms: string; isInterState: boolean;
    discountPercent: number; freightCharges: number; packingCharges: number; otherCharges: number; lines: PoFromReviewLine[];
    /** Today plus the longest delivery days among its quote lines (7 when none), as the current app */
    deliveryDate?: string | null;
  }) {
    const lines = [];
    const factors: number[] = [];
    for (const l of input.lines) {
      const perUnit = await this.items.toStockUnits(ctx, l.itemId, 1, l.uom);
      lines.push({ ...l, quantity: l.quantity ?? roundTo(l.quantityStock / perUnit, 3) });
      factors.push(perUnit);
    }
    const money = calculateDocument({ items: lines, discountPercent: input.discountPercent, freightCharges: input.freightCharges, packingCharges: input.packingCharges, otherCharges: input.otherCharges, isInterState: input.isInterState });
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: PO, companyId: input.companyId, plantId: input.plantId, from: { id: input.reviewId, relation: 'ordered_as' } });
    await ctx.tx.insert(purchaseOrders).values({
      id, tenantId: ctx.tenantId, companyId: input.companyId, plantId: input.plantId, supplierId: input.supplierId, source: 'rfq', reviewId: input.reviewId, rfqId: input.rfqId,
      paymentTerms: input.paymentTerms, termsLocked: true, isInterState: input.isInterState, deliveryDate: input.deliveryDate ?? null, ...this.moneyColumns(money), createdBy: ctx.userId,
    });
    await ctx.tx.insert(poLines).values(money.items.map((m, i) => ({
      tenantId: ctx.tenantId, poId: id, lineNo: i + 1, itemId: m.itemId, mrLineId: m.mrLineId, rfqLineId: m.rfqLineId, quantity: String(m.quantity), uom: m.uom,
      quantityStock: String(m.quantityStock), factor: String(factors[i]), rate: String(m.rate), rateLocked: true, discountPercent: String(m.discountPercent), gstPercent: String(m.gstPercent),
      taxableAmount: String(m.taxableAmount), gstAmount: String(m.gstAmount), amount: String(m.amount),
    })));
    await this.freezeHsn(ctx, id);
    await this.lineDates(ctx, id);
    await this.defaultTransport(ctx, id);
    return id;
  }

  /**
   * A draft PO for MR lines from an earlier quote, a PO line per MR line (the current app's "Create PO from the earlier
   * quotes"; called by EarlierQuotePoService): the quote's unit, rate, discount and GST (locked) and its RFQ's payment
   * terms (locked), its charges for the part ordered; made from the quote in the document flow (quote → PO), its source
   * old_quote with the quote and its number
   */
  async createFromEarlierQuote(ctx: Ctx, input: {
    companyId: string; plantId: string; supplierId: string; rfqId: string; quoteId: string; quoteDocId: string; quoteNumber: string; reason: 'debit_note' | 'order_increase' | null;
    paymentTerms: string; isInterState: boolean; discountPercent: number; freightCharges: number; packingCharges: number; otherCharges: number; deliveryDate: string; remarks: string;
    lines: { itemId: string; mrLineId: string; rfqLineId: string; quantity: number; uom: string; quantityStock: number; rate: number; discountPercent: number; gstPercent: number }[];
  }) {
    const money = calculateDocument({ items: input.lines, discountPercent: input.discountPercent, freightCharges: input.freightCharges, packingCharges: input.packingCharges, otherCharges: input.otherCharges, isInterState: input.isInterState });
    const factors = await this.factorsOf(ctx, input.lines);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: PO, companyId: input.companyId, plantId: input.plantId, from: { id: input.quoteDocId, relation: 'ordered_as' } });
    await ctx.tx.insert(purchaseOrders).values({
      id, tenantId: ctx.tenantId, companyId: input.companyId, plantId: input.plantId, supplierId: input.supplierId, source: 'old_quote', rfqId: input.rfqId,
      sourceQuoteId: input.quoteId, sourceRef: input.quoteNumber, sourceReason: input.reason, paymentTerms: input.paymentTerms, termsLocked: true, isInterState: input.isInterState,
      deliveryDate: input.deliveryDate, remarks: input.remarks, ...this.moneyColumns(money), createdBy: ctx.userId,
    });
    await ctx.tx.insert(poLines).values(money.items.map((m, i) => ({
      tenantId: ctx.tenantId, poId: id, lineNo: i + 1, itemId: m.itemId, mrLineId: m.mrLineId, rfqLineId: m.rfqLineId, quantity: String(m.quantity), uom: m.uom,
      quantityStock: String(m.quantityStock), factor: String(factors[i]), rate: String(m.rate), rateLocked: true, discountPercent: String(m.discountPercent), gstPercent: String(m.gstPercent),
      taxableAmount: String(m.taxableAmount), gstAmount: String(m.gstAmount), amount: String(m.amount),
    })));
    await this.freezeHsn(ctx, id);
    await this.lineDates(ctx, id);
    await this.defaultTransport(ctx, id);
    return id;
  }

  /**
   * A direct PO (no RFQ, source direct; DirectPoService checks it first): the buyer's own supplier, lines, rates and
   * terms (not locked), each line for an MR line or for none; made from its MR in the document flow when it has one
   */
  async createDirect(ctx: Ctx, input: {
    companyId: string; plantId: string; supplierId: string; mrIds: string[]; paymentTerms: string; isInterState: boolean; discountPercent: number;
    freightCharges: number; packingCharges: number; otherCharges: number; deliveryDate: string; modeOfTransport: string | null; remarks: string | null;
    lines: { itemId: string; mrLineId: string | null; quantity: number; uom: string; quantityStock: number; rate: number; discountPercent: number; gstPercent: number; deliveryDate?: string | null }[];
    /** Proposed by the server (Create PO on the RFQ list): how its supplier was found; else the buyer's own (direct) */
    source?: { kind: 'last_purchase' | 'supplier_master'; ref: string | null } | null;
    deliverToSupplierId?: string | null; deliverToKind?: string | null;
  }) {
    const money = calculateDocument({ items: input.lines.map((l) => ({ ...l, rfqLineId: null })), discountPercent: input.discountPercent, freightCharges: input.freightCharges, packingCharges: input.packingCharges, otherCharges: input.otherCharges, isInterState: input.isInterState });
    const factors = await this.factorsOf(ctx, input.lines);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: PO, companyId: input.companyId, plantId: input.plantId, ...(input.mrIds.length ? { from: { id: input.mrIds[0], relation: 'ordered_as' } } : {}) });
    // From several MRs (report 2026-12-01 item 18; ERPNext: a PO from several Material Requests): each in its flow
    for (const mrId of input.mrIds.slice(1)) await this.docs.link(ctx, { fromId: mrId, toId: id, relation: 'ordered_as' });
    await ctx.tx.insert(purchaseOrders).values({
      id, tenantId: ctx.tenantId, companyId: input.companyId, plantId: input.plantId, supplierId: input.supplierId, source: input.source?.kind ?? 'direct', sourceRef: input.source?.ref ?? null, paymentTerms: input.paymentTerms, termsLocked: false,
      isInterState: input.isInterState, deliveryDate: input.deliveryDate, modeOfTransport: input.modeOfTransport, deliverToSupplierId: input.deliverToSupplierId ?? null, deliverToKind: input.deliverToKind ?? null, remarks: input.remarks, ...this.moneyColumns(money), createdBy: ctx.userId,
    });
    await ctx.tx.insert(poLines).values(money.items.map((m, i) => ({
      tenantId: ctx.tenantId, poId: id, lineNo: i + 1, itemId: m.itemId, mrLineId: m.mrLineId, rfqLineId: null, quantity: String(m.quantity), uom: m.uom,
      quantityStock: String(m.quantityStock), factor: String(factors[i]), rate: String(m.rate), rateLocked: false, discountPercent: String(m.discountPercent), gstPercent: String(m.gstPercent),
      taxableAmount: String(m.taxableAmount), gstAmount: String(m.gstAmount), amount: String(m.amount), deliveryDate: input.lines[i].deliveryDate ?? null,
    })));
    await this.freezeHsn(ctx, id);
    await this.lineDates(ctx, id);
    await this.defaultTransport(ctx, id);
    return id;
  }

  /**
   * A cancelled PO's copy as a new draft (its amendment; DirectPoService.amend checks it first): the same supplier,
   * source, quote, terms (locked as they were), charges, lines and rates; made from the cancelled one in the document
   * flow. Its delivery date when still ahead, else none (the buyer sets one)
   */
  async createCopy(ctx: Ctx, po: Awaited<ReturnType<PoService['get']>>, deliveryDate: string | null) {
    const money = calculateDocument({
      items: po.lines.map((l) => ({ itemId: l.itemId, mrLineId: l.mrLineId, rfqLineId: l.rfqLineId, quantity: l.quantity, uom: l.uom, quantityStock: l.quantityStock, rate: l.rate, discountPercent: l.discountPercent, gstPercent: l.gstPercent, rateLocked: l.rateLocked })),
      discountPercent: po.discountPercent, freightCharges: po.freightCharges, packingCharges: po.packingCharges, otherCharges: po.otherCharges, isInterState: po.isInterState,
    });
    const id = randomUUID();
    // Numbered at once <number>-1 (then -2 …: the next free), as the current app's amendment; a draft cancelled
    // before it had a number is amended into an unnumbered draft, numbered when sent
    const number = po.number ? await this.docs.amendmentNumber(ctx, PO, { id: po.id, number: po.number }) : null;
    await this.docs.register(ctx, { id, docType: PO, companyId: po.companyId, plantId: po.plantId, from: { id: po.id, relation: 'amended_as' }, number });
    await ctx.tx.insert(purchaseOrders).values({
      id, tenantId: ctx.tenantId, companyId: po.companyId, plantId: po.plantId, supplierId: po.supplierId, source: po.source, reviewId: po.reviewId, rfqId: po.rfqId,
      sourceQuoteId: po.sourceQuoteId, sourceRef: po.sourceRef, sourceReason: po.sourceReason, paymentTerms: po.paymentTerms, termsLocked: po.termsLocked, isInterState: po.isInterState,
      deliveryDate, modeOfTransport: po.modeOfTransport, deliverToSupplierId: po.deliverToSupplierId, deliverToKind: po.deliverToKind, remarks: po.remarks, ...this.moneyColumns(money), createdBy: ctx.userId,
    });
    await ctx.tx.insert(poLines).values(money.items.map((m, i) => ({
      tenantId: ctx.tenantId, poId: id, lineNo: i + 1, itemId: m.itemId, mrLineId: m.mrLineId ?? null, rfqLineId: m.rfqLineId ?? null, quantity: String(m.quantity), uom: m.uom,
      quantityStock: String(m.quantityStock), factor: String(po.lines[i].factor), rate: String(m.rate), rateLocked: !!(m as { rateLocked?: boolean }).rateLocked, discountPercent: String(m.discountPercent), gstPercent: String(m.gstPercent),
      taxableAmount: String(m.taxableAmount), gstAmount: String(m.gstAmount), amount: String(m.amount),
    })));
    await this.freezeHsn(ctx, id);
    await this.lineDates(ctx, id);
    await this.defaultTransport(ctx, id);
    await this.audit.record(ctx, { docType: PO, docId: id, action: 'update', changes: [{ field: 'amended from', from: null, to: po.number ?? po.label }], reason: `Amended from ${po.number ?? po.label}` });
    return id;
  }

  /** Each line's stock units per unit ordered, as its item has it now: kept on the line (po_lines.factor) */
  private factorsOf(ctx: Ctx, lines: { itemId: string; uom: string }[]): Promise<number[]> {
    return Promise.all(lines.map((l) => this.items.toStockUnits(ctx, l.itemId, 1, l.uom)));
  }

  private moneyColumns(m: ReturnType<typeof calculateDocument>) {
    return {
      discountPercent: String(m.discountPercent), freightCharges: String(m.freightCharges), packingCharges: String(m.packingCharges), otherCharges: String(m.otherCharges),
      taxableAmount: String(m.taxableAmount), cgstAmount: String(m.cgstAmount), sgstAmount: String(m.sgstAmount), igstAmount: String(m.igstAmount), totalAmount: String(m.totalAmount),
    };
  }

  async update(ctx: Ctx, poId: string, input: PoUpdate) {
    // Locked as receiving locks it: a GRN or QC of this PO waits, so the floor below sees its quantities
    const po = await this.lock(ctx, poId);
    // A draft is edited; a sent PO only as a revision being prepared (Revise PO), never below what it received
    const inRevision = po.revisionOpen && ['sent', 'partially_received'].includes(po.status);
    if (po.status !== 'draft' && !inRevision) throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: only a draft PO is edited`, 409);
    // What the quote fixed is refused, not ignored (the current app): its payment terms and its rates
    const asked = input;
    if (asked.paymentTerms !== undefined && po.termsLocked && asked.paymentTerms !== po.paymentTerms) throw new DomainError(`The payment terms of ${po.label} come from its RFQ (locked): they can't be changed on the PO`, 422);
    if (asked.discountPercent !== undefined && po.termsLocked && asked.discountPercent !== po.discountPercent) throw new DomainError(`The discount of ${po.label} comes from the quote (locked)`, 422);
    for (const change of (input.lines || []) as { lineId: string; rate?: unknown }[]) {
      const line = po.lines.find((l) => l.id === change.lineId);
      if (line && change.rate !== undefined && line.rateLocked && change.rate !== line.rate) throw new DomainError(`Line ${line.lineNo}: the rate comes from the quote (locked): it can't be changed on the PO`, 422);
    }
    // What is not locked is the buyer's: checked, never taken as 0 or ignored
    const paymentTerms = asked.paymentTerms === undefined || po.termsLocked ? po.paymentTerms : await paymentTermsChecked(ctx, String(asked.paymentTerms), po.paymentTerms);
    let discountPercent = po.discountPercent;
    if (asked.discountPercent !== undefined && !po.termsLocked) {
      const d = asked.discountPercent as unknown;
      if (!(typeof d === 'number' && Number.isFinite(d) && d >= 0 && d <= 100)) throw new DomainError('The discount is a % from 0 to 100', 422);
      discountPercent = d;
    }
    for (const [field, label] of [['freightCharges', 'Freight'], ['packingCharges', 'Packing charges'], ['otherCharges', 'Other charges']] as const) {
      const v = input[field] as unknown;
      if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new DomainError(`${label} is an amount of 0 or more`, 422);
    }
    if (input.modeOfTransport) input.modeOfTransport = await transportModeChecked(ctx, input.modeOfTransport, po.modeOfTransport);
    const today = await this.today(ctx, po.companyId);
    if (input.deliveryDate && input.deliveryDate < today) throw new DomainError(`The delivery date can't be in the past (${input.deliveryDate})`, 422);
    const removed = [...new Set(Array.isArray(input.removeLineIds) ? input.removeLineIds : [])];
    if (removed.length) {
      if (po.status !== 'draft') throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: lines are taken off a draft only`, 409);
      for (const id of removed) if (!po.lines.some((l) => l.id === id)) throw new DomainError('That line is not on this PO', 422);
      if (removed.length >= po.lines.length) throw new DomainError(`${po.label} keeps one line at least: delete the draft instead`, 422);
    }
    const lines = po.lines.filter((l) => !removed.includes(l.id)).map((l) => ({ ...l }));
    // What GRNs not yet posted (a draft or at QC) are receiving on each line, in stock units: a revision keeps room for it
    const inGrns = inRevision ? await this.receipts.inOpenGrns(ctx, poId) : new Map<string, number>();
    const changes: { field: string; from: unknown; to: unknown }[] = po.lines.filter((l) => removed.includes(l.id)).map((l) => ({ field: `line ${l.lineNo} removed`, from: `${l.itemName} ${l.quantity} ${l.uom}`, to: null }));
    for (const field of ['contactPerson', 'contactPhone'] as const) {
      if (input[field] === undefined) continue;
      const to = typeof input[field] === 'string' ? (input[field] as string).trim().slice(0, field === 'contactPhone' ? 30 : 120) || null : null;
      if (to !== (po[field] ?? null)) changes.push({ field, from: po[field] ?? null, to });
    }
    for (const change of (input.lines || []).filter((c) => !removed.includes(c.lineId))) {
      const line = lines.find((l) => l.id === change.lineId);
      if (!line) throw new DomainError('That line is not on this PO', 422);
      const original = po.lines.find((l) => l.id === line.id) as (typeof po.lines)[number];
      // A line sent for its date alone keeps its quantity
      if (change.quantity === undefined && change.deliveryDate !== undefined) change.quantity = original.quantity;
      if (!(typeof change.quantity === 'number' && change.quantity > 0)) throw new DomainError(`Line ${line.lineNo}: the quantity must be more than 0 (cancel the PO to buy none)`, 422);
      // A line from a quote never orders more than it was made with; a direct line may (the buyer's own)
      if (!BUYER_PRICED_SOURCES.includes(po.source) && roundTo(change.quantity - original.quantity, 3) > 0) throw new DomainError(`Line ${line.lineNo}: can't order more than ${original.quantity} ${line.uom} (what it was made with)`, 422);
      const perUnit = line.factor;
      const quantityStock = (await unitsOf(ctx)).round(change.quantity * perUnit, line.stockUom);
      const floor = roundTo(original.receivedStock + original.closedShortStock + (inGrns.get(line.id) ?? 0), 3);
      if (quantityStock < floor - 1e-9) throw new DomainError(`Line ${line.lineNo}: ${roundTo(floor / perUnit, 3)} ${line.uom} are received, closed short or in GRNs not done: the quantity can't go below that`, 422);
      if (quantityStock !== original.quantityStock) changes.push({ field: `line ${line.lineNo} quantity`, from: original.quantity, to: change.quantity });
      line.quantity = change.quantity;
      line.quantityStock = quantityStock;
      // An unlocked rate (a direct PO's) is the buyer's
      const rate = (change as { rate?: unknown }).rate;
      if (rate !== undefined && !original.rateLocked && rate !== original.rate) {
        if (!(typeof rate === 'number' && Number.isFinite(rate) && rate >= 0)) throw new DomainError(`Line ${line.lineNo}: the rate is a number of 0 or more`, 422);
        line.rate = rate;
        changes.push({ field: `line ${line.lineNo} rate`, from: original.rate, to: rate });
      }
    }
    const deliverTo = input.deliverToSupplierId === undefined && input.deliverToKind === undefined ? null : await deliverToChecked(ctx, this.vendorStock, {
      deliverToSupplierId: input.deliverToSupplierId === undefined ? po.deliverToSupplierId : input.deliverToSupplierId, deliverToKind: input.deliverToKind === undefined ? po.deliverToKind : input.deliverToKind,
    }, lines, po.deliverToSupplierId);
    for (const field of ['deliverToSupplierId', 'deliverToKind'] as const) if (deliverTo && deliverTo[field] !== po[field]) changes.push({ field, from: po[field], to: deliverTo[field] });
    const charges = {
      freightCharges: input.freightCharges ?? po.freightCharges, packingCharges: input.packingCharges ?? po.packingCharges, otherCharges: input.otherCharges ?? po.otherCharges,
    };
    const money = calculateDocument({ items: lines, discountPercent, ...charges, isInterState: po.isInterState });
    if (paymentTerms !== po.paymentTerms) changes.push({ field: 'paymentTerms', from: po.paymentTerms, to: paymentTerms });
    if (discountPercent !== po.discountPercent) changes.push({ field: 'discountPercent', from: po.discountPercent, to: discountPercent });
    for (const field of ['deliveryDate', 'modeOfTransport', 'remarks'] as const) {
      if (input[field] !== undefined && (input[field] || null) !== po[field]) changes.push({ field, from: po[field], to: input[field] || null });
    }
    for (const field of ['freightCharges', 'packingCharges', 'otherCharges'] as const) {
      if (money[field] !== po[field]) changes.push({ field, from: po[field], to: money[field] });
    }
    await ctx.tx.update(purchaseOrders).set({
      ...(input.deliveryDate !== undefined ? { deliveryDate: input.deliveryDate || null } : {}),
      ...(input.modeOfTransport !== undefined ? { modeOfTransport: input.modeOfTransport || null } : {}),
      ...(deliverTo ?? {}),
      ...(input.remarks !== undefined ? { remarks: input.remarks?.trim() || null } : {}),
      ...(input.contactPerson !== undefined ? { contactPerson: typeof input.contactPerson === 'string' ? input.contactPerson.trim().slice(0, 120) || null : null } : {}),
      ...(input.contactPhone !== undefined ? { contactPhone: typeof input.contactPhone === 'string' ? input.contactPhone.trim().slice(0, 30) || null : null } : {}),
      ...(paymentTerms !== po.paymentTerms ? { paymentTerms } : {}),
      ...this.moneyColumns(money), updatedAt: new Date(),
    }).where(eq(purchaseOrders.id, poId));
    if (removed.length) await ctx.tx.delete(poLines).where(inArray(poLines.id, removed));
    // From a review (S5c, the current app's syncAwardsToPo): a lowered line lowers its award (the rest goes back to
    // the MR); a line taken off keeps its award, open again on the review (Send for PO there makes a draft for it)
    if (po.reviewId) {
      for (const l of lines) {
        const before = po.lines.find((x) => x.id === l.id) as (typeof po.lines)[number];
        const less = roundTo(before.quantityStock - l.quantityStock, 3);
        if (!l.rfqLineId || less <= 0) continue;
        await ctx.tx.execute(sql`update review_awards set quantity = greatest(0, quantity - ${less})
          where review_id = ${po.reviewId} and supplier_id = ${po.supplierId} and rfq_line_id = ${l.rfqLineId}`);
      }
    }
    for (const m of money.items) {
      await ctx.tx.update(poLines).set({
        quantity: String(m.quantity), quantityStock: String(m.quantityStock), rate: String(m.rate), taxableAmount: String(m.taxableAmount), gstAmount: String(m.gstAmount), amount: String(m.amount),
      }).where(eq(poLines.id, m.id));
    }
    // Delivery dates (report 2026-12-01 item 18): the PO's date given is every line's; a line's own after it; the PO's
    // date is then the earliest of its lines'
    const dated = (input.lines || []).filter((c) => c.deliveryDate !== undefined && !removed.includes(c.lineId));
    for (const c of dated) {
      const line = po.lines.find((l) => l.id === c.lineId) as (typeof po.lines)[number];
      const d = c.deliveryDate ? String(c.deliveryDate).slice(0, 10) : null;
      if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)))) throw new DomainError(`Line ${line.lineNo}: the delivery date is a date (YYYY-MM-DD), not "${c.deliveryDate}"`, 422);
      if (d && d < today && d !== line.deliveryDate) throw new DomainError(`Line ${line.lineNo}: the delivery date can't be in the past (${d})`, 422);
    }
    if (input.deliveryDate) {
      await ctx.tx.update(poLines).set({ deliveryDate: input.deliveryDate }).where(eq(poLines.poId, poId));
    }
    for (const c of dated) {
      const line = po.lines.find((l) => l.id === c.lineId) as (typeof po.lines)[number];
      const d = c.deliveryDate ? String(c.deliveryDate).slice(0, 10) : (input.deliveryDate || po.deliveryDate);
      if (d === line.deliveryDate) continue;
      await ctx.tx.update(poLines).set({ deliveryDate: d }).where(eq(poLines.id, c.lineId));
      changes.push({ field: `line ${line.lineNo} delivery date`, from: line.deliveryDate, to: d });
    }
    await this.lineDates(ctx, poId);
    if (changes.length) await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes });
    return this.get(ctx, poId);
  }

  /**
   * Send to the supplier: needs its delivery date and mode of transport; the supplier's and our details are frozen now.
   * `cc`: addresses copied on its email (the send popup, as the current app), told to the mailer in the event PO.send
   */
  /**
   * The approver's decision on a PO waiting for its approval (its rule's step right, never their own PO, four eyes):
   * approved, it is sent with Send; rejected (with the reason), back to draft to be corrected
   */
  async decide(ctx: Ctx, actor: Principal, poId: string, decision: 'approve' | 'reject', comment?: string) {
    const po = await this.get(ctx, poId);
    const [request] = await ctx.tx.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.docId, poId), eq(approvalRequests.status, 'pending'))).limit(1);
    if (!request) throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: it is not waiting for approval`, 409);
    await this.workflow.decide(ctx, actor, { requestId: request.id, decision, comment });
    return this.get(ctx, poId);
  }

  /** The step a PO waiting for its approval waits for (its label and who decides it); null when none */
  async approvalOf(ctx: Ctx, poId: string) {
    const [request] = await ctx.tx.select({ steps: approvalRequests.steps, currentStep: approvalRequests.currentStep, amount: approvalRequests.amount }).from(approvalRequests)
      .where(and(eq(approvalRequests.docId, poId), eq(approvalRequests.status, 'pending'))).limit(1);
    if (!request) return null;
    const steps = request.steps as { label: string; permission: string }[];
    return { step: steps[request.currentStep]?.label ?? null, permission: steps[request.currentStep]?.permission ?? null, stepNo: request.currentStep + 1, steps: steps.length, amount: request.amount === null ? null : Number(request.amount) };
  }

  async send(ctx: Ctx, poId: string, via: string, actor?: Principal, options: { cc?: unknown } = {}) {
    const po = await this.get(ctx, poId);
    if (actor) assertCan(actor, 'purchaseOrder_send', { companyId: po.companyId, plantId: po.plantId }, `send ${po.label}`);
    if (!['manual', 'email', 'whatsapp'].includes(via)) throw new DomainError('Send by manual, email or whatsapp', 422);
    if (po.onHold) throw new DomainError(`${po.label} is on hold: resume it first`, 409);
    const missing = [!po.deliveryDate && 'a delivery date', !po.modeOfTransport && 'a mode of transport'].filter(Boolean);
    if (missing.length) throw new DomainError(`${po.label} needs ${missing.join(' and ')} before it is sent`, 422);
    if ((po.deliveryDate as string) < (await this.today(ctx, po.companyId))) throw new DomainError(`The delivery date ${po.deliveryDate} has passed: set a new one`, 422);
    const [s] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, po.supplierId));
    if (s.status !== 1) throw new DomainError(`${s.name} is inactive: a PO can't be sent to them`, 422);
    const [c] = await ctx.tx.select().from(companies).where(eq(companies.id, po.companyId));
    const cc = ccOf(options.cc, [s.email, s.contactEmail]);
    if (cc.length && via !== 'email') throw new DomainError('Copies (CC) go only with a PO sent by email', 422);
    if (po.revisionOpen) {
      // A revision sent: the order the supplier has is replaced (it keeps its number and receipts); the version is kept
      await this.outbox.publish(ctx, { type: 'PO.send', docType: PO, docId: poId, payload: { number: po.number, via, cc, note: `Revision ${po.revision}${po.revisionReason ? `: ${po.revisionReason}` : ''}`, revision: po.revision } });
      await ctx.tx.update(purchaseOrders).set({ revisionOpen: false, sentAt: new Date(), sentVia: via, updatedAt: new Date() }).where(eq(purchaseOrders.id, poId));
      await this.keepVersion(ctx, await this.get(ctx, poId), via);
      await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: [{ field: 'revision sent', from: po.revision - 1, to: po.revision }], reason: po.revisionReason });
      // A line lowered to what it received is received now: its status and the PO's follow
      await this.followQuantities(ctx, poId, `Revision ${po.revision} sent`);
      return this.get(ctx, poId);
    }
    // An Approval Rule for this PO (its amount, company, plant): it waits for the approval first, sent once approved
    if (po.status === 'draft' && (await this.workflow.stepsFor(ctx, poId, po.totalAmount)).length) {
      await this.workflow.submit(ctx, { docId: poId, amount: po.totalAmount });
      return this.get(ctx, poId);
    }
    if (po.status === 'pending_approval') throw new DomainError(`${po.label} is waiting for its approval: it is sent once approved`, 409);
    await this.docs.transition(ctx, { id: poId, action: 'send', payload: { via, cc } });
    await ctx.tx.update(purchaseOrders).set({
      supplierSnapshot: { name: s.name, code: s.code, gstin: s.gstin, gstRegistrationType: s.gstRegistrationType, stateCode: s.stateCode, address: s.address, city: s.city, pincode: s.pincode, email: s.email, phone: s.phone },
      companySnapshot: { name: c.name, legalName: c.legalName, gstin: c.gstin, stateCode: c.stateCode },
      sentAt: new Date(), sentVia: via, updatedAt: new Date(),
    }).where(eq(purchaseOrders.id, poId));
    await this.keepVersion(ctx, await this.get(ctx, poId), via);
    return this.get(ctx, poId);
  }

  /** The PO as it is sent now, kept as its version (point in time: revision 0 the first send) */
  private async keepVersion(ctx: Ctx, po: Awaited<ReturnType<PoService['get']>>, via: string) {
    const head = {
      number: po.number, supplierId: po.supplierId, supplierSnapshot: po.supplierSnapshot, paymentTerms: po.paymentTerms, deliveryDate: po.deliveryDate, modeOfTransport: po.modeOfTransport,
      deliverToSupplierId: po.deliverToSupplierId, deliverToKind: po.deliverToKind, deliverTo: po.deliverTo,
      remarks: po.remarks, discountPercent: po.discountPercent, freightCharges: po.freightCharges, packingCharges: po.packingCharges, otherCharges: po.otherCharges,
      taxableAmount: po.taxableAmount, cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount, igstAmount: po.igstAmount, totalAmount: po.totalAmount,
    };
    const lines = po.lines.map((l) => ({
      lineId: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName: l.itemName, quantity: l.quantity, uom: l.uom, quantityStock: l.quantityStock, rate: l.rate,
      discountPercent: l.discountPercent, gstPercent: l.gstPercent, taxableAmount: l.taxableAmount, gstAmount: l.gstAmount, amount: l.amount,
    }));
    await ctx.tx.insert(poVersions).values({ tenantId: ctx.tenantId, poId: po.id, revision: po.revision, reason: po.revision ? po.revisionReason : null, head, lines, sentVia: via, sentBy: ctx.userId });
  }

  /** The versions sent of a PO, oldest first (revision 0 the first send) */
  async versions(ctx: Ctx, poId: string) {
    return ctx.tx.select().from(poVersions).where(eq(poVersions.poId, poId)).orderBy(asc(poVersions.revision));
  }

  /**
   * Revise a PO the supplier has (SAP: the PO changed and output again; the current app's Revise PO): a revision is
   * prepared on the PO (its lines, rates, dates and charges edited as a draft's, never below what was received or
   * closed short; receiving goes on meanwhile), then sent: the supplier gets it and the version sent before stays as
   * it was. A reason of 5 characters at least; not twice at once. On hold it may be prepared (the hold blocks only the
   * send and new receipts, owner decision 2026-10-30): sending it waits for the resume
   */
  async revise(ctx: Ctx, poId: string, reason: string) {
    const po = await this.lock(ctx, poId);
    const why = String(reason ?? '').trim();
    if (!['sent', 'partially_received'].includes(po.status)) throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: only a PO sent to the supplier is revised${po.status === 'draft' ? ' (edit the draft instead)' : ''}`, 422);
    if (po.revisionOpen) throw new DomainError(`${po.label} has revision ${po.revision} being prepared: send it or discard it first`, 409);
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason for the revision (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.update(purchaseOrders).set({ revisionOpen: true, revision: po.revision + 1, revisionReason: why, updatedAt: new Date() }).where(eq(purchaseOrders.id, poId));
    await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: [{ field: 'revision', from: po.revision, to: po.revision + 1 }], reason: why });
    return this.get(ctx, poId);
  }

  /** A revision being prepared discarded: the PO goes back to the version last sent, as it was */
  async discardRevision(ctx: Ctx, poId: string) {
    const po = await this.lock(ctx, poId);
    if (!po.revisionOpen) throw new DomainError(`${po.label} has no revision being prepared`, 409);
    const [last] = await ctx.tx.select().from(poVersions).where(eq(poVersions.poId, poId)).orderBy(desc(poVersions.revision)).limit(1);
    if (!last) throw new DomainError(`${po.label} has no version sent to go back to`, 409);
    const head = last.head as Record<string, unknown>;
    for (const l of last.lines as { lineId: string; quantity: number; quantityStock: number; rate: number; taxableAmount: number; gstAmount: number; amount: number }[]) {
      const now = po.lines.find((x) => x.id === l.lineId);
      // Never below what was received or closed short since that version
      if (now && now.receivedStock + now.closedShortStock > l.quantityStock + 1e-9) throw new DomainError(`Line ${now.lineNo}: more was received since the last version: change the revision instead of discarding it`, 409);
      await ctx.tx.update(poLines).set({ quantity: String(l.quantity), quantityStock: String(l.quantityStock), rate: String(l.rate), taxableAmount: String(l.taxableAmount), gstAmount: String(l.gstAmount), amount: String(l.amount) }).where(eq(poLines.id, l.lineId));
    }
    const n = (k: string) => String(head[k] ?? 0);
    await ctx.tx.update(purchaseOrders).set({
      revisionOpen: false, revision: last.revision, revisionReason: last.reason, deliveryDate: (head.deliveryDate as string) ?? null, modeOfTransport: (head.modeOfTransport as string) ?? null,
      deliverToSupplierId: (head.deliverToSupplierId as string) ?? null, deliverToKind: (head.deliverToKind as string) ?? null,
      remarks: (head.remarks as string) ?? null, freightCharges: n('freightCharges'), packingCharges: n('packingCharges'), otherCharges: n('otherCharges'), taxableAmount: n('taxableAmount'),
      cgstAmount: n('cgstAmount'), sgstAmount: n('sgstAmount'), igstAmount: n('igstAmount'), totalAmount: n('totalAmount'), updatedAt: new Date(),
    }).where(eq(purchaseOrders.id, poId));
    await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: [{ field: 'revision discarded', from: po.revision, to: last.revision }] });
    return this.get(ctx, poId);
  }

  /**
   * Hold (e.g. the client's payment is pending) at any open step, a draft too: it keeps its step but is not sent or
   * received against until resumed; its goods stay on order. A supplier that has the order is told (event
   * PO.hold, notifySupplier); the reason stays internal
   */
  async hold(ctx: Ctx, poId: string, reason: string) {
    const po = await this.lock(ctx, poId);
    const text = String(reason || '').trim();
    if (po.onHold) throw new DomainError(`${po.label} is already on hold`, 409);
    if (!HOLDABLE.includes(po.status)) throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: there is nothing left to hold`, 409);
    if (text.length < MIN_REASON) throw new DomainError(`Give the reason for the hold (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.update(purchaseOrders).set({ onHold: true, holdReason: text, heldAt: new Date(), heldBy: ctx.userId, updatedAt: new Date() }).where(eq(purchaseOrders.id, poId));
    await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: [{ field: 'on hold', from: false, to: true }], reason: text });
    await this.outbox.publish(ctx, { type: 'PO.hold', docType: PO, docId: poId, payload: { number: po.number, notifySupplier: !!po.sentAt } });
    return this.get(ctx, poId);
  }

  /** Resume a held PO: it goes on from its step; a supplier that has the order is told to go ahead (event PO.resume) */
  async resume(ctx: Ctx, poId: string, note?: string) {
    const po = await this.lock(ctx, poId);
    if (!po.onHold) throw new DomainError(`${po.label} is not on hold`, 409);
    await ctx.tx.update(purchaseOrders).set({ onHold: false, holdReason: null, heldAt: null, heldBy: null, updatedAt: new Date() }).where(eq(purchaseOrders.id, poId));
    await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: [{ field: 'on hold', from: true, to: false }], reason: note?.trim() || null });
    await this.outbox.publish(ctx, { type: 'PO.resume', docType: PO, docId: poId, payload: { number: po.number, notifySupplier: !!po.sentAt } });
    return this.get(ctx, poId);
  }

  /**
   * Close (ERPNext: Purchase Order › Status › Close, update_status('Closed')): a sent or partly received PO stops
   * expecting what is still due, as a whole; its open quantity is no longer on order. Refused while a GRN or a gate entry
   * not done receives on it, or a purchase return still owes a replacement on it (they would receive on a closed PO).
   * A hold ends with it (ERPNext: Closed replaces On Hold). Undone by reopen
   */
  async close(ctx: Ctx, poId: string, reason: string) {
    const po = await this.lock(ctx, poId);
    const text = String(reason || '').trim();
    if (po.status === 'closed') throw new DomainError(`${po.label} is already closed`, 409);
    if (!WITH_SUPPLIER.includes(po.status)) {
      throw new DomainError(['draft', 'pending_approval', 'approved'].includes(po.status)
        ? `${po.label} is not sent yet: only a sent PO is closed (delete or cancel a draft)`
        : `${po.label} is ${po.status.replace(/_/g, ' ')}: there is nothing left to close`, 409);
    }
    if (text.length < MIN_REASON) throw new DomainError(`Give the reason for closing (at least ${MIN_REASON} characters)`, 422);
    const inGrns = [...(await this.receipts.inOpenGrns(ctx, poId)).values()].some((q) => q > 0);
    if (inGrns) throw new DomainError(`${po.label} has goods in a GRN not done yet: finish or cancel that GRN before closing`, 409);
    const owed = [...(await this.receipts.owedOnReturns(ctx, poId)).values()].flatMap((o) => o.numbers);
    if (owed.length) throw new DomainError(`${[...new Set(owed)].join(', ')} still ${owed.length > 1 ? 'wait' : 'waits'} for a replacement on ${po.label}: settle ${owed.length > 1 ? 'them' : 'it'} before closing`, 409);
    const gates = await this.receipts.openGateEntries(ctx, poId);
    if (gates.length) throw new DomainError(`Gate entry ${gates.join(', ')} for ${po.label} is not received yet: receive or cancel it before closing`, 409);
    await this.docs.transition(ctx, { id: poId, action: 'close', reason: text });
    if (po.onHold) {
      await ctx.tx.update(purchaseOrders).set({ onHold: false, holdReason: null, heldAt: null, heldBy: null, updatedAt: new Date() }).where(eq(purchaseOrders.id, poId));
      await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: [{ field: 'on hold', from: true, to: false }], reason: 'Closed' });
    }
    return this.get(ctx, poId);
  }

  /**
   * Re-open a closed PO (ERPNext: Status › Re-open, update_status('Submitted')): back to the status its figures give
   * (sent, partly received, received). Refused for a PO that is not closed, and, as ERPNext's validate_parent_reopen,
   * when every line is closed short (nothing on it could come any more). What is still due is on order again
   */
  async reopen(ctx: Ctx, poId: string, note?: string) {
    const po = await this.lock(ctx, poId);
    if (po.status !== 'closed') throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: only a closed PO is re-opened`, 409);
    const live = po.lines.filter((l) => l.status !== 'cancelled').map((l) => l.status);
    if (live.length && live.every((s) => s === 'closed_short')) throw new DomainError(`Every line of ${po.label} is closed short: nothing on it can come any more, so it stays closed`, 409);
    const action = poReopenAction(live);
    await this.docs.transition(ctx, { id: poId, action, reason: note?.trim() || undefined });
    return this.get(ctx, poId);
  }

  /**
   * Remind the supplier of goods still due on an overdue PO (the current app's "Remind supplier", user decision
   * 2026-10-24): only while the PO is with the supplier (sent or partly received), not on hold, past its delivery date
   * with something still to receive, and not again within 10 minutes. It goes the way the PO was sent (event
   * PO.delivery_reminder: email, and WhatsApp when it is on); a PO handed over by hand is only noted in its history
   * (the buyer phones the supplier). `note`: the buyer's message to the supplier (optional)
   */
  async remindDelivery(ctx: Ctx, actor: Principal, poId: string, input: { note?: unknown } = {}) {
    const po = await this.lock(ctx, poId);
    assertCan(actor, 'purchaseOrder_send', { companyId: po.companyId, plantId: po.plantId }, `remind the supplier of ${po.label}`);
    if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') throw new DomainError('The note to the supplier is text', 422);
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
    if (note && note.length > 500) throw new DomainError('The note to the supplier is at most 500 characters', 422);
    if (po.onHold) throw new DomainError(`${po.label} is on hold: resume it before reminding the supplier.`, 409);
    if (!WITH_SUPPLIER.includes(po.status)) throw new DomainError(`${po.label} is not with the supplier, so there is nothing to remind.`, 409);
    const pending = stillDue(po.lines);
    if (!pending.length) throw new DomainError(`Everything on ${po.label} is in: nothing to remind.`, 409);
    const late = overdueOf(po, pending.length, await this.today(ctx, po.companyId));
    if (!late) throw new DomainError(`${po.label} is not overdue: it is due on ${po.deliveryDate}`, 409);
    const [last] = await ctx.tx.select({ at: outboxEvents.createdAt }).from(outboxEvents)
      .where(and(eq(outboxEvents.type, PO_DELIVERY_REMINDER), eq(outboxEvents.docId, poId), gte(outboxEvents.createdAt, new Date(Date.now() - DELIVERY_REMINDER_GAP_MS))))
      .orderBy(desc(outboxEvents.createdAt)).limit(1);
    if (last) throw new DomainError('A reminder was sent a few minutes ago', 409);
    const via = po.sentVia ?? 'manual';
    const noted = via === 'manual';
    await this.audit.record(ctx, {
      docType: PO, docId: poId, action: 'update', reason: note,
      changes: [{ field: 'delivery reminder', from: null, to: noted ? `noted: ${late.daysLate} day${late.daysLate === 1 ? '' : 's'} late, the supplier reminded by phone / in person` : `${late.daysLate} day${late.daysLate === 1 ? '' : 's'} late, sent the way the PO was sent (${via})` }],
    });
    await this.outbox.publish(ctx, { type: PO_DELIVERY_REMINDER, docType: PO, docId: poId, payload: { number: po.number, dueDate: late.dueDate, daysLate: late.daysLate, pending, note, via } });
    return { po: po.label, supplierName: po.supplierName, via, noted, dueDate: late.dueDate, daysLate: late.daysLate, pending, note };
  }

  /**
   * Only before anything is received (held or not: a cancel ends the hold): its quantities stop counting as on
   * order, so the MR's need comes back
   */
  async cancel(ctx: Ctx, poId: string, reason: string) {
    const po = await this.get(ctx, poId);
    if (po.lines.some((l) => l.receivedStock > 0)) throw new DomainError(`${po.label} has goods received: it can't be cancelled (close it short instead)`, 409);
    await this.docs.transition(ctx, { id: poId, action: 'cancel', reason });
    await ctx.tx.update(poLines).set({ status: 'cancelled' }).where(eq(poLines.poId, poId));
    if (po.onHold) await ctx.tx.update(purchaseOrders).set({ onHold: false, holdReason: null, heldAt: null, heldBy: null, updatedAt: new Date() }).where(eq(purchaseOrders.id, poId));
    return this.get(ctx, poId);
  }

  /**
   * Closed short by hand (SAP "delivery completed", the current app's Close short): a partly received PO's open
   * quantity of the lines chosen stops being expected, with the reason (5 characters at least); quantities in each
   * line's own unit, never more than is still due less what open GRNs are receiving. What is closed is no longer on
   * order: the MR may buy it again
   */
  async shortClose(ctx: Ctx, poId: string, input: { lines?: { lineId: string; quantity: number }[]; reason?: string }) {
    const reason = String(input.reason ?? '').trim();
    if (reason.length < MIN_REASON) throw new DomainError(`Give the reason for closing short (at least ${MIN_REASON} characters)`, 422);
    const lines = Array.isArray(input.lines) ? input.lines : [];
    if (!lines.length) throw new DomainError('Choose at least one line to close short', 422);
    const po = await this.lock(ctx, poId);
    if (po.status !== 'partially_received') {
      throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}; only a partially received PO can be closed short${po.status === 'sent' ? ' (a PO that received nothing is cancelled instead)' : ''}.`, 422);
    }
    // What open GRNs (a draft or at QC) of this PO are receiving, per line, in stock units
    const open = await this.receipts.inOpenGrns(ctx, poId);
    // What open returns still owe stays open: the replacement comes on this line, or the debit note closes it
    const owed = await this.receipts.owedOnReturns(ctx, poId);
    const seen = new Set<string>();
    const stock = [];
    for (const c of lines) {
      const line = po.lines.find((l) => l.id === c.lineId);
      if (!line) throw new DomainError(`A chosen line is not on ${po.label}. Reload and try again.`, 422);
      if (seen.has(line.id)) throw new DomainError(`"${line.itemName}" is chosen twice`, 422);
      seen.add(line.id);
      if (!(typeof c.quantity === 'number' && Number.isFinite(c.quantity) && c.quantity > 0)) throw new DomainError(`"${line.itemName}": the quantity to close must be more than 0`, 422);
      const perUnit = line.factor;
      const dueStock = Math.max(0, line.quantityStock - line.receivedStock - line.closedShortStock);
      const onReturns = owed.get(line.id);
      const closableStock = Math.max(0, dueStock - (open.get(line.id) ?? 0) - (onReturns?.quantity ?? 0));
      const asked = roundTo(c.quantity * perUnit, 3);
      if (asked > closableStock + 1e-6) {
        const parts = [`${roundTo(dueStock / perUnit, 3)} ${line.uom} open`];
        if (open.get(line.id)) parts.push(`${roundTo((open.get(line.id) as number) / perUnit, 3)} ${line.uom} in GRNs not done`);
        if (onReturns) parts.push(`${roundTo(onReturns.quantity / perUnit, 3)} ${line.uom} waiting on ${onReturns.numbers.join(', ')}`);
        throw new DomainError(`"${line.itemName}": only ${roundTo(closableStock / perUnit, 3)} ${line.uom} can be closed short (${parts.join(', ')}).`, 422);
      }
      stock.push({ lineId: line.id, quantity: asked });
    }
    return this.closeShort(ctx, poId, stock, `Closed short: ${reason}`);
  }

  /**
   * A draft deleted (SAP deletion flag, the current app's Delete on a draft PO): kept, cancelled "Deleted while a
   * draft", flagged deleted with its change document (the reason given, if any); its quantities may be ordered again
   */
  async deleteDraft(ctx: Ctx, poId: string, reason?: string) {
    const po = await this.lock(ctx, poId);
    if (po.status !== 'draft') throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: only a draft PO is deleted (cancel it instead)`, 422);
    await this.cancel(ctx, poId, 'Deleted while a draft');
    const at = new Date();
    await ctx.tx.update(purchaseOrders).set({ deletedAt: at, deletedBy: ctx.userId, updatedAt: at }).where(eq(purchaseOrders.id, poId));
    await this.audit.record(ctx, { docType: PO, docId: poId, action: 'delete', changes: [{ field: 'deletedAt', from: null, to: at.toISOString() }], reason: reason?.trim() || 'Deleted while a draft' });
    return this.get(ctx, poId);
  }

  /**
   * The PO locked for receiving (GRNs, QC, returns of one PO are checked and saved one at a time: a second request
   * waits for the first to commit, then sees its quantities)
   */
  async lock(ctx: Ctx, poId: string) {
    const res = await ctx.tx.execute(sql`select id from purchase_orders where id = ${poId} for update`);
    if (!res.rows.length) throw new DomainError('PO not found', 404);
    return this.get(ctx, poId);
  }

  /**
   * Goods that count as received (accepted at QC, kept, passed a retest): `quantity` in stock units, `orderQuantity`
   * in the line's own unit as given (else from the stock figure by the line's factor); statuses follow the order
   * unit (SAP: the PO history in the order unit); `overPercent`: the over-receipt the receiving setting allows
   */
  async receive(ctx: Ctx, poId: string, lines: PoQuantityChange[], why: string, overPercent: number | ((lineId: string) => number) = 0) {
    return this.changeLines(ctx, poId, lines, 'receivedStock', why, overPercent);
  }

  /**
   * Closed short (a return's debit note or scrap), in stock units: the PO stops waiting for that quantity; the
   * ordered quantity itself is not edited
   */
  async closeShort(ctx: Ctx, poId: string, lines: PoQuantityChange[], why: string) {
    return this.changeLines(ctx, poId, lines, 'closedShortStock', why);
  }

  /** A posted receipt cancelled (SAP 102): what it received is due again on its PO lines; the PO opens again */
  async unreceive(ctx: Ctx, poId: string, changes: PoQuantityChange[], why: string) {
    const po = await this.get(ctx, poId);
    const audit = [];
    for (const change of changes.filter((c) => c.quantity > 0)) {
      const line = po.lines.find((l) => l.id === change.lineId);
      if (!line) throw new DomainError(`That line is not on ${po.number}`, 422);
      const before = line.receivedStock;
      line.receivedStock = roundTo(Math.max(0, before - change.quantity), 3);
      line.receivedQty = roundTo(Math.max(0, line.receivedQty - orderQuantityOf(line, change, await unitsOf(ctx))), 3);
      const status = poLineStatus(line);
      await ctx.tx.update(poLines).set({ receivedStock: String(line.receivedStock), receivedQty: String(line.receivedQty), status }).where(eq(poLines.id, line.id));
      audit.push({ field: `line ${line.lineNo} received`, from: before, to: line.receivedStock });
      if (status !== line.status) audit.push({ field: `line ${line.lineNo} status`, from: line.status, to: status });
      line.status = status;
    }
    const reopened = await this.reopenAfter(ctx, po, audit, why);
    // A requisition fulfilled by these goods waits for them again
    await this.mrs.followReceipts(ctx, linesOfMrs(po.lines, changes));
    return reopened;
  }

  private async reopenAfter(ctx: Ctx, po: Awaited<ReturnType<PoService['get']>>, audit: { field: string; from: unknown; to: unknown }[], why: string) {
    if (!audit.length) return po;
    await this.audit.record(ctx, { docType: PO, docId: po.id, action: 'update', changes: audit, reason: why });
    const live = po.lines.filter((l) => l.status !== 'cancelled').map((l) => l.status);
    const want = live.every((s) => s === 'received' || s === 'closed_short') ? po.status : live.some((s) => s !== 'open') ? 'partially_received' : 'sent';
    if (want !== po.status && ['received', 'closed', 'partially_received'].includes(po.status)) {
      await this.docs.transition(ctx, { id: po.id, action: want === 'sent' ? 'reopen_sent' : 'reopen_receipt', reason: why });
    }
    return this.get(ctx, po.id);
  }

  /**
   * What a debit note closed short is due again (its debit note cancelled after a dispute), in stock units: exactly
   * that, never a buyer's own short close; the PO opens again when it was received or closed
   */
  async reopenShort(ctx: Ctx, poId: string, changes: PoQuantityChange[], why: string) {
    const po = await this.get(ctx, poId);
    const audit = [];
    for (const change of changes.filter((c) => c.quantity > 0)) {
      const line = po.lines.find((l) => l.id === change.lineId);
      if (!line) throw new DomainError(`That line is not on ${po.number}`, 422);
      const before = line.closedShortStock;
      line.closedShortStock = roundTo(Math.max(0, before - change.quantity), 3);
      line.closedShortQty = roundTo(Math.max(0, line.closedShortQty - orderQuantityOf(line, change, await unitsOf(ctx))), 3);
      const status = poLineStatus(line);
      await ctx.tx.update(poLines).set({ closedShortStock: String(line.closedShortStock), closedShortQty: String(line.closedShortQty), status }).where(eq(poLines.id, line.id));
      audit.push({ field: `line ${line.lineNo} closed short`, from: before, to: line.closedShortStock });
      if (status !== line.status) audit.push({ field: `line ${line.lineNo} status`, from: line.status, to: status });
      line.status = status;
    }
    return this.reopenAfter(ctx, po, audit, why);
  }

  private async changeLines(ctx: Ctx, poId: string, changes: PoQuantityChange[], field: 'receivedStock' | 'closedShortStock', why: string, overPercent: number | ((lineId: string) => number) = 0) {
    const po = await this.get(ctx, poId);
    const audit = [];
    const qtyField = field === 'receivedStock' ? 'receivedQty' : 'closedShortQty';
    for (const change of changes.filter((c) => c.quantity > 0)) {
      const line = po.lines.find((l) => l.id === change.lineId);
      if (!line) throw new DomainError(`That line is not on ${po.number}`, 422);
      const before = line[field];
      line[field] = roundTo(before + change.quantity, 3);
      line[qtyField] = roundTo(line[qtyField] + orderQuantityOf(line, change, await unitsOf(ctx)), 3);
      // In the line's own unit (the order unit leads: the sheets' rounding never refuses a delivery that fits in Kg)
      // The line's item's allowance (report 2026-12-01 item 20), or one a reason and the right let go beyond
      const pct = typeof overPercent === 'function' ? overPercent(line.id) : overPercent;
      const room = pct > 0 && field === 'receivedStock' ? roundTo((line.quantity - line.closedShortQty) * (1 + pct / 100) + line.closedShortQty, 3) : line.quantity;
      if (roundTo(line.receivedQty + line.closedShortQty - room, 3) > 0) {
        throw new DomainError(`Line ${line.lineNo} of ${po.number} would get more than its ${line.quantity} ${line.uom} (received ${line.receivedQty}, closed short ${line.closedShortQty})`, 409);
      }
      const status = poLineStatus(line);
      await ctx.tx.update(poLines).set({ [field]: String(line[field]), [qtyField]: String(line[qtyField]), status }).where(eq(poLines.id, line.id));
      audit.push({ field: `line ${line.lineNo} ${field === 'receivedStock' ? 'received' : 'closed short'}`, from: before, to: line[field] });
      if (status !== line.status) audit.push({ field: `line ${line.lineNo} status`, from: line.status, to: status });
      line.status = status;
    }
    if (!audit.length) return po;
    await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: audit, reason: why });
    const action = poReceiptAction(po.status, po.lines.map((l) => l.status));
    if (action) await this.docs.transition(ctx, { id: poId, action });
    // A requisition all of whose goods are now in is done (fulfilled)
    if (field === 'receivedStock') await this.mrs.followReceipts(ctx, linesOfMrs(po.lines, changes));
    return this.get(ctx, poId);
  }

  /** Each line's status worked out again from its quantities (a revision changed what it orders), then the PO's */
  private async followQuantities(ctx: Ctx, poId: string, why: string) {
    const po = await this.get(ctx, poId);
    const audit = [];
    for (const line of po.lines) {
      const status = poLineStatus(line);
      if (status === line.status) continue;
      await ctx.tx.update(poLines).set({ status }).where(eq(poLines.id, line.id));
      audit.push({ field: `line ${line.lineNo} status`, from: line.status, to: status });
      line.status = status;
    }
    if (!audit.length) return;
    await this.audit.record(ctx, { docType: PO, docId: poId, action: 'update', changes: audit, reason: why });
    const action = poReceiptAction(po.status, po.lines.map((l) => l.status));
    if (action) await this.docs.transition(ctx, { id: poId, action });
  }

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  async get(ctx: Ctx, poId: string) {
    const doc = await this.docs.get(ctx, poId);
    const [h] = await ctx.tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId)).limit(1);
    if (!h) throw new DomainError('PO not found', 404);
    const [s] = await ctx.tx.select({ name: suppliers.name, code: suppliers.code }).from(suppliers).where(eq(suppliers.id, h.supplierId));
    const [to] = h.deliverToSupplierId ? await ctx.tx.select({ name: suppliers.name, address: suppliers.address, city: suppliers.city, pincode: suppliers.pincode, phone: suppliers.phone }).from(suppliers).where(eq(suppliers.id, h.deliverToSupplierId)) : [];
    const lines = await ctx.tx.select({ l: poLines, itemName: items.name, stockUom: items.stockUom }).from(poLines)
      .innerJoin(items, eq(items.id, poLines.itemId)).where(eq(poLines.poId, poId)).orderBy(asc(poLines.lineNo));
    return {
      id: h.id, number: doc.number, label: doc.label, status: doc.status, statusWord: poStatusWord(doc.status, h.onHold), perReceived: Number(h.perReceived), deletedAt: h.deletedAt, revision: h.revision, revisionOpen: h.revisionOpen, revisionReason: h.revisionReason, onHold: h.onHold, holdReason: h.holdReason, heldAt: h.heldAt, heldBy: h.heldBy, companyId: h.companyId, plantId: h.plantId, supplierId: h.supplierId, supplierName: s.name, supplierCode: s.code,
      source: h.source, reviewId: h.reviewId, rfqId: h.rfqId, sourceQuoteId: h.sourceQuoteId, sourceRef: h.sourceRef, sourceReason: h.sourceReason,
      paymentTerms: h.paymentTerms, termsLocked: h.termsLocked, deliveryDate: h.deliveryDate,
      deliverToSupplierId: h.deliverToSupplierId, deliverToKind: h.deliverToKind, deliverTo: to ?? null,
      modeOfTransport: h.modeOfTransport, remarks: h.remarks, contactPerson: h.contactPerson, contactPhone: h.contactPhone, isInterState: h.isInterState, discountPercent: Number(h.discountPercent),
      freightCharges: Number(h.freightCharges), packingCharges: Number(h.packingCharges), otherCharges: Number(h.otherCharges), taxableAmount: Number(h.taxableAmount),
      cgstAmount: Number(h.cgstAmount), sgstAmount: Number(h.sgstAmount), igstAmount: Number(h.igstAmount), totalAmount: Number(h.totalAmount),
      supplierSnapshot: h.supplierSnapshot as Record<string, unknown> | null, companySnapshot: h.companySnapshot as Record<string, unknown> | null, sentAt: h.sentAt, sentVia: h.sentVia,
      lines: lines.map(({ l, itemName, stockUom }) => ({
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName, stockUom, mrLineId: l.mrLineId, rfqLineId: l.rfqLineId, quantity: Number(l.quantity), uom: l.uom,
        quantityStock: Number(l.quantityStock), factor: Number(l.factor), rate: Number(l.rate), rateLocked: l.rateLocked, discountPercent: Number(l.discountPercent), gstPercent: Number(l.gstPercent),
        taxableAmount: Number(l.taxableAmount), gstAmount: Number(l.gstAmount), amount: Number(l.amount), receivedStock: Number(l.receivedStock), closedShortStock: Number(l.closedShortStock),
        receivedQty: Number(l.receivedQty), closedShortQty: Number(l.closedShortQty), status: l.status, hsnCode: l.hsnCode,
        // Due on its own date, else the PO's (report 2026-12-01 item 18)
        deliveryDate: (l.deliveryDate ?? h.deliveryDate) as string | null,
      })),
    };
  }

  /** Its lines' HSN codes as they go out, from the items (GST: the PO keeps them; a later change of the item leaves them) */
  /**
   * A PO made without a mode of transport (Send for PO, Create PO on the RFQ list) takes the one its supplier's last
   * PO went by, else the plant's default (setting purchasing.default_mode_of_transport): sending it then needs no edit
   */
  private async defaultTransport(ctx: Ctx, poId: string) {
    const [po] = await ctx.tx.select({ mode: purchaseOrders.modeOfTransport, supplierId: purchaseOrders.supplierId, companyId: purchaseOrders.companyId, plantId: purchaseOrders.plantId })
      .from(purchaseOrders).where(eq(purchaseOrders.id, poId));
    if (!po || po.mode) return;
    const [last] = await ctx.tx.select({ mode: purchaseOrders.modeOfTransport }).from(purchaseOrders)
      .where(and(eq(purchaseOrders.supplierId, po.supplierId), ne(purchaseOrders.id, poId), isNotNull(purchaseOrders.modeOfTransport)))
      .orderBy(desc(purchaseOrders.createdAt)).limit(1);
    const mode = last?.mode ?? (await this.settings.get<string | null>(ctx, DEFAULT_TRANSPORT, { companyId: po.companyId, plantId: po.plantId })).value;
    if (mode) await ctx.tx.update(purchaseOrders).set({ modeOfTransport: mode }).where(eq(purchaseOrders.id, poId));
  }

  /**
   * Its lines' delivery dates (report 2026-12-01 item 18; ERPNext: schedule_date per item): a line without one takes the
   * PO's; the PO's own date is then the earliest of its lines' (ERPNext: the header's schedule_date)
   */
  private async lineDates(ctx: Ctx, poId: string) {
    await ctx.tx.execute(sql`update po_lines l set delivery_date = p.delivery_date from purchase_orders p where p.id = ${poId} and l.po_id = p.id and l.delivery_date is null and p.delivery_date is not null`);
    await ctx.tx.execute(sql`update purchase_orders p set delivery_date = x.d from (
      select min(delivery_date) as d from po_lines where po_id = ${poId} and status <> 'cancelled') x
      where p.id = ${poId} and x.d is not null and p.delivery_date is distinct from x.d`);
  }

  private async freezeHsn(ctx: Ctx, poId: string) {
    await ctx.tx.execute(sql`update po_lines l set hsn_code = i.hsn_code from items i where l.po_id = ${poId} and l.hsn_code is null and i.id = l.item_id`);
  }
}
