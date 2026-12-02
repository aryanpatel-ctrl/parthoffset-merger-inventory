import { DEFAULT_LEAD_DAYS, DEFAULT_LEAD_TIME_DAYS } from '../stock/domain/reorder-rules';
import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, documents, itemUoms, items, poLines, purchaseOrders, suppliers } from '../../db/schema';
import { idOf } from '../../common/fields';
import { ItemsService } from '../masters/items.service';
import { ItemTaxService } from '../masters/item-tax.service';
import { ItemPricesService } from '../masters/item-prices.service';
import { ItemGroupsService } from '../masters/item-groups.service';
import { DirectPoInput, DirectPoService } from './direct-po.service';
import { mrOrderableRefusal } from './domain/direct-po-rules';
import { SettingsService } from '../../core/settings/settings.service';
import { chargesGst } from './domain/landed-cost';
import { roundTo } from '../../common/numbers';
import { DEFAULT_PAYMENT_TERMS, DEFAULT_PAYMENT_TERMS_VALUE, paymentTermsFromText } from './domain/payment-terms';
import { paymentTermsList } from './terms-views';
import { localToday, DEFAULT_TIME_ZONE } from '../../common/local-dates';
import { MrService } from '../stock/mr.service';
import { PoService } from './po.service';

/** How the proposal's supplier was found, stored on the PO as its source (the current app's po.source.kind) */
export type ProposalSource = { kind: 'last_purchase' | 'supplier_master'; ref: string | null };

export interface PoProposalInput {
  mrId?: string;
  /** One item type of the MR (the RFQ list has one waiting row per type); none: every type */
  itemType?: string | null;
  /** Confirm: the fingerprint of the proposal that was shown */
  expected?: string | null;
}

/** Thrown inside the preview's savepoint to roll it back with the answer */
class PreviewRollback<T> extends Error {
  constructor(readonly value: T) { super('preview'); }
}

const ITEM_TYPE = /^[a-z]{2,20}$/;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * "Create PO" on a waiting row of the RFQ list (the current app's createDraftFromMr; SAP: source of supply assigned to
 * the requisition, then converted to a PO): a draft PO for what an MR (one item type) still has to buy, with nothing to
 * fill in first. Owner decision 2026-10-25 (create-po-preview): the button first shows the draft UNSAVED (preview:
 * the same create in a savepoint rolled back, so nothing is written, not even a change document); Confirm creates it
 * with the preview's fingerprint and is refused 409 when the draft would now be different (another PO, a new rate,
 * the supplier's GST details or terms, the MR changed).
 *  - lines: each approved line sent for RFQ with something left to buy (the RFQ plan's toRfq), in the stock unit, or
 *    in the unit it was last bought in; never bought, in Kg when it is bought by the Kg (paper: as the RFQ screen asks it,
 *    owner 2026-11-26)
 *  - supplier: (rate contracts are not on the platform) the supplier these items were last bought from (the most
 *    lines, then the newest PO); else an active supplier set up for the item type in the supplier master (the one
 *    ordered from most recently, else by name)
 *  - rate: the item's last purchase rate (per stock unit), else the item master's rate, else 0; GST: the last
 *    purchase's, else the item master's, else 18%
 *  - delivery: the MR's required date, or a week from today when that has passed; payment terms: the supplier
 *    master's, else Net 30 days (there is no RFQ)
 * The direct PO create then runs (MR lock, the RFQ plan's limit), so a double click makes one PO.
 */
@Injectable()
export class PoProposalService {
  constructor(
    private readonly direct: DirectPoService,
    private readonly mrs: MrService,
    private readonly pos: PoService,
    private readonly items: ItemsService,
    private readonly settings: SettingsService,
    private readonly tax: ItemTaxService,
    private readonly prices: ItemPricesService,
    private readonly groups: ItemGroupsService,
  ) {}

  /** The draft as it would be made now: the direct PO's input, the supplier and why, the fingerprint; nothing written */
  async propose(ctx: Ctx, actor: Principal | undefined, input: PoProposalInput) {
    const mr = await this.mrs.get(ctx, idOf(input.mrId, 'material requisition'));
    if (actor) assertCan(actor, 'purchaseOrder_create', { companyId: mr.companyId, plantId: mr.plantId }, 'make a PO');
    const itemType = typeof input.itemType === 'string' && ITEM_TYPE.test(input.itemType) ? input.itemType : null;
    const label = itemType ? ` (${itemType})` : '';
    const refused = mrOrderableRefusal({ number: mr.number as string, status: mr.status });
    if (refused) throw new DomainError(refused, 422);
    if (mr.status !== 'approved') throw new DomainError(`${mr.number} is ${String(mr.status).replace(/_/g, ' ')}; only an approved MR can be ordered.`, 422);
    const figures = await this.mrs.figures(ctx, mr.id);
    const master = new Map((await ctx.tx.select({ id: items.id, itemType: items.itemType, rate: items.rate, rateUom: items.rateUom, purchaseUom: items.purchaseUom })
      .from(items).where(inArray(items.id, [...new Set(mr.lines.map((l) => l.itemId))]))).map((r) => [r.id, r]));
    const wanted = mr.lines
      .map((l) => ({ l, toRfq: figures.find((f) => f.lineId === l.id)?.figures.toRfq ?? 0, m: master.get(l.itemId) }))
      .filter((x) => x.l.decision === 'approved' && x.l.sentForRfqAt && x.toRfq > 0 && (!itemType || x.m?.itemType === itemType));
    if (!wanted.length) throw new DomainError(`${mr.number}${label} has nothing left to buy: it is in stock, in an RFQ or already ordered.`, 422);
    const types = [...new Set(wanted.map((x) => x.m?.itemType ?? 'other'))];

    // The newest purchase of each item (a PO sent or later, not cancelled or deleted, a rate above 0)
    const last = new Map<string, { supplierId: string; poNumber: string; at: number; ratePerStock: number; gstPercent: number; uom: string }>();
    const bought = await ctx.tx.select({
      itemId: poLines.itemId, rate: poLines.rate, quantity: poLines.quantity, quantityStock: poLines.quantityStock, gstPercent: poLines.gstPercent, uom: poLines.uom,
      supplierId: purchaseOrders.supplierId, number: documents.number, sentAt: purchaseOrders.sentAt, createdAt: purchaseOrders.createdAt,
    }).from(poLines).innerJoin(purchaseOrders, eq(purchaseOrders.id, poLines.poId)).innerJoin(documents, eq(documents.id, purchaseOrders.id))
      .where(and(inArray(poLines.itemId, wanted.map((x) => x.l.itemId)), notInArray(documents.status, ['draft', 'cancelled']), isNull(purchaseOrders.deletedAt), sql`${poLines.rate} > 0`))
      .orderBy(desc(sql`coalesce(${purchaseOrders.sentAt}, ${purchaseOrders.createdAt})`)).limit(500);
    for (const b of bought) {
      if (last.has(b.itemId) || !(Number(b.quantityStock) > 0)) continue;
      last.set(b.itemId, {
        supplierId: b.supplierId, poNumber: b.number ?? '', at: (b.sentAt ?? b.createdAt).getTime(),
        ratePerStock: roundTo(Number(b.rate) * Number(b.quantity) / Number(b.quantityStock), 4), gstPercent: Number(b.gstPercent), uom: b.uom,
      });
    }

    // 1. The supplier these items were last bought from (the most lines, then the newest order), active
    let supplier: { id: string; name: string } | null = null;
    let reason = '';
    let source: ProposalSource | null = null;
    const votes = new Map<string, { n: number; at: number; poNumber: string }>();
    for (const x of wanted) {
      const p = last.get(x.l.itemId);
      if (!p) continue;
      const v = votes.get(p.supplierId) ?? { n: 0, at: 0, poNumber: p.poNumber };
      v.n += 1;
      if (p.at > v.at) { v.at = p.at; v.poNumber = p.poNumber; }
      votes.set(p.supplierId, v);
    }
    const voted = votes.size ? await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(and(inArray(suppliers.id, [...votes.keys()]), eq(suppliers.status, 1))) : [];
    const [top] = voted.map((s) => ({ s, v: votes.get(s.id) as { n: number; at: number; poNumber: string } })).sort((a, b) => b.v.n - a.v.n || b.v.at - a.v.at);
    if (top) { supplier = top.s; reason = `last bought from them (${top.v.poNumber})`; source = { kind: 'last_purchase', ref: top.v.poNumber }; }

    // 2. The items' group's default supplier for the company (ERPNext Item Group Defaults: default_supplier), the one
    // most of the lines' groups name, active
    if (!supplier) {
      const named = new Map<string, number>();
      for (const x of wanted) {
        const d = await this.groups.defaultsFor(ctx, x.l.itemId, mr.companyId);
        if (d?.defaultSupplierId) named.set(d.defaultSupplierId, (named.get(d.defaultSupplierId) ?? 0) + 1);
      }
      const active = named.size ? await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(and(inArray(suppliers.id, [...named.keys()]), eq(suppliers.status, 1))) : [];
      const [best] = active.sort((a, b) => (named.get(b.id) ?? 0) - (named.get(a.id) ?? 0) || a.name.localeCompare(b.name));
      if (best) { supplier = best; reason = 'the default supplier of the items\' group (Master › Item Group)'; source = { kind: 'supplier_master', ref: null }; }
    }

    // 3. A supplier set up for this item type: the one ordered from most recently, else by name
    if (!supplier) {
      const candidates = await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers)
        .where(and(eq(suppliers.status, 1), sql`${suppliers.itemTypes} && array[${sql.join(types.map((t) => sql`${t}`), sql`, `)}]::text[]`)).orderBy(suppliers.name);
      if (candidates.length) {
        const [latest] = await ctx.tx.select({ supplierId: purchaseOrders.supplierId }).from(purchaseOrders).innerJoin(documents, eq(documents.id, purchaseOrders.id))
          .where(and(inArray(purchaseOrders.supplierId, candidates.map((c) => c.id)), isNull(purchaseOrders.deletedAt), sql`${documents.status} <> 'cancelled'`))
          .orderBy(desc(purchaseOrders.createdAt)).limit(1);
        supplier = candidates.find((c) => c.id === latest?.supplierId) ?? candidates[0];
        reason = `set up for ${types.join(', ')} in the supplier master`;
        source = { kind: 'supplier_master', ref: null };
      }
    }
    if (!supplier || !source) {
      throw new DomainError(`No supplier found for ${types.join(', ')}: no rate contract, no earlier purchase and no supplier set up for it in the supplier master. Add the item type to a supplier, or use Create RFQ.`, 422);
    }

    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, mr.companyId));
    const today = localToday(company?.timeZone ?? DEFAULT_TIME_ZONE);
    const required = mr.requiredBy ? String(mr.requiredBy).slice(0, 10) : null;
    // No required date: the supplier's usual days (the setting stock.default_lead_days)
    const leadDays = (await this.settings.get<number>(ctx, DEFAULT_LEAD_DAYS, { companyId: mr.companyId, plantId: mr.plantId })).value ?? DEFAULT_LEAD_TIME_DAYS;
    const deliveryDate = required && required >= today ? required : addDays(today, leadDays);
    // The supplier master as it is now: what the draft is taxed on, and (no RFQ here) the terms agreed with them
    const [full] = await ctx.tx.select({ gstin: suppliers.gstin, stateCode: suppliers.stateCode, country: suppliers.country, paymentTerms: suppliers.paymentTerms, gstRegistrationType: suppliers.gstRegistrationType }).from(suppliers).where(eq(suppliers.id, supplier.id));
    // Terms typed before the list ("90", "Net 30") read as its code too
    const ownTerms = full?.paymentTerms ? paymentTermsFromText(full.paymentTerms, await paymentTermsList(ctx, { all: true })) : null;
    const paymentTerms = ownTerms ?? ((await this.settings.get<string>(ctx, DEFAULT_PAYMENT_TERMS, { companyId: mr.companyId, plantId: mr.plantId })).value || DEFAULT_PAYMENT_TERMS_VALUE);
    // Each item's Kg (its stock units in one Kg), when it is bought by the Kg
    const kgOf = new Map((await ctx.tx.select({ itemId: itemUoms.itemId, factor: itemUoms.factor }).from(itemUoms)
      .where(and(inArray(itemUoms.itemId, wanted.map((x) => x.l.itemId)), eq(itemUoms.uom, 'Kg')))).map((r) => [r.itemId, Number(r.factor)]));
    const lines = [];
    // A line's GST when it was never bought: its item's HSN rate, else its own rate, else the setting (report 2026-12-01)
    const gstOf = await this.tax.gstOf(ctx, wanted.map((x) => x.l.itemId), { companyId: mr.companyId, plantId: mr.plantId });
    for (const x of wanted) {
      const p = last.get(x.l.itemId);
      let rate = p?.ratePerStock ?? 0;
      if (!p && x.m?.rate !== null && x.m?.rate !== undefined && Number(x.m.rate) > 0) {
        const perRateUnit = x.m.rateUom ? await this.items.toStockUnits(ctx, x.l.itemId, 1, x.m.rateUom).catch(() => 1) : 1;
        rate = roundTo(Number(x.m.rate) / (perRateUnit || 1), 4);
      }
      // A supplier that charges no GST bills 0% (the current app's applyTaxProfile)
      const gstPercent = !chargesGst(full?.gstRegistrationType) ? 0 : p ? p.gstPercent : gstOf.get(x.l.itemId) as number;
      // In the unit it was last bought in; never bought, in the unit the item is bought in (its purchase unit, report
      // 2026-12-01), else by the Kg when the item is (owner 2026-11-26: paper went by the Kg through an RFQ and in Sheets
      // here), as the RFQ screen opens it. The sheets it comes to stay the MR's
      const buyIn = !p && x.m?.purchaseUom && x.m.purchaseUom !== x.l.uom ? x.m.purchaseUom : null;
      const per = buyIn ? await this.items.toStockUnits(ctx, x.l.itemId, 1, buyIn).catch(() => null) : null;
      const kg = kgOf.get(x.l.itemId);
      const line = buyIn && per ? { quantity: roundTo(x.toRfq / per, 3), uom: buyIn, rate: roundTo(rate * per, 4) }
        : kg && x.l.uom !== 'Kg' && (p ? p.uom === 'Kg' : !x.m?.purchaseUom) ? { quantity: roundTo(x.toRfq / kg, 3), uom: 'Kg', rate: roundTo(rate * kg, 4) }
        : { quantity: roundTo(x.toRfq, 3), uom: x.l.uom as string, rate };
      // The buying price list first (ERPNext get_price_list_rate: the last purchase only when the list has none)
      const listed = await this.prices.buyingRate(ctx, { supplierId: supplier.id, itemId: x.l.itemId, uom: line.uom, date: today, companyId: mr.companyId });
      lines.push({ itemId: x.l.itemId, mrLineId: x.l.id, ...line, rate: listed ? listed.rate : line.rate, gstPercent });
    }
    const draft: DirectPoInput = {
      supplierId: supplier.id, mrId: mr.id, deliveryDate, paymentTerms,
      remarks: `Draft from ${mr.number} (Create PO on the RFQ list). Supplier: ${reason}.`, lines,
    };
    const fingerprint = createHash('sha1').update(JSON.stringify([
      supplier.id, [full?.gstin ?? '', full?.stateCode ?? '', full?.country ?? '', full?.gstRegistrationType ?? '', paymentTerms],
      lines.map((l) => [l.mrLineId, l.itemId, l.quantity, l.uom, l.rate, l.gstPercent]),
    ])).digest('hex').slice(0, 16);
    return { mr: { id: mr.id, number: mr.number as string }, label, supplier, reason, source, draft, fingerprint };
  }

  /**
   * The draft shown unsaved: the create runs in a savepoint and is rolled back once `read` has looked at it (the PO
   * as the caller shows it), so nothing stays, not even its change documents
   */
  async preview<T>(ctx: Ctx, actor: Principal | undefined, input: PoProposalInput, read: (ctx: Ctx, po: Awaited<ReturnType<PoService['get']>>) => Promise<T>) {
    const proposal = await this.propose(ctx, actor, input);
    try {
      await ctx.tx.transaction(async (tx) => {
        const inner: Ctx = { ...ctx, tx: tx as unknown as Ctx['tx'] };
        const po = await this.direct.create(inner, actor, proposal.draft, { source: proposal.source });
        throw new PreviewRollback(await read(inner, po));
      });
    } catch (e) {
      if (e instanceof PreviewRollback) return { po: e.value as T, supplierName: proposal.supplier.name, supplierReason: proposal.reason, fingerprint: proposal.fingerprint };
      throw e;
    }
    throw new Error('unreachable');
  }

  /** Confirm: the draft PO made, only when it is the one shown (its fingerprint); one at a time per MR */
  async create(ctx: Ctx, actor: Principal | undefined, input: PoProposalInput) {
    const mrId = idOf(input.mrId, 'material requisition');
    // One at a time per MR (a double click, two buyers): the second sees the first PO on order
    await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
    const expected = typeof input.expected === 'string' && /^[0-9a-f]{16}$/.test(input.expected) ? input.expected : null;
    const proposal = await this.propose(ctx, actor, input);
    if (!expected) throw new DomainError(`Open the draft for ${proposal.mr.number}${proposal.label} first (Create PO shows it unsaved), then confirm it.`, 422);
    if (expected !== proposal.fingerprint) {
      throw new DomainError(`The draft for ${proposal.mr.number}${proposal.label} has changed since you opened it (supplier, its GST details or payment terms, quantities or rates). Look at it again, then confirm.`, 409);
    }
    const po = await this.direct.create(ctx, actor, proposal.draft, { source: proposal.source });
    return { po, supplierName: proposal.supplier.name, supplierReason: proposal.reason, fingerprint: proposal.fingerprint };
  }
}
