import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { OutboxService } from '../../core/events/outbox.service';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx, DbService } from '../../db/db.service';
import { scheduledReminders, tenants } from '../../db/schema';
import { PO } from '../../modules/purchasing/po.service';
import { PO_HOLD_REMINDER_DAYS } from '../integration-settings';
import { PO_HOLD_REMINDER } from '../messaging/notification-planner';
import { RfqReminderService } from '../messaging/rfq-reminders.service';
import { FilesService } from '../files/files.service';
import { HoldHistoryService } from '../../modules/stock/hold-history.service';
import { IssueCheckService } from '../../modules/stock/issue-check.service';
import { PlanningService } from '../../modules/planning/planning.service';
import { ProgressQueue } from '../../core/progress/progress-queue.service';

const DAY_MS = 864e5;
/** A PO the supplier no longer needs to hear about */
const FINISHED = ['cancelled', 'received', 'closed'];

export interface SchedulerRun { rfqReminders: number; poHoldReminders: number; failed: number; stagedFilesRemoved: number; stockMismatches: number; issueMismatches: number; expiredHolds: number; progressMismatches: number; mrpRuns: number }

/**
 * The scheduled reminders (the current app's runAutoReminders and poHoldReminders.js), off unless SCHEDULER=true:
 *  - an RFQ's one automatic reminder in the last 24 hours before its deadline (RfqReminderService.autoRemind);
 *  - a supplier with a PO on hold is reminded every po.hold_reminder_days days (3) after the hold or its last
 *    reminder, the way the PO reached it (event PO.hold_reminder);
 *  - once a day, every stock lot against its ledger (the current app's daily integrity check #67): a lot whose balance is
 *    not the sum of its movements is logged as a warning (it should never happen: both are written in one transaction);
 *    and the batches expired since, what their stock held for jobs written lost in the MRs' hold history (owner
 *    2026-11-17; without the scheduler it is written at the item's next posting or approval)
 * Every SCHEDULER_INTERVAL_MINUTES (the first run a minute after start). Each reminder is claimed in
 * scheduled_reminders in the same transaction as its event, so two servers (or a restart) never send it twice;
 * one document's failure never stops the others.
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Scheduler');
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private busy = false;
  /** The day (UTC) the stock was last checked against its ledger */
  private stockCheckedOn: string | null = null;

  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly rfqReminders: RfqReminderService,
    private readonly files: FilesService,
    private readonly holds: HoldHistoryService,
    private readonly progress: ProgressQueue,
    private readonly issueCheck: IssueCheckService,
    private readonly planning: PlanningService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** True while the timer is set (SCHEDULER=true) */
  get running(): boolean {
    return this.timer !== null;
  }

  onApplicationBootstrap(): void {
    if (this.env.SCHEDULER !== 'true') return;
    const run = () => { this.runDue().catch((e) => this.logger.error(e)); };
    this.timer = setInterval(run, this.env.SCHEDULER_INTERVAL_MINUTES * 60000);
    this.timer.unref();
    this.first = setTimeout(run, 60000);
    this.first.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = null;
    this.first = null;
  }

  /** Everything due now, for every active tenant (the timer calls it; tests call it with their own clock) */
  async runDue(now = new Date()): Promise<SchedulerRun> {
    const totals: SchedulerRun = { rfqReminders: 0, poHoldReminders: 0, failed: 0, stagedFilesRemoved: 0, stockMismatches: 0, issueMismatches: 0, expiredHolds: 0, progressMismatches: 0, mrpRuns: 0 };
    const today = now.toISOString().slice(0, 10);
    const checkStock = this.stockCheckedOn !== today;
    if (this.busy) return totals;
    this.busy = true;
    try {
      const active = await this.db.db.select({ id: tenants.id }).from(tenants).where(eq(tenants.status, 1));
      for (const { id: tenantId } of active) {
        const rfqIds = await this.db.inContext({ tenantId }, (ctx) => this.rfqReminders.autoCandidates(ctx, now));
        for (const id of rfqIds) {
          await this.each(totals, 'rfqReminders', `RFQ ${id}`, () => this.db.inContext({ tenantId }, (ctx) => this.rfqReminders.autoRemind(ctx, id, now)));
        }
        // Files uploaded before their record and never attached: removed after their time (S5b)
        totals.stagedFilesRemoved += await this.db.inContext({ tenantId }, (ctx) => this.files.removeExpiredStaged(ctx, now)).catch((e) => { this.logger.error(e); totals.failed += 1; return 0; });
        if (checkStock) {
          const differ = await this.db.inContext({ tenantId }, (ctx) => this.stockDrift(ctx)).catch((e) => { this.logger.error(e); totals.failed += 1; return 0; });
          if (differ) this.logger.warn(`Stock integrity: ${differ} stock row(s) of tenant ${tenantId} differ from the stock ledger`);
          totals.stockMismatches += differ;
          // Each MR line's issued figure against what the ledger issued on it (its source line)
          const issues = await this.db.inContext({ tenantId }, (ctx) => this.issueCheck.mrIssueDifferences(ctx)).catch((e) => { this.logger.error(e); totals.failed += 1; return []; });
          if (issues.length) this.logger.warn(`Stock integrity: ${issues.length} MR line(s) of tenant ${tenantId} issued a figure the stock ledger does not show (${issues.slice(0, 5).map((d) => `${d.mrNumber} line ${d.lineNo}: ${d.issuedQty} issued, ${d.ledgerQty} in the ledger`).join('; ')})`);
          totals.issueMismatches += issues.length;
          totals.expiredHolds += await this.db.inContext({ tenantId }, (ctx) => this.holds.noteExpired(ctx, null)).catch((e) => { this.logger.error(e); totals.failed += 1; return 0; });
          // The stored progress (MRs, Orders, Customer POs; report 2026-12-01 item 19) against their rows: corrected, logged
          const drift = await this.db.inContext({ tenantId }, (ctx) => this.progress.reconcile(ctx)).catch((e) => { this.logger.error(e); totals.failed += 1; return []; });
          if (drift.length) this.logger.warn(`Progress: ${drift.length} stored figure(s) of tenant ${tenantId} differed and were worked out again (${drift.slice(0, 5).map((d) => `${d.label} ${d.field}: ${String(d.stored)} → ${String(d.worked)}`).join('; ')})`);
          totals.progressMismatches += drift.length;
        }
        // The nightly MRP (setting planning.nightly_mrp, off by default): once a day per company, proposals only; nothing
        // is bought or requested by it (buying automation parked, owner 2026-11-11)
        const companyIds = await this.db.inContext({ tenantId }, (ctx) => this.planning.companies(ctx)).catch(() => [] as string[]);
        for (const companyId of companyIds) {
          const ran = await this.db.inContext({ tenantId }, (ctx) => this.planning.nightly(ctx, companyId, now)).catch((e) => { this.logger.error(e); totals.failed += 1; return false; });
          if (ran) totals.mrpRuns += 1;
        }
        const held = await this.db.inContext({ tenantId }, (ctx) => this.heldPos(ctx));
        for (const id of held) {
          await this.each(totals, 'poHoldReminders', `PO ${id}`, () => this.db.inContext({ tenantId }, (ctx) => this.holdReminder(ctx, id, now)));
        }
      }
      if (checkStock) this.stockCheckedOn = today;
      if (totals.rfqReminders || totals.poHoldReminders || totals.failed) this.logger.log(`Reminders: ${totals.rfqReminders} RFQ, ${totals.poHoldReminders} PO on hold, ${totals.failed} failed`);
      return totals;
    } finally {
      this.busy = false;
    }
  }

  private async each(totals: SchedulerRun, key: 'rfqReminders' | 'poHoldReminders', what: string, work: () => Promise<boolean>) {
    try {
      if (await work()) totals[key] += 1;
    } catch (error) {
      totals.failed += 1;
      this.logger.error(`${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** How many stock lots differ from the sum of their movements (quantity, or value to the paisa) */
  private async stockDrift(ctx: Ctx): Promise<number> {
    const res = await ctx.tx.execute<{ n: string }>(sql`
      with m as (select storage_location_id, item_id, batch, stock_type, special_stock, special_ref, sum(quantity) q, sum(value) v from stock_movements group by 1, 2, 3, 4, 5, 6)
      select count(*) as n from stock_balances b full join m using (storage_location_id, item_id, batch, stock_type, special_stock, special_ref)
      where coalesce(b.quantity, 0) <> coalesce(m.q, 0) or abs(coalesce(b.value, 0) - coalesce(m.v, 0)) >= 0.01`);
    return Number(res.rows[0]?.n ?? 0);
  }

  /** The POs on hold that went to their supplier and are not finished */
  private async heldPos(ctx: Ctx): Promise<string[]> {
    const res = await ctx.tx.execute<{ id: string }>(sql`
      select p.id from purchase_orders p join documents d on d.id = p.id
      where p.on_hold and p.sent_at is not null and p.held_at is not null and d.status not in ('cancelled', 'received', 'closed')`);
    return res.rows.map((r) => r.id);
  }

  /**
   * The next reminder of one held PO when it is due: every po.hold_reminder_days days after the hold (its cycle) or
   * the last reminder of that hold. Claimed (number n of the hold) with its event
   */
  async holdReminder(ctx: Ctx, poId: string, now: Date): Promise<boolean> {
    await ctx.tx.execute(sql`select id from documents where id = ${poId} for update`);
    const [po] = await ctx.tx.execute<{ number: string | null; status: string; company_id: string; held_at: Date | null; on_hold: boolean; sent_at: Date | null }>(sql`
      select d.number, d.status, p.company_id, p.held_at, p.on_hold, p.sent_at from purchase_orders p join documents d on d.id = p.id where p.id = ${poId}`).then((r) => r.rows);
    if (!po || !po.on_hold || !po.sent_at || !po.held_at || FINISHED.includes(po.status)) return false;
    const heldAt = new Date(po.held_at);
    const cycle = heldAt.toISOString();
    const { value: setting } = await this.settings.get<number>(ctx, PO_HOLD_REMINDER_DAYS, { companyId: po.company_id });
    const days = setting >= 1 ? setting : 3;
    const where = and(eq(scheduledReminders.kind, 'po_hold'), eq(scheduledReminders.docId, poId), eq(scheduledReminders.cycle, cycle));
    const [last] = await ctx.tx.select({ at: scheduledReminders.claimedAt }).from(scheduledReminders).where(where).orderBy(desc(scheduledReminders.reminderNo)).limit(1);
    const since = last?.at ?? heldAt;
    if (now.getTime() - since.getTime() < days * DAY_MS) return false;
    const [{ n }] = await ctx.tx.select({ n: count() }).from(scheduledReminders).where(where);
    const reminderNo = n + 1;
    const [claim] = await ctx.tx.insert(scheduledReminders).values({ tenantId: ctx.tenantId, kind: 'po_hold', docId: poId, cycle, reminderNo, claimedAt: now })
      .onConflictDoNothing().returning({ docId: scheduledReminders.docId });
    if (!claim) return false;
    const eventId = await this.outbox.publish(ctx, { type: PO_HOLD_REMINDER, docType: PO, docId: poId, payload: { number: po.number, heldAt: cycle, reminderNo, everyDays: days } });
    await ctx.tx.update(scheduledReminders).set({ eventId }).where(and(where, eq(scheduledReminders.reminderNo, reminderNo)));
    return true;
  }
}
