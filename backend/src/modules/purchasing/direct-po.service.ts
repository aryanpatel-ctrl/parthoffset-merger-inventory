import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, plants, suppliers } from '../../db/schema';
import { idOf, optionalText } from '../../common/fields';
import { unitsOf } from '../masters/unit-views';
import { assertBought } from '../masters/domain/item-types';
import { ItemsService } from '../masters/items.service';
import { ItemTaxService } from '../masters/item-tax.service';
import { ItemPricesService } from '../masters/item-prices.service';
import { directLineValues, mrLineBlock, mrOrderableRefusal, overPlanRefusal } from './domain/direct-po-rules';
import { SettingsService } from '../../core/settings/settings.service';
import { chargesGst } from './domain/landed-cost';
import { purchaseIsInterState } from '../../core/tax/place-of-supply';
import { reservesStock } from '../stock/domain/mr-rules';
import { roundTo } from '../../common/numbers';
import { DEFAULT_PAYMENT_TERMS, DEFAULT_PAYMENT_TERMS_VALUE } from './domain/payment-terms';
import { localToday } from '../../common/local-dates';
import { MrService } from '../stock/mr.service';
import { VendorStockHooks } from '../stock/vendor-stock-hooks';
import { PoService } from './po.service';
import { deliverToChecked } from './deliver-to';
import { paymentTermsChecked, transportModeChecked } from './terms-views';

/** deliveryDate: the line's own (none: the PO's) */
export interface DirectPoLineInput { itemId?: string; mrLineId?: string | null; quantity?: number; uom?: string; rate?: number; gstPercent?: number; discountPercent?: number; deliveryDate?: string | null }
export interface DirectPoInput {
  supplierId?: string;
  /** The MR the PO orders for (every line one of its lines); none: a PO for anything (plantId then says where) */
  mrId?: string | null;
  /**
   * Several MRs of one plant (report 2026-12-01 item 18; ERPNext: a PO from several Material Requests): each line names
   * its MR line (mrLineId); an MR named by a line's MR line is taken too
   */
  mrIds?: string[] | null;
  plantId?: string;
  deliveryDate?: string;
  modeOfTransport?: string | null;
  /** Delivered straight to a tooling vendor, and which count of ours there it adds to (deliver-to.ts); none: our plant */
  deliverToSupplierId?: string | null;
  deliverToKind?: string | null;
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
    private readonly settings: SettingsService,
    private readonly tax: ItemTaxService,
    private readonly prices: ItemPricesService,
    private readonly vendorStock: VendorStockHooks,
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

    // Where it is for: its MRs' company and plant (every MR the same plant), else the plant given
    const givenLines = lines.map((l, i) => (l?.mrLineId ? idOf(l.mrLineId, `MR line of line ${i + 1}`) : null)).filter((x): x is string => !!x);
    const ofLines = givenLines.length ? (await ctx.tx.execute<{ mr_id: string }>(sql`select distinct mr_id from mr_lines where id in ${givenLines}`)).rows.map((r) => r.mr_id) : [];
    const mrIds = [...new Set([...(input.mrId ? [idOf(input.mrId, 'MR')] : []), ...(Array.isArray(input.mrIds) ? input.mrIds.map((m) => idOf(m, 'MR')) : []), ...ofLines])];
    if (mrIds.length > 20) throw new DomainError('A PO orders for at most 20 MRs', 422);
    const mrList: Awaited<ReturnType<MrService['get']>>[] = [];
    // One at a time per MR (a double click, two buyers): the second sees the first PO on order; locked in a fixed order
    for (const id of [...mrIds].sort()) await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    for (const id of mrIds) mrList.push(await this.mrs.get(ctx, id));
    const mr = mrList[0] ?? null;
    let org: { companyId: string; plantId: string };
    if (mr) {
      org = { companyId: mr.companyId, plantId: mr.plantId };
      const other = mrList.find((m) => m.plantId !== mr.plantId || m.companyId !== mr.companyId);
      if (other) throw new DomainError(`${other.number} is for another plant than ${mr.number}: one PO orders for the MRs of one plant`, 422);
    } else {
      const plantId = idOf(input.plantId, 'plant');
      const [p] = await ctx.tx.select({ companyId: plants.companyId, status: plants.status }).from(plants).where(eq(plants.id, plantId)).limit(1);
      if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
      org = { companyId: p.companyId, plantId };
    }
    if (actor) assertCan(actor, 'purchaseOrder_create', org, 'make a PO');
    for (const m of mrList) {
      const refused = mrOrderableRefusal({ number: m.number as string, status: m.status });
      if (refused) throw new DomainError(refused, 422);
    }
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone, stateCode: companies.stateCode }).from(companies).where(eq(companies.id, org.companyId));
    const today = localToday(company.timeZone);
    const deliveryDate = typeof input.deliveryDate === 'string' ? input.deliveryDate.slice(0, 10) : '';
    if (!deliveryDate) throw new DomainError('Expected delivery date is required', 422);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) throw new DomainError(`Expected delivery date is a date (YYYY-MM-DD), not "${input.deliveryDate}"`, 422);
    if (deliveryDate < today) throw new DomainError('Expected delivery date cannot be in the past', 422);
    const modeOfTransport = optionalText(input.modeOfTransport, 'mode of transport');
    // Both from Master › Reasons (Mode of transport, Payment terms), kept as their codes
    const transport = modeOfTransport ? await transportModeChecked(ctx, modeOfTransport) : null;
    const paymentTerms = await paymentTermsChecked(ctx, optionalText(input.paymentTerms, 'payment terms') || (await this.settings.get<string>(ctx, DEFAULT_PAYMENT_TERMS, { companyId: org.companyId, plantId: org.plantId })).value || DEFAULT_PAYMENT_TERMS_VALUE);
    const discountPercent = charge(input.discountPercent, 'Discount');
    if (discountPercent > 100) throw new DomainError('Discount cannot exceed 100%', 422);

    // The lines: each item checked, its quantity in the item's stock unit; against an MR, each one of its lines
    const figures = (await Promise.all(mrList.map((m) => this.mrs.figures(ctx, m.id)))).flat();
    const lineDate = (v: unknown, at: string): string | null => {
      if (v === undefined || v === null || v === '') return null;
      const d = String(v).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new DomainError(`${at}: the delivery date is a date (YYYY-MM-DD), not "${String(v)}"`, 422);
      if (d < today) throw new DomainError(`${at}: the delivery date cannot be in the past`, 422);
      return d;
    };
    const ordered = new Map<string, number>();
    const out = [];
    for (const [i, l] of lines.entries()) {
      const at = `Line ${i + 1}`;
      // A line with no GST takes its item's HSN rate, else its item's own rate, else the set default (owner 2026-11-17: no
      // silent 18%; report 2026-12-01: HSN → item → setting)
      const item = await this.items.get(ctx, idOf(l.itemId, 'item'));
      const units = await unitsOf(ctx);
      const uom = units.of(l.uom || item.stockUom);
      // A line with no rate starts from the buying price list (ERPNext get_price_list_rate: the supplier's own price, else
      // the list's, valid today in the line's unit); none: the rate is asked for, as before
      const listed = l.rate === undefined || l.rate === null || (l.rate as unknown) === ''
        ? await this.prices.buyingRate(ctx, { supplierId, itemId: item.id, uom, date: today, companyId: org.companyId }) : null;
      const v = directLineValues(listed ? { ...l, rate: listed.rate } : l, at, (await this.tax.gstOf(ctx, [item.id], { companyId: org.companyId, plantId: org.plantId }, today)).get(item.id) as number);
      assertBought(item, at);
      if (item.status !== 1) throw new DomainError(`${at}: ${item.name} is inactive`, 422);
      const quantityStock = units.round(await this.items.toStockUnits(ctx, item.id, v.quantity, uom), item.stockUom);
      let mrLineId: string | null = null;
      if (mr) {
        const given = l.mrLineId ? idOf(l.mrLineId, 'MR line') : null;
        const names = mrList.map((m) => m.number).join(', ');
        // Its MR line: the one given, else the only line of that item on the MRs
        const candidates = mrList.flatMap((m) => m.lines.filter((x) => (given ? x.id === given : x.itemId === item.id)).map((x) => ({ m, x })));
        if (!given && candidates.length > 1) throw new DomainError(`"${item.name}" is on more than one line of ${names}: say which MR line this line orders for`, 422);
        const found = candidates[0];
        const owner = found?.m ?? mr;
        const mrLine = found?.x;
        if (given && (!mrLine || mrLine.itemId !== item.id)) throw new DomainError(`"${item.name}" is not the item on that line of ${names} (or that line does not exist). Pick the MR items again.`, 422);
        if (!mrLine) throw new DomainError(`"${item.name}" is not on ${names}; raise an advance purchase MR for it.`, 422);
        const blocked = mrLineBlock(owner.number as string, { itemName: mrLine.itemName, decision: mrLine.decision as never, decisionReason: mrLine.decisionReason, sentForRfqAt: mrLine.sentForRfqAt });
        if (blocked) throw new DomainError(blocked, 422);
        mrLineId = mrLine.id;
        ordered.set(mrLine.id, (ordered.get(mrLine.id) ?? 0) + quantityStock);
      }
      // A supplier that charges no GST (composition, unregistered, overseas) bills 0% on every line (the current app's
      // applyTaxProfile): never the 18% default
      out.push({ itemId: item.id, mrLineId, quantity: roundTo(v.quantity, 3), uom, quantityStock, rate: v.rate, discountPercent: v.discountPercent, gstPercent: chargesGst(supplier.gstRegistrationType) ? v.gstPercent : 0, deliveryDate: lineDate(l.deliveryDate, at) });
    }
    // No more than the RFQ plan leaves to buy, per MR line (several PO lines for one MR line add up)
    for (const m of mrList) {
      for (const [lineId, qty] of ordered) {
        const line = m.lines.find((x) => x.id === lineId);
        if (!line) continue;
        const f = figures.find((x) => x.lineId === lineId)?.figures;
        const refused = overPlanRefusal({
          itemName: line.itemName, mrNumber: m.number as string, unit: line.uom, toRfq: f?.toRfq ?? 0, onOrder: f?.onOrder ?? 0, inRfq: f?.inRfq ?? 0,
          available: f?.available ?? 0, reservesStock: reservesStock(m.mrType as never),
        }, qty);
        if (refused) throw new DomainError(refused, 422);
      }
    }
    const isInterState = purchaseIsInterState(company, { country: supplier.country, stateCode: supplier.stateCode, chargesGst: chargesGst(supplier.gstRegistrationType) });
    const id = await this.pos.createDirect(ctx, {
      ...org, supplierId, mrIds: mrList.map((m) => m.id), paymentTerms, isInterState, discountPercent,
      freightCharges: charge(input.freightCharges, 'Freight charges'), packingCharges: charge(input.packingCharges, 'Packing charges'), otherCharges: charge(input.otherCharges, 'Other charges'),
      deliveryDate, modeOfTransport: transport, ...await deliverToChecked(ctx, this.vendorStock, input, out), remarks: optionalText(input.remarks, 'remarks', 2000), lines: out, source: options.source ?? null,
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
    // A PO from a review too: its cancelled quantity went back to the MR (owner decision 2026-10-30, kept: "cancelled
    // PO need back to MR"), so the amendment needs room in the MR's plan like any other
    for (const l of po.lines.filter((x) => x.mrLineId)) {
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
