import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import { localToday } from '../../common/local-dates';
import { sortOf } from '../../common/list-sort';
import type { Ctx } from '../../db/db.service';
import {
  companies, documents, items, jobCardSubmissions, materialDocuments, jobProductStops, operationCards, ordersReceived, productionReceiptDrafts, productionReceiptLines, productionReceiptOperations, productionReceipts, products, stockBalances, storageLocations, users,
} from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { STANDING_UNIT } from '../masters/domain/units';
import { JobCardService } from '../production/job-card.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { givenBy } from './domain/step-flow';
import { MACHINE_RATE } from './machine-rate';
import { OperationCardService } from './operation-card.service';
import { JobHoldsService } from './job-holds.service';
import { ScrapService } from './scrap.service';

/** The Production Receipt's document type (ERPNext: a Manufacture stock entry) */
export const PRD = 'PRD';
/** The setting: a job may receive this % more than it makes before it is refused (ERPNext: over production allowance) */
export const OVER_PRODUCTION_PCT = 'manufacturing.over_production_pct';
/**
 * The setting (owner 2026-12-13): what the last receipt does with the pieces its last step gave beyond the order and its
 * overs: 'stock' takes them into finished goods with the order's stock (not counted as received for it); 'off' leaves
 * them out (before: they vanished)
 */
export const EXTRA_PIECES = 'manufacturing.extra_pieces';
/** The setting (D7): the categories whose finished pieces skip their QC (none: every category is checked) */
export const FG_QC_SKIP_CATEGORIES = 'manufacturing.fg_qc_skip_categories';
/** The setting (F11; ERPNext: Add Corrective Operation Cost in Finished Good Valuation): rework time is in the finished goods' value */
export const REWORK_COST_IN_FG = 'manufacturing.rework_cost_in_fg';

const q3 = (n: number) => Math.round(n * 1000) / 1000;
const q4 = (n: number) => Math.round(n * 10000) / 10000;
const words = (s: string) => s.replace(/_/g, ' ');

/**
 * Production Receipts (manufacturing F5; ERPNext: the Work Order's Finish, a Manufacture stock entry): a job's finished
 * pieces into its finished goods store, as quality stock waiting for their QC (F6), kept for their order (special stock
 * order), batch the job's number. Never more of a product than its last step gave, less what was received (ERPNext:
 * refused until the operations are complete), nor above the job's quantity and the plant's over-production allowance.
 * Its material comes out of the job's work in process in the share of what is still to make (ERPNext: backflush as
 * transferred; the last receipt takes it all), at its value; with the steps' machine and labour time not charged yet, it
 * is the pieces' value. The job is completed when every product is received, or with a final receipt. The latest receipt
 * is cancelled with a reason while its goods are untouched; the job is in process again
 */
@Injectable()
export class ProductionReceiptService {
  constructor(
    private readonly docs: DocumentService,
    private readonly settings: SettingsService,
    private readonly org: OrgService,
    private readonly cards: JobCardService,
    private readonly items: ItemsService,
    private readonly ledger: StockLedgerService,
    private readonly opcs: OperationCardService,
    private readonly scrap: ScrapService,
    private readonly holds: JobHoldsService,
  ) {}

  /** The live receipts of the job, newest first: its receipts of what it made (none: a rework receipt's too, F11) */
  private async receiptsOf(ctx: Ctx, cardId: string, which: 'made' | 'all' = 'made') {
    return ctx.tx.select({ r: productionReceipts, number: documents.number, status: documents.status }).from(productionReceipts).innerJoin(documents, eq(documents.id, productionReceipts.id))
      .where(and(eq(productionReceipts.cardId, cardId), sql`${documents.status} <> 'cancelled'`, which === 'made' ? isNull(productionReceipts.reworkCardId) : undefined)).orderBy(desc(productionReceipts.createdAt));
  }

  /** What each product of the job may be received now: what its last step gave in pieces, less what was received */
  async finishForm(ctx: Ctx, cardId: string) {
    const card = await this.cards.get(ctx, cardId);
    const [submission] = await ctx.tx.select({ id: jobCardSubmissions.id }).from(jobCardSubmissions).where(and(eq(jobCardSubmissions.cardId, cardId), sql`${jobCardSubmissions.withdrawnAt} is null`)).limit(1);
    const steps = submission ? await this.opcs.stepsOf(ctx, submission.id) : [];
    const live = await this.receiptsOf(ctx, cardId);
    const lines = live.length ? await ctx.tx.select().from(productionReceiptLines).where(inArray(productionReceiptLines.receiptId, live.map((x) => x.r.id))) : [];
    const pct = Number((await this.settings.get<number>(ctx, OVER_PRODUCTION_PCT, { companyId: card.companyId, plantId: card.plantId })).value ?? 0);
    const totalUps = card.rows.reduce((t, r) => t + r.ups, 0) || 1;
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, card.companyId));
    // A product stopped on the job (F11) is asked no more
    const stopped = new Set((await ctx.tx.select({ sobId: jobProductStops.sobId }).from(jobProductStops).where(and(eq(jobProductStops.cardId, cardId), isNull(jobProductStops.resumedAt)))).map((x) => x.sobId));
    const rows = card.rows.map((r) => {
      const mine = steps.filter((s) => s.sobId === null || s.sobId === r.sobId).sort((a, b) => b.seq - a.seq);
      const last = mine[0];
      // The last step's good in pieces: its own when it is the product's; a sheet-level one shared by the products' UPS
      // Owner 2026-11-21: what it gave waiting for its in-process quality check is not received yet
      const given = last && !last.held ? givenBy(last) : 0;
      const made = !last ? 0 : last.unitOut === STANDING_UNIT.pcs ? (last.sobId ? given : given * (r.ups / totalUps)) : given * r.ups;
      const received = q3(lines.filter((l) => l.sobId === r.sobId && l.orderId === r.orderId).reduce((t, l) => t + Number(l.quantity), 0));
      const cap = Math.floor(r.productionQty * (1 + pct / 100));
      return {
        sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber, productName: r.productName, ups: r.ups, productionQty: r.productionQty,
        lastStep: last ? `${last.seq}. ${last.operation.replace(/_/g, ' ')}` : null, made: Math.floor(q3(made)), received, stopped: stopped.has(r.sobId),
        waitsForCheck: !!last?.held, cap,
        // What its last step gave beyond the order and its overs: the last receipt's extra pieces (EXTRA_PIECES)
        beyond: stopped.has(r.sobId) ? 0 : Math.max(0, Math.floor(q3(made)) - Math.max(cap, received)),
        max: stopped.has(r.sobId) ? 0 : Math.max(0, Math.min(Math.floor(q3(made)) - received, cap - received)),
      };
    });
    const asked = rows.filter((r) => !r.stopped);
    // Its waste since the receipt before, by weight: what this receipt posts into the scrap yard (weighed, it may differ)
    const est = await this.scrap.estimate(ctx, cardId);
    const extraPieces = (await this.settings.get<string>(ctx, EXTRA_PIECES, { companyId: card.companyId, plantId: card.plantId })).value !== 'off';
    return {
      today: localToday(company.timeZone), rows, extraPieces, toMake: asked.reduce((t, r) => t + r.productionQty, 0), received: q3(lines.filter((l) => !stopped.has(l.sobId)).reduce((t, l) => t + Number(l.quantity), 0)),
      // What its last receipt found short (ERPNext: the Work Order's process loss)
      processLoss: q3(live.reduce((t, x) => t + Number(x.r.processLoss), 0)), scrapKg: est.newKg, scrapWeighable: est.weighable,
    };
  }

  /**
   * The job's operating cost so far: each live entry's minutes at its machine's rate and its crew's labour; of its steps,
   * and of its corrective cards when the plant puts rework in the finished goods' value (F11). `reworkCardId`: that
   * rework card's own
   */
  private async operatingCostOf(ctx: Ctx, cardId: string, reworkCardId?: string) {
    const job = await this.cards.get(ctx, cardId);
    const withRework = (await this.settings.get<boolean>(ctx, REWORK_COST_IN_FG, { companyId: job.companyId, plantId: job.plantId })).value !== false;
    const kinds = reworkCardId ? sql`o.id = ${reworkCardId}` : withRework ? sql`o.kind in ('step', 'corrective')` : sql`o.kind = 'step'`;
    const [r] = (await ctx.tx.execute<{ cost: string }>(sql`
      select coalesce(sum((coalesce(e.make_ready_minutes, 0) + coalesce(e.running_minutes, 0)) / 60.0 * ${MACHINE_RATE}), 0) as cost
      from operation_card_rows e join operation_cards o on o.id = e.card_id
      join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null
      left join machines m on m.id = coalesce(e.machine_id, o.machine_id)
      where o.card_id = ${cardId} and e.reversed_at is null and ${kinds}`)).rows;
    return Number(r.cost);
  }

  /**
   * The steps' machine and labour time a receipt carries (backend/docs/erpnext-gap-review.md W6; ERPNext: the Manufacture
   * entry's operating cost, operation by operation). Of each step: what is left of its actual cost over what is left of
   * its output, in pieces, for the pieces received (a step of one product for that product's pieces); its planned cost a
   * piece while it has given nothing yet; on the last receipt all that is left of it. Corrective cards (when the plant
   * puts rework in the goods' value) in the share received, all on the last
   */
  private async operationsCharge(ctx: Ctx, cardId: string, lines: { sobId: string; quantity: number }[], final: boolean, share: number) {
    const job = await this.cards.get(ctx, cardId);
    const [submission] = await ctx.tx.select({ id: jobCardSubmissions.id, plannedCost: jobCardSubmissions.plannedCost }).from(jobCardSubmissions)
      .where(and(eq(jobCardSubmissions.cardId, cardId), isNull(jobCardSubmissions.withdrawnAt))).limit(1);
    if (!submission) return { total: 0, rows: [] as { opcId: string; pieces: number; cost: number }[] };
    const withRework = (await this.settings.get<boolean>(ctx, REWORK_COST_IN_FG, { companyId: job.companyId, plantId: job.plantId })).value !== false;
    const cost = new Map((await ctx.tx.execute<{ id: string; kind: string; cost: string }>(sql`
      select o.id, o.kind, coalesce(sum((coalesce(e.make_ready_minutes, 0) + coalesce(e.running_minutes, 0)) / 60.0 * ${MACHINE_RATE}), 0) as cost
      from operation_cards o join operation_card_rows e on e.card_id = o.id and e.reversed_at is null left join machines m on m.id = coalesce(e.machine_id, o.machine_id)
      where o.submission_id = ${submission.id} and o.kind in ('step', 'corrective') group by o.id, o.kind`)).rows.map((r) => [r.id, { kind: r.kind, cost: Number(r.cost) }]));
    // An outside step's cost: what its job worker charged on its inwards (ERPNext: the service cost in the finished good's rate)
    for (const r of (await ctx.tx.execute<{ opc_id: string; amount: string }>(sql`
      select c.opc_id, coalesce(sum(w.service_amount), 0) as amount from job_work_inwards w join job_work_challans c on c.id = w.challan_id
      where c.card_id = ${cardId} and w.cancelled_at is null group by c.opc_id`)).rows) {
      cost.set(r.opc_id, { kind: cost.get(r.opc_id)?.kind ?? 'step', cost: (cost.get(r.opc_id)?.cost ?? 0) + Number(r.amount) });
    }
    const live = (await this.receiptsOf(ctx, cardId)).map((x) => x.r);
    const charged = new Map((live.length ? await ctx.tx.select({ opcId: productionReceiptOperations.opcId, pieces: sql<string>`sum(${productionReceiptOperations.pieces})`, cost: sql<string>`sum(${productionReceiptOperations.cost})` })
      .from(productionReceiptOperations).where(inArray(productionReceiptOperations.receiptId, live.map((r) => r.id))).groupBy(productionReceiptOperations.opcId) : [])
      .map((r) => [r.opcId, { pieces: Number(r.pieces), cost: Number(r.cost) }]));
    // A receipt made before charges were kept step by step: what it charged spread over the steps by their cost
    const kept = new Set(live.length ? (await ctx.tx.select({ id: productionReceiptOperations.receiptId }).from(productionReceiptOperations).where(inArray(productionReceiptOperations.receiptId, live.map((r) => r.id)))).map((r) => r.id) : []);
    const legacy = live.filter((r) => !kept.has(r.id) && Number(r.operatingCost) > 0).reduce((t, r) => t + Number(r.operatingCost), 0);
    const allCost = [...cost.values()].reduce((t, c) => t + c.cost, 0);
    const steps = await this.opcs.stepsOf(ctx, submission.id);
    const planned = (submission.plannedCost as { operations?: { seq: number; value: number }[] } | null)?.operations ?? [];
    const target = (sobId: string | null) => job.rows.filter((r) => !sobId || r.sobId === sobId).reduce((t, r) => t + r.productionQty, 0);
    const piecesOf = (sobId: string | null) => lines.filter((l) => !sobId || l.sobId === sobId).reduce((t, l) => t + l.quantity, 0);
    const rows: { opcId: string; pieces: number; cost: number }[] = [];
    for (const st of steps) {
      const c = cost.get(st.id)?.cost ?? 0;
      const before = charged.get(st.id) ?? { pieces: 0, cost: 0 };
      const ch = { pieces: before.pieces, cost: before.cost + (allCost > 0 ? (legacy * c) / allCost : 0) };
      const goal = target(st.sobId);
      const pieces = piecesOf(st.sobId);
      const goodIn = st.plannedIn - st.allowance;
      const done = goodIn > 0 && goal > 0 ? (st.good / goodIn) * goal : 0;
      let amount = 0;
      let qty = pieces;
      if (final) amount = Math.max(0, c - ch.cost);
      else if (done > 0) {
        const remCost = c - ch.cost;
        const remQty = done - ch.pieces;
        if (remCost <= 0 || remQty <= 0 || pieces <= 0) continue;
        qty = Math.min(remQty, pieces);
        amount = (remCost / remQty) * qty;
      } else amount = goal > 0 ? ((planned.find((o) => o.seq === st.seq)?.value ?? 0) / goal) * pieces : 0;
      if (amount > 0 || qty > 0) rows.push({ opcId: st.id, pieces: q3(qty), cost: q4(amount) });
    }
    if (withRework) {
      for (const [opcId, c] of cost) {
        if (c.kind !== 'corrective') continue;
        const left = Math.max(0, c.cost - (charged.get(opcId)?.cost ?? 0));
        const amount = final ? left : left * share;
        if (amount > 0) rows.push({ opcId, pieces: 0, cost: q4(amount) });
      }
    }
    return { total: q4(rows.reduce((t, r) => t + r.cost, 0)), rows };
  }

  /** The floor stock its steps used so far (their live entries), at the value it left the floor with */
  private async floorValueOf(ctx: Ctx, cardId: string) {
    const [r] = (await ctx.tx.execute<{ v: string }>(sql`
      select coalesce(sum((select -sum(sm.value) from stock_movements sm where sm.material_doc_id = rm.material_doc_id and sm.item_id = rm.item_id and sm.quantity < 0)), 0) as v
      from operation_card_row_materials rm join operation_card_rows e on e.id = rm.row_id and e.reversed_at is null join operation_cards o on o.id = e.card_id
      where o.card_id = ${cardId}`)).rows;
    return Number(r.v);
  }

  /** The job's lots in its work in process */
  private async wipLotsOf(ctx: Ctx, cardId: string) {
    return ctx.tx.select({ itemId: stockBalances.itemId, storageLocationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity, uom: items.stockUom })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
      // Its material, not finished goods taken back to be reworked (F11: those go with their rework receipt)
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, cardId), sql`${stockBalances.quantity} > 0`, ne(items.itemType, 'finished')));
  }

  /**
   * What a receipt uses of the job's work in process, in the share of what is still to make (all of it on the last).
   * Its paper only as far as its steps took it (owner 2026-12-12): sheets still blank stay, to go back to the store
   * (Return leftovers); before, the last receipt used them too
   */
  async usedOf(ctx: Ctx, cardId: string, share: number) {
    const lots = await this.wipLotsOf(ctx, cardId);
    const paper = await this.opcs.paperUse(ctx, cardId);
    const isPaper = (itemId: string) => paper.itemIds.includes(itemId);
    const inWip = lots.filter((l) => isPaper(l.itemId)).reduce((t, l) => t + Number(l.quantity), 0);
    let paperLeft = q3(Math.max(0, inWip - paper.blank) * Math.min(1, share));
    return lots.map((l) => {
      if (!isPaper(l.itemId)) return { ...l, take: share >= 1 ? Number(l.quantity) : q3(Number(l.quantity) * share) };
      const take = q3(Math.min(Number(l.quantity), paperLeft));
      paperLeft = q3(paperLeft - take);
      return { ...l, take };
    }).filter((l) => l.take > 0);
  }

  /** The paper its steps took that no receipt used yet: what a close uses (the rest of its work in process stays) */
  async paperUsedAtClose(ctx: Ctx, cardId: string) {
    const paper = await this.opcs.paperUse(ctx, cardId);
    return (await this.usedOf(ctx, cardId, 1)).filter((l) => paper.itemIds.includes(l.itemId));
  }

  /**
   * A job closed (owner 2026-12-12): the sheets its steps printed or wasted are used out of its work in process, so
   * only the blank ones are left there to go back; before, they stayed in it for good. The posting is the closure's,
   * undone when it is re-opened
   */
  async useAtClose(ctx: Ctx, cardId: string, closureId: string, label: string) {
    const used = await this.paperUsedAtClose(ctx, cardId);
    if (!used.length) return null;
    const job = await this.cards.get(ctx, cardId);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, job.companyId));
    const doc = await this.ledger.post(ctx, {
      postingDate: localToday(company.timeZone), reference: { docId: cardId }, idempotencyKey: `JCC:${closureId}:used`, reason: `${label} closed: the paper its steps used`,
      lines: used.map((l) => ({ movementType: 'used_by_job', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, specialStock: 'job', specialRef: cardId, quantity: l.take, uom: l.uom })),
    }, { fromDocument: true });
    return doc.id;
  }

  /** The close's use of the paper undone (the job re-opened) */
  async undoCloseUse(ctx: Ctx, closureId: string, reason: string) {
    const [doc] = await ctx.tx.select({ id: materialDocuments.id }).from(materialDocuments).where(eq(materialDocuments.idempotencyKey, `JCC:${closureId}:used`)).limit(1);
    if (doc) await this.ledger.reverse(ctx, doc.id, reason, { fromDocument: true });
  }

  /** Finish (ERPNext: the Work Order's Finish): what each product gives now, into the finished goods store */
  async finish(ctx: Ctx, cardId: string, input: { receiptDate?: string | null; lines?: { sobId?: string; orderId?: string; quantity?: number }[]; final?: boolean; note?: string | null; scrapKg?: number | null }, opts: { draftId?: string; once?: boolean } = {}) {
    const job = await this.cards.locked(ctx, cardId);
    if (job.status === 'stopped') throw new DomainError(`Transaction not allowed against stopped Work Order ${job.number}: open it again first`, 409);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: a job receives its pieces while it is in process`, 409);
    const form = await this.finishForm(ctx, cardId);
    const receiptDate = String(input.receiptDate || form.today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receiptDate) || receiptDate > form.today) throw new DomainError(`The receipt date is a date like ${form.today}, not in the future`, 422);
    const asked = (input.lines ?? []).filter((l) => Number(l?.quantity) > 0);
    if (!asked.length && !input.final) throw new DomainError('Enter how many pieces of a product it gives', 422);
    const lines: ((typeof form.rows)[number] & { quantity: number })[] = [];
    for (const a of asked) {
      const row = form.rows.find((r) => r.sobId === a.sobId && (!a.orderId || r.orderId === a.orderId));
      if (!row) throw new DomainError('That product is not one this job makes', 422);
      const quantity = Number(a.quantity);
      if (!Number.isInteger(quantity)) throw new DomainError(`${row.productName}: pieces are whole`, 422);
      if (quantity > row.max && row.waitsForCheck) throw new DomainError(`${row.productName} (${row.orderNumber}): its last step (${row.lastStep}) waits for its in-process quality check: its pieces are received once the check is accepted`, 422);
      // ERPNext's words when the planned quantity (with Over Production %) is what stops it
      if (!row.stopped && row.received + quantity > row.cap && row.cap - row.received <= Math.floor(row.made) - row.received) {
        throw new DomainError(`Manufactured Qty (${row.received + quantity}) cannot be greater than planned quantity (${row.cap}) in Work Order ${job.number}: ${row.productName} (${row.orderNumber}), ${row.received} received, at most ${Math.max(0, row.cap - row.received)} more (System Settings › Over Production %)`, 422);
      }
      if (quantity > row.max) {
        throw new DomainError(`${row.productName} (${row.orderNumber}): at most ${row.max} pieces now: its last step (${row.lastStep ?? 'none'}) gave ${row.made}, ${row.received} received, the job makes ${row.productionQty}`, 422);
      }
      lines.push({ ...row, quantity });
    }
    // Sent twice from a screen (`once`, owner 2026-12-12): the same pieces received by the same person moments ago are
    // not received again
    if (opts.once && !opts.draftId && lines.length) {
      const pieces = lines.reduce((t, l) => t + l.quantity, 0);
      const [twin] = (await ctx.tx.execute<{ number: string }>(sql`
        select d.number from production_receipts r join documents d on d.id = r.id
        where r.card_id = ${cardId} and d.status <> 'cancelled' and d.created_by is not distinct from ${ctx.userId} and d.created_at > now() - interval '20 seconds' and d.created_at <> now()
          and (select coalesce(sum(l.quantity), 0) from production_receipt_lines l where l.receipt_id = r.id) = ${pieces} order by d.created_at desc limit 1`)).rows;
      if (twin) throw new DomainError(`${twin.number} received these ${pieces} pieces a moment ago; they are not received twice`, 409);
    }
    if (input.final) {
      // Its last receipt uses all its work in process: none of it may still be at a job worker
      const out = (await ctx.tx.execute<{ number: string }>(sql`select d.number from job_work_challans c join documents d on d.id = c.id where c.card_id = ${cardId} and d.status in ('sent', 'partly_received') order by d.number`)).rows.map((r) => r.number);
      if (out.length) throw new DomainError(`${job.number}'s work is still at the job worker on ${out.join(', ')}: record its inward before the last receipt`, 409);
    }
    // Completing the job (its last receipt, or every product in): none of its Operation Cards may be running on a timer
    // or paused (owner 2026-11-22, the ERPNext check: a timer left on a completed job could never be completed)
    const completes = !!input.final || form.rows.every((r) => r.stopped || r.received + lines.filter((l) => l.sobId === r.sobId && l.orderId === r.orderId).reduce((t, l) => t + l.quantity, 0) >= r.productionQty);
    if (completes) {
      const live = (await ctx.tx.execute<{ number: string; status: string }>(sql`
        select d.number, d.status from operation_cards o join documents d on d.id = o.id
        where o.card_id = ${cardId} and (d.status = 'on_hold' or exists (select 1 from operation_card_timers t where t.opc_id = o.id and t.ended_at is null)) order by d.number`)).rows;
      if (live.length) {
        throw new DomainError(`${job.number} would be completed, but ${live.map((l) => `${l.number} (${l.status === 'on_hold' ? 'paused' : 'running'})`).join(', ')} ${live.length === 1 ? 'is' : 'are'} not done: complete ${live.length === 1 ? 'it' : 'them'} on the Shop Floor first`, 409);
      }
    }
    const pieces = lines.reduce((t, l) => t + l.quantity, 0);
    // The last receipt's extra pieces (owner 2026-12-13): what the last step gave beyond the order and its overs goes into
    // finished goods with its order's stock, not lost; they carry their share of the job's value
    const extras = input.final && form.extraPieces ? form.rows.filter((r) => !r.stopped).map((r) => {
      const now = lines.filter((l) => l.sobId === r.sobId && l.orderId === r.orderId).reduce((t, l) => t + l.quantity, 0);
      return { ...r, quantity: Math.max(0, r.made - Math.max(r.cap, r.received + now)) };
    }).filter((r) => r.quantity > 0) : [];
    const extraPieces = extras.reduce((t, r) => t + r.quantity, 0);
    const left = Math.max(1, form.toMake - form.received);
    const share = input.final ? 1 : Math.min(1, pieces / left);

    // A draft's Submit keeps its number (owner 2026-12-02); else the receipt is made and submitted at once
    const prdId = opts.draftId ?? crypto.randomUUID();
    const reg = opts.draftId ? { label: (await this.docs.get(ctx, prdId)).label as string }
      : await this.docs.register(ctx, { id: prdId, docType: PRD, companyId: job.companyId, plantId: job.plantId, from: { id: cardId, relation: 'received_as' } });
    await this.docs.transition(ctx, { id: prdId, action: 'submit' });
    if (opts.draftId) await ctx.tx.update(productionReceiptDrafts).set({ closedAt: new Date() }).where(eq(productionReceiptDrafts.id, prdId));
    const places = await this.org.manufacturingPlaces(ctx, job.plantId);
    // The material: out of the job's work in process, in the share of what is still to make (all of it on the last)
    const used = await this.usedOf(ctx, cardId, share);
    let materialValue = 0;
    let consumptionDocId: string | null = null;
    if (used.length) {
      const doc = await this.ledger.post(ctx, {
        postingDate: receiptDate, reference: { docId: prdId }, idempotencyKey: `PRD:${prdId}:used`, reason: `${reg.label}: ${job.number}'s material used`,
        // The receipt's consumption has no line of its own: the receipt is its source
        lines: used.map((l) => ({ movementType: 'used_by_job', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, specialStock: 'job', specialRef: cardId, quantity: l.take, uom: l.uom, source: { docType: PRD, lineId: prdId } })),
      }, { fromDocument: true });
      materialValue = q4(-doc.movements.reduce((t, m) => t + m.value, 0));
      consumptionDocId = doc.id;
    }
    // The steps' machine and labour time it carries, step by step (W6)
    const charge = await this.operationsCharge(ctx, cardId, lines.map((l) => ({ sobId: l.sobId, quantity: l.quantity })), !!input.final, share);
    const operatingCost = charge.total;
    // The last receipt: what is short of each product the job makes is its process loss (ERPNext: Consider Process Loss)
    const processLoss = input.final ? form.rows.filter((r) => !r.stopped).reduce((t, r) => t + Math.max(0, r.productionQty - r.received - lines.filter((l) => l.sobId === r.sobId && l.orderId === r.orderId).reduce((x, l) => x + l.quantity, 0)), 0) : 0;
    // The floor stock used at its steps (ink, glue: D4) not charged yet, in the same share (owner 2026-11-15: the
    // finished goods carry the job's whole cost)
    const floorCharged = (await this.receiptsOf(ctx, cardId)).reduce((t, x) => t + Number(x.r.floorValue), 0);
    const floorValue = q4(Math.max(0, (await this.floorValueOf(ctx, cardId)) - floorCharged) * share);
    materialValue = q4(materialValue + floorValue);
    // Its scrap: the steps' waste since the receipt before (or what was weighed) into the scrap yard; its value off the goods'
    const est = await this.scrap.estimate(ctx, cardId);
    const scrapAsked = input.scrapKg === undefined || input.scrapKg === null ? est.newKg : Number(input.scrapKg);
    if (!Number.isFinite(scrapAsked) || scrapAsked < 0) throw new DomainError('Scrap is 0 or more Kg', 422);
    const scrap = await this.scrap.post(ctx, { plantId: job.plantId, receiptId: prdId, label: reg.label, postingDate: receiptDate, kg: scrapAsked });
    // Its value comes off the goods in the share received, as the time does (all of what is left on the last)
    const made = await this.receiptsOf(ctx, cardId);
    const pool = made.reduce((t, x) => t + Number(x.r.scrapValue) - Number(x.r.scrapCredit), 0) + scrap.value;
    const scrapCredit = q4(Math.max(0, pool) * share);
    const value = Math.max(0, materialValue + operatingCost - scrapCredit);
    const scrapCols = { scrapKg: String(scrap.kg), scrapCountedKg: String(est.newKg), scrapValue: String(scrap.value), scrapDocId: scrap.docId, scrapCredit: String(scrapCredit), processLoss: String(processLoss) };

    let receiptDocId: string | null = null;
    const values = lines.map((l) => (pieces + extraPieces > 0 ? q4((value * l.quantity) / (pieces + extraPieces)) : 0));
    // The extra pieces: into finished goods in the order's stock, not counted as received for it (a repeat order takes
    // them with Finished goods to another order), batch the job's number; waiting for the receipt's QC with its pieces
    // (audit 2026-12-13: they went in usable, never inspected), usable at once only for a category that skips QC
    let extraDocId: string | null = null;
    const skip = new Set((await this.settings.get<string[]>(ctx, FG_QC_SKIP_CATEGORIES, { companyId: job.companyId, plantId: job.plantId })).value ?? []);
    if (extras.length) {
      const products_ = await ctx.tx.select({ orderId: ordersReceived.id, productId: products.id, name: products.name, status: products.status, categoryId: ordersReceived.categoryId }).from(ordersReceived)
        .innerJoin(products, eq(products.id, ordersReceived.productId)).where(inArray(ordersReceived.id, extras.map((e) => e.orderId)));
      const posted = [];
      for (const e of extras) {
        const p = products_.find((x) => x.orderId === e.orderId);
        if (!p) throw new DomainError(`${e.orderNumber} has no product: its extra pieces can't be received`, 409);
        posted.push({ itemId: (await this.items.finishedFor(ctx, { id: p.productId, name: p.name, status: p.status })).id, orderId: e.orderId, quantity: e.quantity, stockType: skip.has(p.categoryId ?? '') ? 'unrestricted' : 'quality' });
      }
      const rate = pieces + extraPieces > 0 ? value / (pieces + extraPieces) : 0;
      const doc = await this.ledger.post(ctx, {
        postingDate: receiptDate, reference: { docId: prdId }, idempotencyKey: `PRD:${prdId}:extra`, reason: `${reg.label}: ${job.number}'s extra pieces, beyond its order and overs`,
        lines: posted.map((x) => ({ source: { docType: PRD, lineId: prdId }, movementType: 'production_receipt', itemId: x.itemId, storageLocationId: places.fg.id, stockType: x.stockType, specialStock: 'order', specialRef: x.orderId, batch: job.number as string, quantity: x.quantity, rate })),
      }, { fromDocument: true });
      extraDocId = doc.id;
    }
    const extraCols = { extraPieces: String(extraPieces), extraDocId };
    if (lines.length) {
      const productRows = await ctx.tx.select({ orderId: ordersReceived.id, productId: products.id, name: products.name, status: products.status, categoryId: ordersReceived.categoryId }).from(ordersReceived)
        .innerJoin(products, eq(products.id, ordersReceived.productId)).where(inArray(ordersReceived.id, lines.map((l) => l.orderId)));
      const fg: string[] = [];
      for (const l of lines) {
        const p = productRows.find((x) => x.orderId === l.orderId);
        if (!p) throw new DomainError(`${l.orderNumber} has no product: its finished goods can't be received`, 409);
        fg.push((await this.items.finishedFor(ctx, { id: p.productId, name: p.name, status: p.status })).id);
      }
      // Each receipt line's id, known before its posting: the source line of its pieces
      const lineIds = lines.map(() => crypto.randomUUID());
      const doc = await this.ledger.post(ctx, {
        postingDate: receiptDate, reference: { docId: prdId }, idempotencyKey: `PRD:${prdId}:received`, reason: `${reg.label}: ${job.number}'s pieces received`,
        lines: lines.map((l, i) => ({
          source: { docType: PRD, lineId: lineIds[i] },
          // Quality stock waiting for its QC (F6), or usable at once for a category that skips it (D7)
          movementType: 'production_receipt', itemId: fg[i], storageLocationId: places.fg.id, stockType: skip.has(productRows.find((x) => x.orderId === l.orderId)?.categoryId ?? '') ? 'unrestricted' : 'quality', specialStock: 'order', specialRef: l.orderId,
          batch: job.number as string, quantity: l.quantity, rate: l.quantity > 0 ? values[i] / l.quantity : 0,
        })),
      }, { fromDocument: true });
      receiptDocId = doc.id;
      await ctx.tx.insert(productionReceipts).values({
        id: prdId, tenantId: ctx.tenantId, companyId: job.companyId, plantId: job.plantId, cardId, receiptDate, final: !!input.final,
        materialValue: String(materialValue), floorValue: String(floorValue), operatingCost: String(operatingCost), consumptionDocId, receiptDocId, note: input.note?.trim() || null, createdBy: ctx.userId, ...scrapCols, ...extraCols,
      });
      for (const [i, l] of lines.entries()) {
        await ctx.tx.insert(productionReceiptLines).values({ id: lineIds[i], tenantId: ctx.tenantId, receiptId: prdId, lineNo: i + 1, sobId: l.sobId, orderId: l.orderId, itemId: fg[i], batch: job.number as string, quantity: String(l.quantity), value: String(values[i]) });
      }
    } else {
      // A final receipt with nothing more to take in: the material and time left are the job's loss
      await ctx.tx.insert(productionReceipts).values({
        id: prdId, tenantId: ctx.tenantId, companyId: job.companyId, plantId: job.plantId, cardId, receiptDate, final: true,
        materialValue: String(materialValue), floorValue: String(floorValue), operatingCost: String(operatingCost), consumptionDocId, receiptDocId: null, note: input.note?.trim() || null, createdBy: ctx.userId, ...scrapCols, ...extraCols,
      });
    }
    for (const o of charge.rows) await ctx.tx.insert(productionReceiptOperations).values({ tenantId: ctx.tenantId, receiptId: prdId, opcId: o.opcId, pieces: String(o.pieces), cost: String(o.cost) });
    const after = await this.finishForm(ctx, cardId);
    if (input.final || after.rows.every((r) => r.stopped || r.received >= r.productionQty)) {
      await this.docs.transition(ctx, { id: cardId, action: 'finish' });
      // Completed: what its MRs still hold is freed (ERPNext: the reservation released at Completed)
      await this.holds.release(ctx, cardId, 'completed', `${job.number} completed (${reg.label})`);
      // Its Operation Cards follow (owner 2026-11-22): those worked on are completed (their entries stand), those nobody
      // started cancelled; kept on the receipt, so its cancel puts them back
      const cards = (await ctx.tx.execute<{ id: string; status: string }>(sql`
        select o.id, d.status from operation_cards o join documents d on d.id = o.id where o.card_id = ${cardId} and d.status in ('open', 'work_in_progress')`)).rows;
      const why = `${job.number} completed (${reg.label})`;
      for (const c of cards) await this.docs.transition(ctx, c.status === 'open' ? { id: c.id, action: 'cancel', reason: why } : { id: c.id, action: 'complete' });
      const cancelledOpcIds = cards.filter((c) => c.status === 'open').map((c) => c.id);
      const completedOpcIds = cards.filter((c) => c.status === 'work_in_progress').map((c) => c.id);
      if (cards.length) await ctx.tx.update(productionReceipts).set({ cancelledOpcIds, completedOpcIds }).where(eq(productionReceipts.id, prdId));
    }
    return this.get(ctx, prdId);
  }

  /** One receipt as its page shows it */
  async get(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ r: productionReceipts, number: documents.number, status: documents.status, by: users.name }).from(productionReceipts)
      .innerJoin(documents, eq(documents.id, productionReceipts.id)).leftJoin(users, eq(users.id, productionReceipts.createdBy)).where(eq(productionReceipts.id, id)).limit(1);
    if (!r) throw new DomainError('Production Receipt not found', 404);
    const job = await this.docs.get(ctx, r.r.cardId);
    const lines = await ctx.tx.select({ l: productionReceiptLines, itemName: items.name, orderNumber: documents.number }).from(productionReceiptLines)
      .innerJoin(items, eq(items.id, productionReceiptLines.itemId)).leftJoin(documents, eq(documents.id, productionReceiptLines.orderId))
      .where(eq(productionReceiptLines.receiptId, id)).orderBy(asc(productionReceiptLines.lineNo));
    const used = r.r.consumptionDocId ? (await this.ledger.get(ctx, r.r.consumptionDocId)).movements : [];
    const usedNames = used.length ? await ctx.tx.select({ id: items.id, name: items.name, uom: items.stockUom }).from(items).where(inArray(items.id, [...new Set(used.map((m) => m.itemId))])) : [];
    const pieces = lines.reduce((t, x) => t + Number(x.l.quantity), 0);
    const total = Math.max(0, Number(r.r.materialValue) + Number(r.r.operatingCost) - Number(r.r.scrapCredit));
    return {
      id, number: r.number, status: r.status, job: { id: r.r.cardId, number: job.label, status: job.status }, receiptDate: r.r.receiptDate, final: r.r.final, note: r.r.note,
      // A rework receipt (F11): the rework card it takes the reworked pieces of
      rework: r.r.reworkCardId ? { id: r.r.reworkCardId, number: (await this.docs.get(ctx, r.r.reworkCardId)).label } : null,
      // Its QC (F6): the check that decided it, or what still waits for one
      check: (await ctx.tx.execute<{ id: string; number: string }>(sql`select c.id, d.number from fg_quality_checks c join documents d on d.id = c.id where c.receipt_id = ${id} and d.status <> 'cancelled' limit 1`)).rows[0] ?? null,
      // Its packs (owner 2026-12-13): how many recorded and held
      packs: (await ctx.tx.execute<{ count: number; held: number }>(sql`select count(*)::int as count, count(*) filter (where held)::int as held from fg_packs where receipt_id = ${id}`)).rows[0],
      awaitingQc: r.r.receiptDocId || r.r.extraDocId ? Number((await ctx.tx.execute<{ q: string }>(sql`select coalesce(sum(quantity), 0) as q from stock_movements where material_doc_id in (${r.r.receiptDocId}, ${r.r.extraDocId}) and stock_type = 'quality' and quantity > 0`)).rows[0].q) : 0,
      by: r.by, at: r.r.createdAt,
      lines: lines.map((x) => ({ lineNo: x.l.lineNo, itemName: x.itemName, orderNumber: x.orderNumber, batch: x.l.batch, quantity: Number(x.l.quantity), value: Number(x.l.value), rate: Number(x.l.quantity) ? q4(Number(x.l.value) / Number(x.l.quantity)) : 0 })),
      used: used.map((m) => ({ itemName: usedNames.find((n) => n.id === m.itemId)?.name ?? '', uom: usedNames.find((n) => n.id === m.itemId)?.uom ?? '', batch: m.batch, quantity: -m.quantity, value: -m.value })),
      // Its extra pieces (0288): beyond the order and its overs, in finished goods with the order's stock
      extra: Number(r.r.extraPieces) > 0 ? { pieces: Number(r.r.extraPieces), lines: await (async () => {
        const moves = r.r.extraDocId ? (await this.ledger.get(ctx, r.r.extraDocId)).movements.filter((m) => m.quantity > 0) : [];
        const names = moves.length ? await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, [...new Set(moves.map((m) => m.itemId))])) : [];
        return moves.map((m) => ({ itemName: names.find((n) => n.id === m.itemId)?.name ?? '', batch: m.batch, quantity: m.quantity }));
      })() } : null,
      cost: { material: Number(r.r.materialValue), operating: Number(r.r.operatingCost), scrapKg: Number(r.r.scrapKg), scrap: Number(r.r.scrapValue), scrapCredit: Number(r.r.scrapCredit), total, perPiece: pieces ? q4(total / pieces) : 0, pieces },
    };
  }

  /** The job's receipts (its page), newest first */
  async ofJob(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ id: productionReceipts.id, number: documents.number, status: documents.status, receiptDate: productionReceipts.receiptDate, final: productionReceipts.final,
      pieces: sql<string>`(select coalesce(sum(l.quantity), 0) from production_receipt_lines l where l.receipt_id = ${qualified(productionReceipts.id)})` })
      .from(productionReceipts).innerJoin(documents, eq(documents.id, productionReceipts.id)).where(eq(productionReceipts.cardId, cardId)).orderBy(desc(productionReceipts.createdAt));
    return rows.map((x) => ({ ...x, pieces: Number(x.pieces) }));
  }

  /**
   * Production Receipts (owner 2026-11-17: their own list, the Job Sheet style list), newest first: its job, its pieces, its
   * loss; ?q= its number or its job's. One status (?status=) or several (the list's tabs); none: all of them
   */
  async list(ctx: Ctx, input: { plantIds: string[] | 'all'; status?: string | null; statuses?: string[] | null; q?: string | null; sort?: string | null; page?: number; limit?: number }) {
    const shown = ['posted', 'cancelled'];
    // Drafts (owner 2026-12-02): their own tab, first in All; they have no receipt row yet
    const wantDrafts = !(input.statuses ?? []).includes('to_inspect') && input.status !== 'to_inspect'
      && ((input.statuses ?? []).includes('draft') || input.status === 'draft' || (!(input.statuses ?? []).length && !input.status));
    const onlyDrafts = ((input.statuses ?? []).length ? (input.statuses ?? []).every((x) => x === 'draft') : input.status === 'draft');
    const drafts = wantDrafts ? await this.drafts(ctx, input.plantIds, input.q ?? null) : [];
    if (onlyDrafts) {
      const p = Math.max(1, Math.floor(input.page ?? 1));
      const l = Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
      return { data: drafts.slice((p - 1) * l, p * l), pagination: { total: drafts.length, page: p, limit: l, totalPages: Math.ceil(drafts.length / l), hasNextPage: p * l < drafts.length, hasPrevPage: p > 1 } };
    }
    // To Inspect (owner 2026-12-02, FG Quality Checks' first tab): posted, with pieces in quality stock and no live check
    const toInspect = (input.statuses ?? []).includes('to_inspect') || input.status === 'to_inspect';
    const several = (input.statuses ?? []).filter((x) => shown.includes(x));
    const statuses = toInspect ? ['posted'] : several.length ? several : input.status && shown.includes(input.status) ? [input.status] : shown;
    const scope = and(input.plantIds === 'all' ? sql`true` : input.plantIds.length ? inArray(productionReceipts.plantId, input.plantIds) : sql`false`, toInspect ? sql`(exists (select 1 from production_receipt_lines l where l.receipt_id = ${qualified(productionReceipts.id)}) or ${qualified(productionReceipts.extraPieces)} > 0)
      and not exists (select 1 from fg_quality_checks c join documents cd on cd.id = c.id where c.receipt_id = ${qualified(productionReceipts.id)} and cd.status <> 'cancelled')
      and exists (select 1 from stock_movements m where m.material_doc_id in (${qualified(productionReceipts.receiptDocId)}, ${qualified(productionReceipts.extraDocId)}) and m.stock_type = 'quality')` : undefined);
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const q = input.q?.trim();
    const like = q ? `%${q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const jobNo = sql`(select d2.number from documents d2 where d2.id = ${qualified(productionReceipts.cardId)})`;
    const where = and(scope, inArray(documents.status, statuses), like ? sql`(${documents.number} ilike ${like} or ${jobNo} ilike ${like})` : undefined);
    const rows = await ctx.tx.select({
      id: productionReceipts.id, number: documents.number, status: documents.status, receiptStatus: documents.status, jobId: productionReceipts.cardId, jobNumber: sql<string>`${jobNo}`, receiptDate: productionReceipts.receiptDate, final: productionReceipts.final,
      rework: sql<boolean>`${productionReceipts.reworkCardId} is not null`, processLoss: productionReceipts.processLoss,
      // Inspected (a live check on it): nothing on it can change any more, its list's Edit is greyed out
      inspected: sql<boolean>`exists (select 1 from fg_quality_checks c join documents cd on cd.id = c.id where c.receipt_id = ${qualified(productionReceipts.id)} and cd.status <> 'cancelled')`,
      pieces: sql<string>`(select coalesce(sum(l.quantity), 0) from production_receipt_lines l where l.receipt_id = ${qualified(productionReceipts.id)})`,
    }).from(productionReceipts).innerJoin(documents, eq(documents.id, productionReceipts.id)).where(where)
      .orderBy(...sortOf(input.sort, { number: documents.number, receiptDate: productionReceipts.receiptDate, createdAt: productionReceipts.createdAt, status: documents.status, jobNumber: jobNo }, [desc(productionReceipts.createdAt), desc(productionReceipts.id)])).limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(productionReceipts).innerJoin(documents, eq(documents.id, productionReceipts.id)).where(where);
    // The drafts first, on the first page
    const shownRows = rows.map((r) => ({ ...r, pieces: Number(r.pieces), processLoss: Number(r.processLoss ?? 0) }));
    const all = page === 1 ? [...drafts, ...shownRows] : shownRows;
    const count = total + drafts.length;
    return {
      data: all,
      pagination: { total: count, page, limit, totalPages: Math.ceil(count / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
    };
  }

  // ── Drafts (owner 2026-12-02; ERPNext: Finish makes a draft Manufacture entry, Submit posts it) ──────────────────────

  /** The open drafts of the plants (the list's rows), newest first */
  private async drafts(ctx: Ctx, plantIds: string[] | 'all', q: string | null) {
    const like = q?.trim() ? `%${q.trim().replace(/[%_\\]/g, '\\$&')}%` : null;
    const rows = (await ctx.tx.execute<{ id: string; number: string; card_id: string; job_number: string; receipt_date: string; final: boolean; lines: { quantity: number }[] }>(sql`
      select d.id, doc.number, d.card_id, jd.number as job_number, d.receipt_date, d.final, d.lines
      from production_receipt_drafts d join documents doc on doc.id = d.id join documents jd on jd.id = d.card_id
      where d.closed_at is null and doc.status = 'draft' ${plantIds === 'all' ? sql`` : plantIds.length ? sql`and d.plant_id in ${plantIds}` : sql`and false`}
        ${like ? sql`and (doc.number ilike ${like} or jd.number ilike ${like})` : sql``}
      order by d.created_at desc`)).rows;
    return rows.map((r) => ({
      id: r.id, number: r.number, status: 'draft', receiptStatus: 'draft', jobId: r.card_id, jobNumber: r.job_number, receiptDate: r.receipt_date, final: r.final, rework: false,
      processLoss: 0, inspected: false, pieces: (r.lines ?? []).reduce((t, l) => t + Number(l.quantity ?? 0), 0),
    }));
  }

  /** A draft as its page shows it: the job's products with what each may be received now, the pieces asked */
  async draftView(ctx: Ctx, id: string) {
    const [d] = await ctx.tx.select().from(productionReceiptDrafts).where(eq(productionReceiptDrafts.id, id)).limit(1);
    if (!d) throw new DomainError('Production Receipt not found', 404);
    const doc = await this.docs.get(ctx, id);
    const job = await this.docs.get(ctx, d.cardId);
    const form = doc.status === 'draft' && job.status === 'in_process' ? await this.finishForm(ctx, d.cardId) : null;
    const asked = (sobId: string, orderId: string) => d.lines.find((l) => l.sobId === sobId && l.orderId === orderId)?.quantity ?? 0;
    return {
      id, number: doc.label, status: doc.status, draft: true, job: { id: d.cardId, number: job.label, status: job.status }, receiptDate: d.receiptDate, final: d.final, note: d.note,
      scrapKg: d.scrapKg === null ? null : Number(d.scrapKg), scrapEstimate: form?.scrapKg ?? null, rework: null, check: null, awaitingQc: 0, at: d.createdAt,
      lines: (form?.rows ?? []).map((r, i) => ({ lineNo: i + 1, sobId: r.sobId, orderId: r.orderId, orderNumber: r.orderNumber, itemName: r.productName, productName: r.productName, quantity: asked(r.sobId, r.orderId), max: r.max, made: r.made, received: r.received, productionQty: r.productionQty, stopped: r.stopped, waitsForCheck: r.waitsForCheck,
        // Beyond the order and its overs: the last receipt's extra pieces (EXTRA_PIECES; 0 when the setting is off)
        extra: form?.extraPieces && !r.stopped ? Math.max(0, r.made - Math.max(r.cap, r.received + asked(r.sobId, r.orderId))) : 0, cap: form?.extraPieces ? r.cap : null })),
      pieces: d.lines.reduce((t, l) => t + Number(l.quantity), 0),
    };
  }

  private draftInput(form: Awaited<ReturnType<ProductionReceiptService['finishForm']>>, input: { receiptDate?: string | null; lines?: { sobId?: string; orderId?: string; quantity?: number }[]; final?: boolean; scrapKg?: number | null; note?: string | null }, before?: typeof productionReceiptDrafts.$inferSelect) {
    const receiptDate = String(input.receiptDate || before?.receiptDate || form.today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receiptDate) || receiptDate > form.today) throw new DomainError(`The receipt date is a date like ${form.today}, not in the future`, 422);
    const lines = input.lines ? input.lines.filter((l) => Number(l?.quantity) > 0).map((l) => {
      const row = form.rows.find((r) => r.sobId === l.sobId && (!l.orderId || r.orderId === l.orderId));
      if (!row) throw new DomainError('That product is not one this job makes', 422);
      const quantity = Number(l.quantity);
      if (!Number.isInteger(quantity)) throw new DomainError(`${row.productName}: pieces are whole`, 422);
      return { sobId: row.sobId, orderId: row.orderId, quantity };
    }) : before?.lines ?? form.rows.filter((r) => !r.stopped && r.max > 0).map((r) => ({ sobId: r.sobId, orderId: r.orderId, quantity: r.max }));
    const scrap = input.scrapKg === undefined ? (before?.scrapKg ?? null) : input.scrapKg === null || (input.scrapKg as unknown) === '' ? null : Number(input.scrapKg);
    if (scrap !== null && (!Number.isFinite(Number(scrap)) || Number(scrap) < 0)) throw new DomainError('Scrap is 0 or more Kg', 422);
    const note = input.note === undefined ? before?.note ?? null : String(input.note ?? '').trim() || null;
    return { receiptDate, lines, final: input.final === undefined ? before?.final ?? false : !!input.final, scrapKg: scrap === null ? null : String(scrap), note };
  }

  /** The job's steps still open (not completed or cancelled), in order: production is finished when there is none */
  private async openSteps(ctx: Ctx, cardId: string) {
    return (await ctx.tx.execute<{ number: string; operation: string }>(sql`
      select od.number, o.operation from operation_cards o join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null join documents od on od.id = o.id
      where o.card_id = ${cardId} and o.kind = 'step' and od.status not in ('completed', 'cancelled') order by o.seq`)).rows;
  }

  /**
   * Send to Production Receipt (owner 2026-12-02: the Work Order's button once every process of its plan is complete; ERPNext:
   * Finish makes a draft Manufacture entry): a draft, the job's last receipt with what each product may be received; nothing
   * moves until its Submit. Pressed again while it is open, the same draft
   */
  async draft(ctx: Ctx, cardId: string, input: { receiptDate?: string | null; lines?: { sobId?: string; orderId?: string; quantity?: number }[]; final?: boolean; scrapKg?: number | null; note?: string | null } = {}) {
    const job = await this.cards.locked(ctx, cardId);
    if (job.status === 'stopped') throw new DomainError(`Transaction not allowed against stopped Work Order ${job.number}: open it again first`, 409);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: a job receives its pieces while it is in process`, 409);
    const [open] = await ctx.tx.select().from(productionReceiptDrafts).where(and(eq(productionReceiptDrafts.cardId, cardId), isNull(productionReceiptDrafts.closedAt))).limit(1);
    if (open) return this.draftView(ctx, open.id);
    const left = await this.openSteps(ctx, cardId);
    if (left.length) throw new DomainError(`${job.number}'s production is not finished: ${left.map((l) => `${l.number} (${l.operation.replace(/_/g, ' ')})`).join(', ')} still open. Complete every process first`, 409);
    const form = await this.finishForm(ctx, cardId);
    // What the last step gave waiting for its in-process check is not received yet: the draft waits for the check
    const held = form.rows.filter((r) => !r.stopped && r.waitsForCheck);
    if (held.length) throw new DomainError(`${held.map((r) => `${r.productName} (${r.lastStep})`).join(', ')}: waiting for its in-process quality check. Send to Production Receipt once the check is accepted`, 409);
    if (!form.rows.some((r) => !r.stopped && r.max > 0)) throw new DomainError(`${job.number} has nothing to receive: its last step gave no good pieces`, 409);
    const f = this.draftInput(form, { final: true, ...input });
    const id = crypto.randomUUID();
    await this.docs.register(ctx, { id, docType: PRD, companyId: job.companyId, plantId: job.plantId, from: { id: cardId, relation: 'received_as' } });
    await ctx.tx.insert(productionReceiptDrafts).values({ id, tenantId: ctx.tenantId, companyId: job.companyId, plantId: job.plantId, cardId, ...f, createdBy: ctx.userId });
    return this.draftView(ctx, id);
  }

  /** Whether the Work Order shows Send to Production Receipt: in process, every process complete; its open draft if any */
  async receiptState(ctx: Ctx, cardId: string) {
    const [open] = await ctx.tx.select({ id: productionReceiptDrafts.id, number: documents.number }).from(productionReceiptDrafts).innerJoin(documents, eq(documents.id, productionReceiptDrafts.id))
      .where(and(eq(productionReceiptDrafts.cardId, cardId), isNull(productionReceiptDrafts.closedAt))).limit(1);
    const left = await this.openSteps(ctx, cardId);
    return { productionFinished: left.length === 0, openDraft: open ?? null };
  }

  /** A draft changed: its date, the pieces of each product, last receipt or not, the scrap weighed, its note */
  async updateDraft(ctx: Ctx, id: string, input: { receiptDate?: string | null; lines?: { sobId?: string; orderId?: string; quantity?: number }[]; final?: boolean; scrapKg?: number | null; note?: string | null }) {
    const [d] = await ctx.tx.select().from(productionReceiptDrafts).where(eq(productionReceiptDrafts.id, id)).limit(1);
    if (!d || d.closedAt) throw new DomainError('Only a draft Production Receipt is changed', 409);
    const job = await this.cards.locked(ctx, d.cardId);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: a job receives its pieces while it is in process`, 409);
    const f = this.draftInput(await this.finishForm(ctx, d.cardId), input, d);
    await ctx.tx.update(productionReceiptDrafts).set({ ...f, updatedAt: new Date() }).where(eq(productionReceiptDrafts.id, id));
    return this.draftView(ctx, id);
  }

  /** A draft (no receipt row yet) or not */
  async isDraft(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ id: productionReceipts.id }).from(productionReceipts).where(eq(productionReceipts.id, id)).limit(1);
    if (r) return false;
    const [d] = await ctx.tx.select({ id: productionReceiptDrafts.id }).from(productionReceiptDrafts).where(eq(productionReceiptDrafts.id, id)).limit(1);
    return !!d;
  }

  /** A draft cancelled with a reason: it moved nothing, only its status */
  async cancelDraft(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the receipt is cancelled (at least ${MIN_REASON} characters)`, 422);
    const d = await this.draftView(ctx, id);
    if (d.status !== 'draft') throw new DomainError(`${d.number} is ${d.status}`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(productionReceiptDrafts).set({ closedAt: new Date() }).where(eq(productionReceiptDrafts.id, id));
    return this.draftView(ctx, id);
  }

  /** Submitted: the receipt made under the draft's number (every check of a receipt then) */
  async submitDraft(ctx: Ctx, id: string) {
    const [d] = await ctx.tx.select().from(productionReceiptDrafts).where(eq(productionReceiptDrafts.id, id)).limit(1);
    if (!d || d.closedAt) throw new DomainError('Only a draft Production Receipt is submitted', 409);
    // A last receipt with no pieces would complete the job with everything lost: never from a draft
    if (!d.lines.some((l) => Number(l.quantity) > 0)) throw new DomainError('Enter the pieces received: a receipt with no pieces is not submitted (Close the Work Order if nothing more comes)', 422);
    return this.finish(ctx, d.cardId, { receiptDate: d.receiptDate, lines: d.lines, final: d.final, scrapKg: d.scrapKg === null ? null : Number(d.scrapKg), note: d.note }, { draftId: id });
  }

  /** The job's latest receipt cancelled with a reason: its postings reversed while its goods are untouched; the job in process again */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the receipt is cancelled (at least ${MIN_REASON} characters)`, 422);
    const [r] = await ctx.tx.select().from(productionReceipts).where(eq(productionReceipts.id, id)).limit(1);
    if (!r) throw new DomainError('Production Receipt not found', 404);
    const job = await this.cards.locked(ctx, r.cardId);
    const doc = await this.docs.get(ctx, id);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.label} is already cancelled`, 409);
    if (job.status === 'closed') throw new DomainError(`${job.number} is closed: its figures are frozen. Re-open it first`, 409);
    if (job.status === 'stopped') throw new DomainError(`Transaction not allowed against stopped Work Order ${job.number}: open it again first`, 409);
    const [latest] = await this.receiptsOf(ctx, r.cardId, 'all');
    if (latest?.r.id !== id) throw new DomainError(`${doc.label} is not ${job.number}'s latest receipt: cancel ${latest?.number} first`, 409);
    const [inspected] = (await ctx.tx.execute<{ number: string }>(sql`select d.number from fg_quality_checks c join documents d on d.id = c.id where c.receipt_id = ${id} and d.status <> 'cancelled' limit 1`)).rows;
    if (inspected) throw new DomainError(`${doc.label} is inspected on ${inspected.number}: cancel that first`, 409);
    // Its packs (owner 2026-12-13): not while one is held (release it first); they go with the receipt
    const heldPacks = (await ctx.tx.execute<{ code: string }>(sql`select code from fg_packs where receipt_id = ${id} and held order by code`)).rows;
    if (heldPacks.length) throw new DomainError(`${doc.label}'s ${heldPacks.map((p) => p.code).join(', ')} ${heldPacks.length === 1 ? 'is' : 'are'} held: release ${heldPacks.length === 1 ? 'it' : 'them'} first`, 409);
    await ctx.tx.execute(sql`delete from fg_packs where receipt_id = ${id}`);
    if (r.receiptDocId) await this.ledger.reverse(ctx, r.receiptDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    if (r.scrapDocId) await this.ledger.reverse(ctx, r.scrapDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    if (r.extraDocId) await this.ledger.reverse(ctx, r.extraDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    if (r.leftoverDocId) await this.ledger.reverse(ctx, r.leftoverDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    if (r.consumptionDocId) await this.ledger.reverse(ctx, r.consumptionDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    if (job.status === 'completed') {
      await this.docs.transition(ctx, { id: r.cardId, action: 'resume', reason: `${doc.label} cancelled: ${why}` });
      await this.holds.restore(ctx, r.cardId, 'completed', `${job.number} in process again: ${doc.label} cancelled`);
      // The Operation Cards its completing closed are as they were: cancelled ones open, completed ones in progress
      for (const opcId of r.cancelledOpcIds ?? []) await this.docs.transition(ctx, { id: opcId, action: 'restore', reason: `${doc.label} cancelled: ${why}` });
      for (const opcId of r.completedOpcIds ?? []) await this.docs.transition(ctx, { id: opcId, action: 'reopen', reason: `${doc.label} cancelled: ${why}` });
    }
    return this.get(ctx, id);
  }

  /** What the job's live receipts charged: the material they used and the machine and labour time */
  async costOf(ctx: Ctx, cardId: string) {
    const live = await this.receiptsOf(ctx, cardId, 'all');
    return { material: q4(live.reduce((t, x) => t + Number(x.r.materialValue), 0)), operating: q4(live.reduce((t, x) => t + Number(x.r.operatingCost), 0)), scrap: q4(live.reduce((t, x) => t + Number(x.r.scrapCredit), 0)) };
  }

  /**
   * Reworked pieces received again (F11; ERPNext: the corrective job card's finished goods): up to what the rework card
   * gave good, less what was received of it. The finished goods taken back for it are used out of the work in process
   * one for one, with the card's time when the plant puts rework in the finished goods' value; they come into the
   * finished goods store waiting for their QC again. Its last receipt (`final`) sends what was not reworked back to
   * quarantine, blocked, and the job is completed again once its own last receipt is in
   */
  async receiveRework(ctx: Ctx, reworkCardId: string, input: { quantity?: number; final?: boolean; receiptDate?: string | null; note?: string | null }) {
    const [op] = await ctx.tx.select().from(operationCards).where(eq(operationCards.id, reworkCardId)).limit(1);
    if (!op || op.kind !== 'rework' || !op.reworkOf) throw new DomainError('That is not a rework card', 422);
    const job = await this.cards.locked(ctx, op.cardId);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: reworked pieces come in while it is in process`, 409);
    const of = op.reworkOf;
    const opDoc = await this.docs.get(ctx, reworkCardId);
    const good = Number((await ctx.tx.execute<{ g: string }>(sql`select coalesce(sum(good), 0) as g from operation_card_rows where card_id = ${reworkCardId} and reversed_at is null`)).rows[0].g);
    const before = (await this.receiptsOf(ctx, op.cardId, 'all')).filter((x) => x.r.reworkCardId === reworkCardId);
    const lineRows = before.length ? await ctx.tx.select().from(productionReceiptLines).where(inArray(productionReceiptLines.receiptId, before.map((x) => x.r.id))) : [];
    const received = lineRows.reduce((t, l) => t + Number(l.quantity), 0);
    const quantity = Number(input.quantity ?? 0);
    if (!Number.isInteger(quantity) || quantity < 0) throw new DomainError('Pieces are whole, 0 or more', 422);
    if (quantity === 0 && !input.final) throw new DomainError('Enter how many reworked pieces come in', 422);
    if (quantity > good - received) throw new DomainError(`${opDoc.label} reworked ${good} good pieces, ${received} received: at most ${good - received} now`, 422);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, job.companyId));
    const today = localToday(company.timeZone);
    const receiptDate = String(input.receiptDate || today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receiptDate) || receiptDate > today) throw new DomainError(`The receipt date is a date like ${today}, not in the future`, 422);
    const places = await this.org.manufacturingPlaces(ctx, job.plantId);
    const lots = await ctx.tx.select({ storageLocationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity, uom: items.stockUom })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, op.cardId), eq(stockBalances.itemId, of.itemId), eq(stockBalances.batch, of.batch), sql`${stockBalances.quantity} > 0`));
    const inWip = lots.reduce((t, l) => t + Number(l.quantity), 0);
    if (quantity > inWip) throw new DomainError(`Only ${inWip} of the pieces taken back for ${opDoc.label} are still in the work in process`, 409);
    const prdId = crypto.randomUUID();
    const reg = await this.docs.register(ctx, { id: prdId, docType: PRD, companyId: job.companyId, plantId: job.plantId, from: { id: reworkCardId, relation: 'received_as' } });
    await this.docs.transition(ctx, { id: prdId, action: 'submit' });
    // Its one line's id (the source line of the pieces in); its consumption and leftovers are the receipt's own
    const lineId = crypto.randomUUID();
    const own = { docType: PRD, lineId: prdId };
    let materialValue = 0;
    let consumptionDocId: string | null = null;
    if (quantity > 0) {
      const used = await this.ledger.post(ctx, {
        postingDate: receiptDate, reference: { docId: prdId }, idempotencyKey: `PRD:${prdId}:used`, reason: `${reg.label}: the pieces ${opDoc.label} reworked`,
        lines: [{ movementType: 'used_by_job', itemId: of.itemId, storageLocationId: lots[0].storageLocationId, batch: of.batch, specialStock: 'job', specialRef: op.cardId, quantity, uom: lots[0].uom, source: own }],
      }, { fromDocument: true });
      materialValue = q4(-used.movements.reduce((t, m) => t + m.value, 0));
      consumptionDocId = used.id;
    }
    const withRework = (await this.settings.get<boolean>(ctx, REWORK_COST_IN_FG, { companyId: job.companyId, plantId: job.plantId })).value !== false;
    const charged = before.reduce((t, x) => t + Number(x.r.operatingCost), 0);
    const operatingCost = withRework && quantity > 0 ? q4(Math.max(0, (await this.operatingCostOf(ctx, op.cardId, reworkCardId)) - charged)) : 0;
    let receiptDocId: string | null = null;
    if (quantity > 0) {
      const doc = await this.ledger.post(ctx, {
        postingDate: receiptDate, reference: { docId: prdId }, idempotencyKey: `PRD:${prdId}:received`, reason: `${reg.label}: ${opDoc.label}'s reworked pieces received`,
        lines: [{ movementType: 'production_receipt', itemId: of.itemId, storageLocationId: places.fg.id, stockType: 'quality', specialStock: 'order', specialRef: of.orderId, batch: of.batch, quantity, rate: (materialValue + operatingCost) / quantity, source: { docType: PRD, lineId } }],
      }, { fromDocument: true });
      receiptDocId = doc.id;
    }
    // Its last: what was not reworked goes back to quarantine, blocked, the order's
    let leftoverDocId: string | null = null;
    const left = inWip - quantity;
    if (input.final && left > 0) {
      // The quarantine FG QC rejects into (OrgService: the plant's first, by code)
      const quarantine = await this.org.quarantineOf(ctx, job.plantId);
      if (!quarantine) throw new DomainError('The plant has no quarantine location for the pieces not reworked', 409);
      const back = await this.ledger.post(ctx, {
        postingDate: receiptDate, reference: { docId: prdId }, idempotencyKey: `PRD:${prdId}:leftover`, reason: `${reg.label}: not reworked, back to quarantine`,
        lines: [{ movementType: 'from_rework', itemId: of.itemId, storageLocationId: lots[0].storageLocationId, batch: of.batch, specialStock: 'job', specialRef: op.cardId, quantity: left, uom: lots[0].uom,
          toStorageLocationId: quarantine.id, toStockType: 'blocked', toSpecialStock: 'order', toSpecialRef: of.orderId, source: own }],
      }, { fromDocument: true });
      leftoverDocId = back.id;
    }
    await ctx.tx.insert(productionReceipts).values({
      id: prdId, tenantId: ctx.tenantId, companyId: job.companyId, plantId: job.plantId, cardId: op.cardId, receiptDate, final: !!input.final, reworkCardId,
      materialValue: String(materialValue), operatingCost: String(operatingCost), consumptionDocId, receiptDocId, leftoverDocId, note: input.note?.trim() || null, createdBy: ctx.userId,
    });
    if (quantity > 0) {
      const sob = (await this.cards.get(ctx, op.cardId)).rows.find((r) => r.orderId === of.orderId);
      await ctx.tx.insert(productionReceiptLines).values({ id: lineId, tenantId: ctx.tenantId, receiptId: prdId, lineNo: 1, sobId: sob?.sobId ?? (op.sobId as string), orderId: of.orderId, itemId: of.itemId, batch: of.batch, quantity: String(quantity), value: String(q4(materialValue + operatingCost)) });
    }
    // The job's own last receipt is in and no rework is still to come in: completed again
    const madeFinal = (await this.receiptsOf(ctx, op.cardId)).some((x) => x.r.final);
    const reworkOpen = (await ctx.tx.execute<{ n: number }>(sql`
      select count(*)::int as n from operation_cards o join documents d on d.id = o.id where o.card_id = ${op.cardId} and o.kind = 'rework' and d.status <> 'cancelled'
        and not exists (select 1 from production_receipts r join documents rd on rd.id = r.id where r.rework_card_id = o.id and r.final and rd.status <> 'cancelled')`)).rows[0].n;
    if (madeFinal && Number(reworkOpen) === 0) await this.docs.transition(ctx, { id: op.cardId, action: 'finish' });
    return this.get(ctx, prdId);
  }

  /** The job of a receipt */
  async jobOf(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ cardId: productionReceipts.cardId }).from(productionReceipts).where(eq(productionReceipts.id, id)).limit(1);
    if (!r) throw new DomainError('Production Receipt not found', 404);
    return r.cardId;
  }
}

