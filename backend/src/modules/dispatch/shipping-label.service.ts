import { SettingsService } from '../../core/settings/settings.service';
import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { clients, companies, plants, products, shippingLabels } from '../../db/schema';
import { idOf, optionalText } from '../../common/fields';
import { DispatchService, Scope } from './dispatch.service';
import { addressLine, checkLabel, LABEL_LAYOUT_SETTING, labelBoxes, labelLayoutOf, LabelLayoutSetting, LabelInput, shipperSizeText, weightText } from './domain/shipping-label-rules';
import { renderShippingLabels } from './shipping-label-pdf';

/** Change documents of shipping labels (not a numbered document: a print record, as the current app's) */
export const SHIPPING_LABEL = 'SHIPPING_LABEL';
const ACTIVE = 1;
const DELETED = 2;
const FIELDS = ['companyName', 'senderCompanyName', 'contact', 'productName', 'packing', 'quantity', 'nos', 'bundle', 'shipperDimension', 'netWt', 'grossWt', 'shippingAddress',
  'deliveryAtType', 'consigneeName', 'consigneeAddress', 'consigneeGst', 'billingAddress', 'totalBoxes', 'partialShipperHandling'] as const;

export interface ShippingLabelInput extends LabelInput {
  plantId?: string;
  /** The receiver's client and the product (owner 2026-11-21: kept by id beside the printed names) */
  clientId?: string | null;
  productId?: string | null;
  /** Filled from this line of a dispatched dispatch (its client, ship-to address, product, batch and pieces) */
  dispatchLineId?: string;
  reason?: string;
}

const given = (input: object) => Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<LabelInput>;

/**
 * Shipping labels (the current app's Shipping Label): typed, or filled from a dispatched dispatch's line and then
 * typed; the sender is the plant's company and address unless typed. Edited and deleted (kept, read-only, as the
 * current app's deleted tab), each change recorded. The print data (each box's quantity and packing, the layout) is
 * what the PDF renders.
 */
@Injectable()
export class ShippingLabelService {
  constructor(
    private readonly audit: AuditService,
    private readonly dispatches: DispatchService,
    private readonly settings: SettingsService,
  ) {}

  private async plant(ctx: Ctx, plantId: string) {
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, address: plants.address, company: companies.name, legalName: companies.legalName })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p) throw new DomainError('Plant not found', 404);
    return p;
  }

  /**
   * Where a new label is (its plant: the dispatch's, or given) and what it starts from. `authorize`: the caller's
   * right for that plant, checked before anything of the dispatch is said
   */
  /** The pieces of this dispatched line already on labels made for it (`except`: the label being edited) */
  private async labelled(ctx: Ctx, lineId: string, except?: string) {
    const [r] = (await ctx.tx.execute<{ qty: number }>(sql`select coalesce(sum(quantity), 0)::int as qty from shipping_labels
      where dispatch_line_id = ${lineId} and status = ${ACTIVE} and id is distinct from ${except ?? null}::uuid`)).rows;
    return Number(r.qty);
  }

  /** A challan's labels say no more pieces than went on it */
  private assertFits(challan: string, left: number, quantity: number) {
    if (left <= 0) throw new DomainError(`Shipping labels are made already for all of challan ${challan}`, 409);
    if (quantity > left) throw new DomainError(`Only ${left} pieces of challan ${challan} are without a label`, 409);
  }

  /**
   * What the form opens with for a dispatched line: its receiver, product, batch and the pieces with no label yet; the
   * labels it has already
   */
  async prefill(ctx: Ctx, dispatchLineId: string, authorize?: (org: { companyId: string; plantId: string }) => void) {
    const s = await this.start(ctx, { dispatchLineId } as ShippingLabelInput, authorize);
    const [of] = (await ctx.tx.execute<{ client_id: string; product_id: string }>(sql`select d.client_id, o.product_id from dispatch_lines l
      join dispatches d on d.id = l.dispatch_id join orders_received o on o.id = l.order_id where l.id = ${dispatchLineId}`)).rows;
    const labels = (await ctx.tx.execute<{ id: string }>(sql`select id from shipping_labels where dispatch_line_id = ${dispatchLineId} and status = ${ACTIVE} order by created_at desc`)).rows;
    // The sender: the plant's address, else (none on it yet) as the plant's last label said it
    const billingAddress = s.plant.address || (await ctx.tx.execute<{ billing_address: string }>(sql`select billing_address from shipping_labels
      where plant_id = ${s.plant.id} and status = ${ACTIVE} order by created_at desc limit 1`)).rows[0]?.billing_address || '';
    return { ...s.fields, billingAddress, dispatchLineId, challanNo: s.challanNo, clientId: of.client_id, productId: of.product_id, quantity: Math.max(0, s.left), labelIds: labels.map((l) => l.id) };
  }

  private async start(ctx: Ctx, input: ShippingLabelInput, authorize?: (org: { companyId: string; plantId: string }) => void) {
    if (input.dispatchLineId) {
      const lineId = idOf(input.dispatchLineId, 'dispatch line');
      const [row] = await ctx.tx.execute<{ dispatch_id: string }>(sql`select dispatch_id from dispatch_lines where id = ${lineId}`).then((r) => r.rows);
      if (!row) throw new DomainError('Dispatch line not found', 404);
      const d = await this.dispatches.get(ctx, row.dispatch_id);
      const plant = await this.plant(ctx, d.plantId);
      authorize?.({ companyId: plant.companyId, plantId: plant.id });
      if (d.status !== 'dispatched') throw new DomainError(`Labels are filled from a dispatched dispatch: ${d.number} is ${d.status}`, 409);
      const line = d.lines.find((l) => l.id === lineId) as (typeof d.lines)[number];
      // Two labels of one line at once: one after the other
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`label-of:${lineId}`}, 0))`);
      const left = line.dispatchQty - (await this.labelled(ctx, lineId));
      return {
        plant, dispatchId: d.id, dispatchLineId: lineId, left, challanNo: d.challanNo || (d.number as string),
        fields: { companyName: d.clientName, shippingAddress: d.shipToAddress, productName: line.productName, contact: line.batchNo, quantity: left > 0 ? left : line.dispatchQty } as Partial<LabelInput>,
      };
    }
    if (!input.plantId) throw new DomainError('Which plant sends it? (plantId)', 422);
    const plant = await this.plant(ctx, idOf(input.plantId, 'plant'));
    authorize?.({ companyId: plant.companyId, plantId: plant.id });
    return { plant, dispatchId: null, dispatchLineId: null, left: 0, challanNo: '', fields: {} as Partial<LabelInput> };
  }

  async create(ctx: Ctx, input: ShippingLabelInput, authorize?: (org: { companyId: string; plantId: string }) => void) {
    const s = await this.start(ctx, input, authorize);
    const { plantId: _p, dispatchLineId: _l, reason: _r, clientId, productId, ...typed } = input;
    const ids = await this.idsOf(ctx, { clientId, productId });
    const v = checkLabel({ senderCompanyName: s.plant.legalName ?? s.plant.company, billingAddress: s.plant.address, ...s.fields, ...given(typed),
      // A challan's label is of that challan's product and batch, whatever was typed
      ...(s.dispatchLineId ? { productName: s.fields.productName, contact: s.fields.contact } : {}) });
    if (s.dispatchLineId) this.assertFits(s.challanNo, s.left, v.quantity);
    // Delivered at the receiver's office unless said otherwise (the current app's default)
    const [row] = await ctx.tx.insert(shippingLabels).values({
      tenantId: ctx.tenantId, companyId: s.plant.companyId, plantId: s.plant.id, dispatchId: s.dispatchId, dispatchLineId: s.dispatchLineId, ...v, ...ids,
      deliveryAtType: v.deliveryAtType ?? 'office', createdBy: ctx.userId,
    }).returning({ id: shippingLabels.id });
    await this.audit.record(ctx, { docType: SHIPPING_LABEL, docId: row.id, action: 'create', changes: [{ field: 'totalBoxes', from: null, to: v.totalBoxes }] });
    return this.get(ctx, row.id);
  }

  private async row(ctx: Ctx, id: string) {
    const [h] = await ctx.tx.select().from(shippingLabels).where(eq(shippingLabels.id, id)).limit(1);
    if (!h) throw new DomainError('Shipping label record not found', 404);
    return h;
  }

  /** An edit: checked as a whole again (NOS and Bundle, the shippers); not once deleted */
  async update(ctx: Ctx, id: string, input: ShippingLabelInput) {
    await ctx.tx.execute(sql`select id from shipping_labels where id = ${id} for update`);
    const before = await this.row(ctx, id);
    if (before.status !== ACTIVE) throw new DomainError('This shipping label is deleted: it can\'t be edited', 409);
    const { plantId: _p, dispatchLineId: _l, reason, clientId, productId, ...typed } = input;
    const ids = await this.idsOf(ctx, { clientId, productId });
    // Quantity, NOS, Bundle or the leftover's handling changed without the shippers: with NOS and Bundle they are
    // worked out again
    const merged = { nos: typed.nos === undefined ? before.nos : typed.nos, bundle: typed.bundle === undefined ? before.bundle : typed.bundle };
    const boxesFollow = typed.totalBoxes === undefined && [merged.nos, merged.bundle].every((x) => x !== null && x !== '')
      && (typed.nos !== undefined || typed.bundle !== undefined || typed.quantity !== undefined || typed.partialShipperHandling !== undefined);
    // NOS or Bundle changed (both still given) without the packing: it is "<NOS> Nos x <Bundle> Bundle" again (the
    // current form rewrites it); both cleared, the packing stays
    const moved = (k: 'nos' | 'bundle') => typed[k] !== undefined && String(typed[k] ?? '') !== String(before[k] ?? '');
    const packingFollows = typed.packing === undefined && [merged.nos, merged.bundle].every((x) => x !== null && x !== '') && (moved('nos') || moved('bundle'));
    const v = checkLabel({ ...before, ...(boxesFollow ? { totalBoxes: undefined } : {}), ...(packingFollows ? { packing: undefined } : {}), ...given(typed),
      ...(before.dispatchLineId ? { productName: before.productName, contact: before.contact } : {}) });
    if (before.dispatchLineId && v.quantity > before.quantity) {
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`label-of:${before.dispatchLineId}`}, 0))`);
      const [l] = (await ctx.tx.execute<{ quantity: number; challan: string }>(sql`select l.quantity, coalesce(nullif(d.challan_no, ''), x.number) as challan from dispatch_lines l
        join dispatches d on d.id = l.dispatch_id join documents x on x.id = d.id where l.id = ${before.dispatchLineId}`)).rows;
      this.assertFits(l.challan, Number(l.quantity) - (await this.labelled(ctx, before.dispatchLineId, id)), v.quantity);
    }
    const changes = diff(before as unknown as Record<string, unknown>, { ...before, ...v, ...ids }, [...FIELDS, 'clientId', 'productId']);
    if (!changes.length) return this.get(ctx, id);
    await ctx.tx.update(shippingLabels).set({ ...v, ...ids, updatedAt: new Date() }).where(eq(shippingLabels.id, id));
    await this.audit.record(ctx, { docType: SHIPPING_LABEL, docId: id, action: 'update', changes, reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** The client and product ids given (each a record of its master), only those sent */
  private async idsOf(ctx: Ctx, input: { clientId?: string | null; productId?: string | null }) {
    const out: { clientId?: string | null; productId?: string | null } = {};
    if (input.clientId !== undefined) {
      if (input.clientId && !(await ctx.tx.select({ id: clients.id }).from(clients).where(eq(clients.id, input.clientId)).limit(1)).length) throw new DomainError('Client not found', 404);
      out.clientId = input.clientId || null;
    }
    if (input.productId !== undefined) {
      if (input.productId && !(await ctx.tx.select({ id: products.id }).from(products).where(eq(products.id, input.productId)).limit(1)).length) throw new DomainError('Product not found', 404);
      out.productId = input.productId || null;
    }
    return out;
  }

  /** Deleted: kept, read-only (the current app's soft delete) */
  async remove(ctx: Ctx, id: string, reason?: string) {
    await ctx.tx.execute(sql`select id from shipping_labels where id = ${id} for update`);
    const before = await this.row(ctx, id);
    if (before.status === DELETED) throw new DomainError('This shipping label is already deleted', 409);
    await ctx.tx.update(shippingLabels).set({ status: DELETED, updatedAt: new Date() }).where(eq(shippingLabels.id, id));
    await this.audit.record(ctx, { docType: SHIPPING_LABEL, docId: id, action: 'delete', changes: [{ field: 'status', from: before.status, to: DELETED }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const { tenantId: _t, ...rest } = await this.row(ctx, id);
    const dispatchNumber = rest.dispatchId ? (await ctx.tx.execute<{ number: string }>(sql`select number from documents where id = ${rest.dispatchId}`)).rows[0]?.number ?? null : null;
    return { ...rest, dispatchNumber, deleted: rest.status === DELETED };
  }

  /**
   * What the PDF prints (the read model the PDF renders): the layout (95 × 67 mm, 8 to an A4 page), sender and
   * receiver with their addresses on one line, product, batch, shipper size and weights as printed, and every box
   * ("Box n of N") with its own quantity and packing
   */
  async printData(ctx: Ctx, id: string) {
    const l = await this.row(ctx, id);
    const boxes = labelBoxes({ quantity: l.quantity, nos: l.nos, bundle: l.bundle, packing: l.packing, totalBoxes: l.totalBoxes, partialShipperHandling: l.partialShipperHandling });
    const layout = labelLayoutOf((await this.settings.get<LabelLayoutSetting>(ctx, LABEL_LAYOUT_SETTING, { companyId: l.companyId, plantId: l.plantId })).value);
    return {
      id: l.id, fileName: `shipping_labels_${l.totalBoxes}_boxes.pdf`, layout, pages: Math.ceil(l.totalBoxes / layout.perPage),
      sender: { name: l.senderCompanyName, address: addressLine(l.billingAddress) },
      receiver: { name: l.companyName, address: addressLine(l.shippingAddress) },
      productName: l.productName, batchNo: l.contact, shipperSize: shipperSizeText(l.shipperDimension), netWt: weightText(l.netWt), grossWt: weightText(l.grossWt),
      quantity: l.quantity, totalBoxes: l.totalBoxes, boxes,
    };
  }

  /** The labels' PDF: the print data rendered (shipping-label-pdf.ts), dated by the label's last change (the same label, the same file) */
  async pdf(ctx: Ctx, id: string): Promise<{ fileName: string; content: Buffer }> {
    const l = await this.row(ctx, id);
    const print = await this.printData(ctx, id);
    return { fileName: print.fileName, content: await renderShippingLabels(print, l.updatedAt) };
  }

  /** Labels of the caller's plants, newest first: active (default), deleted, or all; searched as the current list */
  async list(ctx: Ctx, query: { q?: string; status?: string; dispatchId?: string; page?: string; limit?: string }, scope: Scope) {
    const paging = parsePaging(query);
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return paged([], 0, paging);
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const where = and(
      scope === 'all' ? undefined
        : sql`(${scope.companyIds.length ? sql`${shippingLabels.companyId} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${shippingLabels.plantId} in ${scope.plantIds}` : sql`false`})`,
      query.status === 'all' ? undefined : eq(shippingLabels.status, query.status === 'deleted' ? DELETED : ACTIVE),
      query.dispatchId ? eq(shippingLabels.dispatchId, idOf(query.dispatchId, 'dispatch')) : undefined,
      q ? or(ilike(shippingLabels.companyName, likeText(q)), ilike(shippingLabels.contact, likeText(q)), ilike(shippingLabels.productName, likeText(q)), ilike(shippingLabels.packing, likeText(q)),
        sql`${shippingLabels.quantity}::text = ${q}`) : undefined,
    );
    const rows = await ctx.tx.select({
      id: shippingLabels.id, companyName: shippingLabels.companyName, contact: shippingLabels.contact, productName: shippingLabels.productName, packing: shippingLabels.packing,
      quantity: shippingLabels.quantity, totalBoxes: shippingLabels.totalBoxes, dispatchId: shippingLabels.dispatchId, plantId: shippingLabels.plantId, status: shippingLabels.status,
      createdBy: shippingLabels.createdBy, createdAt: shippingLabels.createdAt,
    }).from(shippingLabels).where(where).orderBy(desc(shippingLabels.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(shippingLabels).where(where);
    return paged(rows, total, paging);
  }
}
