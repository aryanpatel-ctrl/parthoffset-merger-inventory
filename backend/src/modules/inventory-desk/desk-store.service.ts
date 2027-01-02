import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { storageLocations } from '../../db/schema';
import { StockAdjustmentService } from '../stock/stock-adjustment.service';
import { StockTransferService } from '../stock/stock-transfer.service';
import { itemFacts, q3 } from './item-views';
import { RacksService } from './racks.service';

/** The lots that stand in no rack of a store, counted together */
export const NO_RACK = 'none';

/**
 * What the store does by pallet (owner 2027-01-01): a pallet found by its label, where each stands, a transfer received,
 * a rack counted. For the Material Issue, Stock Transfer, Stock Reconciliation, GRN and stock pages
 */
@Injectable()
export class DeskStoreService {
  constructor(
    private readonly transfers: StockTransferService, private readonly adjustments: StockAdjustmentService, private readonly racks: RacksService,
  ) {}

  /** The rack each lot of these items stands in (key item|place|batch) */
  async rackNames(ctx: Ctx, itemIds: string[]) {
    if (!itemIds.length) return new Map<string, { rackId: string | null; rack: string | null }>();
    const res = await ctx.tx.execute<{ item_id: string; storage_location_id: string; batch: string; rack_id: string | null; name: string | null }>(sql`
      select x.item_id, x.storage_location_id, x.batch, x.rack_id, r.name from lot_racks x left join store_racks r on r.id = x.rack_id where x.item_id in ${[...new Set(itemIds)]}`);
    return new Map(res.rows.map((r) => [`${r.item_id}|${r.storage_location_id}|${r.batch}`, { rackId: r.rack_id, rack: r.name }]));
  }

  /** A lot by what its label says: the pallet's own number; the item's code too when several items share it */
  async findLots(ctx: Ctx, plantId: string, code: string) {
    const text = code.trim();
    if (!text) return [];
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = (await ctx.tx.execute<{ item_id: string; storage_location_id: string; place: string; batch: string; quantity: string; exact: boolean }>(sql`
      select b.item_id, b.storage_location_id, l.name as place, b.batch, b.quantity, lower(b.batch) = ${text.toLowerCase()} as exact from stock_balances b join storage_locations l on l.id = b.storage_location_id join items i on i.id = b.item_id
      where b.plant_id = ${plantId} and l.kind in ('store', 'production') and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 and (b.batch ilike ${like} or i.code ilike ${like} or i.name ilike ${like}) order by exact desc, b.batch limit 20`)).rows;
    const exact = rows.filter((r) => r.exact);
    const found = exact.length ? exact : rows;
    const [facts, racks] = [await itemFacts(ctx, found.map((r) => r.item_id)), await this.rackNames(ctx, found.map((r) => r.item_id))];
    return found.map((r) => ({ itemId: r.item_id, storageLocationId: r.storage_location_id, place: r.place, batch: r.batch, quantity: Number(r.quantity), item: facts.get(r.item_id)!, rack: racks.get(`${r.item_id}|${r.storage_location_id}|${r.batch}`)?.rack ?? null }));
  }

  /**
   * A pallet scanned, then where it goes (owner 2027-01-01): a rack of its own store: put there, whole; a rack of another
   * store, or another store or the floor: moved there at once by a Stock Transfer, all of it or a part. In two places
   * (`from` says which): nothing is done and the places are answered. The server checks it when it gets it, however long
   * ago it was scanned
   */
  async scanMove(ctx: Ctx, actor: Principal, plantId: string, input: { code: string; to: string; quantity?: unknown; from?: string | null }) {
    const code = input.code.trim();
    const to = input.to.trim();
    if (!code) throw new DomainError('Scan the pallet', 422);
    if (!to) throw new DomainError('Scan where it goes', 422);
    const found = (await this.findLots(ctx, plantId, code)).filter((l) => l.batch.toLowerCase() === code.toLowerCase() && (!input.from || l.storageLocationId === input.from));
    if (!found.length) throw new DomainError(await this.inTransit(ctx, plantId, code) ? `${code} is on its way to another place: it is received there first` : `Pallet ${code} is not in stock here`, 404);
    if (found.length > 1) return { done: false as const, choose: found, text: '' };
    const lot = found[0];
    const racks = (await this.racks.list(ctx, plantId)).filter((r) => r.status === 1 && r.name.toLowerCase() === to.toLowerCase());
    const places = (await ctx.tx.execute<{ id: string; name: string; kind: string }>(sql`
      select id, name, kind from storage_locations where plant_id = ${plantId} and kind in ('store', 'production') and status = 1 and not is_group and (lower(name) = ${to.toLowerCase()} or lower(code) = ${to.toLowerCase()})`)).rows;
    const rack = racks.find((r) => r.storageLocationId === lot.storageLocationId) ?? (racks.length === 1 ? racks[0] : undefined);
    if (!rack && racks.length > 1) throw new DomainError(`${racks.length} stores have a rack ${to}: scan the store first, then the rack`, 422);
    const place = rack ? { id: rack.storageLocationId, name: rack.location } : places[0];
    if (!place) throw new DomainError(`${to} is not a rack or a store here`, 404);
    const given = input.quantity === undefined || input.quantity === null || input.quantity === '' ? lot.quantity : Number(input.quantity);
    if (!(Number.isFinite(given) && given > 0)) throw new DomainError('How much is moved: a number above 0', 422);
    if (given > lot.quantity) throw new DomainError(`${lot.batch} has only ${lot.quantity} ${lot.item.uom}`, 409);
    if (place.id === lot.storageLocationId) {
      if (!rack) throw new DomainError(`${lot.batch} is in ${lot.place} already`, 409);
      if (q3(given - lot.quantity) !== 0) throw new DomainError(`Within ${lot.place} the whole pallet is moved`, 422);
      if (lot.rack === rack.name) throw new DomainError(`${lot.batch} is in ${rack.name} already`, 409);
      await this.racks.place(ctx, lot, rack.id);
      return { done: true as const, number: null, text: `${lot.batch} is in ${rack.name}` };
    }
    const made = await this.transfers.create(ctx, { purpose: 'transfer', fromLocationId: lot.storageLocationId, toLocationId: place.id, reason: 'Scanned', lines: [{ itemId: lot.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, quantity: given }] }, actor);
    const { transfer } = await this.transfers.submit(ctx, made.id, actor);
    await this.moved(ctx, transfer);
    // A part of a pallet has its own number there: its label is printed
    const batch = transfer.lines[0].toBatch ?? lot.batch;
    if (rack) await this.racks.place(ctx, { itemId: lot.itemId, storageLocationId: place.id, batch }, rack.id);
    const where = `${rack ? `${rack.name}, ` : ''}${place.name} (${transfer.number})`;
    return { done: true as const, number: transfer.number, text: batch === lot.batch ? `${batch} is in ${where}` : `${given} of ${lot.batch} is now ${batch}, in ${where}`, label: batch === lot.batch ? null : { batch, quantity: given, item: lot.item, from: `Part of ${lot.batch}` } };
  }

  /** Whether a pallet of this number is on its way to a place of the plant */
  private async inTransit(ctx: Ctx, plantId: string, code: string) {
    return (await ctx.tx.execute(sql`select 1 from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.company_id = (select company_id from plants where id = ${plantId}) and l.kind = 'transit' and b.quantity > 0 and lower(b.batch) = ${code.toLowerCase()} limit 1`)).rows.length > 0;
  }

  /** The other place confirms what arrived; into a store, each pallet then waits for its rack there */
  async received(ctx: Ctx, actor: Principal, transferId: string, lines: { lineId: string; quantity: unknown }[]) {
    const { transfer, arrived } = await this.transfers.receive(ctx, transferId, { lines }, actor);
    if (transfer.toLocation?.kind === 'store') await this.racks.arrived(ctx, arrived);
    return transfer;
  }

  /** Transferred at once: into a store, each pallet waits for its rack there too */
  async moved(ctx: Ctx, t: Awaited<ReturnType<StockTransferService['get']>>) {
    if (t.status === 'submitted' && t.toLocation?.kind === 'store') await this.racks.arrived(ctx, t.lines.map((l) => ({ itemId: l.itemId, storageLocationId: t.toLocationId as string, batch: l.toBatch ?? l.batch })));
  }

  /** The usable pallets of a delivery, or of an item, in the stores, each with the rack it stands in */
  async lotsOf(ctx: Ctx, plantId: string, of: { itemId?: string; grnId?: string }) {
    const rows = (await ctx.tx.execute<{ item_id: string; storage_location_id: string; place: string; batch: string; quantity: string }>(sql`
      select b.item_id, b.storage_location_id, l.name as place, b.batch, b.quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id
      where b.plant_id = ${plantId} and l.kind = 'store' and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 and b.batch <> ''
        and ${of.grnId ? sql`exists (select 1 from grn_lines g where g.grn_id = ${of.grnId} and g.item_id = b.item_id and (g.batch = b.batch or exists (select 1 from stock_batches c join stock_batches p on p.id = c.parent_id where c.item_id = b.item_id and c.batch = b.batch and p.batch = g.batch)))` : sql`b.item_id = ${of.itemId}`}
      order by length(b.batch), b.batch limit 200`)).rows;
    const ids = rows.map((r) => r.item_id);
    const [facts, racks] = [await itemFacts(ctx, ids), await this.rackNames(ctx, ids)];
    return rows.map((r) => ({ itemId: r.item_id, storageLocationId: r.storage_location_id, place: r.place, batch: r.batch, quantity: Number(r.quantity), item: facts.get(r.item_id)!, ...(racks.get(`${r.item_id}|${r.storage_location_id}|${r.batch}`) ?? { rackId: null, rack: null }) }));
  }

  private async inRack(ctx: Ctx, plantId: string, storageLocationId: string, rackId: string) {
    const rows = (await ctx.tx.execute<{ item_id: string; batch: string; quantity: string }>(sql`
      select b.item_id, b.batch, b.quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id left join lot_racks x on x.storage_location_id = b.storage_location_id and x.item_id = b.item_id and x.batch = b.batch
      where b.plant_id = ${plantId} and b.storage_location_id = ${storageLocationId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0
        and ${rackId === NO_RACK ? sql`x.rack_id is null` : sql`x.rack_id = ${rackId}`} order by b.batch`)).rows;
    return rows.map((r) => ({ itemId: r.item_id, batch: r.batch, quantity: Number(r.quantity) }));
  }

  /** What stands in a rack, with no quantity: the count is of what is seen */
  async rackToCount(ctx: Ctx, plantId: string, storageLocationId: string, rackId: string) {
    const rows = await this.inRack(ctx, plantId, storageLocationId, rackId);
    const facts = await itemFacts(ctx, rows.map((r) => r.itemId));
    return rows.map((r) => ({ itemId: r.itemId, batch: r.batch, item: facts.get(r.itemId)! }));
  }

  /** A rack counted: what differs goes to the approver as one reconciliation; nothing differs, nothing is made */
  async count(ctx: Ctx, actor: Principal, plantId: string, input: { storageLocationId: string; rackId: string; lines?: { itemId: string; batch: string; counted: unknown }[] }) {
    const [loc] = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, input.storageLocationId)).limit(1);
    if (!loc || loc.plantId !== plantId) throw new DomainError('Choose the rack', 422);
    const rows = await this.inRack(ctx, plantId, loc.id, input.rackId);
    const rackName = input.rackId === NO_RACK ? `${loc.name}, no rack` : (await this.racks.list(ctx, plantId)).find((r) => r.id === input.rackId)?.name ?? 'the rack';
    if (!rows.length) throw new DomainError('This rack is empty', 409);
    const counted = rows.map((r) => {
      const g = (input.lines ?? []).find((l) => l.itemId === r.itemId && (l.batch ?? '') === r.batch);
      const n = g === undefined || g.counted === '' || g.counted === null || g.counted === undefined ? NaN : Number(g.counted);
      if (!(Number.isFinite(n) && n >= 0)) throw new DomainError(`Count every pallet in the rack (${r.batch || 'no number'}; 0 when it is not there)`, 422);
      return { ...r, counted: n };
    });
    const differs = counted.filter((c) => q3(c.counted - c.quantity) !== 0);
    if (!differs.length) return { same: counted.length, differs: 0, number: null, posted: false };
    const made = await this.adjustments.create(ctx, {
      plantId, purpose: 'stock_reconciliation', reasonCode: 'AUDIT', remarks: `Count of ${rackName}`,
      lines: differs.map((c) => ({ itemId: c.itemId, storageLocationId: loc.id, batch: c.batch, qty: c.counted })),
    } as never, actor);
    const sent = await this.adjustments.submit(ctx, made.id, actor);
    // A rule that asks nobody approves it at once: it is posted then
    const posted = sent.status === 'approved';
    if (posted) await this.adjustments.post(ctx, made.id, actor);
    return { same: counted.length - differs.length, differs: differs.length, number: sent.number, posted };
  }
}
