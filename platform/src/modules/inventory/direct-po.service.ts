import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, plants, suppliers } from '../../db/schema';
import { idOf, optionalText } from '../masters/domain/fields';
import { UNITS, unitOf } from '../masters/domain/units';
import { ItemsService } from '../masters/items.service';
import { directLineValues, mrLineBlock, mrOrderableRefusal, overPlanRefusal } from './domain/direct-po-rules';
import { chargesGst } from './domain/landed-cost';
import { reservesStock } from './domain/mr-rules';
import { roundTo } from './domain/movement-types';
import { paymentTermsOf } from './domain/payment-terms';
import { localToday } from './domain/posting-date';
import { MrService } from './mr.service';
import { awardOrderedSql } from './procurement-quantities.service';
import { PoService, TRANSPORT_MODES } from './po.service';

export interface DirectPoLineInput { itemId?: string; mrLineId?: string | null; quantity?: number; uom?: string; rate?: number; gstPercent?: number; discountPercent?: number }
export interface DirectPoInput {
  supplierId?: string;
  /** The MR the PO orders for (every line one of its lines); none: a PO for anything (plantId then says where) */
  mrId?: string | null;
  plantId?: string;
  deliveryDate?: string;
  modeOfTransport?: string | null;
  paymentTerms?: string;
  discountPercent?: number;
  freightCharges?: number;
  packingCharges?: number;
  otherCharges?: number;
  remarks?: string | null;
  lines?: DirectPoLineInput[];
}

const charge = (v: unknown, what: string): number => {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new DomainError(`${what} cannot be negative`, 422);
  return n;
};

/**
 * Direct POs (owner rule 2026-10-15, the current app's PO form): a draft PO without an RFQ, its supplier, lines,
 * rates and terms typed by the buyer (purchaseOrder_create). Against an MR it orders only that MR's lines, approved
 * and sent for RFQ, and no more than the RFQ plan leaves to buy (domain/direct-po-rules.ts); without an MR it orders
 * anything. Numbered when it is sent, as every PO.
 */
@Injectable()
export class DirectPoService {
  constructor(
    private readonly pos: PoService,
    private readonly mrs: MrService,
    private readonly items: ItemsService,
  ) {}

  /**
   * options.source: how the supplier was found when the server proposed the draft (PoProposalService: the last
   * purchase / the supplier master), else the buyer's own (direct)
   */
  async create(ctx: Ctx, actor: Principal | undefined, input: DirectPoInput, options: { source?: { kind: 'last_purchase' | 'supplier_master'; ref: string | null } | null } = {}) {
    const supplierId = idOf(input.supplierId, 'supplier');
    const [supplier] = await ctx.tx.select({ id: suppliers.id, name: suppliers.name, status: suppliers.status, country: suppliers.country, stateCode: suppliers.stateCode, gstRegistrationType: suppliers.gstRegistrationType }).from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
    if (!supplier) throw new DomainError('Supplier not found', 404);
    if (supplier.status !== 1) throw new DomainError(`${supplier.name} is inactive: a PO can't be made for them`, 422);
    const lines = Array.isArray(input.lines) ? input.lines : [];
    if (!lines.length) throw new DomainError('At least one item is required', 422);
    if (lines.length > 500) throw new DomainError('A PO has at most 500 lines', 422);

    // Where it is for: the MR's company and plant, else the plant given
    const mrId = input.mrId ? idOf(input.mrId, 'MR') : null;
    let mr: Awaited<ReturnType<MrService['get']>> | null = null;
    let org: { companyId: string; plantId: string };
    if (mrId) {
      // One at a time per MR (a double click, two buyers): the second sees the first PO on order
      await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
      mr = await this.mrs.get(ctx, mrId);
      org = { companyId: mr.companyId, plantId: mr.plantId };
    } else {
      const plantId = idOf(input.plantId, 'plant');
      const [p] = await ctx.tx.select({ companyId: plants.companyId, status: plants.status }).from(plants).where(eq(plants.id, plantId)).limit(1);
      if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
      org = { companyId: p.companyId, plantId };
    }
    if (actor) assertCan(actor, 'purchaseOrder_create', org, 'make a PO');
    if (mr) {
      const refused = mrOrderableRefusal({ number: mr.number as string, status: mr.status });
      if (refused) throw new DomainError(refused, 422);
    }
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone, stateCode: companies.stateCode }).from(companies).where(eq(companies.id, org.companyId));
    const today = localToday(company.timeZone);
    const deliveryDate = typeof input.deliveryDate === 'string' ? input.deliveryDate.slice(0, 10) : '';
    if (!deliveryDate) throw new DomainError('Expected delivery date is required', 422);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) throw new DomainError(`Expected delivery date is a date (YYYY-MM-DD), not "${input.deliveryDate}"`, 422);
    if (deliveryDate < today) throw new DomainError('Expected delivery date cannot be in the past', 422);
    const modeOfTransport = optionalText(input.modeOfTransport, 'mode of transport');
    if (modeOfTransport && !TRANSPORT_MODES.includes(modeOfTransport)) throw new DomainError(`Mode of transport is one of: ${TRANSPORT_MODES.join(', ')}`, 422);
    const paymentTerms = paymentTermsOf(optionalText(input.paymentTerms, 'payment terms') || 'net_30');
    const discountPercent = charge(input.discountPercent, 'Discount');
    if (discountPercent > 100) throw new DomainError('Discount cannot exceed 100%', 422);

    // The lines: each item checked, its quantity in the item's stock unit; against an MR, each one of its lines
    const figures = mr ? await this.mrs.figures(ctx, mr.id) : [];
    const ordered = new Map<string, number>();
    const out = [];
    for (const [i, l] of lines.entries()) {
      const at = `Line ${i + 1}`;
      const v = directLineValues(l, at);
      const item = await this.items.get(ctx, idOf(l.itemId, 'item'));
      if (item.status !== 1) throw new DomainError(`${at}: ${item.name} is inactive`, 422);
      const uom = unitOf(l.uom || item.stockUom);
      const quantityStock = roundTo(await this.items.toStockUnits(ctx, item.id, v.quantity, uom), UNITS[item.stockUom].decimals);
      let mrLineId: string | null = null;
      if (mr) {
        const given = l.mrLineId ? idOf(l.mrLineId, 'MR line') : null;
        const mrLine = given ? mr.lines.find((m) => m.id === given) : mr.lines.find((m) => m.itemId === item.id);
        if (given && (!mrLine || mrLine.itemId !== item.id)) throw new DomainError(`"${item.name}" is not the item on that line of ${mr.number} (or that line does not exist). Pick the MR items again.`, 422);
        if (!mrLine) throw new DomainError(`"${item.name}" is not on ${mr.number}; raise an advance purchase MR for it.`, 422);
        const blocked = mrLineBlock(mr.number as string, { itemName: mrLine.itemName, decision: mrLine.decision as never, decisionReason: mrLine.decisionReason, sentForRfqAt: mrLine.sentForRfqAt });
        if (blocked) throw new DomainError(blocked, 422);
        mrLineId = mrLine.id;
        ordered.set(mrLine.id, (ordered.get(mrLine.id) ?? 0) + quantityStock);
      }
      // A supplier that charges no GST (composition, unregistered, overseas) bills 0% on every line (the current app's
      // applyTaxProfile): never the 18% default
      out.push({ itemId: item.id, mrLineId, quantity: roundTo(v.quantity, 3), uom, quantityStock, rate: v.rate, discountPercent: v.discountPercent, gstPercent: chargesGst(supplier.gstRegistrationType) ? v.gstPercent : 0 });
    }
    // No more than the RFQ plan leaves to buy, per MR line (several PO lines for one MR line add up)
    if (mr) {
      for (const [lineId, qty] of ordered) {
        const line = mr.lines.find((m) => m.id === lineId) as (typeof mr.lines)[number];
        const f = figures.find((x) => x.lineId === lineId)?.figures;
        const refused = overPlanRefusal({
          itemName: line.itemName, mrNumber: mr.number as string, unit: line.uom, toRfq: f?.toRfq ?? 0, onOrder: f?.onOrder ?? 0, inRfq: f?.inRfq ?? 0,
          available: f?.available ?? 0, reservesStock: reservesStock(mr.mrType as never),
        }, qty);
        if (refused) throw new DomainError(refused, 422);
      }
    }
    const isInterState = supplier.country !== 'India' || (!!company.stateCode && !!supplier.stateCode && company.stateCode !== supplier.stateCode);
    const id = await this.pos.createDirect(ctx, {
      ...org, supplierId, mrId: mr?.id ?? null, paymentTerms, isInterState, discountPercent,
      freightCharges: charge(input.freightCharges, 'Freight charges'), packingCharges: charge(input.packingCharges, 'Packing charges'), otherCharges: charge(input.otherCharges, 'Other charges'),
      deliveryDate, modeOfTransport, remarks: optionalText(input.remarks, 'remarks', 2000), lines: out, source: options.source ?? null,
    });
    return this.pos.get(ctx, id);
  }

  /**
   * A cancelled PO amended (the current app's Amend: a new draft linked back): its copy as a new draft, every MR line
   * it orders still within what the RFQ plan leaves to buy (its quantities went back to the MR when it was cancelled);
   * a draft deleted is not amended. purchaseOrder_create at its plant
   */
  async amend(ctx: Ctx, actor: Principal | undefined, poId: string) {
    const po = await this.pos.get(ctx, poId);
    if (actor) assertCan(actor, 'purchaseOrder_create', { companyId: po.companyId, plantId: po.plantId }, 'make a PO');
    if (po.status !== 'cancelled' || po.deletedAt) throw new DomainError(`${po.label} is ${po.deletedAt ? 'deleted' : po.status.replace(/_/g, ' ')}: only a cancelled PO is amended`, 422);
    // Amended once (the current app's assertAmendable): an amendment not itself deleted
    const [earlier] = (await ctx.tx.execute<{ number: string | null }>(sql`
      select d.number from document_links k join documents d on d.id = k.to_id join purchase_orders p on p.id = d.id
      where k.from_id = ${poId} and k.relation = 'amended_as' and p.deleted_at is null limit 1`)).rows;
    if (earlier) throw new DomainError(`${po.label} was already amended as ${earlier.number ?? 'a draft PO'}.`, 409);
    const byMr = new Map<string, Map<string, number>>();
    // A PO from a review (S5c): its quantity stayed with the review when it was cancelled (released); the amendment
    // takes back exactly that (the current app's releasedAwardsFor), so it needs no room in the MR's plan for it
    const released = new Map<string, number>();
    if (po.reviewId) {
      const rows = (await ctx.tx.execute<{ rfq_line_id: string; q: string }>(sql`
        select a.rfq_line_id, greatest(0, a.quantity - ${awardOrderedSql('a')}) as q from review_awards a
        where a.review_id = ${po.reviewId} and a.supplier_id = ${po.supplierId}`)).rows;
      for (const r of rows) released.set(r.rfq_line_id, Number(r.q));
    }
    for (const l of po.lines.filter((x) => x.mrLineId)) {
      if (l.rfqLineId && released.has(l.rfqLineId)) {
        const left = released.get(l.rfqLineId) as number;
        if (l.quantityStock > left + 1e-6) throw new DomainError(`"${l.itemName}" of ${po.label} is no longer open on its quotation review: since the cancel it was given to another quotation, or released to a new RFQ. ${po.label} cannot be amended; order it through the review or a new RFQ.`, 422);
        released.set(l.rfqLineId, left - l.quantityStock);
        continue;
      }
      const [row] = await ctx.tx.execute<{ mr_id: string }>(sql`select mr_id from mr_lines where id = ${l.mrLineId}`).then((r) => r.rows);
      if (!row) continue;
      const per = byMr.get(row.mr_id) ?? new Map<string, number>();
      per.set(l.mrLineId as string, (per.get(l.mrLineId as string) ?? 0) + l.quantityStock);
      byMr.set(row.mr_id, per);
    }
    for (const [mrId, per] of byMr) {
      await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
      const mr = await this.mrs.get(ctx, mrId);
      const figures = await this.mrs.figures(ctx, mrId);
      for (const [lineId, qty] of per) {
        const line = mr.lines.find((m) => m.id === lineId);
        const f = figures.find((x) => x.lineId === lineId)?.figures;
        if (!line) continue;
        const refused = overPlanRefusal({ itemName: line.itemName, mrNumber: mr.number as string, unit: line.uom, toRfq: f?.toRfq ?? 0, onOrder: f?.onOrder ?? 0, inRfq: f?.inRfq ?? 0, available: f?.available ?? 0, reservesStock: reservesStock(mr.mrType as never) }, qty);
        if (refused) throw new DomainError(refused, 422);
      }
    }
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, po.companyId));
    const ahead = po.deliveryDate && po.deliveryDate >= localToday(company.timeZone) ? po.deliveryDate : null;
    return this.pos.get(ctx, await this.pos.createCopy(ctx, po, ahead));
  }
}
