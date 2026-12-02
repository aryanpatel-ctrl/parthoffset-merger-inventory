import { Injectable } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, items, materialRequisitions, mrLines } from '../../db/schema';
import { idOf } from '../../common/fields';
import { inWholePacks, packSizeOf } from '../masters/domain/item-types';
import { unitsOf } from '../masters/unit-views';
import { addDays } from '../stock/domain/batch-rules';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { MrService } from '../stock/mr.service';
import { PoService } from './po.service';
import { EarlierQuote, RfqService } from './rfq.service';
import { optionalText } from '../../common/fields';

/**
 * One MR line ({ mrLineId, quoteId, quantity? }), or several in one PO: an MR's lines that still need buying ({ mrId,
 * quoteId }) or the lines given ({ mrLineIds, quoteId }), when the same supplier's quote covers them
 */
/** `why`: why it is bought again, in the caller's words (the start of the PO's remarks); none: the platform's */
export interface EarlierQuotePoInput { mrLineId?: unknown; quoteId?: unknown; quantity?: unknown; mrId?: unknown; mrLineIds?: unknown; why?: unknown }

/** Why it is bought again, kept as the PO's source reason (the current app's source.reason) */
const REASONS = { this_line: null, reorder: 'debit_note', order_increase: 'order_increase' } as const;
const MAX_LINES = 500;

type Mr = Awaited<ReturnType<MrService['get']>>;
type MrLine = Mr['lines'][number];

/**
 * A PO straight from an earlier quote (owner decisions 2026-10-31; the current app's "Create PO from the earlier
 * quotes", POST /inventory/purchase-order/from-old-quote): for what MR lines still need, ONE draft PO to the supplier of
 * one of their earlier quotes (RfqService.earlierQuoteOptions: the line's own RFQs, a re-order's original line, an
 * order increase's main MR line), without a new RFQ, a PO line per MR line (the current app makes one PO for all of a
 * re-order MR's lines). The quote's unit, rate, discount and GST and its RFQ's payment terms, locked; its charges for
 * the part ordered (as the current app: by the value ordered of the value quoted); delivery by today + the longest of
 * the quote's delivery days for them (7 when it gives none), changeable on the draft; each MR line's need at most and,
 * except for an order increase, no more than the quote still offers (lines on the same quoted line together). Refused
 * for a quote that expired, one from a supplier settled by debit note for this need, a supplier now inactive, or a line
 * the quote does not cover. The PO then goes as any other: numbered when sent, held, received. Its right:
 * purchaseOrder_create (the current app's) for the MRs' plant
 */
@Injectable()
export class EarlierQuotePoService {
  constructor(
    private readonly docs: DocumentService,
    private readonly mrs: MrService,
    private readonly rfqs: RfqService,
    private readonly pos: PoService,
  ) {}

  /** The MR lines asked for: one, the lines given, or an MR (its lines that still need buying) */
  private which(input: EarlierQuotePoInput): { one: string } | { ids: string[] } | { mrId: string } {
    const given = (['mrLineId', 'mrLineIds', 'mrId'] as const).filter((k) => input[k] !== undefined && input[k] !== null);
    if (given.length > 1) throw new DomainError('Give one MR line (mrLineId), the MR lines (mrLineIds) or the MR (mrId): only one of them', 422);
    if (input.mrId !== undefined && input.mrId !== null) return { mrId: idOf(input.mrId, 'MR') };
    if (input.mrLineIds !== undefined && input.mrLineIds !== null) {
      if (!Array.isArray(input.mrLineIds) || !input.mrLineIds.length) throw new DomainError('mrLineIds: give the MR lines to buy (a list of their ids)', 422);
      if (input.mrLineIds.length > MAX_LINES) throw new DomainError(`A PO from an earlier quote takes at most ${MAX_LINES} MR lines`, 422);
      const ids = input.mrLineIds.map((v) => idOf(v, 'MR line'));
      if (new Set(ids).size !== ids.length) throw new DomainError('An MR line is given twice', 422);
      return { ids };
    }
    return { one: idOf(input.mrLineId, 'MR line') };
  }

  async create(ctx: Ctx, actor: Principal | undefined, input: EarlierQuotePoInput) {
    const asked = this.which(input);
    const quoteId = idOf(input.quoteId, 'earlier quote');
    if (!('one' in asked) && input.quantity !== undefined && input.quantity !== null) {
      throw new DomainError('A quantity is given for one MR line (mrLineId) only: several lines are each bought for all they still need', 422);
    }
    // The MRs and their plant: every line of one plant
    const lineIds = 'one' in asked ? [asked.one] : 'ids' in asked ? asked.ids : [];
    const heads: { lineId?: string; mrId: string; companyId: string; plantId: string }[] = 'mrId' in asked
      ? await ctx.tx.select({ mrId: materialRequisitions.id, companyId: materialRequisitions.companyId, plantId: materialRequisitions.plantId }).from(materialRequisitions).where(eq(materialRequisitions.id, asked.mrId)).limit(1)
      : await ctx.tx.select({ lineId: mrLines.id, mrId: mrLines.mrId, companyId: materialRequisitions.companyId, plantId: materialRequisitions.plantId }).from(mrLines)
        .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(inArray(mrLines.id, lineIds));
    if ('mrId' in asked && !heads.length) throw new DomainError('MR not found', 404);
    if (!('mrId' in asked) && heads.length !== lineIds.length) throw new DomainError(lineIds.length === 1 ? 'MR line not found' : 'An MR line was not found', 404);
    if (new Set(heads.map((h) => `${h.companyId}|${h.plantId}`)).size > 1) throw new DomainError('One PO is for one plant: these MR lines are of different plants', 422);
    const org = { companyId: heads[0].companyId, plantId: heads[0].plantId };
    if (actor) assertCan(actor, 'purchaseOrder_create', org, 'make a PO');
    // One at a time per MR (a double click, two buyers): the second sees the first PO's quantity on order. Locked in
    // a fixed order, so two calls over the same MRs never wait on each other
    const mrIds = [...new Set(heads.map((h) => h.mrId))].sort();
    for (const id of mrIds) await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const mrsById = new Map<string, Mr>();
    for (const id of mrIds) mrsById.set(id, await this.mrs.get(ctx, id));

    // The lines: those given, or the MR's lines that still need buying (approved, sent for RFQ, something to buy)
    let lines: { mr: Mr; line: MrLine }[];
    if ('mrId' in asked) {
      const mr = mrsById.get(asked.mrId) as Mr;
      if (mr.status !== 'approved') throw new DomainError(`${mr.number} is not approved`, 409);
      const figures = await this.mrs.figures(ctx, mr.id);
      lines = mr.lines.filter((l) => l.decision === 'approved' && l.sentForRfqAt && (figures.find((f) => f.lineId === l.id)?.figures.toRfq ?? 0) > 0).map((line) => ({ mr, line }));
      if (!lines.length) throw new DomainError(`Nothing is left to buy for ${mr.number}: it is in stock, in an RFQ or already ordered (or not sent for RFQ by the approver)`, 409);
    } else {
      lines = lineIds.map((id) => {
        const mr = mrsById.get(heads.find((h) => h.lineId === id)?.mrId as string) as Mr;
        return { mr, line: mr.lines.find((l) => l.id === id) as MrLine };
      });
      // In the MRs' order, each in its line order
      lines.sort((a, b) => (a.mr.number ?? '').localeCompare(b.mr.number ?? '') || a.line.lineNo - b.line.lineNo);
    }

    // Each line's earlier quote (the same quote for all), its need, its quantity
    const picked: { mr: Mr; line: MrLine; q: EarlierQuote; quantity: number; quantityStock: number }[] = [];
    for (const { mr, line } of lines) {
      const where = `${mr.number} line ${line.lineNo}`;
      if (mr.status !== 'approved' || line.decision !== 'approved') throw new DomainError(`${where} is not approved`, 409);
      if (!line.sentForRfqAt) throw new DomainError(`${where} has not been sent for RFQ by the approver`, 409);
      const { needStock, options } = await this.rfqs.earlierQuoteOptions(ctx, line.id);
      const q = options.find((o) => o.quoteId === quoteId);
      if (!q) {
        throw new DomainError(lines.length === 1
          ? `That quote is not one of the earlier quotes for ${where} (a supplier's current quote on an RFQ that asked for it)`
          : `That quote does not cover ${where} (${line.itemName}): it is not one of its earlier quotes. Make the PO for the lines it covers (mrLineIds), or ask with a new RFQ`, 422);
      }
      if (q.debited) throw new DomainError(`${q.supplierName}'s goods for ${where} were settled by a debit note: its quote ${q.quoteNumber} is not offered again`, 422);
      if (q.expired) throw new DomainError(`${q.quoteNumber} expired on ${q.validUntil}: ask for fresh prices with a new RFQ`, 422);
      if (!q.supplierActive) throw new DomainError(`${q.supplierName} is inactive: a PO can't be made for them`, 422);
      if (!(needStock > 0)) throw new DomainError(`Nothing is left to buy for ${where}: it is in stock, in an RFQ or already ordered`, 409);
      // In the quote's unit; the line's need at most (the quote's unit converted to the stock unit)
      let quantity: number;
      let quantityStock: number;
      // An ink is bought in whole packs (SAP: the rounding value), as far as the quote still offers; a rate reused for an
      // order increase has no limit of its own
      const [item] = await ctx.tx.select({ itemType: items.itemType, attributes: items.attributes }).from(items).where(eq(items.id, line.itemId));
      const pack = q.perUnit === 1 ? packSizeOf(item) : null;
      const whole = (n: number) => (pack ? (q.basis === 'order_increase' ? inWholePacks(n, pack) : Math.min(inWholePacks(n, pack), Math.max(n, q.freeStock))) : n);
      if (!('one' in asked) || input.quantity === undefined || input.quantity === null) {
        quantityStock = whole(needStock);
        quantity = pack ? quantityStock : q.need;
      } else {
        if (!(typeof input.quantity === 'number' && Number.isFinite(input.quantity) && input.quantity > 0)) throw new DomainError(`The quantity is a number of ${q.uom} more than 0`, 422);
        quantity = roundTo(input.quantity, 3);
        quantityStock = (await unitsOf(ctx)).round(quantity * q.perUnit, q.stockUom);
        if (roundTo(quantityStock - whole(needStock), 3) > 0) throw new DomainError(`${where} still needs only ${q.need} ${q.uom} (${needStock} ${q.stockUom}); asked ${quantity} ${q.uom}`, 422);
        if (pack) { quantityStock = whole(quantityStock); quantity = quantityStock; }
      }
      picked.push({ mr, line, q, quantity, quantityStock });
    }
    // What the quote still offers for a quoted line, taken by the lines on it together (an order increase: its rate only)
    for (const rfqLineId of [...new Set(picked.map((p) => p.q.rfqLineId))]) {
      const on = picked.filter((p) => p.q.rfqLineId === rfqLineId && p.q.basis !== 'order_increase');
      if (!on.length) continue;
      const { q } = on[0];
      const taken = roundTo(on.reduce((t, p) => t + p.quantityStock, 0), 3);
      if (roundTo(taken - q.freeStock, 3) > 0) {
        throw new DomainError(on.length === 1
          ? `${q.quoteNumber} offers only ${q.free} ${q.uom} more for this (what ${q.supplierName} was already ordered on it is taken): order that much or less, or ask with a new RFQ`
          : `${q.quoteNumber} offers only ${q.free} ${q.uom} more of ${on[0].line.itemName} (what ${q.supplierName} was already ordered on it is taken); ${on.map((p) => `${p.mr.number} line ${p.line.lineNo}`).join(', ')} need ${roundTo(taken / q.perUnit, 3)} ${q.uom}: make the PO for fewer lines, or ask with a new RFQ`, 409);
      }
    }
    const bases = [...new Set(picked.map((p) => p.q.basis))];
    if (bases.length > 1) throw new DomainError('These MR lines are bought again for different reasons (a re-order after a debit note, an order increase, a cancelled PO): make one PO for each', 422);

    // The quote as it was recorded: its terms, discount and charges, in proportion to the value ordered (the current app)
    const first = picked[0].q;
    const rfq = await this.rfqs.get(ctx, first.rfqId);
    const quote = rfq.quotes.find((x) => x.id === first.quoteId) as (typeof rfq.quotes)[number];
    const quoted = quote.lines.filter((l) => l.quantity > 0 && l.rate > 0).reduce((t, l) => t + l.quantity * l.rate, 0);
    const ordered = picked.reduce((t, p) => t + p.quantity * p.q.rate, 0);
    const share = quoted > 0 ? ordered / quoted : 0;
    const chargeOf = (amount: number) => roundTo(amount * share, 2);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, org.companyId));
    const basis = bases[0];
    const numbers = [...new Set(picked.map((p) => p.mr.number))].join(', ');
    const why = optionalText(input.why, 'Why it is bought again', 300)
      ?? (basis === 'reorder' ? `Re-order after a debit note (${numbers})` : basis === 'order_increase' ? `Order increase (${numbers})` : `Bought again for ${numbers}`);
    const days = Math.max(0, ...picked.map((p) => p.q.deliveryDays ?? 0));
    const id = await this.pos.createFromEarlierQuote(ctx, {
      companyId: org.companyId, plantId: org.plantId, supplierId: first.supplierId, rfqId: first.rfqId, quoteId: first.quoteId, quoteDocId: first.quoteDocId, quoteNumber: first.quoteNumber,
      reason: REASONS[basis], paymentTerms: quote.paymentTerms, isInterState: quote.isInterState, discountPercent: quote.discountPercent,
      freightCharges: chargeOf(quote.freightCharges), packingCharges: chargeOf(quote.packingCharges), otherCharges: chargeOf(quote.otherCharges),
      deliveryDate: addDays(localToday(company.timeZone), days || 7),
      remarks: `${why}: rates from ${first.quoteNumber} on ${first.rfqNumber}, without a new RFQ`,
      lines: picked.map((p) => ({ itemId: p.q.itemId, mrLineId: p.line.id, rfqLineId: p.q.rfqLineId, quantity: p.quantity, uom: p.q.uom, quantityStock: p.quantityStock, rate: p.q.rate, discountPercent: p.q.discountPercent, gstPercent: p.q.gstPercent })),
    });
    // Each MR's flow shows the PO too (its cancel and close wait for it, as for one bought through an RFQ)
    for (const mrId of mrIds) await this.docs.link(ctx, { fromId: mrId, toId: id, relation: 'ordered_as' });
    return this.pos.get(ctx, id);
  }
}
