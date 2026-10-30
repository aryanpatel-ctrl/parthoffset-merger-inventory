import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { calculateDocument } from '../../core/money/gst-engine';
import { Ctx } from '../../db/db.service';
import { companies, documents, items, materialRequisitions, mrLines, plants, quoteLines, quotes, rfqLines, rfqs, rfqSuppliers, suppliers } from '../../db/schema';
import { UNITS, unitOf } from '../masters/domain/units';
import { ItemsService } from '../masters/items.service';
import { chargesGst } from './domain/landed-cost';
import { roundTo } from './domain/movement-types';
import { paymentTermsOf } from './domain/payment-terms';
import { localToday } from './domain/posting-date';
import { MrService } from './mr.service';

export const RFQ = 'RFQ';
const n = (v: string | null) => (v === null ? null : Number(v));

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
 * RFQs, as agreed for the current app: made from MR lines the approver sent for RFQ (never more than they still
 * need); one set of payment terms for every supplier, set by the buyer before sending and copied into each quote
 * (a supplier can't change them); suppliers added, withdrawn or added back after sending; quotes recorded and revised
 * (never more than the RFQ line asks), priced by the GST engine and kept as received; a quote removed only before the
 * review, with a reason. The RFQ's last step is "Send for Quotation Review": choosing the supplier is the reviewer's.
 */
@Injectable()
export class RfqService {
  constructor(
    private readonly docs: DocumentService,
    private readonly mrs: MrService,
    private readonly items: ItemsService,
    private readonly audit: AuditService,
  ) {}

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  /** The RFQ lines, checked: approved MR lines of this plant sent for RFQ, each no more than it still needs */
  private async lineValues(ctx: Ctx, plantId: string, lines: RfqInput['lines'], exceptRfqId?: string) {
    if (!Array.isArray(lines) || lines.length === 0) throw new DomainError('An RFQ needs at least one MR line', 422);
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
      const figures = (await this.mrs.figures(ctx, mr.id, { exceptRfqId })).find((f) => f.lineId === row.line.id)?.figures;
      const open = figures?.toRfq ?? 0;
      const quantity = input.quantity ?? open;
      if (!(quantity > 0)) throw new DomainError(`${at}: nothing left to ask for ${where}`, 409);
      if (roundTo(quantity - open, 3) > 0) throw new DomainError(`${at}: ${where} still needs only ${open} (asked ${quantity})`, 422);
      // Asked in a unit the item converts (refused otherwise, with the item's units)
      const [item] = await ctx.tx.select({ stockUom: items.stockUom }).from(items).where(eq(items.id, row.line.itemId));
      const askedUom = input.uom ? unitOf(input.uom) : item.stockUom;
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
    const found = await ctx.tx.select({ id: suppliers.id, name: suppliers.name, status: suppliers.status }).from(suppliers).where(inArray(suppliers.id, list));
    const missing = list.filter((id) => !found.some((s) => s.id === id));
    if (missing.length) throw new DomainError('A supplier was not found', 404);
    const inactive = found.filter((s) => s.status !== 1);
    if (inactive.length) throw new DomainError(`${inactive.map((s) => s.name).join(', ')} ${inactive.length > 1 ? 'are' : 'is'} inactive`, 422);
    return list;
  }

  private checkTerms(input: RfqInput, today: string) {
    if (input.paymentTerms) paymentTermsOf(input.paymentTerms);
    if (input.quoteDeadline && input.quoteDeadline < today) throw new DomainError(`The quote deadline can't be in the past (${input.quoteDeadline})`, 422);
    if (input.validityDays !== undefined && input.validityDays !== null && !(Number.isInteger(input.validityDays) && input.validityDays >= 1 && input.validityDays <= 365)) {
      throw new DomainError('Quotes stay valid 1 to 365 days', 422);
    }
  }

  async create(ctx: Ctx, input: RfqInput, actor?: Principal) {
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, input.plantId || '00000000-0000-0000-0000-000000000000')).limit(1);
    if (!plant) throw new DomainError('Which plant is the RFQ for?', 422);
    if (actor) assertCan(actor, 'rfq_create', { companyId: plant.companyId, plantId: plant.id }, 'make an RFQ');
    this.checkTerms(input, await this.today(ctx, plant.companyId));
    const lines = await this.lineValues(ctx, plant.id, input.lines);
    const supplierList = await this.supplierIds(ctx, input.suppliers);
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
    this.checkTerms(input, await this.today(ctx, rfq.companyId));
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

  /** Send to the invited suppliers: needs lines, suppliers, payment terms and a deadline that has not passed */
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
    await this.docs.transition(ctx, { id: rfqId, action: 'send' });
    await ctx.tx.update(rfqs).set({ sentAt: new Date(), sentBy: ctx.userId, updatedAt: new Date() }).where(eq(rfqs.id, rfqId));
    return this.get(ctx, rfqId);
  }

  private async sentAndOpen(ctx: Ctx, rfqId: string, what: string) {
    const rfq = await this.get(ctx, rfqId);
    if (rfq.status !== 'sent') throw new DomainError(`${rfq.number} is ${rfq.status.replace(/_/g, ' ')}: ${what} only while it waits for quotes`, 409);
    return rfq;
  }

  /** A supplier added after sending (or added back after a withdrawal); a new deadline when the old one has passed */
  async addSupplier(ctx: Ctx, rfqId: string, supplierId: string, newDeadline?: string) {
    const rfq = await this.sentAndOpen(ctx, rfqId, 'a supplier is added');
    await this.supplierIds(ctx, [supplierId]);
    const today = await this.today(ctx, rfq.companyId);
    if ((rfq.quoteDeadline as string) < today) {
      if (!newDeadline) throw new DomainError(`The quote deadline ${rfq.quoteDeadline} has passed: give the new supplier a new deadline`, 422);
      if (newDeadline < today) throw new DomainError(`The new deadline can't be in the past (${newDeadline})`, 422);
      await ctx.tx.update(rfqs).set({ quoteDeadline: newDeadline, updatedAt: new Date() }).where(eq(rfqs.id, rfqId));
    }
    const existing = rfq.suppliers.find((s) => s.supplierId === supplierId);
    if (existing?.status === 'invited') throw new DomainError(`${existing.name} is already asked`, 409);
    if (existing) await ctx.tx.update(rfqSuppliers).set({ status: 'invited', withdrawnReason: null }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
    else await ctx.tx.insert(rfqSuppliers).values({ tenantId: ctx.tenantId, rfqId, supplierId });
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: 'supplier', from: existing ? 'withdrawn' : null, to: 'invited' }] });
    return this.get(ctx, rfqId);
  }

  async withdrawSupplier(ctx: Ctx, rfqId: string, supplierId: string, reason: string) {
    const rfq = await this.sentAndOpen(ctx, rfqId, 'a supplier is withdrawn');
    if (!reason?.trim()) throw new DomainError('A reason is required to withdraw a supplier', 422);
    const s = rfq.suppliers.find((x) => x.supplierId === supplierId && x.status === 'invited');
    if (!s) throw new DomainError('That supplier is not asked on this RFQ', 404);
    await ctx.tx.update(rfqSuppliers).set({ status: 'withdrawn', withdrawnReason: reason.trim() }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: 'supplier', from: 'invited', to: 'withdrawn' }], reason: reason.trim() });
    return this.get(ctx, rfqId);
  }

  /**
   * A supplier's quote (or a revision of it): lines of this RFQ, each no more than the line asks; the RFQ's payment
   * terms copied in; money from the GST engine (inter-state when the supplier's GST state is not the company's)
   */
  async recordQuote(ctx: Ctx, rfqId: string, input: QuoteInput, actor?: Principal) {
    const rfq = await this.sentAndOpen(ctx, rfqId, 'quotes are recorded');
    if (actor) assertCan(actor, 'rfq_quote', { companyId: rfq.companyId, plantId: rfq.plantId }, `record quotes on ${rfq.number}`);
    const invited = rfq.suppliers.find((s) => s.supplierId === input.supplierId);
    if (!invited || invited.status !== 'invited') throw new DomainError('That supplier is not asked on this RFQ', 422);
    if (!input.validUntil || input.validUntil < (await this.today(ctx, rfq.companyId))) throw new DomainError('The quote must be valid until today or later', 422);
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
      // In the unit the RFQ asks in, as every other supplier (the current app; SAP: the RFQ item's order unit)
      const uom = unitOf(l.uom || line.askedUom);
      if (uom !== line.askedUom) throw new DomainError(`${at}: ${rfq.number} asks in ${line.askedUom}: quote in ${line.askedUom} too (given ${uom})`, 422);
      const quantity = l.quantity ?? line.askedQuantity;
      if (!(typeof quantity === 'number' && quantity > 0)) throw new DomainError(`${at}: the quantity is required in ${uom}`, 422);
      const inStock = roundTo(await this.items.toStockUnits(ctx, line.itemId, quantity, uom), UNITS[line.uom].decimals);
      if (roundTo(inStock - line.quantity, 3) > 0) throw new DomainError(`${at}: ${quantity} ${uom} is more than the ${line.quantity} ${line.uom} asked`, 422);
      priced.push({ rfqLineId: line.id, quantity, uom, rate: l.rate, gstPercent: l.gstPercent, discountPercent: l.discountPercent ?? 0, deliveryDays: l.deliveryDays ?? null });
    }
    const [company] = await ctx.tx.select({ stateCode: companies.stateCode }).from(companies).where(eq(companies.id, rfq.companyId));
    const [supplier] = await ctx.tx.select({ stateCode: suppliers.stateCode, country: suppliers.country, registration: suppliers.gstRegistrationType }).from(suppliers).where(eq(suppliers.id, input.supplierId));
    // A supplier that may not charge GST quotes at 0% on every line, whatever is typed (the current app)
    if (!chargesGst(supplier.registration)) for (const p of priced) p.gstPercent = 0;
    // Another state (both GST states known), or another country: IGST; otherwise CGST + SGST
    const isInterState = supplier.country !== 'India' || (!!company.stateCode && !!supplier.stateCode && company.stateCode !== supplier.stateCode);
    const money = calculateDocument({ items: priced, discountPercent: input.discountPercent, freightCharges: input.freightCharges, packingCharges: input.packingCharges, otherCharges: input.otherCharges, isInterState });

    // A revision supersedes the supplier's current quote, which is kept
    const revisions = await ctx.tx.select({ revision: quotes.revision }).from(quotes).where(and(eq(quotes.rfqId, rfqId), eq(quotes.supplierId, input.supplierId)));
    await ctx.tx.update(quotes).set({ status: 'superseded' }).where(and(eq(quotes.rfqId, rfqId), eq(quotes.supplierId, input.supplierId), eq(quotes.status, 'current')));
    const revision = revisions.length ? Math.max(...revisions.map((r) => r.revision)) + 1 : 1;
    const [quote] = await ctx.tx.insert(quotes).values({
      tenantId: ctx.tenantId, rfqId, supplierId: input.supplierId, revision, validUntil: input.validUntil, paymentTerms: rfq.paymentTerms as string, isInterState,
      discountPercent: String(money.discountPercent), freightCharges: String(money.freightCharges), packingCharges: String(money.packingCharges), otherCharges: String(money.otherCharges),
      taxableAmount: String(money.taxableAmount), cgstAmount: String(money.cgstAmount), sgstAmount: String(money.sgstAmount), igstAmount: String(money.igstAmount),
      totalAmount: String(money.totalAmount), createdBy: ctx.userId,
    }).returning({ id: quotes.id });
    await ctx.tx.insert(quoteLines).values(money.items.map((m) => ({
      tenantId: ctx.tenantId, quoteId: quote.id, rfqLineId: m.rfqLineId, quantity: String(m.quantity), uom: m.uom, rate: String(m.rate),
      discountPercent: String(m.discountPercent), gstPercent: String(m.gstPercent), deliveryDays: m.deliveryDays, taxableAmount: String(m.taxableAmount),
      gstAmount: String(m.gstAmount), amount: String(m.amount),
    })));
    await ctx.tx.update(rfqSuppliers).set({ response: 'quoted', declineReason: null }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, input.supplierId)));
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: `quote of ${invited.name}`, from: revision > 1 ? `revision ${revision - 1}` : null, to: `revision ${revision}: ${money.totalAmount}` }] });
    return this.get(ctx, rfqId);
  }

  async declineQuote(ctx: Ctx, rfqId: string, supplierId: string, reason: string) {
    const rfq = await this.sentAndOpen(ctx, rfqId, 'a decline is recorded');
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
    const rfq = await this.sentAndOpen(ctx, rfqId, 'a quote is removed');
    if (!reason?.trim()) throw new DomainError('A reason is required to remove a quote', 422);
    if (reason.trim().length < MIN_REASON) throw new DomainError(`The reason to remove a quote needs at least ${MIN_REASON} characters`, 422);
    const s = rfq.suppliers.find((x) => x.supplierId === supplierId);
    const [q] = await ctx.tx.select({ id: quotes.id }).from(quotes).where(and(eq(quotes.rfqId, rfqId), eq(quotes.supplierId, supplierId), eq(quotes.status, 'current'))).limit(1);
    if (!s || !q) throw new DomainError('That supplier has no quote on this RFQ', 404);
    await ctx.tx.update(quotes).set({ status: 'removed', removedReason: reason.trim() }).where(eq(quotes.id, q.id));
    await ctx.tx.update(rfqSuppliers).set({ response: 'pending' }).where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
    await this.audit.record(ctx, { docType: RFQ, docId: rfqId, action: 'update', changes: [{ field: `quote of ${s.name}`, from: 'quoted', to: 'removed' }], reason: reason.trim() });
    return this.get(ctx, rfqId);
  }

  /**
   * The quotes side by side, per line: each invited supplier's current quote, its rate per stock unit (so a quote by
   * the Ream and one by the Sheet compare), cheapest first, the lowest marked
   */
  async comparison(ctx: Ctx, rfqId: string) {
    const rfq = await this.get(ctx, rfqId);
    const invited = new Set(rfq.suppliers.filter((s) => s.status === 'invited').map((s) => s.supplierId));
    const current = rfq.quotes.filter((q) => q.status === 'current' && invited.has(q.supplierId));
    const lines = [];
    for (const line of rfq.lines) {
      const offers = [];
      for (const q of current) {
        const ql = q.lines.find((x) => x.rfqLineId === line.id);
        if (!ql) continue;
        const perStockUnit = roundTo(ql.taxableAmount / (await this.items.toStockUnits(ctx, line.itemId, ql.quantity, ql.uom)), 6);
        offers.push({ quoteId: q.id, supplierId: q.supplierId, supplierName: q.supplierName, quantity: ql.quantity, uom: ql.uom, rate: ql.rate, gstPercent: ql.gstPercent, deliveryDays: ql.deliveryDays, amount: ql.amount, taxablePerStockUnit: perStockUnit, validUntil: q.validUntil });
      }
      const lowest = offers.length ? Math.min(...offers.map((o) => o.taxablePerStockUnit)) : null;
      // Cheapest first (per stock unit), then by supplier name
      offers.sort((x, y) => x.taxablePerStockUnit - y.taxablePerStockUnit || x.supplierName.localeCompare(y.supplierName));
      lines.push({ rfqLineId: line.id, lineNo: line.lineNo, itemName: line.itemName, quantity: line.quantity, uom: line.uom, offers: offers.map((o) => ({ ...o, lowest: o.taxablePerStockUnit === lowest })) });
    }
    return { rfq: { id: rfq.id, number: rfq.number, paymentTerms: rfq.paymentTerms }, lines };
  }

  /**
   * An MR line's earlier quotes that still hold (current, valid today, from a supplier still invited, on an RFQ not
   * cancelled), cheapest per stock unit first: what the buyer sees when buying the line again, e.g. after its PO was
   * cancelled (SAP keeps the earlier source on the requisition as a suggestion). A supplier whose PO for the line was
   * cancelled is still offered, marked with that PO (owner decision 2026-10-30)
   */
  async earlierQuotes(ctx: Ctx, mrLineId: string, actor?: Principal) {
    const [line] = await ctx.tx.select({ plantId: materialRequisitions.plantId, companyId: materialRequisitions.companyId }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.id, mrLineId)).limit(1);
    if (!line) throw new DomainError('MR line not found', 404);
    if (actor) assertCan(actor, 'rfq_read', line, 'see the earlier quotes');
    const today = await this.today(ctx, line.companyId);
    const asked = await ctx.tx.select({ rfqId: rfqLines.rfqId, rfqLineId: rfqLines.id }).from(rfqLines)
      .innerJoin(documents, eq(documents.id, rfqLines.rfqId)).where(and(eq(rfqLines.mrLineId, mrLineId), notInArray(documents.status, ['draft', 'cancelled'])));
    const out = [];
    for (const a of asked) {
      const rfq = await this.get(ctx, a.rfqId);
      const rl = rfq.lines.find((l) => l.id === a.rfqLineId) as (typeof rfq.lines)[number];
      const invited = new Set(rfq.suppliers.filter((s) => s.status === 'invited').map((s) => s.supplierId));
      for (const q of rfq.quotes.filter((x) => x.status === 'current' && invited.has(x.supplierId) && (x.validUntil as string) >= today)) {
        const ql = q.lines.find((x) => x.rfqLineId === a.rfqLineId);
        if (!ql) continue;
        const cancelled = await ctx.tx.execute<{ number: string | null }>(sql`
          select d.number from po_lines pl join purchase_orders po on po.id = pl.po_id join documents d on d.id = po.id
          where pl.rfq_line_id = ${a.rfqLineId} and po.supplier_id = ${q.supplierId} and d.status = 'cancelled' order by d.created_at desc limit 1`);
        out.push({
          cancelledPo: cancelled.rows.length ? (cancelled.rows[0].number ?? 'Draft PO') : null,
          rfqId: rfq.id, rfqNumber: rfq.number, quoteId: q.id, supplierId: q.supplierId, supplierName: q.supplierName, quantity: ql.quantity, uom: ql.uom, rate: ql.rate,
          discountPercent: ql.discountPercent ?? 0, gstPercent: ql.gstPercent, deliveryDays: ql.deliveryDays, validUntil: q.validUntil, paymentTerms: q.paymentTerms,
          taxablePerStockUnit: roundTo(ql.taxableAmount / (await this.items.toStockUnits(ctx, rl.itemId, ql.quantity, ql.uom)), 6), stockUom: rl.uom,
        });
      }
    }
    return out.sort((x, y) => x.taxablePerStockUnit - y.taxablePerStockUnit || x.supplierName.localeCompare(y.supplierName));
  }

  /** The buyer's last step: the quotes go to the reviewer, who chooses the supplier. The RFQ takes no more quotes */
  async sendForReview(ctx: Ctx, rfqId: string, actor?: Principal) {
    const rfq = await this.sentAndOpen(ctx, rfqId, 'it is sent for quotation review');
    if (actor) assertCan(actor, 'rfq_send', { companyId: rfq.companyId, plantId: rfq.plantId }, `send ${rfq.number} for quotation review`);
    const invited = new Set(rfq.suppliers.filter((s) => s.status === 'invited').map((s) => s.supplierId));
    if (!rfq.quotes.some((q) => q.status === 'current' && invited.has(q.supplierId))) throw new DomainError(`${rfq.number} has no quote to review yet`, 409);
    await this.docs.transition(ctx, { id: rfqId, action: 'send_for_review' });
    return this.get(ctx, rfqId);
  }

  async cancel(ctx: Ctx, rfqId: string, reason: string) {
    await this.docs.transition(ctx, { id: rfqId, action: 'cancel', reason });
    return this.get(ctx, rfqId);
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
    const qls = qs.length ? await ctx.tx.select().from(quoteLines).where(inArray(quoteLines.quoteId, qs.map((q) => q.id))) : [];
    const nameOf = new Map(invited.map((i) => [i.s.supplierId, i.name]));
    return {
      id: head.id, number: doc.label, status: doc.status, companyId: head.companyId, plantId: head.plantId, paymentTerms: head.paymentTerms,
      deliveryTerms: head.deliveryTerms, quoteDeadline: head.quoteDeadline, validityDays: head.validityDays, remarks: head.remarks, sentAt: head.sentAt,
      lines: await Promise.all(lines.map(async ({ line, itemName, uom }) => ({
        id: line.id, lineNo: line.lineNo, mrLineId: line.mrLineId, itemId: line.itemId, itemName, uom, specification: line.specification, quantity: Number(line.quantity),
        // What the suppliers are asked for, in the unit they quote in (6 Ream for 3000 Sheets)
        askedUom: line.askedUom, askedQuantity: line.askedUom === uom ? Number(line.quantity) : roundTo(Number(line.quantity) / (await this.items.toStockUnits(ctx, line.itemId, 1, line.askedUom)), 3),
      }))),
      suppliers: invited.map(({ s, name, code }) => ({ supplierId: s.supplierId, name, code, status: s.status, response: s.response, declineReason: s.declineReason, withdrawnReason: s.withdrawnReason })),
      quotes: qs.map((q) => ({
        id: q.id, supplierId: q.supplierId, supplierName: nameOf.get(q.supplierId) ?? '', revision: q.revision, status: q.status, validUntil: q.validUntil, paymentTerms: q.paymentTerms,
        isInterState: q.isInterState, taxableAmount: Number(q.taxableAmount), cgstAmount: Number(q.cgstAmount), sgstAmount: Number(q.sgstAmount), igstAmount: Number(q.igstAmount),
        totalAmount: Number(q.totalAmount), removedReason: q.removedReason,
        lines: qls.filter((l) => l.quoteId === q.id).map((l) => ({
          rfqLineId: l.rfqLineId, quantity: Number(l.quantity), uom: l.uom, rate: Number(l.rate), gstPercent: Number(l.gstPercent), deliveryDays: l.deliveryDays,
          taxableAmount: Number(l.taxableAmount), gstAmount: Number(l.gstAmount), amount: Number(l.amount), discountPercent: n(l.discountPercent),
        })),
      })),
    };
  }
}
