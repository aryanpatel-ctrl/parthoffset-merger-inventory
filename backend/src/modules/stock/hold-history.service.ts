import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService, StatusChange } from '../../core/documents/documents.service';
import { roundTo } from '../../common/numbers';
import { beforeCommit, Ctx, txState } from '../../db/db.service';
import { changeLog } from '../../db/schema';
import { allocate } from './domain/mr-rules';
import { HOLDABLE_KINDS, JOB_DEMAND, ReservationService } from './reservation.service';

/**
 * Why what a line holds changed:
 *   approved   a line approved (a review, a job's demand approved), or its decision changed
 *   demand     a job's demand followed its Job Card (a line asks more or less)
 *   received   goods came into usable stock on a GRN (bought for the line: its own)
 *   issued     issued to the line, or back from the floor
 *   freed      its job stopped, completed or closed; its MR closed or cancelled
 *   restored   held again: its job went on, its MR opened again
 *   moved      Move hold: the line put first; overtaken: the lines it went ahead of
 *   lost       stock it held stopped being usable or was taken: a batch expired, failed its retest, a wrong receipt reversed
 *   batch      a batch usable again: passed its retest, its expiry date extended
 *   stock      any other stock posting; status: any other step of an MR or a job
 */
export type HoldKind = 'approved' | 'demand' | 'received' | 'issued' | 'freed' | 'restored' | 'moved' | 'overtaken' | 'lost' | 'batch' | 'stock' | 'status';

/** The kinds that are a loss: the job page names them as the cause of a shortage (owner 2026-11-17, gap 7) */
export const LOSSES: HoldKind[] = ['lost'];

export interface HoldCause {
  kind: HoldKind;
  /** What was done, said after the person's name, in sentence case: "Posted GRN-2026-0003", "Stopped JC-2026-0004" */
  act: string;
  /** The lines, or the MRs, the event is about: their entries say it in its own words; the other lines' follow from it */
  lineIds?: string[];
  mrIds?: string[];
  /** The document that did it */
  by?: { id: string; label: string } | null;
  /** freed / restored: "JC-2026-0004 stopped"; lost: "batch B12 expired on 15 Nov 2026" */
  what?: string;
  reason?: string | null;
  /** moved: the lines it went ahead of, and its held-since before and after */
  ahead?: { lineId: string; mrId: string; number: string | null }[];
  heldSince?: { from: string | null; to: string | null };
  /** Its lines get their entry even when what they hold did not change (a Move hold is always said) */
  always?: boolean;
}

/** What a line holds: held, what it still needs, short, its own goods (bought for it, not issued), issued; holding: it is in the queue */
interface Figures { held: number; need: number; short: number; own: number; issued: number; holding: boolean }
interface Pair { itemId: string; plantId: string }
interface Watch { ctx: Ctx; pairs: Map<string, Pair>; before: Map<string, Figures>; causes: HoldCause[] }

const KEY = 'stock:hold-history';
const NOTHING: Figures = { held: 0, need: 0, short: 0, own: 0, issued: 0, holding: false };
const q3 = (n: number) => roundTo(n, 3);
const n = (x: number) => q3(x).toLocaleString('en-IN', { maximumFractionDigits: 3 });
/** "Held …" → "held …": the words come after the person's name, as every timeline event's */
const afterName = (text: string) => (/^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayWords = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split('-'); return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`; };
const differ = (a: Figures, b: Figures) => a.holding !== b.holding || q3(a.held - b.held) !== 0 || q3(a.short - b.short) !== 0 || q3(a.own - b.own) !== 0;

/**
 * The hold history (owner 2026-11-17: no record existed of a job's held stock changing; ERPNext keeps versions of a
 * Stock Reservation Entry but not of its delivered quantity): each change to what a job MR line holds, as an entry of
 * kind 'hold' in the MR's change documents (change_log), with who, when, why (the cause, its document, the reason) and
 * the figures after it (held, short, its own goods) and before it (meta.hold). Holds are derived (ReservationService),
 * so they are written at the events that change them, never on a read: each such event touches the items and plants it
 * changes first (touch: their hold locks and what every line holds then), and at the end of the transaction, just before
 * it commits, what every line holds now is set against that: a line whose figures changed gets its entry, worded by the
 * event's cause. One entry per line per transaction, in it: an action refused writes none. A batch whose expiry date has
 * passed is noticed when its item's holds are next touched (or by the daily scheduler run): what it held is said lost
 * then, by the system. Changes nobody makes (the hold order setting changed, a job's date moved with the need-date order)
 * are not written
 */
@Injectable()
export class HoldHistoryService {
  constructor(private readonly reservations: ReservationService, private readonly audit: AuditService, private readonly docs: DocumentService) {
    // An MR, or a job with MRs, about to change status: its lines' holds before it (closed, stopped, opened again…)
    this.docs.onBeforeTransition((ctx, change) => this.statusChanging(ctx, change));
  }

  private watch(ctx: Ctx): Watch | null {
    return txState<Watch>(KEY, (tx) => ({ ctx: { tx, tenantId: ctx.tenantId, userId: ctx.userId }, pairs: new Map(), before: new Map(), causes: [] }));
  }

  /**
   * Before an event changes the holds of these items at these plants: their hold locks, what each line holds now (once
   * per transaction: the first touch is the "before"), and the event's cause. Outside a transaction nothing is kept
   */
  async touch(ctx: Ctx, pairs: Pair[], cause: HoldCause) {
    const w = this.watch(ctx);
    if (!w) return;
    w.causes.push(cause);
    const fresh = [...new Map(pairs.map((p) => [`${p.itemId}|${p.plantId}`, p])).entries()].filter(([k]) => !w.pairs.has(k)).map(([, p]) => p);
    if (!fresh.length) return;
    await this.reservations.lockHolds(ctx, fresh);
    for (const p of fresh) w.pairs.set(`${p.itemId}|${p.plantId}`, p);
    // A batch expired since its item's holds were last looked at: said first, so this event's entries start after it
    await this.noteExpired(ctx, fresh.map((p) => p.itemId));
    for (const [lineId, f] of await this.figures(ctx, fresh)) w.before.set(lineId, f);
    beforeCommit(KEY, () => this.flush(w));
  }

  /** The items of MRs at their plant (an MR's lines) */
  async pairsOfMrs(ctx: Ctx, mrIds: string[]): Promise<Pair[]> {
    if (!mrIds.length) return [];
    const res = await ctx.tx.execute<{ item_id: string; plant_id: string }>(sql`
      select distinct l.item_id, m.plant_id from mr_lines l join material_requisitions m on m.id = l.mr_id where m.id in ${mrIds} and ${JOB_DEMAND}`);
    return res.rows.map((r) => ({ itemId: r.item_id, plantId: r.plant_id }));
  }

  /** touch() for the job lines of these MRs (an MR not for a job holds nothing: nothing done) */
  async touchMrs(ctx: Ctx, mrIds: string[], cause: Omit<HoldCause, 'mrIds'> & { mrIds?: string[] }) {
    const pairs = await this.pairsOfMrs(ctx, mrIds);
    if (pairs.length) await this.touch(ctx, pairs, { mrIds, ...cause });
  }

  /**
   * An MR, or a job document with MRs, about to change status (DocumentService.onBeforeTransition): an MR closed or
   * cancelled frees what it holds, opened again it holds again; a job stopped, completed or closed holds only its own
   * goods, going on it holds again (JobHoldsService); any other step may move a job in the queue (need-date order)
   */
  private async statusChanging(ctx: Ctx, c: StatusChange) {
    // Outside a transaction (forTenant) nothing is kept
    if (!this.watch(ctx)) return;
    const res = await ctx.tx.execute<{ id: string; job: boolean }>(sql`
      select m.id, m.job_doc_id = ${c.id} as job from material_requisitions m where (m.id = ${c.id} or m.job_doc_id = ${c.id}) and ${JOB_DEMAND}`);
    if (!res.rows.length) return;
    const mrIds = res.rows.map((r) => r.id);
    const isJob = res.rows.some((r) => r.job);
    const by = { id: c.id, label: c.label };
    const DONE = isJob ? ['stopped', 'completed', 'closed', 'cancelled'] : ['closed', 'cancelled', 'rejected'];
    const done: Record<string, string> = { stopped: 'stopped', completed: 'was completed', closed: 'was closed', cancelled: 'was cancelled', rejected: 'had its approval withdrawn' };
    let cause: HoldCause;
    if (DONE.includes(c.to) && !DONE.includes(c.from)) {
      cause = { kind: 'freed', act: `${c.to === 'rejected' ? 'Withdrew the approval of' : { stopped: 'Stopped', completed: 'Completed', closed: 'Closed', cancelled: 'Cancelled' }[c.to]} ${c.label}`, what: `${c.label} ${done[c.to]}`, by };
    } else if (DONE.includes(c.from) && !DONE.includes(c.to)) {
      const what = c.from === 'stopped' ? `${c.label} went on again` : c.from === 'cancelled' ? `${c.label} was restored` : `${c.label} was re-opened`;
      cause = { kind: 'restored', act: c.from === 'stopped' ? `Opened ${c.label} again` : `${c.from === 'cancelled' ? 'Restored' : 'Re-opened'} ${c.label}`, what, by };
    } else if (!isJob && c.to === 'approved') {
      // An MR (a job's demand) approved: what its lines hold from now
      cause = { kind: 'approved', act: `Approved ${c.label}`, by };
    } else {
      // Another step (with the need-date order a job submitted to production comes first)
      cause = { kind: 'status', act: c.action === 'submit' && isJob ? `Submitted ${c.label} to production` : `Moved ${c.label} to ${c.to.replace(/_/g, ' ')}`, by };
    }
    await this.touchMrs(ctx, mrIds, { ...cause, reason: c.reason });
  }

  /** What every approved, open job line of the items at the plants holds now (ReservationService's allocation) */
  private async figures(ctx: Ctx, pairs: Pair[]): Promise<Map<string, Figures>> {
    const out = new Map<string, Figures>();
    if (!pairs.length) return out;
    const all = await this.reservations.allocations(ctx, [...new Set(pairs.map((p) => p.itemId))], [...new Set(pairs.map((p) => p.plantId))]);
    for (const p of pairs) {
      const a = all.get(`${p.itemId}|${p.plantId}`);
      for (const d of a?.demands ?? []) {
        const held = q3(a?.reserved.get(d.lineId) ?? 0);
        out.set(d.lineId, { held, need: q3(d.quantity), short: q3(Math.max(0, d.quantity - held)), own: q3(d.own), issued: 0, holding: true });
      }
    }
    if (out.size) {
      const issued = await ctx.tx.execute<{ id: string; issued_qty: string }>(sql`select id, issued_qty from mr_lines where id in ${[...out.keys()]}`);
      for (const r of issued.rows) (out.get(r.id) as Figures).issued = Number(r.issued_qty);
    }
    return out;
  }

  /** The lines named, as the entries say them */
  private async linesOf(ctx: Ctx, lineIds: string[]) {
    const res = await ctx.tx.execute<{ id: string; mr_id: string; line_no: number; item_id: string; issued_qty: string; issued_own_qty: string; item: string; uom: string; doc_type: string; number: string | null; job_doc_id: string | null }>(sql`
      select l.id, l.mr_id, l.line_no, l.item_id, l.issued_qty, l.issued_own_qty, i.name as item, i.stock_uom as uom, d.doc_type, d.number, m.job_doc_id
      from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id join items i on i.id = l.item_id
      where l.id in ${lineIds}`);
    return new Map(res.rows.map((r) => [r.id, { ...r, mr: this.docs.labelOf(r.doc_type, r.number) }]));
  }

  /** At the end of the transaction: each line whose figures changed since it was first touched gets its entry */
  private async flush(w: Watch) {
    const after = await this.figures(w.ctx, [...w.pairs.values()]);
    const ids = [...new Set([...w.before.keys(), ...after.keys()])];
    if (!ids.length) return;
    const lines = await this.linesOf(w.ctx, ids);
    // A line no longer in the queue (its MR closed, its decision changed…): holds nothing; its own goods as they are
    const gone = ids.filter((id) => !after.has(id) && lines.has(id));
    const ownGoods = await this.reservations.ownOf(w.ctx, gone.map((id) => ({ lineId: id, issuedOwn: Number(lines.get(id)?.issued_own_qty ?? 0) })));
    for (const id of gone) after.set(id, { ...NOTHING, own: ownGoods.get(id) ?? 0, issued: Number(lines.get(id)?.issued_qty ?? 0) });
    const changed = ids.filter((id) => lines.has(id)).map((id) => {
      const a = after.get(id) as Figures;
      return { id, line: lines.get(id) as NonNullable<ReturnType<typeof lines.get>>, a, b: w.before.get(id) ?? { ...NOTHING, issued: a.issued } };
    }).filter((x) => differ(x.a, x.b) || w.causes.some((c) => c.always && c.lineIds?.includes(x.id))).sort((x, y) => x.line.mr.localeCompare(y.line.mr) || x.line.line_no - y.line.line_no);
    // A line's own event (it, or its MR, was what the event was about: the first such) says it in its words; any other
    // line follows from the event's first cause about no line in particular (a posting, a receipt), else its first
    const general = w.causes.find((c) => !c.lineIds && !c.mrIds);
    for (const x of changed) {
      const mine = w.causes.find((c) => c.lineIds?.includes(x.id) || c.mrIds?.includes(x.line.mr_id));
      await this.write(w.ctx, mine ?? general ?? w.causes[0], !!mine, x.line, x.b, x.a);
    }
  }

  private async write(ctx: Ctx, cause: HoldCause, self: boolean, l: { id: string; mr_id: string; line_no: number; item_id: string; item: string; uom: string; doc_type: string; mr: string; job_doc_id: string | null }, b: Figures, a: Figures) {
    const text = afterName(this.words(cause, self, l, b, a));
    const figures = (f: Figures) => ({ held: f.held, short: f.short, own: f.own, issued: f.issued, holding: f.holding });
    await this.audit.record(ctx, {
      docType: l.doc_type, docId: l.mr_id, action: 'event', kind: 'hold', reason: cause.reason ?? null,
      meta: {
        text,
        hold: {
          cause: cause.kind, lineId: l.id, lineNo: l.line_no, mrId: l.mr_id, mr: l.mr, jobDocId: l.job_doc_id, itemId: l.item_id, item: l.item, uom: l.uom,
          ...figures(a), before: figures(b), by: cause.by ?? null, ...(cause.what ? { what: cause.what } : {}),
          ...(self && cause.ahead ? { ahead: cause.ahead, heldSince: cause.heldSince } : {}),
        },
      },
    });
  }

  /**
   * The entry's words (after the person's name), with the figures after: "Held 1,350 Sheets of FBB; 0 short", "Freed when
   * JC-2026-0004 stopped: 780 Sheets of FBB back to free stock; keeps its own 300", "Found batch B12 expired on 15 Nov
   * 2026: 200 Sheets of FBB lost; holds 400; 200 short"
   */
  private words(c: HoldCause, self: boolean, l: { item: string; uom: string }, b: Figures, a: Figures): string {
    const of = `${l.uom} of ${l.item}`;
    const d = q3(a.held - b.held);
    const ownTail = a.holding && a.own > 0 ? `; ${n(a.own)} its own` : '';
    const tail = a.holding ? `holds ${n(a.held)}; ${n(a.short)} short${ownTail}` : 'holds nothing now';
    const loss = c.kind === 'lost';
    const generic = () => (d === 0 ? `${c.act}: ${l.item} ${tail}` : `${c.act}: ${n(Math.abs(d))} ${of} ${d > 0 ? 'came to this line' : loss ? 'lost' : 'went from this line'}; ${tail}`);
    const on = c.by ? ` on ${c.by.label}` : '';
    const ownUp = q3(a.own - b.own);
    if (c.kind === 'received' && ownUp > 0) return `Received ${n(ownUp)} ${of} bought for it${on}: ${tail}`;
    if (c.kind === 'overtaken' && d < 0) return `${c.act} ahead of this line: ${n(-d)} ${of} went to it; ${tail}`;
    if (!self) return generic();
    const held = `Held ${n(a.held)} ${of}; ${n(a.short)} short${ownTail}`;
    const freed = `Freed ${n(b.held)} ${of}: the line no longer holds stock`;
    switch (c.kind) {
      case 'approved':
        return a.holding && a.need > 0 ? held : b.held > 0 ? freed : `Nothing of ${l.item} is held: this line needs none`;
      case 'demand':
        // A job's demand made and approved with it (the review off): held from now; a line it asks no more: freed
        return !b.holding && a.holding ? held : !a.holding ? freed : generic();
      case 'issued': {
        const out = q3(a.issued - b.issued);
        if (out > 0) return `Issued ${n(out)} ${of}${on}: ${tail}`;
        if (out < 0) return `Took back ${n(-out)} ${of} from the floor${on}: ${tail}`;
        return generic();
      }
      case 'freed':
        if (d > 0) return generic();
        return `Freed when ${c.what}: ${n(-d)} ${of} back to free stock${a.holding && a.held > 0 ? `; keeps its own ${n(a.held)}` : ''}`;
      case 'restored':
        return `Held again when ${c.what}: ${n(a.held)} ${of}; ${n(a.short)} short${ownTail}`;
      case 'moved':
        return `Moved this line ahead of ${(c.ahead ?? []).map((x) => x.number).filter((v, i, all) => all.indexOf(v) === i).join(', ')} for ${l.item}: holds ${n(a.held)} ${l.uom}; ${n(a.short)} short`;
      default:
        return generic();
    }
  }

  /**
   * Batches whose expiry date has passed since the hold history last said so, with usable stock of these items (all items:
   * null): what that stock held for jobs is written lost now, by the system, and the batch noted. Each item at each plant
   * with such stock: the holds as they were with it (its stock still usable) against the holds now
   */
  async noteExpired(ctx: Ctx, itemIds: string[] | null) {
    if (itemIds && !itemIds.length) return 0;
    const res = await ctx.tx.execute<{ item_id: string; plant_id: string; batch_id: string; batch: string; expiry: string; q: string }>(sql`
      select b.item_id, b.plant_id, r.id as batch_id, r.batch, r.expiry_date::text as expiry, sum(b.quantity) as q
      from stock_balances b
      join storage_locations l on l.id = b.storage_location_id
      join companies c on c.id = b.company_id
      join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      join stock_batches r on r.id = coalesce(sb.parent_id, sb.id)
      where ${itemIds ? sql`b.item_id in ${itemIds} and` : sql``} b.stock_type = 'unrestricted' and b.special_stock = '' and l.kind in ${HOLDABLE_KINDS} and b.quantity > 0
        and r.status = 'usable' and r.expiry_date < (now() at time zone c.time_zone)::date and r.hold_expiry_noted is distinct from r.expiry_date
      group by 1, 2, 3, 4, 5 order by 1, 2, 4`);
    if (!res.rows.length) return 0;
    // The hold locks first, then the batches (the order every posting and retest takes them in)
    const pairs = [...new Map(res.rows.map((r) => [`${r.item_id}|${r.plant_id}`, { itemId: r.item_id, plantId: r.plant_id }])).values()];
    await this.reservations.lockHolds(ctx, pairs);
    await ctx.tx.execute(sql`update stock_batches set hold_expiry_noted = expiry_date where id in ${[...new Set(res.rows.map((r) => r.batch_id))]}`);
    const all = await this.reservations.allocations(ctx, [...new Set(pairs.map((p) => p.itemId))], [...new Set(pairs.map((p) => p.plantId))]);
    const system = { ...ctx, userId: null };
    let written = 0;
    for (const p of pairs) {
      const a = all.get(`${p.itemId}|${p.plantId}`);
      if (!a?.demands.length) continue;
      const rows = res.rows.filter((r) => r.item_id === p.itemId && r.plant_id === p.plantId);
      const expired = rows.reduce((t, r) => t + Number(r.q), 0);
      const was = allocate(a.onHand + expired, a.demands).reserved;
      const what = `batch ${rows.map((r) => r.batch).join(', ')} expired on ${[...new Set(rows.map((r) => dayWords(r.expiry)))].join(', ')}`;
      const cause: HoldCause = { kind: 'lost', act: `Found ${what}`, what };
      const changed = a.demands.filter((dm) => q3((was.get(dm.lineId) ?? 0) - (a.reserved.get(dm.lineId) ?? 0)) !== 0);
      if (!changed.length) continue;
      const lines = await this.linesOf(ctx, changed.map((dm) => dm.lineId));
      for (const dm of changed) {
        const line = lines.get(dm.lineId);
        if (!line) continue;
        const fig = (held: number): Figures => ({ held: q3(held), need: q3(dm.quantity), short: q3(Math.max(0, dm.quantity - held)), own: q3(dm.own), issued: Number(line.issued_qty), holding: true });
        await this.write(system, cause, true, line, fig(was.get(dm.lineId) ?? 0), fig(a.reserved.get(dm.lineId) ?? 0));
        written += 1;
      }
    }
    return written;
  }

  /**
   * Why a job is short of an item (owner 2026-11-17, gap 7): the losses in each of its lines' history since it was last
   * short of nothing (a batch expired, failed its retest, a wrong receipt reversed), while it is still short; and a batch
   * of the item expired at the plant that the history has not said yet (it is said at the next posting or approval of
   * the item, or the scheduler's daily run). Per item
   */
  async shortCauses(ctx: Ctx, lines: { id: string; itemId: string }[], plantId: string): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const add = (itemId: string, text: string) => { const l = out.get(itemId) ?? []; if (!l.includes(text)) l.push(text); out.set(itemId, l); };
    if (!lines.length) return out;
    const ids = lines.map((l) => l.id);
    const mrIds = (await ctx.tx.execute<{ mr_id: string }>(sql`select distinct mr_id from mr_lines where id in ${ids}`)).rows.map((r) => r.mr_id);
    const lineOf = sql`${changeLog.meta} -> 'hold' ->> 'lineId'`;
    // Each line's entries, newest first (its MRs' entries, by the line)
    const entries = await ctx.tx.select({ meta: changeLog.meta }).from(changeLog)
      .where(and(eq(changeLog.kind, 'hold'), inArray(changeLog.docId, mrIds), inArray(lineOf, ids))).orderBy(desc(changeLog.seq));
    type Said = { lineId: string; cause: HoldKind; itemId: string; uom: string; held: number; short: number; holding: boolean; what?: string; before?: { held: number } };
    const said = entries.map((e) => (e.meta as { hold?: Said }).hold).filter((h): h is Said => !!h);
    for (const id of ids) {
      const mine = said.filter((h) => h.lineId === id);
      if (!mine.length || !(mine[0].short > 0)) continue;
      for (const h of mine) {
        if (!(h.short > 0) || !h.holding) break;
        if (LOSSES.includes(h.cause) && h.what) add(h.itemId, `${n(q3((h.before?.held ?? 0) - h.held))} ${h.uom} lost: ${h.what}`);
      }
    }
    const items = [...new Set(lines.map((l) => l.itemId))];
    const pending = await ctx.tx.execute<{ item_id: string; batch: string; expiry: string }>(sql`
      select distinct b.item_id, r.batch, r.expiry_date::text as expiry
      from stock_balances b join storage_locations l on l.id = b.storage_location_id join companies c on c.id = b.company_id
      join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      join stock_batches r on r.id = coalesce(sb.parent_id, sb.id)
      where b.item_id in ${items} and b.plant_id = ${plantId} and b.stock_type = 'unrestricted' and b.special_stock = '' and l.kind in ${HOLDABLE_KINDS} and b.quantity > 0
        and r.status = 'usable' and r.expiry_date < (now() at time zone c.time_zone)::date and r.hold_expiry_noted is distinct from r.expiry_date
      order by 1, 2`);
    for (const r of pending.rows) add(r.item_id, `batch ${r.batch} expired on ${dayWords(r.expiry)}`);
    return out;
  }
}
