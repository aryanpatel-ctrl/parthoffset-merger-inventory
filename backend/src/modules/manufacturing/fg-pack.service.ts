import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import type { Ctx } from '../../db/db.service';
import { qualified } from '../../db/sql-helpers';
import { fgPacks, items, productionReceiptLines, productionReceipts } from '../../db/schema';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { PRD } from './production-receipt.service';

const q3 = (n: number) => Math.round(n * 1000) / 1000;
const qtyText = (n: number) => q3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/**
 * Pack IDs and pack holds (owner 2026-12-13, the workflow PDF: "Pack IDs recorded at packing; held packs stay blocked;
 * sales and dispatch can allocate only released quantity"). A posted Production Receipt's pieces are recorded as packs
 * by a button (nothing by itself): pieces per pack, each line's packs numbered on (PRD-2026-0012/001 …), the last one the
 * rest. A pack is held with a reason: its pieces move from usable to blocked finished goods of their order (dispatch
 * never takes blocked), and back when it is released; both are postings on the receipt. Packs are recorded again only
 * while none is held; a receipt is not cancelled while one is held (its packs go with it)
 */
@Injectable()
export class FgPackService {
  constructor(
    private readonly docs: DocumentService,
    private readonly ledger: StockLedgerService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
  ) {}

  private async receiptOf(ctx: Ctx, receiptId: string) {
    const [r] = await ctx.tx.select().from(productionReceipts).where(eq(productionReceipts.id, receiptId)).limit(1);
    if (!r) throw new DomainError('Production Receipt not found', 404);
    const doc = await this.docs.get(ctx, receiptId);
    return { r, doc };
  }

  /** Record packs: each line's pieces in packs of `perPack` (the last one the rest); again only while none is held */
  async record(ctx: Ctx, receiptId: string, input: { perPack?: number | null }) {
    await ctx.tx.execute(sql`select id from production_receipts where id = ${receiptId} for update`);
    const { r, doc } = await this.receiptOf(ctx, receiptId);
    if (doc.status !== 'posted') throw new DomainError(`${doc.label} is ${doc.status}: packs are recorded on a submitted receipt`, 409);
    const perPack = Number(input.perPack);
    if (!Number.isInteger(perPack) || perPack <= 0) throw new DomainError('Pieces per pack: a whole number, more than 0', 422);
    const before = await ctx.tx.select().from(fgPacks).where(eq(fgPacks.receiptId, receiptId));
    const held = before.filter((p) => p.held);
    if (held.length) throw new DomainError(`${held.map((p) => p.code).join(', ')} ${held.length === 1 ? 'is' : 'are'} held: release ${held.length === 1 ? 'it' : 'them'} before the packs are recorded again`, 409);
    const lines = await ctx.tx.select().from(productionReceiptLines).where(eq(productionReceiptLines.receiptId, receiptId)).orderBy(asc(productionReceiptLines.lineNo));
    const many = lines.length > 1;
    const total = lines.reduce((t, l) => t + Math.ceil(Number(l.quantity) / perPack), 0);
    if (total > 2000) throw new DomainError(`${total} packs: more than 2,000 on one receipt; give more pieces per pack`, 422);
    if (before.length) await ctx.tx.delete(fgPacks).where(eq(fgPacks.receiptId, receiptId));
    const rows = lines.flatMap((l) => {
      const qty = Number(l.quantity);
      const n = Math.ceil(qty / perPack);
      return Array.from({ length: n }, (_, i) => ({
        tenantId: ctx.tenantId, companyId: r.companyId, plantId: r.plantId, receiptId, lineNo: l.lineNo, cardId: r.cardId, orderId: l.orderId, itemId: l.itemId, batch: l.batch,
        packNo: i + 1, code: `${doc.label}/${many ? `${l.lineNo}-` : ''}${String(i + 1).padStart(3, '0')}`, quantity: String(i === n - 1 ? q3(qty - perPack * (n - 1)) : perPack), createdBy: ctx.userId,
      }));
    });
    if (rows.length) await ctx.tx.insert(fgPacks).values(rows);
    await this.audit.event(ctx, { docType: PRD, docId: receiptId, kind: 'packs', text: `${rows.length} packs recorded of ${perPack} pieces${before.length ? ` (in place of the ${before.length} before)` : ''}` });
    return this.ofReceipt(ctx, receiptId);
  }

  /** Hold a pack: its pieces from usable to blocked finished goods (dispatch can't take them), with the reason */
  async hold(ctx: Ctx, packId: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the pack is held (at least ${MIN_REASON} characters)`, 422);
    const p = await this.locked(ctx, packId);
    if (p.held) throw new DomainError(`${p.code} is already held: ${p.holdReason}`, 409);
    const fg = (await this.org.manufacturingPlaces(ctx, p.plantId)).fg;
    const [usable] = (await ctx.tx.execute<{ q: string }>(sql`
      select coalesce(sum(quantity), 0) as q from stock_balances where item_id = ${p.itemId} and storage_location_id = ${fg.id} and batch = ${p.batch}
        and stock_type = 'unrestricted' and special_stock = 'order' and special_ref = ${p.orderId}`)).rows;
    const qty = Number(p.quantity);
    if (Number(usable.q) + 0.0005 < qty) {
      throw new DomainError(`${p.code}: ${qtyText(qty)} pieces to hold, ${qtyText(Number(usable.q))} usable of batch ${p.batch} in the finished goods store (still in QC, already held, or gone out)`, 409);
    }
    const no = p.holds + 1;
    await this.move(ctx, p, fg.id, 'unrestricted', 'blocked', `hold-${no}`, `${p.code} held: ${why}`);
    await ctx.tx.update(fgPacks).set({ held: true, holdReason: why, heldAt: new Date(), heldBy: ctx.userId, releasedAt: null, releasedBy: null, holds: no, updatedAt: new Date() }).where(eq(fgPacks.id, packId));
    await this.audit.event(ctx, { docType: PRD, docId: p.receiptId, kind: 'pack_hold', text: `${p.code} held (${qtyText(qty)} pieces): ${why}` });
    return this.get(ctx, packId);
  }

  /** Release a held pack: its pieces usable again */
  async release(ctx: Ctx, packId: string, note?: string | null) {
    const p = await this.locked(ctx, packId);
    if (!p.held) throw new DomainError(`${p.code} is not held`, 409);
    const fg = (await this.org.manufacturingPlaces(ctx, p.plantId)).fg;
    const said = String(note ?? '').trim();
    await this.move(ctx, p, fg.id, 'blocked', 'unrestricted', `release-${p.holds}`, `${p.code} released${said ? `: ${said}` : ''}`);
    await ctx.tx.update(fgPacks).set({ held: false, releasedAt: new Date(), releasedBy: ctx.userId, updatedAt: new Date() }).where(eq(fgPacks.id, packId));
    await this.audit.event(ctx, { docType: PRD, docId: p.receiptId, kind: 'pack_release', text: `${p.code} released${said ? `: ${said}` : ''} (held for: ${p.holdReason})` });
    return this.get(ctx, packId);
  }

  private async move(ctx: Ctx, p: typeof fgPacks.$inferSelect, locationId: string, from: 'unrestricted' | 'blocked', to: 'unrestricted' | 'blocked', key: string, reason: string) {
    await this.ledger.post(ctx, {
      reference: { docId: p.receiptId }, idempotencyKey: `PACK:${p.id}:${key}`, reason,
      lines: [{
        movementType: 'fg_qc', itemId: p.itemId, storageLocationId: locationId, batch: p.batch, stockType: from, specialStock: 'order', specialRef: p.orderId,
        quantity: Number(p.quantity), toStockType: to, toSpecialStock: 'order', toSpecialRef: p.orderId, source: { docType: PRD, lineId: p.receiptId },
      }],
    } as never, { fromDocument: true });
  }

  private async locked(ctx: Ctx, packId: string) {
    await ctx.tx.execute(sql`select id from fg_packs where id = ${packId} for update`);
    const [p] = await ctx.tx.select().from(fgPacks).where(eq(fgPacks.id, packId)).limit(1);
    if (!p) throw new DomainError('Pack not found', 404);
    const doc = await this.docs.get(ctx, p.receiptId);
    if (doc.status !== 'posted') throw new DomainError(`${doc.label} is ${doc.status}: its packs are not held or released`, 409);
    return p;
  }

  /** One pack as the pages show it */
  async get(ctx: Ctx, packId: string) {
    const [p] = await this.rows(ctx, and(eq(fgPacks.id, packId)));
    if (!p) throw new DomainError('Pack not found', 404);
    return p;
  }

  /** A receipt's packs, with how many and how many held */
  async ofReceipt(ctx: Ctx, receiptId: string) {
    const packs = await this.rows(ctx, eq(fgPacks.receiptId, receiptId));
    return { packs, count: packs.length, held: packs.filter((p) => p.held).length, heldPieces: q3(packs.filter((p) => p.held).reduce((t, p) => t + p.quantity, 0)) };
  }

  /** Held packs of the plants (the hold list), oldest hold first */
  async held(ctx: Ctx, plantIds: string[]) {
    if (!plantIds.length) return [];
    return this.rows(ctx, sql`${fgPacks.plantId} in ${plantIds} and ${fgPacks.held}`);
  }

  private async rows(ctx: Ctx, where: ReturnType<typeof eq> | ReturnType<typeof sql> | undefined) {
    const heldBy = sql<string | null>`(select name from users u where u.id = ${qualified(fgPacks.heldBy)})`;
    const releasedBy = sql<string | null>`(select name from users u where u.id = ${qualified(fgPacks.releasedBy)})`;
    const receipt = sql<string>`(select number from documents d where d.id = ${qualified(fgPacks.receiptId)})`;
    const job = sql<string>`(select number from documents d where d.id = ${qualified(fgPacks.cardId)})`;
    const order = sql<string | null>`(select number from documents d where d.id = ${qualified(fgPacks.orderId)})`;
    const list = await ctx.tx.select({ p: fgPacks, itemName: items.name, heldBy, releasedBy, receipt, job, order }).from(fgPacks).innerJoin(items, eq(items.id, fgPacks.itemId))
      .where(where).orderBy(asc(fgPacks.receiptId), asc(fgPacks.lineNo), asc(fgPacks.packNo));
    return list.map((x) => ({
      id: x.p.id, code: x.p.code, packNo: x.p.packNo, lineNo: x.p.lineNo, receiptId: x.p.receiptId, receiptNumber: x.receipt, cardId: x.p.cardId, jobNumber: x.job,
      orderId: x.p.orderId, orderNumber: x.order, itemId: x.p.itemId, itemName: x.itemName, batch: x.p.batch, quantity: Number(x.p.quantity),
      held: x.p.held, holdReason: x.p.holdReason, heldAt: x.p.heldAt, heldBy: x.heldBy, releasedAt: x.p.releasedAt, releasedBy: x.releasedBy, holds: x.p.holds,
    }));
  }
}
