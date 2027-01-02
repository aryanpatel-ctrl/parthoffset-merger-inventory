import { SettingsService } from '../../core/settings/settings.service';
import { OPERATOR_LINK_DAYS } from './manufacturing-types';
import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { ENV, Env } from '../../config/env';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { hashOf, isSecret } from '../../core/links/secrets';
import { Ctx, DbService } from '../../db/db.service';
import { qualified } from '../../db/sql-helpers';
import { documents, floorPeople, jobSheets, operatorJobs, operatorLinks, operatorReports, outboundMessages, tenants, tools, workOrderOutputs, workOrderRuns, workOrders } from '../../db/schema';
import { ReasonKind } from '../masters/domain/floor';
import { activeReasonsOf, seedStartingReasons } from '../masters/reason-views';
import { ToolsService } from '../masters/tools.service';
import { markPoints } from './domain/in-process-qc-rules';
import { defaultUse, inputFor } from './domain/shop-floor-rules';
import { DowntimeService } from './downtime.service';
import { FloorMaterialService } from './floor-material.service';
import { InProcessQcService } from './in-process-qc.service';
import { FLOOR_RIGHT, QC_RIGHT, WORK_ORDER } from './manufacturing-types';
import { SheetFlowService } from './sheet-flow.service';
import { ShopFloorService } from './shop-floor.service';
import { ISSUING } from './work-order.service';
import { ORDER_HOLD } from './hold-stops';

export const OPERATOR_TOLD = 'OPERATOR.told';
export const OPERATOR_LINK = 'OPERATOR.link';
/** The one pause that asks no count: what was made is counted at the next pause or the finish (owner 2026-12-26) */
export const SHORT_BREAK = 'BREAK';

/** Keeps the photo taken on the phone as a file of the work order; null: none taken, or no file store here */
export type KeepPhoto = (ctx: Ctx, woId: string) => Promise<string | null>;
export interface CountInput { scanId?: unknown; good?: unknown; waste?: unknown; materials?: unknown }
type Console = Awaited<ReturnType<ShopFloorService['console']>>;
type Person = { id: string; name: string; plantId: string; mobile: string | null };

const NOT_VALID = 'This link does not work any more. Ask your supervisor for a new one.';
/** A refusal the phone page says in its own few words (by its code), in the operator's language */
const no = (code: string, message: string) => new DomainError(message, 409, code);

export const operatorPathOf = (tenantCode: string, token: string) => `/operator/${encodeURIComponent(tenantCode)}/${token}`;
const FROM_PHONE = 'told from the phone';

/** What an operation waits for, in the phone page's few words, from the Shop Floor's own reasons */
const waitOf = (why: string) => (/ is still drying: /.test(why) ? 'dry' : / are still at .* Came here on it /.test(why) ? 'before' : / is on hold since /.test(why) ? 'hold' : why.startsWith('Waiting for') ? 'before' : why.startsWith('"') ? 'material' : / is down \(/.test(why) ? 'machine_down' : / is running /.test(why) ? 'machine_busy' : /^[^:]+: /.test(why) ? 'tool' : 'other');

/** A kind's reasons a person may choose, by their codes as the master keeps them (capitals); its starting list brought in for a company with none */
const offered = async (ctx: Ctx, kind: ReasonKind) => {
  await seedStartingReasons(ctx, kind);
  return (await activeReasonsOf(ctx, kind)).map((r) => ({ ...r, code: r.code.toUpperCase() }));
};

const wholeOf = (v: unknown): number => {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100_000_000) throw no('number', 'A count is a whole number, 0 or more');
  return n;
};

/**
 * The operator's phone (owner 2026-12-26): the supervisor gives an operation to an operator (Send to operator); the
 * operator's one personal link, no sign-in, shows only the job they have now: Start (its first sheet checked by them,
 * by QC too where the Process Master says so), Pause with the good, the waste and the material used since the last
 * start, Start again, Finish (then its output waits for in-process QC), and Help: machine broken, more material, a
 * plate or die problem. Everything goes through the Shop Floor's own services and rules under the operator's name; the
 * supervisor approves, repairs and answers. No prices, customers or other jobs are shown
 */
@Injectable()
export class OperatorLinkService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly floor: ShopFloorService,
    private readonly flow: SheetFlowService,
    private readonly material: FloorMaterialService,
    private readonly downtime: DowntimeService,
    private readonly qc: InProcessQcService,
    private readonly tools: ToolsService,
    private readonly settings: SettingsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ------------------------------------------------------------------ the link

  /** The link's secret, made again from its id: the same link is copied or sent twice, and the database holds only its hash */
  private tokenOf(linkId: string) {
    return createHmac('sha256', this.env.JWT_SECRET).update(`operator-link:${linkId}`).digest('hex');
  }

  private async personOf(ctx: Ctx, id: unknown): Promise<Person> {
    const [p] = typeof id === 'string' && id ? await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name, plantId: floorPeople.plantId, mobile: floorPeople.mobile, status: floorPeople.status }).from(floorPeople).where(eq(floorPeople.id, id)).limit(1) : [];
    if (!p) throw new DomainError('Choose the operator', 422);
    if (p.status !== 1) throw new DomainError(`${p.name} is inactive (Master › Employees)`, 422);
    return p;
  }

  /** The operator's live link, made when there is none */
  private async linkOf(ctx: Ctx, personId: string) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`operator-link:${personId}`}))`);
    const [live] = await ctx.tx.select().from(operatorLinks).where(and(eq(operatorLinks.personId, personId), isNull(operatorLinks.revokedAt))).limit(1);
    const [t] = await ctx.tx.select({ code: tenants.code }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    // The days it works from now (a setting; 0: until it is stopped); each send or copy gives it the days again
    const [p] = await ctx.tx.select({ plantId: floorPeople.plantId }).from(floorPeople).where(eq(floorPeople.id, personId));
    const days = (await this.settings.get<number>(ctx, OPERATOR_LINK_DAYS, { plantId: p.plantId })).value;
    const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000) : null;
    const over = !!live?.expiresAt && live.expiresAt.getTime() <= Date.now();
    if (live && !over && hashOf(this.tokenOf(live.id)) === live.tokenHash) {
      await ctx.tx.update(operatorLinks).set({ expiresAt }).where(eq(operatorLinks.id, live.id));
      return { ...live, expiresAt, path: operatorPathOf(t.code, this.tokenOf(live.id)) };
    }
    // Its days are over, or made with another server secret: a new one takes its place
    if (live) await ctx.tx.update(operatorLinks).set({ revokedAt: new Date(), revokedBy: ctx.userId }).where(eq(operatorLinks.id, live.id));
    const [{ id }] = (await ctx.tx.execute<{ id: string }>(sql`select gen_random_uuid() as id`)).rows;
    const [made] = await ctx.tx.insert(operatorLinks).values({ id, tenantId: ctx.tenantId, personId, tokenHash: hashOf(this.tokenOf(id)), expiresAt, createdBy: ctx.userId }).returning();
    return { ...made, path: operatorPathOf(t.code, this.tokenOf(id)) };
  }

  /** The full address, to copy */
  async copy(ctx: Ctx, personId: string) {
    const p = await this.personOf(ctx, personId);
    if (!this.env.PUBLIC_APP_URL) throw new DomainError('The public address for links (PUBLIC_APP_URL) is not set, so a link can\'t be made', 422);
    const link = await this.linkOf(ctx, p.id);
    return { url: `${this.env.PUBLIC_APP_URL.replace(/\/+$/, '')}${link.path}`, name: p.name };
  }

  /** Stopped (a lost phone): it opens nothing any more; the next send or copy makes a new one */
  async stop(ctx: Ctx, personId: string) {
    const done = await ctx.tx.update(operatorLinks).set({ revokedAt: new Date(), revokedBy: ctx.userId }).where(and(eq(operatorLinks.personId, personId), isNull(operatorLinks.revokedAt))).returning({ id: operatorLinks.id });
    if (!done.length) throw new DomainError('There is no link to stop', 409);
    await this.audit.record(ctx, { docType: 'FLOOR_PERSON', docId: personId, action: 'update', changes: [{ field: 'phone link', from: 'working', to: 'stopped' }] });
  }

  // ------------------------------------------------------------------ the supervisor's side

  private async lock(ctx: Ctx, woId: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
  }

  private async givenTo(ctx: Ctx, woId: string, seq: number) {
    const [g] = await ctx.tx.select({ id: operatorJobs.id, personId: operatorJobs.personId, name: floorPeople.name }).from(operatorJobs).innerJoin(floorPeople, eq(floorPeople.id, operatorJobs.personId))
      .where(and(eq(operatorJobs.woId, woId), eq(operatorJobs.seq, seq), isNull(operatorJobs.endedAt))).limit(1);
    return g ?? null;
  }

  /** Who each operation of a work order was given to (its cards on the Shop Floor) */
  async givenOf(ctx: Ctx, woId: string): Promise<Map<number, string>> {
    const rows = await ctx.tx.select({ seq: operatorJobs.seq, name: floorPeople.name }).from(operatorJobs).innerJoin(floorPeople, eq(floorPeople.id, operatorJobs.personId))
      .where(and(eq(operatorJobs.woId, woId), isNull(operatorJobs.endedAt)));
    return new Map(rows.map((r) => [r.seq, r.name]));
  }

  /** The operation page's part for the phone: who has it, their link, what they told, and why it can't be sent now */
  async panel(ctx: Ctx, woId: string, seq: number, c?: Console) {
    const con = c ?? await this.floor.console(ctx, woId, seq);
    const given = await this.givenTo(ctx, woId, seq);
    const holderId = con.run ? con.run.operatorId : given?.personId ?? null;
    const [holder] = holderId ? await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name, mobile: floorPeople.mobile }).from(floorPeople).where(eq(floorPeople.id, holderId)).limit(1) : [];
    const [link] = holder ? await ctx.tx.select().from(operatorLinks).where(and(eq(operatorLinks.personId, holder.id), isNull(operatorLinks.revokedAt))).limit(1) : [];
    const reports = await ctx.tx.select({
      id: operatorReports.id, kind: operatorReports.kind, status: operatorReports.status, result: operatorReports.result, points: operatorReports.points, photoFileId: operatorReports.photoFileId,
      quantity: operatorReports.quantity, note: operatorReports.note, at: operatorReports.createdAt, by: floorPeople.name, toolCode: tools.code,
      itemName: sql<string | null>`(select i.name from mr_lines l join items i on i.id = l.item_id where l.id = "operator_reports"."mr_line_id")`,
      uom: sql<string | null>`(select i.stock_uom from mr_lines l join items i on i.id = l.item_id where l.id = "operator_reports"."mr_line_id")`,
    }).from(operatorReports).innerJoin(floorPeople, eq(floorPeople.id, operatorReports.personId)).leftJoin(tools, eq(tools.id, operatorReports.toolId))
      .where(and(eq(operatorReports.woId, woId), eq(operatorReports.seq, seq))).orderBy(desc(operatorReports.createdAt));
    const [msg] = holder ? await ctx.tx.select({ status: outboundMessages.status, error: outboundMessages.lastError, at: outboundMessages.createdAt }).from(outboundMessages)
      .where(and(eq(outboundMessages.purpose, 'operator_link'), eq(outboundMessages.partyId, holder.id))).orderBy(desc(outboundMessages.createdAt)).limit(1) : [];
    return {
      message: msg ?? null,
      holder: holder ?? null, link: link ? { sentAt: link.sentAt, openedAt: link.openedAt, expiresAt: link.expiresAt, over: !!link.expiresAt && link.expiresAt.getTime() <= Date.now() } : null,
      // The photo by its path, as the screens read every file
      reports: reports.map((r) => ({ ...r, photo: r.photoFileId ? `files/${r.photoFileId}` : null, quantity: r.quantity === null ? null : Number(r.quantity) })),
      countDue: !!con.run?.countDue, operatorDoneAt: con.run?.operatorDoneAt ?? null,
      sendWhy: this.sendWhy(con),
    };
  }

  private sendWhy(c: Console): string | null {
    if (!ISSUING.includes(c.wo.status)) return 'Once the work order is released';
    if (c.op.plannedMode === 'outside' || c.run?.way === 'job_work') return 'It runs at a job worker';
    if (c.run?.status === 'done') return 'It is finished';
    if (c.run?.operatorDoneAt) return 'Its operator finished it: QC checks its output';
    if (!c.run && c.startWhy.some((w) => / is not released yet/.test(w))) return 'Release it on its card on the Shop Floor first';
    return null;
  }

  /**
   * Send to operator: the operation is theirs on their phone. Their link goes on WhatsApp the first time (or when asked
   * again: `resend`); after that the next job shows by itself, no new message. One running under another operator is
   * given on once it is paused and its count is in
   */
  async send(ctx: Ctx, woId: string, seq: number, input: { personId?: unknown; resend?: unknown }, whatsappOff: string | null) {
    await this.lock(ctx, woId);
    const c = await this.floor.console(ctx, woId, seq);
    const why = this.sendWhy(c);
    if (why) throw new DomainError(why, 409);
    const p = await this.personOf(ctx, input.personId);
    const [w] = await ctx.tx.select({ plantId: workOrders.plantId }).from(workOrders).where(eq(workOrders.id, woId)).limit(1);
    await this.floor.operatorOf(ctx, w.plantId, p.id, { machineId: c.run?.machineId ?? c.start.plannedMachineId, operation: c.op.operation });
    const before = await this.givenTo(ctx, woId, seq);
    const from = c.run ? c.run.operatorName : before?.name ?? null;
    const fromId = c.run ? c.run.operatorId : before?.personId ?? null;
    if (fromId !== p.id) {
      if (c.run) {
        if (c.run.status !== 'paused' || c.run.countDue || (!c.flow && (await this.lastPause(ctx, c.run.id)) === SHORT_BREAK)) throw new DomainError(`${c.run.operatorName} is still on it: they press Pause (Shift over)${c.flow ? '' : ' with their count'} first`, 409);
        await ctx.tx.update(workOrderRuns).set({ operatorId: p.id, shiftId: await this.shiftNow(ctx, w.plantId) ?? c.run.shiftId }).where(eq(workOrderRuns.id, c.run.id));
        // The time from now on is theirs
        if (c.run.phase === 'make_ready' || c.run.phase === 'production') { await this.floor.closePhase(ctx, c.run.id); await this.floor.openPhase(ctx, c.run.id, c.run.phase, p.id); }
      }
      if (before) await ctx.tx.update(operatorJobs).set({ endedAt: new Date() }).where(eq(operatorJobs.id, before.id));
      await ctx.tx.insert(operatorJobs).values({ tenantId: ctx.tenantId, woId, seq, personId: p.id, assignedBy: ctx.userId });
      await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq} operator`, from, to: p.name }], reason: 'Given on the phone' });
    }
    const link = await this.linkOf(ctx, p.id);
    let message = `${p.name} has their link already: the job shows on it by itself`;
    // A link made new (the last one's days over) was never sent
    if (!link.sentAt || input.resend === true) {
      const off = !p.mobile ? `no mobile number for ${p.name} (Master › Employees)` : !this.env.PUBLIC_APP_URL ? 'the public address for links is not set' : whatsappOff;
      if (off) message = `Not sent on WhatsApp (${off}): use Copy link`;
      else {
        await this.outbox.publish(ctx, { type: OPERATOR_LINK, docType: WORK_ORDER, docId: woId, payload: { personId: p.id, name: p.name, mobile: p.mobile, linkPath: link.path } });
        await ctx.tx.update(operatorLinks).set({ sentAt: new Date() }).where(eq(operatorLinks.id, link.id));
        message = `Link going to ${p.name} on WhatsApp`;
      }
    }
    return { name: p.name, message };
  }

  /**
   * What the operator told, answered: a tool problem `damaged` (blocked in Tooling, a new one is made) or `ready` (they
   * may start again); a rejected first sheet `recheck` (put right: the operator may check a new one); material left `returned` (counted by the store, back into stock) or `none` (nothing came back)
   */
  async answer(ctx: Ctx, woId: string, seq: number, reportId: string, answer: unknown) {
    await this.lock(ctx, woId);
    const [r] = await ctx.tx.select().from(operatorReports).where(and(eq(operatorReports.id, reportId), eq(operatorReports.woId, woId), eq(operatorReports.seq, seq))).limit(1);
    if (!r) throw new DomainError('Report not found', 404);
    if (r.status === 'done') throw new DomainError('It is answered already', 409);
    const c = await this.floor.console(ctx, woId, seq);
    let status: 'new_needed' | 'done' = 'done';
    if (r.kind === 'tool' && answer === 'damaged') {
      if (r.status === 'new_needed') throw new DomainError('It is marked damaged already', 409);
      status = 'new_needed';
      const [t] = r.toolId ? await ctx.tx.select().from(tools).where(eq(tools.id, r.toolId)).limit(1) : [];
      if (t?.condition === 'issued') await this.tools.move(ctx, t.id, 'return', { uses: Math.max(1, Math.round(c.run?.input ?? 1)), note: `Back damaged from ${c.wo.number} operation ${seq}` });
      if (t && ['issued', 'inspect', 'ready', 'refurbish'].includes(t.condition)) await this.tools.move(ctx, t.id, 'inspect_damaged', { note: `Damaged on ${c.wo.number} operation ${seq} ${c.op.label}` });
    } else if (r.kind === 'tool' && answer === 'ready') {
      const notReady = c.tools.filter((t) => t.toolId && !['issued', 'ready'].includes(t.condition ?? ''));
      if (notReady.length) throw new DomainError(`${notReady.map((t) => `${t.toolCode ?? t.label} is ${(t.conditionLabel ?? 'not ready').toLowerCase()}`).join(', ')}: make it Ready in Tooling first`, 409);
      // A new one made in its place goes out to the operation
      for (const t of c.tools) if (t.toolId && t.condition === 'ready') await this.tools.move(ctx, t.toolId, 'issue', { docId: woId, issuedTo: `${c.wo.number} operation ${seq} ${c.op.label}` });
    } else if (r.kind === 'first_sheet' && r.result === 'rejected' && answer === 'recheck') {
      // The operation goes back to where it stood; the operator checks a new first sheet
    } else if (r.kind === 'left_over' && answer === 'returned') {
      await this.material.returnUnused(ctx, woId, seq, { lines: [{ mrLineId: r.mrLineId as string, quantity: Number(r.quantity), returnTo: 'stock', reason: 'Left over at the finish, counted by the store' }] });
    } else if (!(r.kind === 'left_over' && answer === 'none')) throw new DomainError('Choose what is done with it', 422);
    await ctx.tx.update(operatorReports).set({ status, answeredBy: ctx.userId, answeredAt: new Date() }).where(eq(operatorReports.id, r.id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq} operator's report`, from: `${r.kind.replace('_', ' ')}${r.kind === 'first_sheet' ? ' rejected' : ''}`, to: String(answer) }] });
  }

  // ------------------------------------------------------------------ the operator's side

  private async forLink<T>(company: string, token: string, work: (ctx: Ctx, person: Person) => Promise<T>): Promise<T> {
    if (!isSecret(token) || typeof company !== 'string' || company.length > 50) throw new DomainError(NOT_VALID, 404);
    const [tenant] = await this.db.db.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.code, company), eq(tenants.status, 1))).limit(1);
    if (!tenant) throw new DomainError(NOT_VALID, 404);
    return this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const [l] = await ctx.tx.select({ id: operatorLinks.id, openedAt: operatorLinks.openedAt, personId: floorPeople.id, name: floorPeople.name, plantId: floorPeople.plantId, mobile: floorPeople.mobile, status: floorPeople.status })
        .from(operatorLinks).innerJoin(floorPeople, eq(floorPeople.id, operatorLinks.personId)).where(and(eq(operatorLinks.tokenHash, hashOf(token)), isNull(operatorLinks.revokedAt), sql`(${operatorLinks.expiresAt} is null or ${operatorLinks.expiresAt} > now())`)).limit(1);
      if (!l || l.status !== 1) throw new DomainError(NOT_VALID, 404);
      if (!l.openedAt) await ctx.tx.update(operatorLinks).set({ openedAt: new Date() }).where(eq(operatorLinks.id, l.id));
      return work(ctx, { id: l.personId, name: l.name, plantId: l.plantId, mobile: l.mobile });
    });
  }

  /** The operator's jobs now: what they run (running, then paused), then what is given to them and not started */
  private async mine(ctx: Ctx, person: Person): Promise<{ woId: string; seq: number }[]> {
    const runs = await ctx.tx.select({ woId: workOrderRuns.woId, seq: workOrderRuns.seq, status: workOrderRuns.status }).from(workOrderRuns).innerJoin(documents, eq(documents.id, workOrderRuns.woId))
      .where(and(eq(workOrderRuns.operatorId, person.id), eq(workOrderRuns.way, 'in_house'), sql`${workOrderRuns.status} <> 'done'`, isNull(workOrderRuns.operatorDoneAt), inArray(documents.status, ISSUING)))
      .orderBy(desc(workOrderRuns.status), desc(workOrderRuns.startedAt));
    const given = await ctx.tx.select({ woId: operatorJobs.woId, seq: operatorJobs.seq }).from(operatorJobs).innerJoin(documents, eq(documents.id, operatorJobs.woId))
      .where(and(eq(operatorJobs.personId, person.id), isNull(operatorJobs.endedAt), inArray(documents.status, ISSUING),
        sql`not exists (select 1 from work_order_runs r where r.wo_id = ${qualified(operatorJobs.woId)} and r.seq = ${qualified(operatorJobs.seq)})`)).orderBy(asc(operatorJobs.assignedAt));
    return [...runs, ...given].map(({ woId, seq }) => ({ woId, seq }));
  }

  private async lastPause(ctx: Ctx, runId: string): Promise<string | null> {
    return (await ctx.tx.execute<{ code: string }>(sql`select r.code from work_order_run_pauses p join reasons r on r.id = p.reason_id where p.run_id = ${runId} and p.resumed_at is null order by p.paused_at desc limit 1`)).rows[0]?.code ?? null;
  }

  /** The plant's shift at this moment (one over midnight too); null: none now */
  private async shiftNow(ctx: Ctx, plantId: string): Promise<string | null> {
    return (await ctx.tx.execute<{ id: string }>(sql`
      select s.id from shifts s join plants p on p.id = s.plant_id join companies c on c.id = p.company_id
      cross join lateral (select (now() at time zone c.time_zone)::time as t) n
      where s.plant_id = ${plantId} and s.status = 1 and case when s.starts_at < s.ends_at then n.t >= s.starts_at and n.t < s.ends_at else n.t >= s.starts_at or n.t < s.ends_at end
      order by s.starts_at limit 1`)).rows[0]?.id ?? null;
  }

  private async openReports(ctx: Ctx, woId: string, seq: number, kind: string) {
    return ctx.tx.select().from(operatorReports).where(and(eq(operatorReports.woId, woId), eq(operatorReports.seq, seq), eq(operatorReports.kind, kind), sql`${operatorReports.status} <> 'done'`)).orderBy(desc(operatorReports.createdAt));
  }

  /** Its first sheet is rejected and the supervisor has not acted: the operator can't go on (owner 2026-12-27) */
  private async sheetRejected(ctx: Ctx, woId: string, seq: number) {
    return (await this.openReports(ctx, woId, seq, 'first_sheet')).some((r) => r.result === 'rejected');
  }

  /** One job as the phone shows it */
  private async jobOf(ctx: Ctx, woId: string, seq: number) {
    const c = await this.floor.console(ctx, woId, seq);
    const run = c.run;
    const byQc = await this.qc.firstSheetByQc(ctx, c.op.operation);
    const waitsQc = byQc && c.qc.firstSheetNeeded && c.qc.firstSheet !== 'approved'
      && (await this.openReports(ctx, woId, seq, 'first_sheet')).some((r) => r.result === 'approved');
    const toolProblem = run ? (await this.openReports(ctx, woId, seq, 'tool'))[0] ?? null : null;
    const pauseCode = run?.status === 'paused' ? await this.lastPause(ctx, run.id) : null;
    const rejected = c.qc.firstSheetNeeded && c.qc.firstSheet !== 'approved' && await this.sheetRejected(ctx, woId, seq);
    const state = !run ? (rejected ? 'rejected' : c.canStart ? 'ready' : 'wait')
      : run.countDue ? 'count'
        : run.status === 'paused' ? 'paused'
: c.flow ? (rejected ? 'rejected' : run.phase === 'make_ready' ? 'make_ready' : run.phase === 'ready' ? 'make_ready_done' : run.phase === 'production' ? 'production' : 'count_out')
            : c.qc.firstSheetNeeded && c.qc.firstSheet !== 'approved' ? (rejected ? 'rejected' : waitsQc ? 'wait_qc' : 'first_sheet') : 'running';
    const day = Date.now() - 24 * 3600 * 1000;
    const [sheet] = await ctx.tx.select({ image: jobSheets.frontImageUrl }).from(workOrders).innerJoin(jobSheets, eq(jobSheets.id, workOrders.jobSheetId)).where(eq(workOrders.id, woId)).limit(1);
    return {
      key: `${woId}.${seq}`, number: c.wo.number, productName: c.wo.productName, operation: c.op.operation, process: c.op.process, machine: run ? run.machineName : c.op.plannedMachine,
      inQty: c.op.inQty, inUnit: c.op.inUnit, outQty: c.op.outQty, outUnit: c.op.outUnit, good: run?.good ?? 0, waste: run?.waste ?? 0, inputLeft: c.inputLeft,
      // Every sales order on the job; after Blanking the one this operation is for (owner 2026-12-28)
      orders: c.wo.orders.filter((o) => !c.op.orderId || o.orderId === c.op.orderId).map((o) => ({ id: o.orderId, sob: o.sobNumber, product: o.productName, ups: o.ups, quantity: o.quantity })),
      flow: !c.flow ? null : {
        opening: c.flow.opening, left: c.flow.left, uses: c.flow.uses.map(({ id, category, quantity, fromSeq, fromWoId, from }) => ({ id, category, quantity, fromSeq, fromWoId, from })), scraps: c.flow.scraps, canScrap: c.flow.canScrap, usedTotal: c.flow.usedTotal, wasted: c.flow.wasted,
        takesFirst: c.flow.takesFirst, makeReady: run ? run.phase === 'make_ready' : c.flow.makeReadyNeeded && (!!c.start.plannedMachineId || c.qc.firstSheetNeeded),
        toolsOk: !!c.flow.toolsOkAt, toolsNeeded: c.flow.tools.length > 0, firstSheet: waitsQc ? 'wait_qc' : c.flow.firstSheet, stopWhy: c.flow.stopMakeReadyWhy, seconds: c.flow.seconds, ticking: c.flow.ticking,
        count: { ...c.flow.count, orders: c.flow.count.orders?.map(({ orderId, sobNumber, productName, ups, must, good, sorting }) => ({ id: orderId, sob: sobNumber, product: productName, ups, must, good, sorting })) ?? null },
      },
      state, waits: state === 'wait' ? [...new Set(c.startWhy.map(waitOf))] : [], hasPicture: !!sheet?.image.startsWith('files/'),
      firstSheet: c.qc.firstSheetNeeded && c.qc.firstSheet !== 'approved' && !(c.flow && !run)
        ? { points: (c.qc.template?.points ?? []).map(({ parameter, numeric, min, max, unit, expected }) => ({ parameter, numeric, min, max, unit, expected })), failedBefore: c.qc.firstSheet === 'rejected' } : null,
      pause: run?.status === 'paused' ? { code: pauseCode, label: run.pause?.reasonLabel ?? null } : null,
      blocked: run?.status !== 'paused' ? null : c.downtime.open ? 'machine' : toolProblem ? 'tool' : null,
      canMachine: !!run?.machineId,
      // Its order is on hold (owner 2027-01-02): stop, and say so once
      hold: c.hold?.inHouse ? { needsStop: c.hold.needsStop } : null,
      materials: c.materials.map((m) => ({
        id: m.mrLineId, name: m.itemName, unit: m.uom, decimals: m.decimals, planned: m.planned, left: m.left,
        // Its sheets follow from the count; what is weighed or measured is typed
        auto: m.source === 'wip' && /^(sheet|sht|pcs|piece|nos)/i.test(m.uom), store: m.source === 'wip',
      })),
      tools: c.tools.map((t, i) => ({ id: t.toolId ?? `${t.kind}-${i}`, kind: t.kind, label: t.label, code: t.toolCode })),
      asks: c.material.extras.filter((x) => x.status === 'asked' || new Date(x.decidedAt ?? x.askedAt).getTime() > day)
        .map((x) => ({ id: x.id, name: x.itemName, quantity: x.approvedQty ?? x.quantity, unit: x.uom, status: x.status, given: x.issue?.status === 'issued' })),
    };
  }

  private async page(ctx: Ctx, person: Person) {
    const jobs = [];
    for (const m of (await this.mine(ctx, person)).slice(0, 10)) jobs.push(await this.jobOf(ctx, m.woId, m.seq));
    // Reasons with a note to write are the supervisor's; a broken machine and a plate problem are under Help
    const pauses = (await offered(ctx, 'downtime')).filter((r) => !r.needsNote && !['BREAKDOWN', 'NO_TOOL', 'NO_OPERATOR', ORDER_HOLD].includes(r.code));
    // What the customer decides is not an operator's reason either
    const words = (list: { code: string; label: string }[]) => list.map(({ code, label }) => ({ code, label }));
    return {
      name: person.name, jobs,
      reasons: { pause: words(pauses), short: words((await offered(ctx, 'close_short')).filter((r) => r.code !== 'CUSTOMER')), extra: words(await offered(ctx, 'extra_material')),
        // Why a first sheet is not OK (owner 2026-12-27): Master › Reasons › QC reject
        sheet: (await offered(ctx, 'qc_reject')).map(({ code, label, needsNote }) => ({ code, label, needsNote })),
        // Why sheets are reusable waste or final scrap (owner 2027-01-01): Master › Reasons › Waste
        waste: words((await offered(ctx, 'waste')).filter((r) => !r.needsNote)) },
    };
  }

  view(company: string, token: string) {
    return this.forLink(company, token, (ctx, person) => this.page(ctx, person));
  }

  /** The Job Sheet a job's picture is on (its front image); only of a job that is theirs */
  sheetOf<T>(company: string, token: string, key: string, work: (ctx: Ctx, image: string | null) => Promise<T>) {
    return this.forLink(company, token, async (ctx, person) => {
      const { woId } = await this.own(ctx, person, key);
      const [j] = await ctx.tx.select({ image: jobSheets.frontImageUrl }).from(workOrders).innerJoin(jobSheets, eq(jobSheets.id, workOrders.jobSheetId)).where(eq(workOrders.id, woId)).limit(1);
      return work(ctx, j?.image ?? null);
    });
  }

  /** The job named, checked to be this operator's now (one of anybody else's is not found) */
  private async own(ctx: Ctx, person: Person, key: unknown) {
    const [woId, s] = String(key ?? '').split('.');
    const seq = Number(s);
    if (!(await this.mine(ctx, person)).some((m) => m.woId === woId && m.seq === seq)) throw no('not_yours', 'This job is not yours any more');
    return { woId, seq };
  }

  /**
   * An action on one of the operator's jobs, its work order locked; then their page again. `repeated`: the same press
   * posted twice (a double tap, a phone that lost its signal and sent again) does nothing more
   */
  private act(company: string, token: string, key: unknown, work: (ctx: Ctx, person: Person, woId: string, seq: number, c: Console) => Promise<Record<string, unknown> | void>, scanId?: unknown) {
    return this.forLink(company, token, async (ctx, person) => {
      const [id, s] = String(key ?? '').split('.');
      if (/^[0-9a-f-]{36}$/i.test(id)) await this.lock(ctx, id);
      if (typeof scanId === 'string' && scanId && /^[0-9a-f-]{36}$/i.test(id)) {
        const [was] = await ctx.tx.select({ id: workOrderOutputs.id }).from(workOrderOutputs).where(and(eq(workOrderOutputs.woId, id), eq(workOrderOutputs.seq, Number(s) || 0), eq(workOrderOutputs.scanId, scanId), eq(workOrderOutputs.operatorId, person.id))).limit(1);
        if (was) return { ...(await this.page(ctx, person)), repeated: true };
      }
      const { woId, seq } = await this.own(ctx, person, key);
      const done = await work(ctx, person, woId, seq, await this.floor.console(ctx, woId, seq));
      return { ...(await this.page(ctx, person)), ...(done ?? {}) };
    });
  }

  private async tell(ctx: Ctx, person: Person, woId: string, c: Console, what: string, right: string = FLOOR_RIGHT) {
    const text = `${what} · ${c.wo.number}, operation ${c.op.seq} ${c.op.label} · ${person.name}`;
    await this.outbox.publish(ctx, { type: OPERATOR_TOLD, docType: WORK_ORDER, docId: woId, payload: { right, message: text } });
  }

  private async noted(ctx: Ctx, person: Person, woId: string, seq: number, text: string) {
    await this.audit.event(ctx, { docType: WORK_ORDER, docId: woId, kind: 'operator_phone', text: `${person.name} (phone), operation ${seq}: ${text}` });
  }

  private codeOf(list: { code: string; needsNote: boolean }[], wanted: string): string {
    const r = list.find((x) => x.code === wanted) ?? list.find((x) => !x.needsNote) ?? list[0];
    if (!r) throw no('supervisor', 'No reason is set up (Master › Reasons)');
    return r.code;
  }

  private async begin(ctx: Ctx, person: Person, woId: string, seq: number) {
    await this.floor.start(ctx, woId, seq, { operatorId: person.id, shiftId: await this.shiftNow(ctx, person.plantId) }, { selfCheck: true, firstSheetLater: true });
  }

  /** START, for an operation whose process asks no first sheet (else its first sheet's check starts it) */
  start(company: string, token: string, key: unknown) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (c.run) return;
      if (!c.canStart) throw no('wait', c.startWhy.join('; '));
      if (c.qc.firstSheetNeeded && !c.flow) throw no('first_sheet', 'Check the first sheet first');
      await this.begin(ctx, person, woId, seq);
      await this.noted(ctx, person, woId, seq, 'started');
    });
  }

  /** Why a first sheet is not OK: its photo, a reason of the list, and in words when the reason asks for them */
  private async sheetWhy(ctx: Ctx, input: { photo?: unknown; reason?: unknown; note?: unknown }): Promise<string> {
    if (typeof input.photo !== 'string' || !input.photo) throw no('photo_needed', 'Take a photo of the sheet that is not OK');
    const code = typeof input.reason === 'string' ? input.reason.toUpperCase() : '';
    const reason = (await offered(ctx, 'qc_reject')).find((r) => r.code === code);
    if (!reason) throw no('reason_needed', 'Choose why the first sheet is not OK (Master › Reasons › QC reject)');
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (reason.needsNote && !note) throw no('note_needed', `${reason.label}: write what is wrong`);
    if (note.length > 200) throw no('note_needed', 'Write it in 200 characters or less');
    return note ? `${reason.label}: ${note}` : reason.label;
  }

  /**
   * The first sheet as the operator checked it, point by point, with its photo. All OK: it runs (or waits for QC to pass
   * it, where the Process Master says so). Any not OK: its photo and why (owner 2026-12-27: Master › Reasons › QC reject);
   * nothing runs, the operation reads Rejected and the operator can't go on until the supervisor has acted
   */
  firstSheet(company: string, token: string, key: unknown, input: { points?: unknown; photo?: unknown; reason?: unknown; note?: unknown }, photo: KeepPhoto) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.qc.firstSheetNeeded || c.qc.firstSheet === 'approved') return;
      if (await this.sheetRejected(ctx, woId, seq)) throw no('rejected', 'Its first sheet is rejected: the supervisor checks it first');
      if (!c.run && !c.canStart) throw no('wait', c.startWhy.join('; '));
      if (c.flow && c.run?.phase !== 'make_ready') throw no('not_started', 'It is checked in the Make Ready');
      if (c.run?.status === 'paused') throw no('paused', 'Press Start again first');
      if (!c.qc.template) throw no('supervisor', `${c.op.label} has no QC template (Master › QC Check Lists)`);
      const points = Array.isArray(input.points) ? input.points as { parameter?: unknown; value?: unknown }[] : [];
      // On the phone the operator reads one sample a point; the several samples of a point are QC's own check (0368)
      const { marks, missing, result } = markPoints(c.qc.template.points.map((p) => ({ ...p, samples: 1 })), points);
      if (missing.length) throw no('missing', `Not answered: ${missing.join(', ')}`);
      const byQc = await this.qc.firstSheetByQc(ctx, c.op.operation);
      const passed = result === 'approved';
      const why = passed ? null : await this.sheetWhy(ctx, input);
      const photoFileId = await photo(ctx, woId);
      if (!c.run && passed) await this.begin(ctx, person, woId, seq);
      // Their own check is the record; where QC passes it, QC makes the record and this waits beside it
      if (!byQc && (passed || c.run)) await this.floor.inspect(ctx, woId, seq, { kind: 'first_sheet', inspectorId: person.id, points, note: `Checked by the operator, ${FROM_PHONE}${why ? `: ${why}` : ''}` }, { selfCheck: true });
      await ctx.tx.update(operatorReports).set({ status: 'done', answeredAt: new Date() }).where(and(eq(operatorReports.woId, woId), eq(operatorReports.seq, seq), eq(operatorReports.kind, 'first_sheet'), eq(operatorReports.status, 'open')));
      await ctx.tx.insert(operatorReports).values({ tenantId: ctx.tenantId, woId, seq, personId: person.id, kind: 'first_sheet', status: passed && !byQc ? 'done' : 'open', result, points: marks, photoFileId, note: why });
      const failed = marks.filter((m) => !m.pass).map((m) => `${m.parameter} ${m.numeric ? m.value : 'not OK'}`).join(', ') + (why ? ` (${why})` : '');
      if (!passed) await this.tell(ctx, person, woId, c, `First sheet rejected, waits for you: ${failed}`);
      else if (byQc) await this.tell(ctx, person, woId, c, 'First sheet waits for QC', QC_RIGHT);
      await this.noted(ctx, person, woId, seq, passed ? `first sheet OK${byQc ? ', waits for QC' : ', running'}` : `first sheet not OK: ${failed}`);
      return { firstSheetResult: passed ? (byQc ? 'wait_qc' : 'approved') : 'rejected' };
    });
  }

  /**
   * The good, the waste and the material used since the last count. Nothing made: nothing recorded. A material the books
   * have too little of is not the operator's to solve: 'short' says so, with what is missing
   */
  private async count(ctx: Ctx, person: Person, woId: string, seq: number, c: Console, input: CountInput): Promise<{ counted: boolean; short: string | null; good: number; waste: number }> {
    const good = wholeOf(input.good);
    const waste = wholeOf(input.waste);
    if (good + waste === 0) return { counted: false, short: null, good, waste };
    const used = inputFor(c.op, good, waste);
    if (roundTo(used - c.inputLeft, 3) > 0) throw no('too_many', `Only ${c.inputLeft} ${c.op.inUnit} are ready for it: ${used} counted`);
    const { materials, missing } = this.usedOf(c, used, input.materials);
    if (missing.length) return { counted: false, short: missing.join('; '), good, waste };
    const wasteReason = waste > 0 ? this.codeOf(await offered(ctx, 'waste'), 'PROCESS') : null;
    await this.floor.record(ctx, woId, seq, { scanId: input.scanId, good, waste, wasteReason, note: `Counted by ${person.name}, ${FROM_PHONE}`, operatorId: person.id, shiftId: await this.shiftNow(ctx, person.plantId), materials });
    await this.noted(ctx, person, woId, seq, `counted ${good} good, ${waste} waste ${c.op.outUnit}`);
    return { counted: true, short: null, good, waste };
  }

  /** The material a count used, as given or its share, and what the books have too little of */
  private usedOf(c: Console, used: number, typedAll: unknown) {
    const materials: { mrLineId: string; quantity: number }[] = [];
    const missing: string[] = [];
    const given = Array.isArray(typedAll) ? typedAll as { id?: unknown; quantity?: unknown }[] : [];
    for (const m of c.materials) {
      const g = given.find((x) => x?.id === m.mrLineId);
      const typed = g && g.quantity !== '' && g.quantity !== null && g.quantity !== undefined ? Number(g.quantity) : null;
      if (typed !== null && (!Number.isFinite(typed) || typed < 0)) throw no('number', `"${m.itemName}": the quantity is 0 or more`);
      const q = typed === null ? defaultUse(m.planned, c.op.inQty, used, m.decimals, m.left) : roundTo(typed, m.decimals);
      if (roundTo(q - Math.min(m.room, m.there), 3) > 0) missing.push(`${m.itemName}: ${q} ${m.uom} used, ${Math.min(m.room, m.there)} in the books`);
      materials.push({ mrLineId: m.mrLineId, quantity: q });
    }
    return { materials, missing };
  }

  // ------------------------------------------------------------------ Make Ready, Production and the count (owner 2026-12-28)

  /** One press of the new flow: refused where the operation is not at that step, or its first sheet is rejected */
  private step(company: string, token: string, key: unknown, text: string, work: (ctx: Ctx, woId: string, seq: number, c: Console) => Promise<unknown>) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run || !c.flow) throw no('not_started', 'It is not started');
      if (c.run.status === 'paused') throw no('paused', 'Press Start again first');
      if (await this.sheetRejected(ctx, woId, seq)) throw no('rejected', 'Its first sheet is rejected: the supervisor checks it first');
      await work(ctx, woId, seq, c);
      await this.noted(ctx, person, woId, seq, text);
    });
  }

  /** Sheets the Make Ready used */
  use(company: string, token: string, key: unknown, input: { category?: unknown; quantity?: unknown; fromSeq?: unknown; fromWoId?: unknown }) {
    return this.step(company, token, key, `Make Ready used ${Number(input.quantity) || 0} sheets`, (ctx, woId, seq) => this.flow.use(ctx, woId, seq, input));
  }

  unuse(company: string, token: string, key: unknown, id: unknown) {
    return this.step(company, token, key, 'Make Ready sheets taken off', (ctx, woId, seq) => this.flow.unuse(ctx, woId, seq, String(id ?? '')));
  }

  toolsOk(company: string, token: string, key: unknown) {
    return this.step(company, token, key, 'plate or die OK', (ctx, woId, seq) => this.flow.toolsOk(ctx, woId, seq));
  }

  /** Stopped, with the sheets it used: { uses: [{ category, quantity, fromSeq? (scrap: whose) }] } */
  stopMakeReady(company: string, token: string, key: unknown, input: { uses?: unknown } = {}) {
    return this.step(company, token, key, 'Make Ready stopped', (ctx, woId, seq) => this.flow.stopMakeReady(ctx, woId, seq, { uses: input.uses }));
  }

  /** STOPPED: its order is on hold, the machine is stopped (owner 2027-01-02) */
  holdStopped(company: string, token: string, key: unknown) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.hold?.needsStop) return;
      await this.floor.holdStopped(ctx, woId, seq, { personId: person.id });
      await this.tell(ctx, person, woId, c, `Stopped: ${c.hold.orders.join(', ')} is on hold`);
      await this.noted(ctx, person, woId, seq, 'stopped, its order is on hold');
    });
  }

  startProduction(company: string, token: string, key: unknown) {
    return this.step(company, token, key, 'Production started', async (ctx, woId, seq, c) => {
      if (c.hold) throw no('hold', c.hold.why);
      return this.flow.startProduction(ctx, woId, seq);
    });
  }

  stopProduction(company: string, token: string, key: unknown) {
    return this.step(company, token, key, 'Production stopped', (ctx, woId, seq) => this.flow.stopProduction(ctx, woId, seq));
  }

  /** What came out (Good, Sorting, Scrap; at Blanking each sales order's pieces), the material it used, and what is left to take back */
  output(company: string, token: string, key: unknown, input: { scanId?: unknown; good?: unknown; sorting?: unknown; scrap?: unknown; reusable?: unknown; finalScrap?: unknown; reusableReason?: unknown; scrapReason?: unknown; waste?: unknown; orders?: unknown; materials?: unknown; leftOver?: unknown }) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run || !c.flow) throw no('not_started', 'It is not started');
      const { materials, missing } = this.usedOf(c, Number(c.flow.opening.total), input.materials);
      if (missing.length) {
        throw no('material_short', missing.join('; '));
      }
      const orders = Array.isArray(input.orders) ? (input.orders as { id?: unknown; good?: unknown; sorting?: unknown; waste?: unknown }[]).map((o) => ({ orderId: o?.id, good: o?.good, sorting: o?.sorting, waste: o?.waste })) : undefined;
      const out = await this.flow.count(ctx, woId, seq, { scanId: input.scanId, good: input.good, sorting: input.sorting, scrap: input.scrap, reusable: input.reusable, finalScrap: input.finalScrap, reusableReason: input.reusableReason, scrapReason: input.scrapReason, waste: input.waste, orders, materials, note: `Counted by ${person.name}, ${FROM_PHONE}` });
      const left = await this.leftOver(ctx, person, woId, seq, out, input.leftOver);
      const toQc = out.run?.status !== 'done';
      if (toQc) await this.tell(ctx, person, woId, c, 'Finished: its output waits for in-process QC', QC_RIGHT);
      if (out.flow?.sorting.some((s) => s.good === null)) await this.tell(ctx, person, woId, c, 'Sorting pieces wait for their check', QC_RIGHT);
      if (left.length) await this.tell(ctx, person, woId, c, `Material left to take back: ${left.join(', ')}`);
      await this.noted(ctx, person, woId, seq, `counted${toQc ? ', sent to QC' : ', finished'}`);
      return { finished: toQc ? 'qc' : 'done' };
    }, input.scanId);
  }

  /** Material the operator says is left over: it waits for the store to take it back */
  private async leftOver(ctx: Ctx, person: Person, woId: string, seq: number, c: Console, typed: unknown): Promise<string[]> {
    const given = (Array.isArray(typed) ? typed as { id?: unknown; quantity?: unknown }[] : []).filter((x) => Number(x?.quantity) > 0);
    const left: string[] = [];
    for (const m of c.materials.filter((x) => x.source === 'wip')) {
      const q = roundTo(Number(given.find((x) => x.id === m.mrLineId)?.quantity ?? 0), m.decimals);
      if (!(q > 0)) continue;
      if (roundTo(q - m.left, 3) > 0) throw no('left_too_many', `"${m.itemName}": ${m.left} ${m.uom} are left in the books, ${q} given`);
      await ctx.tx.insert(operatorReports).values({ tenantId: ctx.tenantId, woId, seq, personId: person.id, kind: 'left_over', mrLineId: m.mrLineId, quantity: String(q) });
      left.push(`${q} ${m.uom} ${m.itemName}`);
    }
    return left;
  }

  /**
   * PAUSE: a reason, and the count since the last start; a tea or lunch break asks no count. A count the books can't take
   * (the floor lacks the ink used) still lets the operator stop: it stays to be counted, and the supervisor is told
   */
  pause(company: string, token: string, key: unknown, input: CountInput & { reason?: unknown }) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run) throw no('not_started', 'It is not started');
      if (c.run.status === 'paused') return;
      const reasons = await offered(ctx, 'downtime');
      const reason = reasons.find((r) => r.code === input.reason);
      if (!reason) throw no('reason', 'Why is it paused?');
      let due = false;
      // Pausing asks no count in the new flow: it is counted once, when Production is stopped
      if (reason.code !== SHORT_BREAK && !c.flow) {
        const n = await this.count(ctx, person, woId, seq, c, input);
        if (n.short) {
          due = true;
          await this.tell(ctx, person, woId, c, `Count not saved (${n.good} good, ${n.waste} waste): ${n.short}`);
        }
      }
      await this.floor.pause(ctx, woId, seq, { reason: reason.code, note: `${person.name}, ${FROM_PHONE}` });
      if (due) await ctx.tx.update(workOrderRuns).set({ countDue: true }).where(eq(workOrderRuns.id, c.run.id));
      await this.noted(ctx, person, woId, seq, `paused: ${reason.label}`);
      return due ? { countKept: false } : undefined;
    }, input.scanId);
  }

  /** The count owed after a sudden stop, while it stands */
  countDue(company: string, token: string, key: unknown, input: CountInput) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run?.countDue) return;
      const n = await this.count(ctx, person, woId, seq, c, input);
      if (n.short) throw no('material_short', n.short);
      if (!n.counted) await ctx.tx.update(workOrderRuns).set({ countDue: false }).where(eq(workOrderRuns.id, c.run.id));
    }, input.scanId);
  }

  resume(company: string, token: string, key: unknown) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run) throw no('not_started', 'It is not started');
      if (c.run.status !== 'paused') return;
      if (c.run.countDue) throw no('count', 'Count what was made first');
      if (c.hold) throw no('hold', c.hold.why);
      if (c.downtime.open) throw no('machine_down', 'The machine is being repaired');
      if ((await this.openReports(ctx, woId, seq, 'tool')).length) throw no('tool', 'The plate or die is not ready yet');
      await this.floor.resume(ctx, woId, seq);
      await this.noted(ctx, person, woId, seq, 'started again');
    });
  }

  /**
   * FINISH: the last count, why some was not made (when input is left), and the material left over, for the store to
   * take back. Its output then waits for in-process QC; the job leaves the phone
   */
  finish(company: string, token: string, key: unknown, input: CountInput & { reason?: unknown; leftOver?: unknown }) {
    return this.act(company, token, key, async (ctx, person, woId, seq, before) => {
      if (!before.run) throw no('not_started', 'It is not started');
      if (before.flow) throw no('count', 'Stop Production, then count what came out');
      if (before.op.after.some((a) => a.state !== 'Done')) throw no('before_open', 'The process before is not finished: more may still come');
      if (before.run.countDue) throw no('count', 'Count what was made first');
      if (before.downtime.open) throw no('machine_down', 'The machine is being repaired');
      if (before.run.status === 'paused') {
        // A break pressed, then Finish: it runs again for its last count
        if ((await this.openReports(ctx, woId, seq, 'tool')).length) throw no('tool', 'The plate or die is not ready yet');
        await this.floor.resume(ctx, woId, seq);
      }
      const n = await this.count(ctx, person, woId, seq, before, input);
      if (n.short) throw no('material_short', n.short);
      const c = await this.floor.console(ctx, woId, seq);
      if (!c.run?.entries) throw no('nothing_made', 'Nothing is counted yet');
      let reason: string | null = null;
      if (c.inputLeft > 0) {
        reason = (await offered(ctx, 'close_short')).find((r) => r.code === input.reason)?.code ?? null;
        if (!reason) throw no('why_less', `${c.inputLeft} ${c.op.inUnit} are not used: why?`);
      }
      const left = await this.leftOver(ctx, person, woId, seq, c, input.leftOver);
      const out = await this.floor.operatorDone(ctx, woId, seq, { reason, note: reason ? `${person.name}, ${FROM_PHONE}` : null });
      const toQc = out.run?.status !== 'done';
      if (toQc) await this.tell(ctx, person, woId, c, 'Finished: its output waits for in-process QC', QC_RIGHT);
      if (left.length) await this.tell(ctx, person, woId, c, `Material left to take back: ${left.join(', ')}`);
      await this.noted(ctx, person, woId, seq, `finished${toQc ? ', sent to QC' : ''}`);
      return { finished: toQc ? 'qc' : 'done' };
    }, input.scanId);
  }

  // ------------------------------------------------------------------ help

  /** What was made since the last start is counted after a sudden stop; a paused one was counted already, but for a short break */
  private async oweCount(ctx: Ctx, c: Console) {
    if (!c.run || c.flow) return;
    if (c.run.status === 'running' ? !(c.qc.firstSheetNeeded && c.qc.firstSheet !== 'approved') : (await this.lastPause(ctx, c.run.id)) === SHORT_BREAK) {
      await ctx.tx.update(workOrderRuns).set({ countDue: true }).where(eq(workOrderRuns.id, c.run.id));
    }
  }

  /** Machine broken: it stops at once, a breakdown entry opens and the supervisor is told; the count is asked after */
  machine(company: string, token: string, key: unknown, photo: KeepPhoto) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run?.machineId) throw no('supervisor', 'It is not on a machine');
      if (c.downtime.open) return;
      await this.oweCount(ctx, c);
      await this.downtime.create(ctx, { machineId: c.run.machineId, woId, seq, reason: this.codeOf(await offered(ctx, 'downtime'), 'BREAKDOWN'), fault: `Machine broken: ${person.name}, ${FROM_PHONE}` });
      await ctx.tx.insert(operatorReports).values({ tenantId: ctx.tenantId, woId, seq, personId: person.id, kind: 'machine', status: 'done', photoFileId: await photo(ctx, woId) });
      await this.tell(ctx, person, woId, c, `MACHINE BROKEN: ${c.run.machineName ?? 'the machine'}`);
      await this.noted(ctx, person, woId, seq, 'machine broken');
    });
  }

  /** A plate, die or block problem: it stops, and starts again once the supervisor says it is ready */
  tool(company: string, token: string, key: unknown, input: { tool?: unknown }, photo: KeepPhoto) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run) throw no('not_started', 'It is not started');
      if ((await this.openReports(ctx, woId, seq, 'tool')).length) return;
      const t = c.tools.find((x, i) => (x.toolId ?? `${x.kind}-${i}`) === input.tool);
      if (!t) throw no('tool_which', 'Which one?');
      await this.oweCount(ctx, c);
      if (c.run.status === 'running') await this.floor.pause(ctx, woId, seq, { reason: this.codeOf(await offered(ctx, 'downtime'), 'NO_TOOL'), note: `${t.label} problem: ${person.name}, ${FROM_PHONE}` });
      await ctx.tx.insert(operatorReports).values({ tenantId: ctx.tenantId, woId, seq, personId: person.id, kind: 'tool', toolId: t.toolId, note: t.label, photoFileId: await photo(ctx, woId) });
      await this.tell(ctx, person, woId, c, `${t.label.toUpperCase()} PROBLEM${t.toolCode ? ` (${t.toolCode})` : ''}`);
      await this.noted(ctx, person, woId, seq, `${t.label} problem`);
    });
  }

  /** More material asked: it waits for the supervisor's approval, then the store; the job goes on */
  extra(company: string, token: string, key: unknown, input: { material?: unknown; quantity?: unknown; reason?: unknown }) {
    return this.act(company, token, key, async (ctx, person, woId, seq, c) => {
      if (!c.run) throw no('not_started', 'It is not started');
      const m = c.materials.find((x) => x.mrLineId === input.material);
      if (!m) throw no('material_which', 'Which material?');
      const quantity = Number(input.quantity);
      if (!(quantity > 0) || !Number.isFinite(quantity)) throw no('number', 'How much?');
      const reason = (await offered(ctx, 'extra_material')).find((r) => r.code === input.reason);
      if (!reason) throw no('reason', 'Why is more needed?');
      if (c.material.extras.some((x) => x.mrLineId === m.mrLineId && x.status === 'asked')) throw no('asked_already', 'It is asked already');
      if (roundTo(quantity - m.planned, 3) > 0) throw no('ask_too_much', `More than the whole plan (${m.planned} ${m.uom})`);
      await this.material.ask(ctx, woId, seq, { mrLineId: m.mrLineId, quantity: roundTo(quantity, m.decimals), reason: `${reason.label} (${person.name}, ${FROM_PHONE})` });
      await this.tell(ctx, person, woId, c, `Needs material: ${quantity} ${m.uom} ${m.itemName}, ${reason.label}`);
      await this.noted(ctx, person, woId, seq, `asked ${quantity} ${m.uom} ${m.itemName}`);
    });
  }
}
