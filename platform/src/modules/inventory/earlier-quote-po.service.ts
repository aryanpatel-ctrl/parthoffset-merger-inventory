import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, materialRequisitions, mrLines } from '../../db/schema';
import { idOf } from '../masters/domain/fields';
import { UNITS } from '../masters/domain/units';
import { addDays } from './domain/batch-rules';
import { roundTo } from './domain/movement-types';
import { localToday } from './domain/posting-date';
import { MrService } from './mr.service';
import { PoService } from './po.service';
import { RfqService } from './rfq.service';

export interface EarlierQuotePoInput { mrLineId?: unknown; quoteId?: unknown; quantity?: unknown }

/** Why it is bought again, kept as the PO's source reason (the current app's source.reason) */
const REASONS = { this_line: null, reorder: 'debit_note', order_increase: 'order_increase' } as const;

/**
 * A PO straight from an earlier quote (owner decision 2026-10-31; the current app's "Create PO from the earlier quotes",
 * POST /inventory/purchase-order/from-old-quote): for what an MR line still needs, a draft PO to the supplier of one of
 * its earlier quotes (RfqService.earlierQuoteOptions: the line's own RFQs, a re-order's original line, an order
 * increase's main MR line), without a new RFQ. The quote's unit, rate, discount and GST and its RFQ's payment terms,
 * locked; its charges for the part ordered (as the current app: by the value ordered of the value quoted); delivery
 * by today + the quote's delivery days (7 when it gives none), changeable on the draft; the MR line's need at most and,
 * except for an order increase, no more than the quote still offers. Refused for a quote that expired, one from a
 * supplier settled by debit note for this need, or a supplier now inactive. The PO then goes as any other: numbered
 * when sent, held, received. Its right: purchaseOrder_create (the current app's) for the MR's plant
 */
@Injectable()
export class EarlierQuotePoService {
  constructor(
    private readonly docs: DocumentService,
    private readonly mrs: MrService,
    private readonly rfqs: RfqService,
    private readonly pos: PoService,
  ) {}

  async create(ctx: Ctx, actor: Principal | undefined, input: EarlierQuotePoInput) {
    const mrLineId = idOf(input.mrLineId, 'MR line');
    const quoteId = idOf(input.quoteId, 'earlier quote');
    const [row] = await ctx.tx.select({ mrId: mrLines.mrId, companyId: materialRequisitions.companyId, plantId: materialRequisitions.plantId }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.id, mrLineId)).limit(1);
    if (!row) throw new DomainError('MR line not found', 404);
    if (actor) assertCan(actor, 'purchaseOrder_create', { companyId: row.companyId, plantId: row.plantId }, 'make a PO');
    // One at a time per MR (a double click, two buyers): the second sees the first PO's quantity on order
    await ctx.tx.execute(sql`select id from documents where id = ${row.mrId} for update`);
    const mr = await this.mrs.get(ctx, row.mrId);
    const line = mr.lines.find((l) => l.id === mrLineId) as (typeof mr.lines)[number];
    const where = `${mr.number} line ${line.lineNo}`;
    if (mr.status !== 'approved' || line.decision !== 'approved') throw new DomainError(`${where} is not approved`, 409);
    if (!line.sentForRfqAt) throw new DomainError(`${where} has not been sent for RFQ by the approver`, 409);

    const { needStock, options } = await this.rfqs.earlierQuoteOptions(ctx, mrLineId);
    const q = options.find((o) => o.quoteId === quoteId);
    if (!q) throw new DomainError(`That quote is not one of the earlier quotes for ${where} (a supplier's current quote on an RFQ that asked for it)`, 422);
    if (q.debited) throw new DomainError(`${q.supplierName}'s goods for ${where} were settled by a debit note: its quote ${q.quoteNumber} is not offered again`, 422);
    if (q.expired) throw new DomainError(`${q.quoteNumber} expired on ${q.validUntil}: ask for fresh prices with a new RFQ`, 422);
    if (!q.supplierActive) throw new DomainError(`${q.supplierName} is inactive: a PO can't be made for them`, 422);
    if (!(needStock > 0)) throw new DomainError(`Nothing is left to buy for ${where}: it is in stock, in an RFQ or already ordered`, 409);

    // In the quote's unit; the line's need at most (the quote's unit converted to the stock unit)
    let quantity: number;
    let quantityStock: number;
    if (input.quantity === undefined || input.quantity === null) {
      quantityStock = needStock;
      quantity = q.need;
    } else {
      if (!(typeof input.quantity === 'number' && Number.isFinite(input.quantity) && input.quantity > 0)) throw new DomainError(`The quantity is a number of ${q.uom} more than 0`, 422);
      quantity = roundTo(input.quantity, 3);
      quantityStock = roundTo(quantity * q.perUnit, UNITS[q.stockUom].decimals);
      if (roundTo(quantityStock - needStock, 3) > 0) throw new DomainError(`${where} still needs only ${q.need} ${q.uom} (${needStock} ${q.stockUom}); asked ${quantity} ${q.uom}`, 422);
    }
    if (q.basis !== 'order_increase' && roundTo(quantityStock - q.freeStock, 3) > 0) {
      throw new DomainError(`${q.quoteNumber} offers only ${q.free} ${q.uom} more for this (what ${q.supplierName} was already ordered on it is taken): order that much or less, or ask with a new RFQ`, 409);
    }

    // The quote as it was recorded: its terms, discount and charges, in proportion to the value ordered (the current app)
    const rfq = await this.rfqs.get(ctx, q.rfqId);
    const quote = rfq.quotes.find((x) => x.id === q.quoteId) as (typeof rfq.quotes)[number];
    const quoted = quote.lines.filter((l) => l.quantity > 0 && l.rate > 0).reduce((t, l) => t + l.quantity * l.rate, 0);
    const share = quoted > 0 ? (quantity * q.rate) / quoted : 0;
    const chargeOf = (amount: number) => roundTo(amount * share, 2);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, mr.companyId));
    const reason = REASONS[q.basis];
    const why = q.basis === 'reorder' ? `Re-order after a debit note (${mr.number})` : q.basis === 'order_increase' ? `Order increase (${mr.number})` : `Bought again for ${mr.number}`;
    const id = await this.pos.createFromEarlierQuote(ctx, {
      companyId: mr.companyId, plantId: mr.plantId, supplierId: q.supplierId, rfqId: q.rfqId, quoteId: q.quoteId, quoteDocId: q.quoteDocId, quoteNumber: q.quoteNumber, reason,
      paymentTerms: quote.paymentTerms, isInterState: quote.isInterState, discountPercent: quote.discountPercent,
      freightCharges: chargeOf(quote.freightCharges), packingCharges: chargeOf(quote.packingCharges), otherCharges: chargeOf(quote.otherCharges),
      deliveryDate: addDays(localToday(company.timeZone), q.deliveryDays || 7),
      remarks: `${why}: rates from ${q.quoteNumber} on ${q.rfqNumber}, without a new RFQ`,
      line: { itemId: q.itemId, mrLineId, rfqLineId: q.rfqLineId, quantity, uom: q.uom, quantityStock, rate: q.rate, discountPercent: q.discountPercent, gstPercent: q.gstPercent },
    });
    // The MR's flow shows the PO too (its cancel and close wait for it, as for one bought through an RFQ)
    await this.docs.link(ctx, { fromId: mr.id, toId: id, relation: 'ordered_as' });
    return this.pos.get(ctx, id);
  }
}
