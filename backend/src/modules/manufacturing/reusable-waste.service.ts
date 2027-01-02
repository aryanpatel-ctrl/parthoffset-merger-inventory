import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql, SQL } from 'drizzle-orm';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import type { ProgressDifference, ProgressProvider } from '../../core/progress/progress-queue.service';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { operationTypes, reusableWasteLots, reusableWasteMoves, suppliers } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { reasonByCode } from '../masters/reason-views';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { jobAskOf } from './job-ask';
import { JobDetailsService } from './job-details.service';
import { REUSABLE_ACROSS_JOBS, WORK_ORDER } from './manufacturing-types';

/** The work order a lot is of, as its sheet and board are read */
export interface LotWo { id: string; plantId: string; jobSheetId: string; jobPlanId: string }
/** What makes reusable waste the same for a setting: its unit, its sheet (the two sides, the smaller first) and its board */
export interface LotKey { unit: string; sizeKey: string | null; sizeWords: string | null; gsm: number | null; paperItemId: string | null; paperName: string | null }

export interface LotBalance {
  woId: string; seq: number; woNumber: string; plantId: string | null; lotId: string | null; unit: string | null;
  paperName: string | null; sizeKey: string | null; sizeWords: string | null; gsm: number | null; since: Date | null;
  /** Counted and rejected as reusable; used in a Make Ready; moved to final scrap; out with a job work order and not back */
  made: number; used: number; scrapped: number; atJobWork: number; there: number;
  /** Of the used: at a job worker, on job work orders closed since (they did not come back) */
  usedOutside: number;
  lastUsedBy: string | null;
  /** The process it is of, as the Process Master names it, and its code */
  process: string; operation: string | null;
}

/** A process's reusable waste in the stock ledger: where it should be and where it is */
interface Gap { woId: string; batch: string; label: string; unit: string; plantId: string; at: Map<string, { want: number; has: number }> }
/** Its lot in the stock ledger: the work order and its operation */
const batchOf = (b: { woNumber: string; seq: number }) => `${b.woNumber}/${b.seq}`;

const PIECES = 'pcs';
const num = (v: unknown) => Number(v ?? 0) || 0;
const sideKey = (a: number, b: number) => [a, b].sort((x, y) => x - y).map((x) => String(Math.round(x * 1000) / 1000)).join('x');

/**
 * Reusable waste (owner 2027-01-01, migration 0371): the scrap of a process that is still good for a machine's setting,
 * kept apart from final scrap. It is a stock of sheets by the process that made it, and it has one balance only: what
 * the process counted as reusable and what QC rejected as reusable, less what a Make Ready used (of its own job or of
 * another), what was moved to final scrap and what went out with a job work order and did not come back. Nothing is
 * kept twice: the balance is always worked out from those entries, under one lock, so two machines never take the
 * same sheets. The stock ledger shows it too (0375): before a transaction that changed it commits, the lots of its work
 * orders are made equal to the balance (the progress queue), worth nothing, in work in process or at the job worker
 */
@Injectable()
export class ReusableWasteService implements ProgressProvider {
  constructor(
    private readonly settings: SettingsService, private readonly details: JobDetailsService, private readonly audit: AuditService,
    private readonly org: OrgService, private readonly items: ItemsService, private readonly ledger: StockLedgerService,
  ) {}

  /** Whether the Make Ready of this process may use reusable waste (Master › Processes: its tick) */
  async mayUse(ctx: Ctx, operation: string): Promise<boolean> {
    const [row] = await ctx.tx.select({ yes: operationTypes.makeReadyReusable }).from(operationTypes).where(eq(operationTypes.code, operation)).limit(1);
    return !!row?.yes;
  }

  /** One at a time takes or moves reusable waste (a tenant's), until its transaction ends */
  async lock(ctx: Ctx) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reusable-waste:${ctx.tenantId}`}, 0))`);
  }

  /** What a work order's sheets are, for its reusable waste in this unit; pieces are of their own job only */
  async keyOf(ctx: Ctx, wo: LotWo, unit: string): Promise<LotKey> {
    const none = { unit, sizeKey: null, sizeWords: null, gsm: null, paperItemId: null, paperName: null };
    if (unit === PIECES) return none;
    const ask = await jobAskOf(this.details, ctx, wo);
    let paper: { itemId: string | null; name: string | null } = { itemId: null, name: null };
    try {
      const d = await this.details.of(ctx, wo.jobSheetId);
      paper = { itemId: d.paper.itemId ?? null, name: d.paper.name ?? null };
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
    }
    const sheet = /^paper sheets?$/i.test(unit) ? ask?.paperSheet : ask?.sheet;
    const size = sheet?.size ?? null;
    return { unit, sizeKey: size ? sideKey(size.widthIn, size.lengthIn) : null, sizeWords: size ? `${size.widthIn} × ${size.lengthIn} in` : null, gsm: ask?.gsm ?? null, paperItemId: paper.itemId, paperName: paper.name };
  }

  /** The lot of a process, written when reusable waste is first counted there (once: what it is does not change) */
  async keep(ctx: Ctx, wo: LotWo, seq: number, unit: string) {
    const [was] = await ctx.tx.select({ id: reusableWasteLots.id }).from(reusableWasteLots).where(and(eq(reusableWasteLots.woId, wo.id), eq(reusableWasteLots.seq, seq))).limit(1);
    if (was) return;
    const k = await this.keyOf(ctx, wo, unit);
    await ctx.tx.insert(reusableWasteLots).values({ tenantId: ctx.tenantId, plantId: wo.plantId, woId: wo.id, seq, unit, paperItemId: k.paperItemId, paperName: k.paperName, sizeKey: k.sizeKey, sizeWords: k.sizeWords, gsm: k.gsm === null ? null : String(k.gsm) })
      .onConflictDoNothing();
  }

  /** The balance of every process the condition names (r: its run, l: its lot, when it has one) */
  async balances(ctx: Ctx, where: SQL): Promise<LotBalance[]> {
    const rows = (await ctx.tx.execute<Record<string, unknown>>(sql`
      select r.wo_id, r.seq, d.number as wo_number, coalesce(l.plant_id, w.plant_id) as plant_id, l.id as lot_id, l.unit, l.paper_name, l.size_key, l.size_words, l.gsm, l.created_at,
        (coalesce((select sum(o.scrap_qty - o.scrap_final_qty) from work_order_outputs o where o.run_id = r.id and o.cancelled_at is null and o.order_id is null), 0)
          + coalesce((select sum(q.scrap_qty - q.scrap_final_qty) from work_order_qc_decisions q where q.wo_id = r.wo_id and q.seq = r.seq and q.cancelled_at is null), 0)
          + coalesce((select sum(i.sorting_rejected_qty - i.sorting_final_qty) from work_order_inspections i where i.wo_id = r.wo_id and i.seq = r.seq and i.cancelled_at is null), 0))::int as made,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u join work_order_runs ur on ur.id = u.run_id where u.from_seq = r.seq and coalesce(u.from_wo_id, ur.wo_id) = r.wo_id), 0)::int as used,
        coalesce((select sum(m.quantity) from reusable_waste_moves m where m.wo_id = r.wo_id and m.seq = r.seq and m.kind = 'scrap' and m.cancelled_at is null), 0)::int as scrapped,
        coalesce((select sum(case when m.kind = 'job_work_out' then m.quantity else -m.quantity end) from reusable_waste_moves m where m.wo_id = r.wo_id and m.seq = r.seq and m.kind <> 'scrap' and m.cancelled_at is null
          and (select jd.status from documents jd where jd.id = m.job_work_id) <> 'closed'), 0)::int as at_job_work,
        coalesce((select sum(case when m.kind = 'job_work_out' then m.quantity else -m.quantity end) from reusable_waste_moves m join documents jd on jd.id = m.job_work_id and jd.status = 'closed'
          where m.wo_id = r.wo_id and m.seq = r.seq and m.kind <> 'scrap' and m.cancelled_at is null), 0)::int as used_outside,
        coalesce((select coalesce(t.label, o.operation) from work_order_operations o left join operation_types t on t.code = o.operation where o.wo_id = r.wo_id and o.seq = r.seq limit 1), 'Operation ' || r.seq) as process,
        (select o.operation from work_order_operations o where o.wo_id = r.wo_id and o.seq = r.seq limit 1) as operation,
        (select ud.number || ' operation ' || ur.seq from work_order_make_ready_uses u join work_order_runs ur on ur.id = u.run_id join documents ud on ud.id = ur.wo_id
          where u.from_seq = r.seq and coalesce(u.from_wo_id, ur.wo_id) = r.wo_id order by u.created_at desc limit 1) as last_used_by
      from work_order_runs r join work_orders w on w.id = r.wo_id join documents d on d.id = r.wo_id
        left join reusable_waste_lots l on l.wo_id = r.wo_id and l.seq = r.seq
      where r.scrap_apart and r.phase is not null and ${where}
      order by coalesce(l.created_at, r.started_at), r.seq`)).rows;
    return rows.map((r) => {
      const made = num(r.made); const usedOutside = num(r.used_outside); const used = num(r.used) + usedOutside; const scrapped = num(r.scrapped); const atJobWork = num(r.at_job_work);
      return {
        woId: String(r.wo_id), seq: num(r.seq), woNumber: String(r.wo_number), plantId: (r.plant_id as string) ?? null, lotId: (r.lot_id as string) ?? null, unit: (r.unit as string) ?? null,
        paperName: (r.paper_name as string) ?? null, sizeKey: (r.size_key as string) ?? null, sizeWords: (r.size_words as string) ?? null, gsm: r.gsm === null || r.gsm === undefined ? null : Number(r.gsm),
        since: r.created_at ? new Date(r.created_at as string) : null, made, used, usedOutside, scrapped, atJobWork, there: made - used - scrapped - atJobWork, lastUsedBy: (r.last_used_by as string) ?? null, process: String(r.process), operation: (r.operation as string) ?? null,
      };
    });
  }

  /** A work order's own processes: what each made as reusable and what is still there (key: its seq) */
  async ofWorkOrder(ctx: Ctx, woId: string): Promise<Map<number, LotBalance>> {
    return new Map((await this.balances(ctx, sql`r.wo_id = ${woId}`)).map((b) => [b.seq, b]));
  }

  /** How another job's process is named where its sheets were used: "WO-2027-0002 Printing" (key: its work order and seq) */
  async namesOf(ctx: Ctx, from: { woId: string; seq: number }[]): Promise<Map<string, string>> {
    const ids = [...new Set(from.map((x) => x.woId))];
    if (!ids.length) return new Map();
    return new Map((await this.balances(ctx, sql`r.wo_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)).map((b) => [`${b.woId}:${b.seq}`, `${b.woNumber} ${b.process}`]));
  }

  async acrossJobs(ctx: Ctx, plantId: string) {
    return (await this.settings.get<boolean>(ctx, REUSABLE_ACROSS_JOBS, { plantId })).value !== false;
  }

  /**
   * Other jobs' reusable waste this one may use in a Make Ready: same plant, same unit, same sheet and same board,
   * something still there. For an operation (at): only of processes up to it, as in its own job (a printed sheet sets up
   * Printing or Coating; a coated or die-cut one never Printing), by this job's own route, else by the route it is of
   */
  async offered(ctx: Ctx, wo: LotWo, unit: string, at?: { seq: number; operation: string; route: { seq: number; operation: string }[] }): Promise<LotBalance[]> {
    if (unit === PIECES || !(await this.acrossJobs(ctx, wo.plantId))) return [];
    const k = await this.keyOf(ctx, wo, unit);
    if (!k.sizeKey || k.gsm === null) return [];
    const board = k.paperItemId ? sql`(l.paper_item_id is null or l.paper_item_id = ${k.paperItemId})` : sql`true`;
    const lots = (await this.balances(ctx, sql`l.plant_id = ${wo.plantId} and l.wo_id <> ${wo.id} and l.unit = ${unit} and l.size_key = ${k.sizeKey} and l.gsm = ${String(k.gsm)} and ${board}`)).filter((b) => b.there > 0);
    if (!lots.length) return lots;
    const kept = await this.allowed(ctx, wo, lots, at?.operation);
    if (!at || !kept.length) return kept;
    const routes = (await ctx.tx.execute<{ wo_id: string; seq: number }>(sql`select wo_id, max(seq)::int as seq from work_order_operations where operation = ${at.operation} and wo_id in (${sql.join([...new Set(lots.map((l) => l.woId))].map((id) => sql`${id}::uuid`), sql`, `)}) group by wo_id`)).rows;
    return kept.filter((l) => {
      const mine = at.route.filter((o) => o.operation === l.operation);
      if (mine.length) return mine.some((o) => o.seq <= at.seq);
      const there = routes.find((r) => r.wo_id === l.woId);
      return !!there && l.seq <= Number(there.seq);
    });
  }

  /**
   * Of other jobs' lots, those this job may use (0372): none when its process takes only its own job's, or a customer of
   * it allows no waste between jobs; none of a job whose customer does not; of the same products only where it says so
   * (every product on the sheet: a die, a block and a foil are set to the print)
   */
  private async allowed(ctx: Ctx, wo: LotWo, lots: LotBalance[], operation?: string): Promise<LotBalance[]> {
    const [type] = operation ? await ctx.tx.select({ scope: operationTypes.reusableScope }).from(operationTypes).where(eq(operationTypes.code, operation)).limit(1) : [];
    if (type?.scope === 'job') return [];
    const ids = [...new Set(lots.map((l) => l.woId))];
    const sheets = (await ctx.tx.execute<{ sheet_id: string; products: string; closed: boolean }>(sql`
      select r.sheet_id, string_agg(distinct o.product_id::text, ',' order by o.product_id::text) as products, bool_or(c.waste_own_job_only) as closed
      from job_sheet_rows r join orders_received o on o.id = r.order_id join clients c on c.id = o.client_id
      where r.sheet_id = ${wo.jobSheetId} or r.sheet_id in (select job_sheet_id from work_orders where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})) group by r.sheet_id`)).rows;
    const mine = sheets.find((s) => s.sheet_id === wo.jobSheetId);
    if (!mine || mine.closed) return [];
    const of = new Map((await ctx.tx.execute<{ id: string; job_sheet_id: string }>(sql`select id, job_sheet_id from work_orders where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)).rows.map((w) => [w.id, sheets.find((s) => s.sheet_id === w.job_sheet_id)]));
    // Sheets of a customer's own paper whose scrap is the customer's: only for that customer's jobs (owner 2027-01-01)
    const owned = (await ctx.tx.execute<{ wo_id: string; mine: boolean }>(sql`
      select m.job_doc_id as wo_id, bool_and(exists (select 1 from job_sheet_rows r join orders_received o on o.id = r.order_id where r.sheet_id = ${wo.jobSheetId} and o.client_id = i.owner_client_id)) as mine
      from mr_lines x join material_requisitions m on m.id = x.mr_id join items i on i.id = x.item_id
      where m.job_doc_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) and i.item_type = 'paper' and i.scrap_owner = 'customer' and x.issued_qty > 0 group by m.job_doc_id`)).rows;
    return lots.filter((l) => {
      if (owned.some((o) => o.wo_id === l.woId && !o.mine)) return false;
      const s = of.get(l.woId);
      return !!s && !s.closed && (type?.scope !== 'product' || s.products === mine.products);
    });
  }

  /** After an entry is taken back (a count, a decision, a check): refused when more of that reusable waste is already used than is left */
  async notOverdrawn(ctx: Ctx, woId: string, seq: number, label: string) {
    const b = (await this.ofWorkOrder(ctx, woId)).get(seq);
    if (b && b.there < 0) throw new DomainError(`${-b.there} of ${label}'s reusable waste ${-b.there === 1 ? 'is' : 'are'} already used in a Make Ready, moved to final scrap or sent to a job worker: it stays`, 409);
  }

  // ------------------------------------------------------------------ the stock ledger (0375)

  /** These work orders' reusable waste in the stock ledger made equal to its balance: only the difference is posted */
  async refresh(ctx: Ctx, woIds: string[]) {
    const ids = await this.withLots(ctx, woIds);
    if (!ids.length) return;
    await this.lock(ctx);
    for (const d of await this.ledgerGaps(ctx, ids)) {
      const itemId = d.unit === PIECES ? await this.items.systemItem(ctx, 'reusable_pieces', 'Reusable waste (pieces)', 'Nos') : await this.items.systemItem(ctx, 'reusable_sheets', 'Reusable waste (sheets)', 'Sheets');
      const more: { place: string; q: number }[] = []; const less: { place: string; q: number }[] = [];
      for (const [supplierId, { want, has }] of d.at) {
        if (want === has) continue;
        (want > has ? more : less).push({ place: await this.placeOf(ctx, d.plantId, supplierId), q: Math.abs(want - has) });
      }
      const lot = { itemId, batch: d.batch, stockType: 'unrestricted' as const };
      const lines: Parameters<StockLedgerService['post']>[1]['lines'] = [];
      for (const from of less) {
        for (const to of more) {
          const q = Math.min(from.q, to.q);
          if (q <= 0) continue;
          lines.push({ ...lot, movementType: 'reuse_move', storageLocationId: from.place, toStorageLocationId: to.place, quantity: q });
          from.q -= q; to.q -= q;
        }
        if (from.q > 0) lines.push({ ...lot, movementType: 'reuse_out', storageLocationId: from.place, quantity: from.q });
      }
      for (const to of more) if (to.q > 0) lines.push({ ...lot, movementType: 'reuse_in', storageLocationId: to.place, quantity: to.q, rate: 0 });
      await this.ledger.post(ctx, { reference: { docId: d.woId }, reason: `${d.label}: reusable waste`, lines }, { fromDocument: true });
    }
  }

  /** The processes whose reusable waste the stock ledger shows otherwise (made before 0375) */
  async differences(ctx: Ctx): Promise<ProgressDifference[]> {
    const ids = await this.withLots(ctx, null);
    if (!ids.length) return [];
    const words = (at: Gap['at'], k: 'want' | 'has') => [...at.values()].reduce((t, x) => t + x[k], 0);
    return (await this.ledgerGaps(ctx, ids)).map((d) => ({ kind: 'reusable_waste', id: d.woId, label: d.label, field: 'reusable waste in the stock ledger', stored: words(d.at, 'has'), worked: words(d.at, 'want') }));
  }

  private async withLots(ctx: Ctx, woIds: string[] | null): Promise<string[]> {
    const rows = await ctx.tx.selectDistinct({ id: reusableWasteLots.woId }).from(reusableWasteLots).where(woIds ? inArray(reusableWasteLots.woId, woIds) : undefined);
    return rows.map((r) => r.id).sort();
  }

  /** Where each process's reusable waste should be (key: the job worker, '' our own work in process) against where the ledger has it; only those that differ */
  private async ledgerGaps(ctx: Ctx, woIds: string[]): Promise<Gap[]> {
    const ids = sql.join(woIds.map((id) => sql`${id}::uuid`), sql`, `);
    const lots = (await this.balances(ctx, sql`l.id is not null and r.wo_id in (${ids})`));
    const out = (await ctx.tx.execute<{ wo_id: string; seq: number; supplier_id: string; q: number }>(sql`
      select m.wo_id, m.seq, j.supplier_id, sum(case when m.kind = 'job_work_out' then m.quantity else -m.quantity end)::int as q
      from reusable_waste_moves m join job_work_orders j on j.id = m.job_work_id join documents d on d.id = j.id
      where m.wo_id in (${ids}) and m.kind <> 'scrap' and m.cancelled_at is null and d.status <> 'closed' group by m.wo_id, m.seq, j.supplier_id`)).rows;
    const has = (await ctx.tx.execute<{ batch: string; supplier_id: string | null; q: string }>(sql`
      select b.batch, l.supplier_id, sum(b.quantity) as q from stock_balances b join items i on i.id = b.item_id join storage_locations l on l.id = b.storage_location_id
      where i.system_key in ('reusable_sheets', 'reusable_pieces') and b.quantity <> 0 and b.batch in (${sql.join(lots.length ? lots.map((b) => sql`${batchOf(b)}`) : [sql`''`], sql`, `)}) group by b.batch, l.supplier_id`)).rows;
    return lots.map((b) => {
      const at: Gap['at'] = new Map([['', { want: Math.max(0, b.there), has: 0 }]]);
      for (const o of out.filter((x) => x.wo_id === b.woId && Number(x.seq) === b.seq)) at.set(o.supplier_id, { want: Math.max(0, Number(o.q)), has: 0 });
      for (const h of has.filter((x) => x.batch === batchOf(b))) at.set(h.supplier_id ?? '', { want: at.get(h.supplier_id ?? '')?.want ?? 0, has: Number(h.q) });
      return { woId: b.woId, batch: batchOf(b), label: `${b.woNumber} ${b.process}`, unit: b.unit ?? '', plantId: b.plantId as string, at };
    }).filter((d) => [...d.at.values()].some((x) => x.want !== x.has));
  }

  private async placeOf(ctx: Ctx, plantId: string, supplierId: string): Promise<string> {
    if (!supplierId) return (await this.org.wipOf(ctx, plantId)).id;
    const [v] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
    return (await this.org.vendorPlaceOf(ctx, plantId, v)).id;
  }

  // ------------------------------------------------------------------ the Reusable Waste page

  /**
   * Every lot of the plants given that ever had reusable waste, the newest first, with its balance: ?tab= there (something
   * still there) / used (nothing left), ?q= its work order, process, board or sheet. With the page's totals
   */
  async list(ctx: Ctx, plantIds: string[] | null, query: { tab?: string | null; q?: string | null; page?: number; limit?: number } = {}) {
    const plant = plantIds === null ? sql`true` : plantIds.length ? sql`l.plant_id in (${sql.join(plantIds.map((p) => sql`${p}::uuid`), sql`, `)})` : sql`false`;
    const all = (await this.balances(ctx, sql`l.id is not null and l.unit <> ${PIECES} and ${plant}`)).filter((b) => b.made > 0).reverse().map((b) => ({ ...b, id: b.lotId as string, tab: b.there > 0 ? 'there' : 'used' }));
    const month = new Date(Date.now() - 30 * 86400_000);
    const [{ used }] = (await ctx.tx.execute<{ used: number }>(sql`
      select coalesce(sum(u.quantity), 0)::int as used from work_order_make_ready_uses u join work_order_runs ur on ur.id = u.run_id
        join reusable_waste_lots l on l.seq = u.from_seq and l.wo_id = coalesce(u.from_wo_id, ur.wo_id)
      where u.created_at >= ${month.toISOString()}::timestamptz and l.unit <> ${PIECES} and ${plant}`)).rows;
    const word = query.q?.trim().toLowerCase();
    const tab = query.tab === 'there' || query.tab === 'used' ? query.tab : null;
    const rows = all.filter((r) => (!tab || r.tab === tab) && (!word || [r.woNumber, r.process, r.paperName, r.sizeWords].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    return {
      ...paged(rows.slice((page - 1) * limit, page * limit), rows.length, { page, limit }),
      rows,
      counts: { all: all.length, there: all.filter((r) => r.tab === 'there').length, used: all.filter((r) => r.tab === 'used').length },
      totals: { there: all.reduce((t, r) => t + Math.max(0, r.there), 0), usedLately: Number(used) || 0, old: all.filter((r) => r.there > 0 && r.since && r.since < month).reduce((t, r) => t + r.there, 0), atJobWork: all.reduce((t, r) => t + Math.max(0, r.atJobWork), 0) },
    };
  }

  private async lotOf(ctx: Ctx, lotId: unknown) {
    const id = typeof lotId === 'string' ? lotId : '';
    const [lot] = id ? await ctx.tx.select().from(reusableWasteLots).where(eq(reusableWasteLots.id, id)).limit(1) : [];
    if (!lot) throw new DomainError('That reusable waste is not found', 404);
    return lot;
  }

  /** The plant of a lot (its page's plant check) */
  async plantOf(ctx: Ctx, lotId: unknown) {
    return (await this.lotOf(ctx, lotId)).plantId;
  }

  /** Reusable waste nobody will use, moved to final scrap: how many sheets and why (Master › Reasons › Waste) */
  async moveToScrap(ctx: Ctx, input: { lotId?: unknown; quantity?: unknown; reason?: unknown; note?: unknown }) {
    await this.lock(ctx);
    const lot = await this.lotOf(ctx, input.lotId);
    const quantity = Number(input.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) throw new DomainError('How many sheets go to final scrap? A whole number above 0', 422);
    const b = (await this.ofWorkOrder(ctx, lot.woId)).get(lot.seq);
    const there = Math.max(0, b?.there ?? 0);
    if (quantity > there) throw new DomainError(`Only ${there} ${lot.unit} ${there === 1 ? 'is' : 'are'} there (${quantity} given)`, 422);
    const r = await reasonByCode(ctx, 'waste', typeof input.reason === 'string' ? input.reason : null);
    if (!r) throw new DomainError('Why is it final scrap? Choose a reason (Master › Reasons › Waste)', 422);
    if (!r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons)`, 422);
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
    if (note && note.length > 500) throw new DomainError('The note is at most 500 characters', 422);
    if (r.needsNote && !note) throw new DomainError(`"${r.label}" needs a note: say what is wrong`, 422);
    await ctx.tx.insert(reusableWasteMoves).values({ tenantId: ctx.tenantId, woId: lot.woId, seq: lot.seq, kind: 'scrap', quantity, reasonId: r.id, note, createdBy: ctx.userId });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: lot.woId, action: 'update', changes: [{ field: `operation ${lot.seq} reusable waste`, from: `${there} ${lot.unit}`, to: `${there - quantity} ${lot.unit}` }], reason: `${quantity} moved to final scrap: ${r.label}${note ? `: ${note}` : ''}` });
    return { woId: lot.woId, seq: lot.seq, quantity };
  }

  // ------------------------------------------------------------------ with a job work order

  /** Sheets of a process's reusable waste that go out with a job work order, for the job worker's setting */
  async sendWith(ctx: Ctx, jobWorkId: string, from: { woId: string; seq: number }, quantity: number, label: string) {
    await this.lock(ctx);
    const b = (await this.balances(ctx, sql`r.wo_id = ${from.woId} and r.seq = ${from.seq}`))[0];
    const there = Math.max(0, b?.there ?? 0);
    if (quantity > there) throw new DomainError(`Only ${there} of ${label} reusable waste ${there === 1 ? 'is' : 'are'} there (${quantity} given)`, 422);
    await ctx.tx.insert(reusableWasteMoves).values({ tenantId: ctx.tenantId, woId: from.woId, seq: from.seq, kind: 'job_work_out', quantity, jobWorkId, createdBy: ctx.userId });
  }

  /** What went out with a job work order, lot by lot, and what of it came back */
  async withJobWork(ctx: Ctx, jobWorkId: string) {
    const rows = (await ctx.tx.execute<{ wo_id: string; seq: number; number: string; out: number; back: number }>(sql`
      select m.wo_id, m.seq, d.number, coalesce(sum(m.quantity) filter (where m.kind = 'job_work_out'), 0)::int as out, coalesce(sum(m.quantity) filter (where m.kind = 'job_work_back'), 0)::int as back
      from reusable_waste_moves m join documents d on d.id = m.wo_id where m.job_work_id = ${jobWorkId} and m.cancelled_at is null group by m.wo_id, m.seq, d.number order by d.number, m.seq`)).rows;
    return rows.map((r) => ({ woId: r.wo_id, seq: Number(r.seq), woNumber: r.number, out: Number(r.out), back: Number(r.back) }));
  }

  /** Sheets that came back unused from the job worker: they are reusable waste again, the lots that went out last first */
  async backFrom(ctx: Ctx, jobWorkId: string, quantity: number, outputId: string | null = null) {
    await this.lock(ctx);
    const lots = await this.withJobWork(ctx, jobWorkId);
    const out = lots.reduce((t, l) => t + l.out - l.back, 0);
    if (quantity > out) throw new DomainError(`Only ${out} reusable sheets are at the job worker (${quantity} given)`, 422);
    let left = quantity;
    for (const l of lots.reverse()) {
      const take = Math.min(left, l.out - l.back);
      if (take <= 0) continue;
      await ctx.tx.insert(reusableWasteMoves).values({ tenantId: ctx.tenantId, woId: l.woId, seq: l.seq, kind: 'job_work_back', quantity: take, jobWorkId, outputId, createdBy: ctx.userId });
      left -= take;
    }
  }

  /** A receipt cancelled: what came back with it is at the job worker again */
  async cancelBack(ctx: Ctx, outputId: string, reason: string) {
    await ctx.tx.update(reusableWasteMoves).set({ cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: reason.slice(0, 500) })
      .where(and(eq(reusableWasteMoves.outputId, outputId), sql`${reusableWasteMoves.cancelledAt} is null`));
  }

  /** A job work order cancelled before it was sent, or what goes with it chosen again: nothing of it is out any more */
  async cancelWith(ctx: Ctx, jobWorkId: string, reason: string) {
    await ctx.tx.update(reusableWasteMoves).set({ cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: reason.slice(0, 500) || 'Cancelled' })
      .where(and(eq(reusableWasteMoves.jobWorkId, jobWorkId), sql`${reusableWasteMoves.cancelledAt} is null`));
  }
}
