import { randomUUID } from 'node:crypto';
import { rfqGroups } from './domain/rfq-groups';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { assertGstRate } from '../../core/tax/gst-rates';
import { purchaseIsInterState } from '../../core/tax/place-of-supply';
import { OutboxService } from '../../core/events/outbox.service';
import { calculateDocument } from '../../core/money/gst-engine';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { companies, documentLinks, documents, items, materialRequisitions, mrLines, plants, quoteLines, quotes, rfqLines, rfqs, rfqSuppliers, suppliers } from '../../db/schema';
import { ITEM_TYPES, ItemType, inWholePacks, packSizeOf } from '../masters/domain/item-types';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { chargesGst, itcEligible } from './domain/landed-cost';
import { roundTo } from '../../common/numbers';
import { paymentTermsChecked, paymentTermsLabelOf } from './terms-views';
import { localToday } from '../../common/local-dates';
import { isComplete, lowestQuotes, quoteLanded, rankOffers } from './domain/quote-rules';
import { MrService } from '../stock/mr.service';
import { GST_INPUT_CREDIT } from './po.service';
import { awardOrderedSql } from './procurement-quantities.service';
import { QuoteLinkService, SentQuoteLink } from './quote-link.service';
import { ReceiptHooks } from './receipt-hooks';

const typeLabel = (type: string) => ITEM_TYPES[type as ItemType]?.label ?? type;

export const RFQ = 'RFQ';
/** Setting: an RFQ is for one item type and asks only that type's suppliers (owner decision 2026-10-20) */
export const RFQ_BY_ITEM_TYPE = 'purchasing.rfq_by_item_type';
/** A supplier's quote on an RFQ (QT-{YYYY}-{####}): one document, its revisions keeping its number */
export const QT = 'QT';
/** Business events a mailer sends from (the raw link is only in RFQ.quote_link and in the sender's answer) */
export const RFQ_QUOTE_LINK = 'RFQ.quote_link';
export const RFQ_SUPPLIER_WITHDRAWN = 'RFQ.supplier_withdrawn';
/**
 * The quote deadline moved on a sent RFQ (changed, or extended after it passed; also when a supplier is added with a
 * new deadline): { number, previous, quoteDeadline, reason, supplierIds } — the suppliers still asked then (not
 * withdrawn, not declined; a supplier just added gets the RFQ itself). The mailer tells each where it was reached,
 * with its live quote link (the current app's notifyDeadline)
 */
export const RFQ_DEADLINE_CHANGED = 'RFQ.deadline_changed';
/**
 * The RFQ takes quotes again (the quotation review sent it back): { number, quoteDeadline, supplierIds, quotedIds } —
 * the suppliers still asked, and those of them that had quoted. The mailer emails each the current app's "Quotation
 * Reopened" with its live link ("We have reopened your quotation"; one that never quoted: "The RFQ is open again for
 * your quotation", owner decision 2026-10-31); the reviewer's remark stays internal
 */
export const RFQ_REOPENED = 'RFQ.reopened';

/** Who a reopening told (the send-back's answer): each supplier and the words it gets, or why nobody was told */
export interface ReopenNotice {
  notifySuppliers: boolean;
  suppliersTold: { supplierId: string; name: string; quoted: boolean; wording: 'reopened' | 'open_again' }[];
  notToldReason: string | null;
}
const n = (v: string | null) => (v === null ? null : Number(v));
/** A real calendar day written YYYY-MM-DD (2026-02-30 is not one) */
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const MAX_DEADLINE_REASON = 500;

export interface RfqInput {
  plantId?: string;
  /** quantity: in the item's stock unit; uom: the unit the suppliers quote in (default: the stock unit) */
  lines?: { mrLineId: string; quantity?: number; uom?: string }[];
  suppliers?: string[];
  paymentTerms?: string | null;
  deliveryTerms?: string | null;
  quoteDeadline?: string | null;
  validityDays?: number | null;
  remarks?: string | null;
  /** More may be asked than the jobs still need (owner 2027-01-01: a full pallet, a better rate): the rest is free stock */
  beyondNeed?: boolean;
}

export interface QuoteInput {
  supplierId: string;
  validUntil: string;
  lines: { rfqLineId: string; quantity?: number; uom?: string; rate: number; gstPercent: number; discountPercent?: number; deliveryDays?: number }[];
  discountPercent?: number;
  freightCharges?: number;
  packingCharges?: number;
  otherCharges?: number;
}

/**
 * Why an earlier quote is offered for an MR line: it was quoted for the line itself, for the line a re-order line
 * re-orders (after a debit note), or for the main MR's line an order increase adds to
 */
export type EarlierBasis = 'this_line' | 'reorder' | 'order_increase';

/** An earlier quote for an MR line's need (quantities in the quote's unit; needStock / freeStock in the stock unit) */
export interface EarlierQuote {
  cancelledPo: string | null; rfqId: string; rfqNumber: string; rfqLineId: string; basis: EarlierBasis; quoteId: string; quoteDocId: string; quoteNumber: string;
  supplierId: string; supplierName: string; quantity: number; uom: string; rate: number; discountPercent: number; gstPercent: number; deliveryDays: number | null;
  validUntil: string; paymentTerms: string; taxablePerStockUnit: number; landedPerStockUnit: number; stockUom: string; itemId: string; perUnit: number;
  needStock: number; need: number; freeStock: number; free: number; enough: boolean; expired: boolean; debited: boolean; supplierActive: boolean;
}

/** A quote that came through the supplier's own link (else the buyer recorded it) */
export interface QuoteVia { linkId: string; contactName: string | null }

/**
 * RFQs, as agreed for the current app: made from MR lines the approver sent for RFQ (never more than they still
 * need); one set of payment terms for every supplier, set by the buyer before sending and copied into each quote
 * (a supplier can't change them); suppliers added, withdrawn or added back after sending; quotes recorded and revised
 * (never more than the RFQ line asks), priced by the GST engine and kept as received, with their landed value; a quote
 * removed only before the review, with a reason. Sent, each invited supplier gets its own quote link (see
 * QuoteLinkService; one for a supplier added later, the buyer may send it again); a withdrawn supplier's link stops,
 * and every link stops when the RFQ is cancelled or closed. Quotes are compared on landed cost. The RFQ's last step is
 * "Send for Quotation Review": choosing the supplier is the reviewer's.
 */
@Injectable()
export class RfqService {
  constructor(
    private readonly docs: DocumentService,
    private readonly mrs: MrService,
    private readonly items: ItemsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly outbox: OutboxService,
    private readonly links: QuoteLinkService,
    private readonly receipts: ReceiptHooks,
  ) {}

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  /** The RFQ lines, checked: approved MR lines of this plant sent for RFQ, each no more than it still needs */
  private async lineValues(ctx: Ctx, plantId: string, lines: RfqInput['lines'], exceptRfqId?: string, beyondNeed = false) {
    if (!Array.isArray(lines) || lines.length === 0) throw new DomainError('An RFQ needs at least one MR line', 422);
    // Each MR locked (in a fixed order, so two RFQs never deadlock) before what it still needs is read: two RFQs made at
    // once never ask the same need twice (as a direct PO locks its MR)
    const ids = lines.map((l) => l.mrLineId).filter((id): id is string => typeof id === 'string');
    const mrIds = ids.length ? [...new Set((await ctx.tx.select({ mrId: mrLines.mrId }).from(mrLines).where(inArray(mrLines.id, ids))).map((r) => r.mrId))].sort() : [];
    for (const mrId of mrIds) await this.mrs.lock(ctx, mrId);
    const seen = new Set<string>();
    const out = [];
    for (const [i, input] of lines.entries()) {
      const at = `Line ${i + 1}`;
      if (seen.has(input.mrLineId)) throw new DomainError(`${at}: that MR line is already on this RFQ`, 422);
      seen.add(input.mrLineId);
      const [row] = await ctx.tx.select({ line: mrLines, mr: materialRequisitions }).from(mrLines)
        .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.id, input.mrLineId)).limit(1);
      if (!row) throw new DomainError(`${at}: MR line not found`, 404);
      const mr = await this.mrs.get(ctx, row.mr.id);
      const where = `${mr.number} line ${row.line.lineNo}`;
      if (row.mr.plantId !== plantId) throw new DomainError(`${at}: ${where} is for another plant`, 422);
      if (mr.status !== 'approved' || row.line.decision !== 'approved') throw new DomainError(`${at}: ${where} is not approved`, 409);
      if (!row.line.sentForRfqAt) throw new DomainError(`${at}: ${where} has not been sent for RFQ by the approver`, 409);
      const [item] = await ctx.tx.select({ stockUom: items.stockUom, itemType: items.itemType, attributes: items.attributes, purchaseUom: items.purchaseUom }).from(items).where(eq(items.id, row.line.itemId));
      const units = await unitsOf(ctx);
      // Asked in the unit given, else the unit the item is bought in (its purchase unit; report 2026-12-01), else its stock unit
      const askedUom = input.uom ? units.of(input.uom) : item.purchaseUom ?? item.stockUom;
      if (input.quantity !== undefined && askedUom === item.stockUom) units.assertQuantity(input.quantity, item.stockUom, at);
      // In the stock unit's decimals: asked by the Kg, 480.773 Kg of a paper is its 3000 whole sheets (none left over)
      const figures = (await this.mrs.figures(ctx, mr.id, { exceptRfqId })).find((f) => f.lineId === row.line.id)?.figures;
      const open = units.round(figures?.toRfq ?? 0, item.stockUom);
      const typed = units.round(input.quantity ?? open, item.stockUom);
      if (beyondNeed && !(open > 0)) throw new DomainError(`${at}: nothing left to ask for ${where}`, 409);
      if (!(typed > 0)) throw new DomainError(`${at}: nothing left to ask for ${where}`, 409);
      // An ink is bought in whole packs (SAP: the rounding value): the need rounded up may be asked, and is what is asked
      const pack = packSizeOf(item);
      if (!beyondNeed && roundTo(typed - (pack ? inWholePacks(open, pack) : open), 3) > 0) throw new DomainError(`${at}: ${where} still needs only ${open} (asked ${typed})`, 422);
      const quantity = pack ? inWholePacks(typed, pack) : typed;
      // Asked in a unit the item converts (refused otherwise, with the item's units)
      if (askedUom !== item.stockUom) {
        await this.items.toStockUnits(ctx, row.line.itemId, 1, askedUom).catch((e: Error) => { throw e instanceof DomainError ? new DomainError(`${at}: ${e.message}`, 422) : e; });
      }
      out.push({ lineNo: i + 1, mrLineId: row.line.id, mrId: mr.id, itemId: row.line.itemId, specification: row.line.specification, quantity, askedUom });
    }
    return out;
  }

  private async supplierIds(ctx: Ctx, ids: string[] | undefined) {
    const list = [...new Set(ids || [])];
    if (!list.length) return [];
    const found = await ctx.tx.select({ id: suppliers.id, name: suppliers.name, status: suppliers.status, roles: suppliers.roles }).from(suppliers).where(inArray(suppliers.id, list));
    const missing = list.filter((id) => !found.some((s) => s.id === id));
    if (missing.length) throw new DomainError('A supplier was not found', 404);
    const inactive = found.filter((s) => s.status !== 1);
    if (inactive.length) throw new DomainError(`${inactive.map((s) => s.name).join(', ')} ${inactive.length > 1 ? 'are' : 'is'} inactive`, 422);
    // An RFQ buys materials: a vendor only of plates, dies and blocks (role tooling alone) is not asked
    const toolingOnly = found.filter((s) => !s.roles.includes('material'));
    if (toolingOnly.length) throw new DomainError(`${toolingOnly.map((s) => s.name).join(', ')} ${toolingOnly.length > 1 ? 'are vendors' : 'is a vendor'} of plates, dies and blocks only (no material role): not asked on an RFQ`, 422);
    return list;
  }

  /** Whether RFQs here go by item type (setting RFQ_BY_ITEM_TYPE) */
  private async byItemType(ctx: Ctx, scope: { companyId: string; plantId: string }) {
    return (await this.settings.get<boolean>(ctx, RFQ_BY_ITEM_TYPE, scope)).value;
  }

  /** The item types of these lines' items, in line order ("Ink & chemical" is one type) */
  private async typesOf(ctx: Ctx, itemIds: string[]) {
    const rows = itemIds.length ? await ctx.tx.select({ id: items.id, itemType: items.itemType }).from(items).where(inArray(items.id, [...new Set(itemIds)])) : [];
    const byId = new Map(rows.map((r) => [r.id, r.itemType]));
    return [...new Set(itemIds.map((id) => byId.get(id) as string))];
  }

  /** One item type per RFQ (owner decision 2026-10-20): each RFQ goes only to that type's suppliers, who quote every line */
  private async oneTypeOf(ctx: Ctx, itemIds: string[]) {
    const types = await this.typesOf(ctx, itemIds);
    if (types.length > 1) throw new DomainError(`An RFQ is for one item type, but these lines are ${types.map(typeLabel).join(' and ')}. Make one RFQ per item type: each goes only to the suppliers of that type.`, 422);
    return types[0] ?? null;
  }

  /** Each supplier sells the RFQ's item type (one with no item types recorded is not restricted) */
  private async assertSuppliersSell(ctx: Ctx, supplierIds: string[], itemType: string | null) {
    if (!itemType || !supplierIds.length) return;
    const found = await ctx.tx.select({ id: suppliers.id, name: suppliers.name, itemTypes: suppliers.itemTypes }).from(suppliers).where(inArray(suppliers.id, supplierIds));
    const wrong = supplierIds.map((id) => found.find((s) => s.id === id)).filter((s) => !!s && s.itemTypes.length > 0 && !s.itemTypes.includes(itemType)) as typeof found;
    if (wrong.length) {
      const label = typeLabel(itemType);
      throw new DomainError(`${wrong.map((s) => s.name).join(', ')} ${wrong.length === 1 ? 'does' : 'do'} not supply ${label}. Choose suppliers of ${label} for this RFQ.`, 422);
    }
  }

  /** The terms asked: payment terms from the master (kept as its code), a deadline not past, a validity of 1 to 365 days */
  private async checkTerms(ctx: Ctx, input: RfqInput, today: string, kept?: string | null) {
    if (input.paymentTerms) input.paymentTerms = await paymentTermsChecked(ctx, input.paymentTerms, kept);
    if (input.quoteDeadline && input.quoteDeadline < today) throw new DomainError(`The quote deadline can't be in the past (${input.quoteDeadline})`, 422);
    if (input.validityDays !== undefined && input.validityDays !== null && !(Number.isInteger(input.validityDays) && input.validityDays >= 1 && input.validityDays <= 365)) {
      throw new DomainError('Quotes stay valid 1 to 365 days', 422);
    }
  }

  async create(ctx: Ctx, input: RfqInput, actor?: Principal) {
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, input.plantId || '00000000-0000-0000-0000-000000000000')).limit(1);
    if (!plant) throw new DomainError('Which plant is the RFQ for?', 422);
    if (actor) assertCan(actor, 'rfq_create', { companyId: plant.companyId, plantId: plant.id }, 'make an RFQ');
    await this.checkTerms(ctx, input, await this.today(ctx, plant.companyId));
    const lines = await this.lineValues(ctx, plant.id, input.lines, undefined, input.beyondNeed === true);
    const supplierList = await this.supplierIds(ctx, input.suppliers);
    if (await this.byItemType(ctx, { companyId: plant.companyId, plantId: plant.id })) await this.assertSuppliersSell(ctx, supplierList, await this.oneTypeOf(ctx, lines.map((l) => l.itemId)));
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: RFQ, companyId: plant.companyId, plantId: plant.id });
    for (const mrId of new Set(lines.map((l) => l.mrId))) await this.docs.link(ctx, { fromId: mrId, toId: id, relation: 'quoted_in' });
    await ctx.tx.insert(rfqs).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, paymentTerms: input.paymentTerms || null, deliveryTerms: input.deliveryTerms?.trim() || null,
      quoteDeadline: input.quoteDeadline || null, validityDays: input.validityDays ?? null, remarks: input.remarks?.trim() || null,
    });
    await ctx.tx.insert(rfqLines).values(lines.map(({ mrId: _m, ...l }) => ({ tenantId: ctx.tenantId, rfqId: id, ...l, quantity: String(l.quantity) })));
    if (supplierList.length) await ctx.tx.insert(rfqSuppliers).values(supplierList.map((supplierId) => ({ tenantId: ctx.tenantId, rfqId: id, supplierId })));
    return this.get(ctx, id);
  }

  /** A draft only: its lines (each still within its MR line's need), suppliers and terms */
  async update(ctx: Ctx, rfqId: string, input: RfqInput) {
    const rfq = await this.get(ctx, rfqId);
    if (rfq.status !== 'draft') throw new DomainError(`${rfq.number} is ${rfq.status.replace(/_/g, ' ')}: only a draft is edited`, 409);
    await this.checkTerms(ctx, input, await this.today(ctx, rfq.companyId), rfq.paymentTerms);
    // The lines and suppliers it will have: one item type, sold by every supplier (an older RFQ of several types is
    // only checked when its lines change)
    if ((input.lines || input.suppliers) && await this.byItemType(ctx, rfq)) {
      const lineItems = input.lines ? (await this.lineValues(ctx, rfq.plantId, input.lines, rfqId)).map((l) => l.itemId) : rfq.lines.map((l) => l.itemId);
      const list = input.suppliers ? await this.supplierIds(ctx, input.suppliers) : rfq.suppliers.filter((s) => s.status === 'invited').map((s) => s.supplierId);
      if (input.lines || (await this.typesOf(ctx, lineItems)).length === 1) await this.assertSuppliersSell(ctx, list, await this.oneTypeOf(ctx, lineItems));
    }
    const changes = [];
    for (const field of ['paymentTerms', 'deliveryTerms', 'quoteDeadline', 'validityDays', 'remarks'] as const) {
      if (input[field] !== undefined && input[field] !== rfq[field]) changes.push({ field, from: rfq[field], to: input[field] });
    }
    await ctx.tx.update(rfqs).set({
      ...(input.paymentTerms !== undefined ? { paymentTerms: input.paymentTerms || null } : {}),
      ...(input.deliveryTerms !== undefined ? { deliveryTerms: input.deliveryTerms?.trim() || null } : {}),
      ...(input.quoteDeadline !== undefined ? { quoteDeadline: input.quoteDeadline || null } : {}),
      ...(input.validityDays !== undefined ? { validityDays: input.validityDays } : {}),
      ...(input.remarks !== undefined ? { remarks: input.remarks?.trim() || null } : {}),
      updatedAt: new Date(),
    }).where(eq(rfqs.id, rfqId));
    if (input.lines) {
      const lines = await this.lineValues(ctx, rfq.plantId, input.lines, rfqId);
      changes.push({ field: 'lines', from: rfq.lines.map((l) => ({ mrLineId: l.mrLineId, quantity: l.quantity, uom: l.askedUom })), to: lines.map((l) => ({ mrLineId: l.mrLineId, quantity: l.quantity, uom: l.askedUom })) });
      await ctx.tx.delete(rfqLines).where(eq(rfqLines.rfqId, rfqId));
      await ctx.tx.insert(rfqLines).values(lines.map(({ mrId: _m, ...l }) => ({ tenantId: ctx.tenantId, rfqId, ...l, quantity: String(l.quantity) })));
      for (const mrId of new Set(lines.map((l) => l.mrId))) await this.docs.link(ctx, { fromId: mrId, toId: rfqId, relation: 'quoted_in' });
    }
    if (input.suppliers) {
      const list = await this.supplierIds(ctx, input.suppliers);
      changes.push({ field: 'suppliers', from: rfq.suppliers.map((s) => s.supplierId), to: list });
      await ctx.tx.delete(rfqSuppliers).where(eq(rfqSuppliers.rfqId, rfqId));
      if (list.length) await ctx.tx.insert(rfqSuppliers).values(list.map((supplierId) => ({ tenantId: ctx.tenantId, rfqId, supplierId })));
    }
    if (changes.length) await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes });
    return this.get(ctx, rfqId);
  }

  /**
   * A supplier's new quote link, announced to the mailer (recipient: the supplier's email; the RFQ's number, deadline,
   * payment terms and lines for the message). `why`: sent with the RFQ, the supplier added later, or sent again
   */
  private async sendLink(ctx: Ctx, rfq: Awaited<ReturnType<RfqService['get']>>, supplierId: string, why: 'sent' | 'supplier_added' | 'resent', replaces: string[] = []): Promise<SentQuoteLink> {
    const link = await this.links.issue(ctx, rfq, supplierId, replaces);
    await this.outbox.publish(ctx, {
      type: RFQ_QUOTE_LINK, docType: RFQ, docId: rfq.id,
      payload: {
        number: rfq.number, why, ...link, quoteDeadline: rfq.quoteDeadline, paymentTerms: rfq.paymentTerms, paymentTermsLabel: rfq.paymentTerms ? await paymentTermsLabelOf(ctx, rfq.paymentTerms) : null,
        deliveryTerms: rfq.deliveryTerms, lines: rfqGroups(rfq.lines).map(({ first: l, askedQuantity }, i) => ({ lineNo: i + 1, itemName: l.itemName, specification: l.specification, quantity: askedQuantity, uom: l.askedUom })),
      },
    });
    return link;
  }

  /**
   * Send to the invited suppliers: needs lines, suppliers, payment terms and a deadline that has not passed. Each
   * supplier gets its own quote link (in the answer, for the buyer to share, and in the mailer's event)
   */
  async send(ctx: Ctx, rfqId: string, actor?: Principal) {
    const rfq = await this.get(ctx, rfqId);
    if (actor) assertCan(actor, 'rfq_send', { companyId: rfq.companyId, plantId: rfq.plantId }, `send ${rfq.number}`);
    const missing = [
      !rfq.suppliers.some((s) => s.status === 'invited') && 'a supplier',
      !rfq.paymentTerms && 'payment terms',
      !rfq.quoteDeadline && 'a quote deadline',
    ].filter(Boolean);
    if (missing.length) throw new DomainError(`${rfq.number} needs ${missing.join(', ')} before it is sent`, 422);
    if ((rfq.quoteDeadline as string) < (await this.today(ctx, rfq.companyId))) throw new DomainError(`The quote deadline ${rfq.quoteDeadline} has passed: set a new one`, 422);
    // A supplier's item types may have changed since the draft was made (the current app checks again on send)
    const types = await this.typesOf(ctx, rfq.lines.map((l) => l.itemId));
    if (types.length === 1 && await this.byItemType(ctx, rfq)) await this.assertSuppliersSell(ctx, rfq.suppliers.filter((s) => s.status === 'invited').map((s) => s.supplierId), types[0]);
    await this.docs.transition(ctx, { id: rfqId, action: 'send' });
    await ctx.tx.update(rfqs).set({ sentAt: new Date(), sentBy: ctx.userId, updatedAt: new Date() }).where(eq(rfqs.id, rfqId));
    const sent = await this.get(ctx, rfqId);
    const links = [];
    for (const s of sent.suppliers.filter((x) => x.status === 'invited')) links.push(await this.sendLink(ctx, sent, s.supplierId, 'sent'));
    return { ...(await this.get(ctx, rfqId)), links };
  }

  private async sentAndOpen(ctx: Ctx, rfqId: string, what: string) {
    const rfq = await this.get(ctx, rfqId);
    if (rfq.status !== 'sent') throw new DomainError(`${rfq.number} is ${rfq.status.replace(/_/g, ' ')}: ${what} only while it waits for quotes`, 409);
    return rfq;
  }

  /** sentAndOpen, one step at a time on the RFQ: its document row locked first (a supplier's link and the buyer at once) */
  private async lockedOpen(ctx: Ctx, rfqId: string, what: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${rfqId} for update`);
    return this.sentAndOpen(ctx, rfqId, what);
  }

  /**
   * A supplier added after sending (or added back after a withdrawal), with its own quote link; a new deadline when
   * the old one has passed, or when one is given (the current app's "change the deadline" when adding): every live
   * link then works until the new one plus the grace days, and the suppliers already asked are told of it
   * (notifyExisting, by default; the reason with it), the supplier added gets the RFQ itself
   */
  async addSupplier(ctx: Ctx, rfqId: string, supplierId: string, newDeadline?: string, options: { deadlineReason?: unknown; notifyExisting?: unknown } = {}) {
    const rfq = await this.lockedOpen(ctx, rfqId, 'a supplier is added');
    await this.supplierIds(ctx, [supplierId]);
    const types = await this.typesOf(ctx, rfq.lines.map((l) => l.itemId));
    if (types.length === 1 && await this.byItemType(ctx, rfq)) await this.assertSuppliersSell(ctx, [supplierId], types[0]);
    const today = await this.today(ctx, rfq.companyId);
    const passed = (rfq.quoteDeadline as string) < today;
    if (passed && !newDeadline) throw new DomainError(`The quote deadline ${rfq.quoteDeadline} has passed: give the new supplier a new deadline`, 422);
    // Passed: the new deadline is checked even when it is the old one again (refused: in the past)
    const moving = !!newDeadline && (passed || newDeadline !== rfq.quoteDeadline);
    const reason = moving ? this.deadlineReason(options.deadlineReason) : null;
    if (moving) {
      if (!isDay(newDeadline as string)) throw new DomainError(`Not a date for the new deadline: "${newDeadline}" (like 2026-11-30)`, 422);
      if ((newDeadline as string) < today) throw new DomainError(`The new deadline can't be in the past (${newDeadline})`, 422);
      await this.moveDeadline(ctx, rfq, newDeadline as string, reason);
    }
    const existing = rfq.suppliers.find((s) => s.supplierId === supplierId);
    if (existing?.status === 'invited') throw new DomainError(`${existing.name} is already asked`, 409);
    if (existing) await ctx.tx.update(rfqSuppliers).set({ status: 'invited', withdrawnReason: null }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
    else await ctx.tx.insert(rfqSuppliers).values({ tenantId: ctx.tenantId, rfqId, supplierId });
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: 'supplier', from: existing ? 'withdrawn' : null, to: 'invited' }] });
    const link = await this.sendLink(ctx, await this.get(ctx, rfqId), supplierId, 'supplier_added');
    const notified = moving && options.notifyExisting !== false ? await this.announceDeadline(ctx, rfq, newDeadline as string, reason, [supplierId]) : [];
    return { ...(await this.get(ctx, rfqId)), links: [link], deadline: moving ? { previous: rfq.quoteDeadline, quoteDeadline: newDeadline, notified } : null };
  }

  private deadlineReason(value: unknown): string | null {
    if (value !== undefined && value !== null && typeof value !== 'string') throw new DomainError('The reason for the new deadline is text', 422);
    const text = typeof value === 'string' && value.trim() ? value.trim() : null;
    if (text && text.length > MAX_DEADLINE_REASON) throw new DomainError(`The reason for the new deadline is at most ${MAX_DEADLINE_REASON} characters`, 422);
    return text;
  }

  /** The new deadline saved, with its change document; every live quote link follows it */
  private async moveDeadline(ctx: Ctx, rfq: Awaited<ReturnType<RfqService['get']>>, to: string, reason: string | null) {
    await ctx.tx.update(rfqs).set({ quoteDeadline: to, updatedAt: new Date() }).where(eq(rfqs.id, rfq.id));
    await this.links.followDeadline(ctx, { ...rfq, quoteDeadline: to });
    await this.audit.record(ctx, { docType: RFQ, docId: rfq.id, action: 'update', changes: [{ field: 'quoteDeadline', from: rfq.quoteDeadline, to }], reason });
  }

  /** The suppliers still asked (not withdrawn, not declined), but `skip`, told of the new deadline; answers their names */
  private async announceDeadline(ctx: Ctx, rfq: Awaited<ReturnType<RfqService['get']>>, to: string, reason: string | null, skip: string[] = []): Promise<string[]> {
    const told = rfq.suppliers.filter((s) => s.status === 'invited' && s.response !== 'declined' && !skip.includes(s.supplierId));
    if (!told.length) return [];
    await this.outbox.publish(ctx, { type: RFQ_DEADLINE_CHANGED, docType: RFQ, docId: rfq.id, payload: { number: rfq.number, previous: rfq.quoteDeadline, quoteDeadline: to, reason, supplierIds: told.map((s) => s.supplierId) } });
    return told.map((s) => s.name);
  }

  /**
   * The quote deadline changed, or extended once it has passed (the current app's changeDeadline): on a draft, or while
   * the RFQ waits for quotes (not in quotation review, not after it): a real date, today or later, not the one it has.
   * Every live quote link works until the new deadline plus the grace days, and the new deadline may have its own
   * automatic reminder. Sent: the suppliers still asked are told where each was reached, with the reason
   * (notifySuppliers: false tells nobody)
   */
  async changeDeadline(ctx: Ctx, rfqId: string, input: { quoteDeadline?: unknown; reason?: unknown; notifySuppliers?: unknown }, actor?: Principal) {
    await ctx.tx.execute(sql`select id from documents where id = ${rfqId} for update`);
    const rfq = await this.get(ctx, rfqId);
    if (actor) assertCan(actor, 'rfq_send', { companyId: rfq.companyId, plantId: rfq.plantId }, `change the deadline of ${rfq.number}`);
    if (rfq.status === 'sent_for_review') throw new DomainError(`${rfq.number} is in quotation review; the reviewer can send it back.`, 409);
    if (!['draft', 'sent'].includes(rfq.status)) throw new DomainError('The deadline can only be changed before a supplier is selected', 409);
    const to = typeof input.quoteDeadline === 'string' ? input.quoteDeadline.trim() : '';
    if (!isDay(to)) throw new DomainError('Invalid deadline: give a date like 2026-11-30', 422);
    if (to < (await this.today(ctx, rfq.companyId))) throw new DomainError('The new deadline must be in the future', 422);
    if (to === rfq.quoteDeadline) throw new DomainError('The new deadline is the same as the current one', 422);
    const reason = this.deadlineReason(input.reason);
    await this.moveDeadline(ctx, rfq, to, reason);
    const notified = rfq.status === 'sent' && input.notifySuppliers !== false ? await this.announceDeadline(ctx, rfq, to, reason) : [];
    return { ...(await this.get(ctx, rfqId)), previousDeadline: rfq.quoteDeadline, notified };
  }

  /** The supplier is no longer asked: its link stops at once (the mailer may tell it no quote is needed; never why) */
  async withdrawSupplier(ctx: Ctx, rfqId: string, supplierId: string, reason: string) {
    const rfq = await this.lockedOpen(ctx, rfqId, 'a supplier is withdrawn');
    if (!reason?.trim()) throw new DomainError('A reason is required to withdraw a supplier', 422);
    const s = rfq.suppliers.find((x) => x.supplierId === supplierId && x.status === 'invited');
    if (!s) throw new DomainError('That supplier is not asked on this RFQ', 404);
    await ctx.tx.update(rfqSuppliers).set({ status: 'withdrawn', withdrawnReason: reason.trim() }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: 'supplier', from: 'invited', to: 'withdrawn' }], reason: reason.trim() });
    await this.links.stop(ctx, rfqId, 'withdrawn', supplierId);
    await this.outbox.publish(ctx, { type: RFQ_SUPPLIER_WITHDRAWN, docType: RFQ, docId: rfqId, payload: { number: rfq.number, supplierId, supplierName: s.name, email: s.link?.email ?? null, notifySupplier: true } });
    return this.get(ctx, rfqId);
  }

  /**
   * The supplier's quote link sent again (lost, or sent to the wrong person): a new link, the earlier one stopped at
   * once. Only while the RFQ waits for quotes, to a supplier still asked
   */
  async resendLink(ctx: Ctx, rfqId: string, supplierId: string, actor?: Principal) {
    const rfq = await this.lockedOpen(ctx, rfqId, 'a quote link is sent');
    if (actor) assertCan(actor, 'rfq_send', { companyId: rfq.companyId, plantId: rfq.plantId }, `send the quote links of ${rfq.number}`);
    const s = rfq.suppliers.find((x) => x.supplierId === supplierId && x.status === 'invited');
    if (!s) throw new DomainError('That supplier is not asked on this RFQ', 404);
    const stopped = await this.links.stop(ctx, rfqId, 'replaced', supplierId);
    const link = await this.sendLink(ctx, rfq, supplierId, 'resent', stopped);
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: `quote link of ${s.name}`, from: stopped.length ? 'sent' : null, to: 'sent again' }] });
    return { ...(await this.get(ctx, rfqId)), links: [link] };
  }

  /**
   * A supplier's quote (or a revision of it): lines of this RFQ, each no more than the line asks; the RFQ's payment
   * terms copied in; money from the GST engine (inter-state when the supplier's GST state is not the company's); its
   * landed value as of now (the charges shared by taxable value; GST in it when it can't be claimed back: setting
   * stock.gst_input_credit and the supplier's registration). The supplier's first quote on the RFQ is a new quote
   * document (QT-{YYYY}-{####}, made from the RFQ); a revision keeps its number. `via`: it came through the
   * supplier's own link (then there is no actor: the link is the key)
   */
  async recordQuote(ctx: Ctx, rfqId: string, input: QuoteInput, actor?: Principal, via?: QuoteVia) {
    const rfq = await this.lockedOpen(ctx, rfqId, 'quotes are recorded');
    if (actor) assertCan(actor, 'rfq_quote', { companyId: rfq.companyId, plantId: rfq.plantId }, `record quotes on ${rfq.number}`);
    const invited = rfq.suppliers.find((s) => s.supplierId === input.supplierId);
    if (!invited || invited.status !== 'invited') throw new DomainError('That supplier is not asked on this RFQ', 422);
    // A quote already past its validity is kept for the record (the current app: recorded with a warning); it is never
    // awarded until the supplier extends it (QuotationReviewService.award, sendForPo)
    if (!input.validUntil || !/^\d{4}-\d{2}-\d{2}$/.test(input.validUntil)) throw new DomainError('The quote needs the date it is valid until (YYYY-MM-DD)', 422);
    if (!Array.isArray(input.lines) || input.lines.length === 0) throw new DomainError('A quote needs at least one line', 422);
    const seen = new Set<string>();
    const priced = [];
    for (const [i, l] of input.lines.entries()) {
      const at = `Quote line ${i + 1}`;
      const line = rfq.lines.find((x) => x.id === l.rfqLineId);
      if (!line) throw new DomainError(`${at} is for a line not on this RFQ`, 422);
      if (seen.has(line.id)) throw new DomainError(`${at}: line ${line.lineNo} is quoted twice`, 422);
      seen.add(line.id);
      if (!(typeof l.rate === 'number' && Number.isFinite(l.rate) && l.rate >= 0)) throw new DomainError(`${at}: the rate must be 0 or more`, 422);
      if (!(typeof l.gstPercent === 'number' && l.gstPercent >= 0 && l.gstPercent <= 100)) throw new DomainError(`${at}: the GST % is required (0 to 100)`, 422);
      assertGstRate(l.gstPercent, at);
      // In the unit the RFQ asks in, as every other supplier (the current app; SAP: the RFQ item's order unit)
      const units = await unitsOf(ctx);
      const uom = units.of(l.uom || line.askedUom);
      if (uom !== line.askedUom) throw new DomainError(`${at}: ${rfq.number} asks in ${line.askedUom}: quote in ${line.askedUom} too (given ${uom})`, 422);
      const quantity = l.quantity ?? line.askedQuantity;
      if (!(typeof quantity === 'number' && quantity > 0)) throw new DomainError(`${at}: the quantity is required in ${uom}`, 422);
      units.assertQuantity(quantity, uom, at);
      const inStock = units.round(await this.items.toStockUnits(ctx, line.itemId, quantity, uom), line.uom);
      if (roundTo(inStock - line.quantity, 3) > 0) throw new DomainError(`${at}: ${quantity} ${uom} is more than the ${line.quantity} ${line.uom} asked`, 422);
      priced.push({ rfqLineId: line.id, quantity, uom, rate: l.rate, gstPercent: l.gstPercent, discountPercent: l.discountPercent ?? 0, deliveryDays: l.deliveryDays ?? null });
    }
    const [company] = await ctx.tx.select({ stateCode: companies.stateCode }).from(companies).where(eq(companies.id, rfq.companyId));
    const [supplier] = await ctx.tx.select({ stateCode: suppliers.stateCode, country: suppliers.country, registration: suppliers.gstRegistrationType }).from(suppliers).where(eq(suppliers.id, input.supplierId));
    // A supplier that may not charge GST quotes at 0% on every line, whatever is typed (the current app)
    if (!chargesGst(supplier.registration)) for (const p of priced) p.gstPercent = 0;
    // Another state or another country: IGST; the same state: CGST + SGST (the company's state unknown: refused)
    const isInterState = purchaseIsInterState(company, { country: supplier.country, stateCode: supplier.stateCode, chargesGst: chargesGst(supplier.registration) });
    const money = calculateDocument({ items: priced, discountPercent: input.discountPercent, freightCharges: input.freightCharges, packingCharges: input.packingCharges, otherCharges: input.otherCharges, isInterState });
    const credit = (await this.settings.get<boolean>(ctx, GST_INPUT_CREDIT, { companyId: rfq.companyId, plantId: rfq.plantId })).value && itcEligible(supplier.registration);
    const landed = quoteLanded(money.items.map((m) => ({ quantity: m.quantity, taxable: m.taxableAmount, gst: m.gstAmount })), money.chargesAmount, credit);

    // A revision supersedes the supplier's current quote, which is kept, and keeps its quote document (its number)
    const [live] = await ctx.tx.select({ docId: quotes.docId }).from(quotes).where(and(eq(quotes.rfqId, rfqId), eq(quotes.supplierId, input.supplierId), eq(quotes.status, 'current'))).limit(1);
    let docId = live?.docId;
    let revision = 1;
    if (docId) {
      const [{ last }] = await ctx.tx.select({ last: sql<number>`max(${quotes.revision})::int` }).from(quotes).where(eq(quotes.docId, docId));
      revision = last + 1;
      await ctx.tx.update(quotes).set({ status: 'superseded' }).where(and(eq(quotes.docId, docId), eq(quotes.status, 'current')));
    } else {
      docId = randomUUID();
      await this.docs.register(ctx, { id: docId, docType: QT, companyId: rfq.companyId, plantId: rfq.plantId, from: { id: rfqId, relation: 'quoted_as' } });
    }
    const [quote] = await ctx.tx.insert(quotes).values({
      tenantId: ctx.tenantId, docId, rfqId, supplierId: input.supplierId, revision, validUntil: input.validUntil, paymentTerms: rfq.paymentTerms as string, isInterState,
      discountPercent: String(money.discountPercent), freightCharges: String(money.freightCharges), packingCharges: String(money.packingCharges), otherCharges: String(money.otherCharges),
      taxableAmount: String(money.taxableAmount), cgstAmount: String(money.cgstAmount), sgstAmount: String(money.sgstAmount), igstAmount: String(money.igstAmount),
      totalAmount: String(money.totalAmount), gstCreditable: credit, landedAmount: String(landed.total),
      source: via ? 'supplier_link' : 'buyer', linkId: via?.linkId ?? null, contactName: via?.contactName ?? null, createdBy: ctx.userId,
    }).returning({ id: quotes.id });
    await ctx.tx.insert(quoteLines).values(money.items.map((m, i) => ({
      tenantId: ctx.tenantId, quoteId: quote.id, rfqLineId: m.rfqLineId, quantity: String(m.quantity), uom: m.uom, rate: String(m.rate),
      discountPercent: String(m.discountPercent), gstPercent: String(m.gstPercent), deliveryDays: m.deliveryDays, taxableAmount: String(m.taxableAmount),
      gstAmount: String(m.gstAmount), amount: String(m.amount), landedAmount: String(landed.lines[i]),
    })));
    await ctx.tx.update(rfqSuppliers).set({ response: 'quoted', declineReason: null }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, input.supplierId)));
    const { label: number } = await this.docs.get(ctx, docId);
    const from = via ? `${invited.name}'s link${via.contactName ? ` (${via.contactName})` : ''}` : 'the buyer';
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: `quote of ${invited.name}`, from: revision > 1 ? `revision ${revision - 1}` : null, to: `${number} revision ${revision}: ${money.totalAmount}` }] });
    if (revision > 1) await this.audit.record(ctx, { docType: QT, docId, action: 'update', changes: [{ field: 'revision', from: revision - 1, to: revision }, { field: 'totalAmount', from: null, to: money.totalAmount }], reason: `From ${from}` });
    return this.get(ctx, rfqId);
  }

  async declineQuote(ctx: Ctx, rfqId: string, supplierId: string, reason: string) {
    const rfq = await this.lockedOpen(ctx, rfqId, 'a decline is recorded');
    if (!reason?.trim()) throw new DomainError('Record the supplier\'s reason for declining', 422);
    const s = rfq.suppliers.find((x) => x.supplierId === supplierId && x.status === 'invited');
    if (!s) throw new DomainError('That supplier is not asked on this RFQ', 404);
    if (s.response === 'quoted') throw new DomainError(`${s.name} has a quote: remove it first (with the reason)`, 409);
    await ctx.tx.update(rfqSuppliers).set({ response: 'declined', declineReason: reason.trim() }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: `answer of ${s.name}`, from: s.response, to: 'declined' }], reason: reason.trim() });
    return this.get(ctx, rfqId);
  }

  /** A recorded quote taken out (kept in the history): the supplier waits for a quote again. Only before the review */
  async removeQuote(ctx: Ctx, rfqId: string, supplierId: string, reason: string) {
    const rfq = await this.lockedOpen(ctx, rfqId, 'a quote is removed');
    if (!reason?.trim()) throw new DomainError('A reason is required to remove a quote', 422);
    if (reason.trim().length < MIN_REASON) throw new DomainError(`The reason to remove a quote needs at least ${MIN_REASON} characters`, 422);
    const s = rfq.suppliers.find((x) => x.supplierId === supplierId);
    const [q] = await ctx.tx.select({ id: quotes.id, docId: quotes.docId }).from(quotes).where(and(eq(quotes.rfqId, rfqId), eq(quotes.supplierId, supplierId), eq(quotes.status, 'current'))).limit(1);
    if (!s || !q) throw new DomainError('That supplier has no quote on this RFQ', 404);
    await ctx.tx.update(quotes).set({ status: 'removed', removedReason: reason.trim() }).where(eq(quotes.id, q.id));
    // The quote document is done: the supplier's next quote is a new one, with a new number
    await this.docs.transition(ctx, { id: q.docId, action: 'remove', reason: reason.trim() });
    await ctx.tx.update(rfqSuppliers).set({ response: 'pending' }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: `quote of ${s.name}`, from: 'quoted', to: 'removed' }], reason: reason.trim() });
    return this.get(ctx, rfqId);
  }

  /**
   * The quotes side by side, per line: each invited supplier's current quote, its rate and its landed value per stock
   * unit (so a quote by the Ream and one by the Sheet compare, and freight or GST that can't be claimed back counts),
   * cheapest landed first (taxable per stock unit, then the name, when equal), the lowest landed marked. Per supplier
   * its quote's totals, landed value, complete (every line for all it asks) and lowest (the cheapest landed among the
   * complete quotes, once two are in), cheapest landed first
   */
  async comparison(ctx: Ctx, rfqId: string) {
    const rfq = await this.get(ctx, rfqId);
    const invited = new Set(rfq.suppliers.filter((s) => s.status === 'invited').map((s) => s.supplierId));
    const current = rfq.quotes.filter((q) => q.status === 'current' && invited.has(q.supplierId));
    const quotedStock = new Map(current.map((q) => [q.id, new Map<string, number>()]));
    const lines = [];
    for (const line of rfq.lines) {
      const offers = [];
      for (const q of current) {
        const ql = q.lines.find((x) => x.rfqLineId === line.id);
        if (!ql) continue;
        const stock = await this.items.toStockUnits(ctx, line.itemId, ql.quantity, ql.uom);
        (quotedStock.get(q.id) as Map<string, number>).set(line.id, stock);
        offers.push({
          quoteId: q.id, quoteNumber: q.number, supplierId: q.supplierId, supplierName: q.supplierName, quantity: ql.quantity, uom: ql.uom, rate: ql.rate, gstPercent: ql.gstPercent,
          deliveryDays: ql.deliveryDays, amount: ql.amount, taxablePerStockUnit: roundTo(ql.taxableAmount / stock, 6), landedPerStockUnit: roundTo(ql.landedAmount / stock, 6), validUntil: q.validUntil,
        });
      }
      lines.push({ rfqLineId: line.id, lineNo: line.lineNo, itemName: line.itemName, quantity: line.quantity, uom: line.uom, offers: rankOffers(offers) });
    }
    const summaries = current.map((q) => ({
      quoteId: q.id, quoteNumber: q.number, revision: q.revision, source: q.source, supplierId: q.supplierId, supplierName: q.supplierName, taxableAmount: q.taxableAmount,
      gstAmount: roundTo(q.cgstAmount + q.sgstAmount + q.igstAmount, 2), charges: roundTo(q.totalAmount - q.taxableAmount - q.cgstAmount - q.sgstAmount - q.igstAmount, 2),
      totalAmount: q.totalAmount, landedAmount: q.landedAmount, gstCreditable: q.gstCreditable, paymentTerms: q.paymentTerms, validUntil: q.validUntil,
      complete: isComplete(rfq.lines.map((l) => ({ rfqLineId: l.id, quantity: l.quantity })), quotedStock.get(q.id) as Map<string, number>),
    }));
    const lowest = lowestQuotes(summaries);
    const suppliers = summaries.map((x) => ({ ...x, lowest: lowest.has(x.quoteId) })).sort((x, y) => x.landedAmount - y.landedAmount || x.supplierName.localeCompare(y.supplierName));
    return { rfq: { id: rfq.id, number: rfq.number, paymentTerms: rfq.paymentTerms }, lines, suppliers };
  }

  /**
   * Where an MR line's earlier quotes come from, as the current app's old quotes (vendorRFQ.carryOverOptions): the RFQs
   * that asked for the line itself (e.g. after its PO was cancelled); for a re-order line also those that asked for the
   * line it re-orders (and that one's own, after a second debit note), never from a supplier whose goods for that need
   * were settled by a debit note; for an order increase (a supplementary MR made from a main MR, supplemented_by) those
   * that asked for the main MR's line of the same item and specification: every supplier, at its quoted rate (the
   * quantity it quoted is no limit). Only RFQs sent and not cancelled
   */
  private async earlierSources(ctx: Ctx, mrLineId: string) {
    const [row] = await ctx.tx.select({ line: mrLines, mr: materialRequisitions }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.id, mrLineId)).limit(1);
    if (!row) throw new DomainError('MR line not found', 404);
    // The line, then the lines it re-orders, up the chain
    const chain = [row.line.id];
    for (let parent = row.line.parentLineId; parent && chain.length < 10 && !chain.includes(parent);) {
      chain.push(parent);
      const [p] = await ctx.tx.select({ parentLineId: mrLines.parentLineId }).from(mrLines).where(eq(mrLines.id, parent)).limit(1);
      parent = p?.parentLineId ?? null;
    }
    const basisOf = new Map<string, EarlierBasis>(chain.map((id, i) => [id, i === 0 ? 'this_line' : 'reorder']));
    if (row.mr.mrType === 'supplementary') {
      const main = await ctx.tx.select({ id: mrLines.id }).from(documentLinks).innerJoin(mrLines, eq(mrLines.mrId, documentLinks.fromId))
        .where(and(eq(documentLinks.toId, row.mr.id), eq(documentLinks.relation, 'supplemented_by'), eq(mrLines.itemId, row.line.itemId), eq(mrLines.specification, row.line.specification)));
      for (const m of main) if (!basisOf.has(m.id)) basisOf.set(m.id, 'order_increase');
    }
    const asked = await ctx.tx.select({ rfqId: rfqLines.rfqId, rfqLineId: rfqLines.id, mrLineId: rfqLines.mrLineId }).from(rfqLines)
      .innerJoin(documents, eq(documents.id, rfqLines.rfqId)).where(and(inArray(rfqLines.mrLineId, [...basisOf.keys()]), notInArray(documents.status, ['draft', 'cancelled'])));
    // A supplier whose goods for this need went back on a debit note is never offered it again (the current app)
    const debited = await this.receipts.debitedSuppliers(ctx, chain);
    return {
      line: row.line, mr: row.mr, debited,
      sources: asked.map((a) => ({ ...a, basis: basisOf.get(a.mrLineId) as EarlierBasis })),
    };
  }

  /**
   * Every earlier quote for an MR line's need (see earlierSources), with what the line still needs (to RFQ) and what
   * each quote still offers for it (what it quoted, less what that supplier was already ordered on that RFQ line; an
   * order increase: its rate for all of it), in the quote's unit; also those no longer offered, marked: expired, from a
   * supplier settled by debit note, or one now inactive
   */
  async earlierQuoteOptions(ctx: Ctx, mrLineId: string) {
    const src = await this.earlierSources(ctx, mrLineId);
    const today = await this.today(ctx, src.mr.companyId);
    const needStock = (await this.mrs.figures(ctx, src.mr.id)).find((f) => f.lineId === src.line.id)?.figures.toRfq ?? 0;
    const rfqsById = new Map<string, Awaited<ReturnType<RfqService['get']>>>();
    const out: EarlierQuote[] = [];
    for (const a of src.sources) {
      if (!rfqsById.has(a.rfqId)) rfqsById.set(a.rfqId, await this.get(ctx, a.rfqId));
      const rfq = rfqsById.get(a.rfqId) as Awaited<ReturnType<RfqService['get']>>;
      const rl = rfq.lines.find((l) => l.id === a.rfqLineId) as (typeof rfq.lines)[number];
      const invited = new Set(rfq.suppliers.filter((x) => x.status === 'invited').map((x) => x.supplierId));
      for (const q of rfq.quotes.filter((x) => x.status === 'current' && invited.has(x.supplierId))) {
        const ql = q.lines.find((x) => x.rfqLineId === a.rfqLineId);
        if (!ql) continue;
        const stock = await this.items.toStockUnits(ctx, rl.itemId, ql.quantity, ql.uom);
        const perUnit = await this.items.toStockUnits(ctx, rl.itemId, 1, ql.uom);
        const cancelled = await ctx.tx.execute<{ number: string | null }>(sql`
          select d.number from po_lines pl join purchase_orders po on po.id = pl.po_id join documents d on d.id = po.id
          where pl.rfq_line_id = ${a.rfqLineId} and po.supplier_id = ${q.supplierId} and d.status = 'cancelled' order by d.created_at desc limit 1`);
        // What this supplier was already ordered on the RFQ line (any PO not cancelled) is not offered again
        const [{ held }] = (await ctx.tx.execute<{ held: string }>(sql`
          select coalesce(sum(pl.quantity_stock), 0) as held from po_lines pl join purchase_orders po on po.id = pl.po_id join documents d on d.id = po.id
          where pl.rfq_line_id = ${a.rfqLineId} and po.supplier_id = ${q.supplierId} and d.status <> 'cancelled' and pl.status <> 'cancelled'`)).rows;
        const freeStock = a.basis === 'order_increase' ? needStock : Math.max(0, roundTo(stock - Number(held), 3));
        out.push({
          cancelledPo: cancelled.rows.length ? (cancelled.rows[0].number ?? 'Draft PO') : null,
          rfqId: rfq.id, rfqNumber: rfq.number, rfqLineId: a.rfqLineId, basis: a.basis, quoteId: q.id, quoteDocId: q.docId, quoteNumber: q.number as string, supplierId: q.supplierId,
          supplierName: q.supplierName, quantity: ql.quantity, uom: ql.uom, rate: ql.rate, discountPercent: ql.discountPercent ?? 0, gstPercent: ql.gstPercent, deliveryDays: ql.deliveryDays,
          validUntil: q.validUntil as string, paymentTerms: q.paymentTerms, taxablePerStockUnit: roundTo(ql.taxableAmount / stock, 6), landedPerStockUnit: roundTo(ql.landedAmount / stock, 6),
          stockUom: rl.uom, itemId: rl.itemId, perUnit, needStock, need: roundTo(needStock / perUnit, 3), freeStock, free: roundTo(freeStock / perUnit, 3),
          enough: freeStock + 1e-9 >= needStock, expired: (q.validUntil as string) < today, debited: src.debited.has(q.supplierId), supplierActive: true,
        });
      }
    }
    const ids = [...new Set(out.map((o) => o.supplierId))];
    const active = ids.length ? new Set((await ctx.tx.select({ id: suppliers.id }).from(suppliers).where(and(inArray(suppliers.id, ids), eq(suppliers.status, 1)))).map((x) => x.id)) : new Set<string>();
    for (const o of out) o.supplierActive = active.has(o.supplierId);
    const sorted = out.sort((x, y) => x.landedPerStockUnit - y.landedPerStockUnit || x.taxablePerStockUnit - y.taxablePerStockUnit || x.supplierName.localeCompare(y.supplierName));
    return { line: src.line, mr: src.mr, needStock, options: sorted };
  }

  /**
   * An MR line's earlier quotes that still hold (current, valid today, from a supplier still invited, on an RFQ not
   * cancelled), cheapest landed per stock unit first (as the comparison): what the buyer sees when buying the line again
   * without a new RFQ (SAP keeps the earlier source on the requisition as a suggestion), e.g. after its PO was
   * cancelled, a re-order after a debit note (the line it re-orders: not the debit-noted supplier's) or an order
   * increase (the main MR's line), as the current app's old quotes. A supplier whose PO for the line was cancelled is
   * still offered, marked with that PO (owner decision 2026-10-30). Each says what the line still needs and what the quote
   * still offers for it (need, free, enough, in its unit); one from an inactive supplier is marked (no PO for it). The
   * rights: any of the current app's (rfq_read, rfq_create, purchaseOrder_create)
   */
  async earlierQuotes(ctx: Ctx, mrLineId: string, actor?: Principal) {
    const [line] = await ctx.tx.select({ plantId: materialRequisitions.plantId, companyId: materialRequisitions.companyId }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.id, mrLineId)).limit(1);
    if (!line) throw new DomainError('MR line not found', 404);
    if (actor && !(can(actor, 'rfq_read', line) || can(actor, 'rfq_create', line) || can(actor, 'purchaseOrder_create', line))) {
      throw new DomainError('You do not have the right to see the earlier quotes for this company / plant (rfq_read, rfq_create or purchaseOrder_create)', 403);
    }
    const { options } = await this.earlierQuoteOptions(ctx, mrLineId);
    return options.filter((o) => !o.expired && !o.debited).map(({ quoteDocId: _d, itemId: _i, perUnit: _p, needStock: _n, freeStock: _f, expired: _e, debited: _b, ...o }) => o);
  }

  /**
   * The buyer's last step: the quotes go to the reviewer, who chooses the supplier. The RFQ takes no more quotes. The
   * buyer's remark, if any, is the reason of the RFQ's change document
   */
  async sendForReview(ctx: Ctx, rfqId: string, actor?: Principal, remark?: string) {
    const rfq = await this.sentAndOpen(ctx, rfqId, 'it is sent for quotation review');
    if (actor) assertCan(actor, 'rfq_send', { companyId: rfq.companyId, plantId: rfq.plantId }, `send ${rfq.number} for quotation review`);
    const invited = new Set(rfq.suppliers.filter((s) => s.status === 'invited').map((s) => s.supplierId));
    if (!rfq.quotes.some((q) => q.status === 'current' && invited.has(q.supplierId))) throw new DomainError(`${rfq.number} has no quote to review yet`, 409);
    await this.docs.transition(ctx, { id: rfqId, action: 'send_for_review', reason: remark });
    return this.get(ctx, rfqId);
  }

  /**
   * A draft deleted (SAP deletion flag, S5c, as an MR's and a PO's; the current app's Delete on the RFQ list and the
   * draft's page): kept, cancelled "Deleted while a draft", flagged deleted with its change document (the reason given,
   * if any); the current screens no longer show it. Only a draft
   */
  async deleteDraft(ctx: Ctx, rfqId: string, reason?: string | null) {
    const before = await this.get(ctx, rfqId);
    if (before.status !== 'draft') throw new DomainError(`${before.number} is ${before.status.replace(/_/g, ' ')}: only a draft RFQ is deleted (cancel it instead)`, 422);
    await this.cancel(ctx, rfqId, 'Deleted while a draft');
    const at = new Date();
    await ctx.tx.update(rfqs).set({ deletedAt: at, deletedBy: ctx.userId, updatedAt: at }).where(eq(rfqs.id, rfqId));
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'delete', changes: [{ field: 'deletedAt', from: null, to: at.toISOString() }], reason: reason?.trim() || 'Deleted while a draft' });
    return this.get(ctx, rfqId);
  }

  /** Cancelled (the need goes back to the MR): every quote link stops for good */
  async cancel(ctx: Ctx, rfqId: string, reason: string) {
    // A closed RFQ (S5c): not while its review still holds an award its failed PO left (re-awarded or released there first)
    const [held] = (await ctx.tx.execute<{ number: string }>(sql`
      select rd.number from review_awards a join rfq_lines l on l.id = a.rfq_line_id join documents rd on rd.id = a.review_id
      where l.rfq_id = ${rfqId} and rd.status in ('pending', 'sent_for_po') and a.quantity - ${awardOrderedSql('a')} > 0 limit 1`)).rows;
    if (held) {
      const [d] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, rfqId));
      throw new DomainError(`${d?.number ?? 'This RFQ'} still has an open award on Quotation Review ${held.number}. The reviewer re-awards it to another supplier or releases it on ${held.number} first, and cancels the review; then the RFQ can be cancelled.`, 409);
    }
    await this.docs.transition(ctx, { id: rfqId, action: 'cancel', reason });
    await this.links.stop(ctx, rfqId, 'cancelled');
    return this.get(ctx, rfqId);
  }

  /**
   * Back from quotation review (the reviewer sent it back with a remark): the RFQ takes quotes and revisions again.
   * The suppliers still asked (not withdrawn, not declined) are emailed that it is open until the deadline (event
   * RFQ.reopened): one that quoted that its quotation is reopened for revision, one that never quoted that the RFQ is
   * open again for its quotation. Whoever sends it back chooses: notifySuppliers false tells nobody (default: told).
   * A deadline already passed tells nobody (the email would say a passed date; changing the deadline tells them). The
   * remark stays internal. Answers the RFQ and who was told
   */
  async reopen(ctx: Ctx, rfqId: string, remark: string, options: { notifySuppliers?: unknown } = {}): Promise<{ rfq: Awaited<ReturnType<RfqService['get']>>; notice: ReopenNotice }> {
    if (options.notifySuppliers !== undefined && options.notifySuppliers !== null && typeof options.notifySuppliers !== 'boolean') throw new DomainError('notifySuppliers is true or false', 422);
    const notify = options.notifySuppliers !== false;
    await this.docs.transition(ctx, { id: rfqId, action: 'reopen', reason: remark });
    const rfq = await this.get(ctx, rfqId);
    const asked = rfq.suppliers.filter((s) => s.status === 'invited' && s.response !== 'declined');
    const passed = !rfq.quoteDeadline || rfq.quoteDeadline < (await this.today(ctx, rfq.companyId));
    if (notify && asked.length) {
      // Published even when the deadline passed: the message log records why it was not sent
      await this.outbox.publish(ctx, {
        type: RFQ_REOPENED, docType: RFQ, docId: rfqId,
        payload: { number: rfq.number, quoteDeadline: rfq.quoteDeadline, supplierIds: asked.map((s) => s.supplierId), quotedIds: asked.filter((s) => s.response === 'quoted').map((s) => s.supplierId) },
      });
    }
    const told = notify && !passed ? asked : [];
    const notToldReason = !notify ? 'Not told: notifySuppliers was false'
      : !asked.length ? 'No supplier is still asked on it'
        : passed ? `Not told: the quote deadline ${rfq.quoteDeadline} has passed. Change the deadline to let the suppliers quote (they are told of it then)` : null;
    return {
      rfq,
      notice: { notifySuppliers: notify, suppliersTold: told.map((s) => ({ supplierId: s.supplierId, name: s.name, quoted: s.response === 'quoted', wording: s.response === 'quoted' ? 'reopened' : 'open_again' })), notToldReason },
    };
  }

  /** Done (the review sent it for PO): every quote link stops for good */
  async close(ctx: Ctx, rfqId: string) {
    await this.docs.transition(ctx, { id: rfqId, action: 'close' });
    await this.links.stop(ctx, rfqId, 'closed');
  }

  async get(ctx: Ctx, rfqId: string) {
    const doc = await this.docs.get(ctx, rfqId);
    const [head] = await ctx.tx.select().from(rfqs).where(eq(rfqs.id, rfqId)).limit(1);
    if (!head) throw new DomainError('RFQ not found', 404);
    const lines = await ctx.tx.select({ line: rfqLines, itemName: items.name, uom: items.stockUom }).from(rfqLines)
      .innerJoin(items, eq(items.id, rfqLines.itemId)).where(eq(rfqLines.rfqId, rfqId)).orderBy(asc(rfqLines.lineNo));
    const invited = await ctx.tx.select({ s: rfqSuppliers, name: suppliers.name, code: suppliers.code }).from(rfqSuppliers)
      .innerJoin(suppliers, eq(suppliers.id, rfqSuppliers.supplierId)).where(eq(rfqSuppliers.rfqId, rfqId)).orderBy(asc(suppliers.name));
    // In the order they were received
    const qs = await ctx.tx.select().from(quotes).where(eq(quotes.rfqId, rfqId)).orderBy(asc(quotes.createdAt), asc(quotes.revision));
    const qls = qs.length ? await ctx.tx.select().from(quoteLines).where(inArray(quoteLines.quoteId, qs.map((q) => q.id))).orderBy(asc(quoteLines.quoteId), asc(quoteLines.lineNo)) : [];
    const numbers = qs.length ? new Map((await ctx.tx.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, [...new Set(qs.map((q) => q.docId))]))).map((d) => [d.id, d.number])) : new Map();
    const nameOf = new Map(invited.map((i) => [i.s.supplierId, i.name]));
    const lineNoOf = new Map(lines.map(({ line }) => [line.id, line.lineNo]));
    const links = await this.links.latestOf(ctx, rfqId);
    return {
      id: head.id, number: doc.label, status: doc.status, companyId: head.companyId, plantId: head.plantId, deletedAt: head.deletedAt, paymentTerms: head.paymentTerms,
      deliveryTerms: head.deliveryTerms, quoteDeadline: head.quoteDeadline, validityDays: head.validityDays, remarks: head.remarks, sentAt: head.sentAt,
      lines: await Promise.all(lines.map(async ({ line, itemName, uom }) => ({
        id: line.id, lineNo: line.lineNo, mrLineId: line.mrLineId, itemId: line.itemId, itemName, uom, specification: line.specification, quantity: Number(line.quantity),
        // What the suppliers are asked for, in the unit they quote in (6 Ream for 3000 Sheets)
        askedUom: line.askedUom, askedQuantity: line.askedUom === uom ? Number(line.quantity) : roundTo(Number(line.quantity) / (await this.items.toStockUnits(ctx, line.itemId, 1, line.askedUom)), 3),
      }))),
      // Each supplier's quote link as it is now (the latest sent): to whom, until when, opened, stopped and why
      suppliers: invited.map(({ s, name, code }) => ({
        supplierId: s.supplierId, name, code, status: s.status, response: s.response, declineReason: s.declineReason, withdrawnReason: s.withdrawnReason, link: links.get(s.supplierId) ?? null,
      })),
      quotes: qs.map((q) => ({
        id: q.id, docId: q.docId, number: numbers.get(q.docId) ?? null, supplierId: q.supplierId, supplierName: nameOf.get(q.supplierId) ?? '', revision: q.revision, status: q.status,
        source: q.source, contactName: q.contactName, validUntil: q.validUntil, paymentTerms: q.paymentTerms,
        isInterState: q.isInterState, discountPercent: Number(q.discountPercent), freightCharges: Number(q.freightCharges), packingCharges: Number(q.packingCharges), otherCharges: Number(q.otherCharges),
        taxableAmount: Number(q.taxableAmount), cgstAmount: Number(q.cgstAmount), sgstAmount: Number(q.sgstAmount), igstAmount: Number(q.igstAmount), totalAmount: Number(q.totalAmount), gstCreditable: q.gstCreditable, landedAmount: Number(q.landedAmount), removedReason: q.removedReason, createdAt: q.createdAt,
        // In the RFQ's line order (the rows themselves come in no fixed order)
        lines: qls.filter((l) => l.quoteId === q.id).sort((a, b) => (lineNoOf.get(a.rfqLineId) ?? 0) - (lineNoOf.get(b.rfqLineId) ?? 0)).map((l) => ({
          rfqLineId: l.rfqLineId, quantity: Number(l.quantity), uom: l.uom, rate: Number(l.rate), gstPercent: Number(l.gstPercent), deliveryDays: l.deliveryDays,
          taxableAmount: Number(l.taxableAmount), gstAmount: Number(l.gstAmount), amount: Number(l.amount), discountPercent: n(l.discountPercent), landedAmount: Number(l.landedAmount),
        })),
      })),
    };
  }
}
