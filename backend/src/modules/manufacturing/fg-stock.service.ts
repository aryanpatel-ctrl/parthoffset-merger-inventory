import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { documents, fgMoves, items } from '../../db/schema';
import { activeReasonsOf, reasonCodeSql, reasonIdOf, reasonLabelSql } from '../masters/reason-views';
import { StockLedgerService } from '../stock/stock-ledger.service';

/** The Finished Goods Stock move's document type */
export const FGM = 'FGM';
const q3 = (n: number) => Math.round(n * 1000) / 1000;
export type FgMoveKind = 'write_off' | 'to_order' | 'release';

/** One lot of an order's finished goods, as the move names it */
export interface FgLotInput { itemId: string; storageLocationId: string; batch: string; stockType: string; orderId: string }
export interface FgMoveInput { kind?: string; lot?: Partial<FgLotInput>; quantity?: number; toOrderId?: string | null; reasonCode?: string | null; note?: string | null; moveDate?: string | null }

/**
 * Finished Goods Stock (owner 2026-11-22, the ERPNext / SAP check of manufacturing to dispatch): an order's finished
 * goods, lot by lot (the job's batch, its bin, usable / in QC / blocked), and the two ways out of it besides a dispatch:
 *  - written off with a reason (Reasons master, kind fg_write_off; SAP 551 from sales order stock): rejected cartons
 *    that will not be reworked, damaged or obsolete ones, a count short
 *  - moved to another order of the same product (SAP 413, sales order to sales order): overs kept for a repeat order;
 *    the other order open (not closed or cancelled), at the same plant
 *  - released from quarantine to usable (SAP 343): a customer's return, or blocked pieces, found fine on a second look
 * Each is a document (FGM-YYYY-####) with its posting; cancelled with a reason, the posting is reversed (while the
 * stock it moved is still there). Its own right (fgStock_adjust), apart from production
 */
@Injectable()
export class FgStockService {
  constructor(private readonly docs: DocumentService, private readonly ledger: StockLedgerService, private readonly org: OrgService) {}

  /** The plants' finished goods lots (their orders' stock: finished goods store, quarantine, scrap yard), with their orders */
  async lots(ctx: Ctx, plantIds: string[], query: { q?: string | null; stockType?: string | null } = {}) {
    if (!plantIds.length) return [];
    const q = String(query.q ?? '').trim();
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = (await ctx.tx.execute<Record<string, string | null>>(sql`
      select b.item_id, i.name as item_name, i.stock_uom as uom, b.storage_location_id, l.name as location, l.kind as location_kind, l.plant_id, b.batch, b.stock_type,
             b.special_ref as order_id, od.number as order_number, od.status as order_status, c.name as client_name, b.quantity, b.value,
             (select min(m.moment) from stock_movements m where m.item_id = b.item_id and m.batch = b.batch and m.special_ref = b.special_ref and m.movement_type = 'production_receipt') as made_at
      from stock_balances b join storage_locations l on l.id = b.storage_location_id join items i on i.id = b.item_id
      left join documents od on od.id = b.special_ref
      left join orders_received o on o.id = b.special_ref left join clients c on c.id = o.client_id
      where b.special_stock = 'order' and b.quantity > 0 and l.plant_id in ${plantIds}
        ${query.stockType ? sql`and b.stock_type = ${query.stockType}` : sql``}
        ${q ? sql`and (i.name ilike ${like} or b.batch ilike ${like} or od.number ilike ${like} or c.name ilike ${like})` : sql``}
      order by i.name, od.number, b.batch, l.name, b.stock_type`)).rows;
    return rows.map((r) => ({
      itemId: r.item_id as string, itemName: r.item_name as string, uom: r.uom as string, storageLocationId: r.storage_location_id as string, location: r.location as string,
      locationKind: r.location_kind as string, plantId: r.plant_id as string, batch: r.batch as string, stockType: r.stock_type as string,
      order: { id: r.order_id as string, number: r.order_number, status: r.order_status }, clientName: r.client_name, quantity: Number(r.quantity), value: Number(r.value), madeAt: r.made_at,
    }));
  }

  /** The open orders the lot's pieces may move to: the same product (its finished goods item), the same plant, open */
  async ordersFor(ctx: Ctx, lot: { itemId: string; orderId: string; plantId: string }) {
    const rows = (await ctx.tx.execute<Record<string, string | null>>(sql`
      select o.id, d.number, d.status, c.name as client_name, o.quantity from orders_received o join documents d on d.id = o.id left join clients c on c.id = o.client_id
      where d.plant_id = ${lot.plantId} and o.id <> ${lot.orderId} and d.status not in ('closed', 'cancelled')
        and exists (select 1 from items i where i.id = ${lot.itemId} and i.item_type = 'finished' and i.attributes->>'productId' = o.product_id::text)
      order by d.created_at desc limit 100`)).rows;
    return rows.map((r) => ({ id: r.id as string, number: r.number, status: r.status, clientName: r.client_name, quantity: Number(r.quantity) }));
  }

  /** The lot as it stands (its plant and quantity), or refused */
  private async lotOf(ctx: Ctx, lot: Partial<FgLotInput>) {
    for (const k of ['itemId', 'storageLocationId', 'stockType', 'orderId'] as const) if (!lot[k]) throw new DomainError('Which lot? (item, bin, stock type and order)', 422);
    const [found] = (await ctx.tx.execute<Record<string, string | null>>(sql`
      select b.quantity, l.plant_id, l.kind, l.name as location, p.company_id, co.time_zone, i.name as item_name, od.number as order_number
      from stock_balances b join storage_locations l on l.id = b.storage_location_id join plants p on p.id = l.plant_id join companies co on co.id = p.company_id
      join items i on i.id = b.item_id left join documents od on od.id = b.special_ref
      where b.item_id = ${lot.itemId} and b.storage_location_id = ${lot.storageLocationId} and b.batch = ${lot.batch ?? ''} and b.stock_type = ${lot.stockType}
        and b.special_stock = 'order' and b.special_ref = ${lot.orderId}`)).rows;
    if (!found || !(Number(found.quantity) > 0)) throw new DomainError('That lot of finished goods is no longer in stock', 409);
    return { ...(lot as FgLotInput), batch: lot.batch ?? '', quantity: Number(found.quantity), plantId: found.plant_id as string, companyId: found.company_id as string, timeZone: found.time_zone as string, kind: found.kind as string, location: found.location as string, itemName: found.item_name as string, orderNumber: found.order_number };
  }

  /** A write-off or a move to another order: { kind, lot, quantity, toOrderId?, reasonCode?, note?, moveDate? } */
  async move(ctx: Ctx, input: FgMoveInput) {
    const kind = input.kind === 'write_off' || input.kind === 'to_order' || input.kind === 'release' ? input.kind : null;
    if (!kind) throw new DomainError('Write off, move to another order, or release to usable? (kind: write_off, to_order or release)', 422);
    const lot = await this.lotOf(ctx, input.lot ?? {});
    // Pieces still waiting for their FG Quality Check stay as they are until it is decided (it moves the receipt's whole quantity)
    if (lot.stockType === 'quality') throw new DomainError(`${lot.itemName} (${lot.orderNumber}, batch ${lot.batch || '—'}) waits for its FG Quality Check: inspect it first`, 409);
    const quantity = Number(input.quantity);
    if (!(Number.isFinite(quantity) && quantity > 0)) throw new DomainError('The quantity is a number more than 0', 422);
    if (q3(quantity - lot.quantity) > 0) throw new DomainError(`Only ${lot.quantity} of ${lot.itemName} is in that lot (${lot.orderNumber}, batch ${lot.batch || '—'}, ${lot.location})`, 422);
    const today = localToday(lot.timeZone);
    const moveDate = String(input.moveDate || today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(moveDate) || moveDate > today) throw new DomainError(`The date is a date like ${today}, not in the future`, 422);
    const note = String(input.note ?? '').trim() || null;

    let reasonId: string | null = null;
    let reasonWords: string | null = null;
    let toOrder: { id: string; number: string | null } | null = null;
    if (kind === 'write_off') {
      const allowed = await activeReasonsOf(ctx, 'fg_write_off');
      const code = String(input.reasonCode ?? '').trim().toLowerCase();
      const reason = allowed.find((r) => r.code === code || r.label.toLowerCase() === code);
      if (!reason) throw new DomainError(`Why is it written off? (one of: ${allowed.map((r) => r.label).join(', ')}; Master › Reasons › Finished goods write-off)`, 422);
      if (reason.needsNote && !note) throw new DomainError(`Say what the ${reason.label.toLowerCase()} is (a note)`, 422);
      reasonId = await reasonIdOf(ctx, 'fg_write_off', reason.code);
      reasonWords = reason.label;
    } else if (kind === 'release') {
      if (lot.kind !== 'quarantine') throw new DomainError('Only pieces in quarantine are released to usable', 422);
      if (!note || note.length < MIN_REASON) throw new DomainError(`Say why they are fine to use (at least ${MIN_REASON} characters)`, 422);
    } else {
      if (!input.toOrderId) throw new DomainError('Which order do the pieces go to?', 422);
      const open = await this.ordersFor(ctx, lot);
      const to = open.find((o) => o.id === input.toOrderId);
      if (!to) throw new DomainError('The pieces go only to another open order of the same product at this plant', 422);
      if (!note || note.length < MIN_REASON) throw new DomainError(`Say why they move to ${to.number} (at least ${MIN_REASON} characters)`, 422);
      toOrder = { id: to.id, number: to.number };
    }

    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: FGM, companyId: lot.companyId, plantId: lot.plantId });
    // One lot moved per FG move: the move itself is its source line
    const from = { itemId: lot.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: lot.stockType, specialStock: 'order' as const, specialRef: lot.orderId, source: { docType: FGM, lineId: id } };
    const fgStore = kind === 'release' ? (await this.org.manufacturingPlaces(ctx, lot.plantId)).fg : null;
    const doc = await this.ledger.post(ctx, {
      postingDate: moveDate, reference: { docId: id }, idempotencyKey: `FGM:${id}:move`,
      reason: kind === 'write_off' ? `${reg.label}: written off (${reasonWords}${note ? `: ${note}` : ''})` : kind === 'release' ? `${reg.label}: released to usable (${note})` : `${reg.label}: to ${toOrder?.number} (${note})`,
      lines: [kind === 'write_off'
        ? { movementType: 'fg_write_off', ...from, quantity: q3(quantity) }
        : kind === 'release'
          ? { movementType: 'fg_release', ...from, quantity: q3(quantity), toStorageLocationId: fgStore?.id as string, toStockType: 'unrestricted', toSpecialStock: 'order' as const, toSpecialRef: lot.orderId }
          : { movementType: 'fg_to_order', ...from, quantity: q3(quantity), toStockType: lot.stockType, toSpecialStock: 'order' as const, toSpecialRef: toOrder?.id as string }],
    } as never, { fromDocument: true });
    await ctx.tx.insert(fgMoves).values({
      id, tenantId: ctx.tenantId, companyId: lot.companyId, plantId: lot.plantId, kind, itemId: lot.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: lot.stockType,
      orderId: lot.orderId, toOrderId: toOrder?.id ?? null, quantity: String(q3(quantity)), moveDate, reasonId, note, materialDocId: doc.id, createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  /** Cancelled with a reason: its posting reversed (refused when the stock it moved has gone on since) */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    const m = await this.get(ctx, id);
    if (m.status === 'cancelled') throw new DomainError(`${m.number} is already cancelled`, 409);
    if (m.materialDocId) {
      try {
        await this.ledger.reverse(ctx, m.materialDocId, `${m.number} cancelled: ${why}`, { fromDocument: true });
      } catch (e) {
        if (e instanceof DomainError && m.kind === 'to_order') throw new DomainError(`${m.number} can't be cancelled: the pieces it moved to ${m.toOrder?.number} have gone on since (${e.message})`, 409);
        throw e;
      }
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [m] = await ctx.tx.select({ m: fgMoves, itemName: items.name, uom: items.stockUom, reasonCode: reasonCodeSql(fgMoves.reasonId), reason: reasonLabelSql(fgMoves.reasonId) }).from(fgMoves).innerJoin(items, eq(items.id, fgMoves.itemId)).where(eq(fgMoves.id, id)).limit(1);
    if (!m) throw new DomainError('Finished goods move not found', 404);
    const orders = await ctx.tx.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, [m.m.orderId, m.m.toOrderId].filter(Boolean) as string[]));
    const orderOf = (oid: string | null) => (oid ? { id: oid, number: orders.find((o) => o.id === oid)?.number ?? null } : null);
    return {
      id, number: doc.label, status: doc.status, kind: m.m.kind as FgMoveKind, plantId: m.m.plantId, itemId: m.m.itemId, itemName: m.itemName, uom: m.uom,
      storageLocationId: m.m.storageLocationId, batch: m.m.batch, stockType: m.m.stockType, order: orderOf(m.m.orderId), toOrder: orderOf(m.m.toOrderId),
      quantity: Number(m.m.quantity), moveDate: m.m.moveDate, reasonCode: m.reasonCode, reason: m.reason, note: m.m.note, materialDocId: m.m.materialDocId, at: m.m.createdAt,
    };
  }

  /** The plants' moves, newest first */
  async moves(ctx: Ctx, plantIds: string[]) {
    if (!plantIds.length) return [];
    const rows = await ctx.tx.select({ id: fgMoves.id }).from(fgMoves).innerJoin(documents, eq(documents.id, fgMoves.id))
      .where(and(inArray(fgMoves.plantId, plantIds))).orderBy(desc(fgMoves.moveDate), desc(documents.createdAt)).limit(100);
    return Promise.all(rows.map((r) => this.get(ctx, r.id)));
  }
}
