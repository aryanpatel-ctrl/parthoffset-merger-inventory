import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import type { Ctx } from '../../db/db.service';
import { fgDecisions } from '../../db/schema';
import { activeReasonsOf, reasonByCode } from '../masters/reason-views';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { SettingsService } from '../../core/settings/settings.service';
import { companyToday } from '../../common/company-today';
import { customerOkOf } from './domain/customer-ok';
import { FG_DECISION, USE_AS_IS_CUSTOMER_OK } from './manufacturing-types';

export interface FgLotInput { orderId?: string | null; itemId?: string | null; storageLocationId?: string | null; batch?: string | null }
export interface FgDecideInput extends FgLotInput { good?: unknown; /** Faulty but used as is: how many, why, who at the customer agreed and when */ useAsIs?: unknown; concession?: unknown; customerBy?: unknown; customerOn?: unknown; rework?: unknown; scrap?: unknown; reason?: unknown; note?: unknown }
export interface FgReworkInput { good?: unknown; scrap?: unknown; reason?: unknown; note?: unknown }

/** A return's own reason, from its posting's words "CRT-…: back from … on … (reason)" */
const returnWhy = (words: string | null) => words?.match(/ on \S+ \((.+)\)$/)?.[1] ?? words;

const whole = (v: unknown, what: string): number => {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0) throw new DomainError(`${what} is a whole number, 0 or more`, 422);
  return n;
};
const noteOf = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > 500) throw new DomainError('The note is at most 500 characters', 422);
  return t || null;
};

/**
 * Finished goods in quarantine (owner 2026-12-26): pieces a customer sent back and pieces Final QC rejected, lot by lot
 * (the order's, the work order they were made on), and what is decided on them: good again (released to the finished
 * goods store: dispatch takes them), rework (kept aside in quarantine until its result is told: good and scrap) or scrap
 * (written off with a reason; still owed, a new Job Sheet offers them once the job is closed). Any number of decisions a
 * lot; each (FGM-YYYY-####) cancelled with why while its pieces are still where it put them
 */
@Injectable()
export class FgDecisionService {
  constructor(private readonly docs: DocumentService, private readonly ledger: StockLedgerService, private readonly org: OrgService, private readonly settings: SettingsService) {}

  /** The plants' lots in quarantine: how many, how many are at rework, what is left to decide, and where they came from */
  async lots(ctx: Ctx, plantIds: string[]) {
    if (!plantIds.length) return [];
    const rows = (await ctx.tx.execute<Record<string, string | null>>(sql`
      select b.special_ref as order_id, od.number as order_number, b.item_id, i.name as product_name, c.name as client_name, b.storage_location_id, b.batch, wd.id as wo_id, sum(b.quantity) as quantity,
        (select coalesce(sum(f.rework_qty), 0) from fg_decisions f join documents fd on fd.id = f.id where fd.status = 'rework' and f.order_id = b.special_ref and f.item_id = b.item_id
          and f.storage_location_id = b.storage_location_id and f.batch = b.batch) as rework,
        (select md.reason from stock_movements m join material_documents md on md.id = m.material_doc_id where m.item_id = b.item_id and m.batch = b.batch and m.special_ref = b.special_ref
          and m.storage_location_id = b.storage_location_id and m.quantity > 0 and m.reversal_of is null and m.movement_type in ('customer_return', 'fg_qc') order by m.moment desc limit 1) as why,
        (select m.movement_type from stock_movements m where m.item_id = b.item_id and m.batch = b.batch and m.special_ref = b.special_ref
          and m.storage_location_id = b.storage_location_id and m.quantity > 0 and m.reversal_of is null and m.movement_type in ('customer_return', 'fg_qc') order by m.moment desc limit 1) as came,
        (select string_agg(distinct rl.reject_reason, '; ') from work_order_receipt_lines rl where rl.batch = b.batch and rl.order_id = b.special_ref and rl.rejected > 0) as rejected_for
      from stock_balances b join storage_locations l on l.id = b.storage_location_id join items i on i.id = b.item_id join documents od on od.id = b.special_ref
      left join orders_received o on o.id = b.special_ref left join clients c on c.id = o.client_id left join documents wd on wd.doc_type = 'WO' and wd.number = b.batch
      where b.special_stock = 'order' and b.stock_type = 'blocked' and l.kind = 'quarantine' and b.quantity > 0 and l.plant_id in ${plantIds}
      group by b.special_ref, od.number, b.item_id, i.name, c.name, b.storage_location_id, b.batch, wd.id order by od.number desc, b.batch`)).rows;
    return rows.map((r) => {
      const quantity = Math.floor(Number(r.quantity));
      const rework = Number(r.rework);
      return {
        orderId: r.order_id as string, orderNumber: r.order_number, itemId: r.item_id as string, productName: r.product_name, clientName: r.client_name, storageLocationId: r.storage_location_id as string,
        batch: r.batch as string, woId: r.wo_id, quantity, rework, left: Math.max(0, quantity - rework),
        from: r.came === 'customer_return' ? 'Customer return' : 'Final QC', why: r.came === 'customer_return' ? returnWhy(r.why) : r.rejected_for ?? r.why,
      };
    });
  }

  /** The decisions made, newest first */
  async list(ctx: Ctx, plantIds: string[]) {
    if (!plantIds.length) return [];
    const rows = (await ctx.tx.execute<Record<string, string | null>>(sql`
      select f.id, d.number, d.status, f.order_id, od.number as order_number, i.name as product_name, f.batch, f.good_qty, f.use_as_is_qty, f.concession, f.customer_by, f.customer_on::text as customer_on, f.rework_qty, f.scrap_qty, f.rework_good, f.rework_scrap,
        f.note, f.rework_note, r.label as reason, rr.label as rework_reason, f.created_at
      from fg_decisions f join documents d on d.id = f.id join documents od on od.id = f.order_id join items i on i.id = f.item_id
      left join reasons r on r.id = f.reason_id left join reasons rr on rr.id = f.rework_reason_id
      where f.plant_id in ${plantIds} order by f.created_at desc limit 200`)).rows;
    const n = (v: string | null) => (v === null ? null : Number(v));
    return rows.map((r) => ({
      id: r.id as string, number: this.docs.labelOf(FG_DECISION, r.number), status: r.status as string, orderId: r.order_id as string, orderNumber: r.order_number, productName: r.product_name, batch: r.batch as string,
      good: Number(r.good_qty), useAsIs: Number(r.use_as_is_qty), concession: r.concession, customerBy: r.customer_by, customerOn: r.customer_on, rework: Number(r.rework_qty), scrap: Number(r.scrap_qty), reworkGood: n(r.rework_good), reworkScrap: n(r.rework_scrap),
      reason: r.reason, reworkReason: r.rework_reason, note: r.note, reworkNote: r.rework_note, createdAt: r.created_at,
    }));
  }

  /** Why pieces are scrapped (Master › Reasons › Finished goods write-off) */
  reasons(ctx: Ctx) { return activeReasonsOf(ctx, 'fg_write_off'); }

  /** Whether the customer's OK is asked for what is used as is (a setting), at any of the plants */
  async customerOkAsked(ctx: Ctx, plantIds: string[]) {
    for (const plantId of plantIds) if ((await this.settings.get<boolean>(ctx, USE_AS_IS_CUSTOMER_OK, { plantId })).value !== false) return true;
    return false;
  }

  private async scrapReason(ctx: Ctx, scrap: number, code: unknown, note: string | null) {
    if (!scrap) return null;
    const r = await reasonByCode(ctx, 'fg_write_off', typeof code === 'string' ? code : null);
    if (!r) throw new DomainError(`Why are ${scrap} scrapped? Choose a reason (Master › Reasons › Finished goods write-off)`, 422);
    if (!r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons)`, 422);
    if (r.needsNote && !note) throw new DomainError(`"${r.label}" needs a note: say what happened`, 422);
    return r;
  }

  /** Good to the finished goods store, scrap out of stock */
  private async post(ctx: Ctx, f: { id: string; plantId: string; orderId: string; itemId: string; storageLocationId: string; batch: string }, step: 'decide' | 'rework', good: number, scrap: number, words: string) {
    if (good + scrap <= 0) return null;
    const { fg } = await this.org.manufacturingPlaces(ctx, f.plantId);
    const from = { itemId: f.itemId, storageLocationId: f.storageLocationId, batch: f.batch, stockType: 'blocked', specialStock: 'order', specialRef: f.orderId };
    const lines = [
      ...(good > 0 ? [{ movementType: 'fg_release', ...from, quantity: good, toStorageLocationId: fg.id, toStockType: 'unrestricted', toSpecialStock: 'order', toSpecialRef: f.orderId }] : []),
      ...(scrap > 0 ? [{ movementType: 'fg_write_off', ...from, quantity: scrap }] : []),
    ];
    return (await this.ledger.post(ctx, { reference: { docId: f.id }, idempotencyKey: `FGM:${f.id}:${step}`, reason: words, lines: lines as never }, { fromDocument: true })).id;
  }

  /** Decided: some of a lot (its good, rework and scrap; what is not named stays to decide) */
  async decide(ctx: Ctx, input: FgDecideInput) {
    if (!input.orderId || !input.itemId || !input.storageLocationId || !input.batch) throw new DomainError('Which pieces? Choose a line of the list', 422);
    // One decision at a time an order: two at once never decide the same pieces
    await ctx.tx.execute(sql`select id from documents where id = ${input.orderId} for update`);
    const [loc] = (await ctx.tx.execute<{ plant_id: string; company_id: string }>(sql`
      select l.plant_id, p.company_id from storage_locations l join plants p on p.id = l.plant_id where l.id = ${input.storageLocationId}`)).rows;
    const lot = loc && (await this.lots(ctx, [loc.plant_id])).find((l) => l.orderId === input.orderId && l.itemId === input.itemId && l.storageLocationId === input.storageLocationId && l.batch === input.batch);
    if (!lot) throw new DomainError('Those pieces are not in quarantine any more', 409);
    const good = whole(input.good, 'Good again');
    const rework = whole(input.rework, 'Rework');
    const scrap = whole(input.scrap, 'Scrap');
    const useAsIs = whole(input.useAsIs, 'Use as is');
    const total = good + useAsIs + rework + scrap;
    if (!total) throw new DomainError('How many are good, used as is, for rework or scrap?', 422);
    if (total > lot.left) throw new DomainError(`Only ${lot.left} pieces are left to decide (${total} given)${lot.rework ? `; ${lot.rework} are at rework` : ''}`, 422);
    const note = noteOf(input.note);
    const reason = await this.scrapReason(ctx, scrap, input.reason, note);
    const concession = useAsIs > 0 ? noteOf(input.concession) : null;
    if (useAsIs > 0 && (concession ?? '').length < 3) throw new DomainError('Say why they are used as is (at least 3 characters)', 422);
    const ok = customerOkOf(input, useAsIs, (await this.settings.get<boolean>(ctx, USE_AS_IS_CUSTOMER_OK, { plantId: loc.plant_id })).value !== false, await companyToday(ctx, loc.company_id));
    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: FG_DECISION, companyId: loc.company_id, plantId: loc.plant_id });
    const words = [good && `${good} good`, useAsIs && `${useAsIs} used as is (${concession}${ok.customerBy ? `; ${ok.customerBy} at the customer agreed` : ''})`, rework && `${rework} to rework`, scrap && `${scrap} scrapped (${reason?.label})`].filter(Boolean).join(', ');
    const f = { id, plantId: loc.plant_id, orderId: input.orderId, itemId: input.itemId, storageLocationId: input.storageLocationId, batch: input.batch };
    const materialDocId = await this.post(ctx, f, 'decide', good + useAsIs, scrap, `${reg.label}: ${words}${note ? `: ${note}` : ''}`);
    await ctx.tx.insert(fgDecisions).values({ ...f, tenantId: ctx.tenantId, goodQty: good, useAsIsQty: useAsIs, concession, ...ok, reworkQty: rework, scrapQty: scrap, reasonId: reason?.id ?? null, note, materialDocId, createdBy: ctx.userId });
    if (!rework) await this.docs.transition(ctx, { id, action: 'finish' });
    return { id, number: reg.label, good, useAsIs, rework, scrap };
  }

  private async rowOf(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const [f] = await ctx.tx.select().from(fgDecisions).where(eq(fgDecisions.id, id)).limit(1);
    if (!f) throw new DomainError('Decision not found', 404);
    return { f, doc: await this.docs.get(ctx, id) };
  }

  /** The rework's result: its good and its scrap, together all that went to rework */
  async reworked(ctx: Ctx, id: string, input: FgReworkInput) {
    const { f, doc } = await this.rowOf(ctx, id);
    if (doc.status !== 'rework') throw new DomainError(`${doc.label} has no rework open`, 409);
    const good = whole(input.good, 'Good');
    const scrap = whole(input.scrap, 'Scrap');
    if (good + scrap !== f.reworkQty) throw new DomainError(`Good and scrap add up to the ${f.reworkQty} pieces at rework (${good + scrap} given)`, 422);
    const note = noteOf(input.note);
    const reason = await this.scrapReason(ctx, scrap, input.reason, note);
    const reworkDocId = await this.post(ctx, f, 'rework', good, scrap, `${doc.label} reworked: ${good} good${scrap ? `, ${scrap} scrapped (${reason?.label})` : ''}${note ? `: ${note}` : ''}`);
    await ctx.tx.update(fgDecisions).set({ reworkGood: good, reworkScrap: scrap, reworkReasonId: reason?.id ?? null, reworkNote: note, reworkAt: new Date(), reworkDocId }).where(eq(fgDecisions.id, id));
    await this.docs.transition(ctx, { id, action: 'finish' });
    return { id, number: doc.label, good, scrap };
  }

  /** Cancelled with why: its pieces back in quarantine to decide again (refused once the good ones have gone on) */
  async cancel(ctx: Ctx, id: string, reason: unknown) {
    const why = noteOf(reason) ?? '';
    if (why.length < MIN_REASON) throw new DomainError(`Why is it cancelled? (at least ${MIN_REASON} characters)`, 422);
    const { f, doc } = await this.rowOf(ctx, id);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.label} is cancelled already`, 409);
    for (const posted of [f.reworkDocId, f.materialDocId]) if (posted) await this.ledger.reverse(ctx, posted, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return { id, number: doc.label };
  }
}
