import { SettingsService } from '../../core/settings/settings.service';
import { ORDER_DEFAULT_DAYS } from '../sales/orders.service';
import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { dateRangeOf, idsOf, onDates } from '../../common/list-filters';
import { pushTo } from '../../common/collections';
import { paged, parsePaging } from '../../common/paging';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { localToday, DEFAULT_TIME_ZONE } from '../../common/local-dates';
import { idOf } from '../../common/fields';
import { JobSheetService } from '../production/job-sheet.service';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { PendingQtyService } from './pending-qty.service';
import { matchesSearch } from './domain/pending-rules';
import {
  AT_RISK_DAYS, AT_RISK_SETTING, DEFAULT_ETC_DAYS,
  daysCounted, DISPATCH_TYPE, paperSpecOf, ProgressStatus, STAGES, stageOf, stageOfInput, stagesOf, StageStep, stepTrackOf, timingOf, Trail, TrailDoc,
} from './domain/progress-rules';
import { covers, inScope, DataScope } from '../../core/authz/data-scope';

/** The current app shows the report to Admins and Super Admins (a role check); here it is a right of its own */
export const PROGRESS_READ = 'productWiseProgress_read';

export type ProgressQuery = {
  q?: string; search?: string; stage?: string; client?: string; clientId?: string; status?: string; overdueOnly?: string; fromDate?: string; toDate?: string;
  plantId?: string; all?: string; page?: string; limit?: string;
};

type OrderRow = {
  id: string; number: string; status: string; order_date: string; created_at: number; etc_days: number; quantity: number; gsm: number; plant_id: string; company_id: string;
  client_name: string; product_name: string; product_code: string; paper_type_name: string | null; order_mode: string | null; time_zone: string;
};
type Child = TrailDoc & { parentId: string; completedAt: Date | null; designer?: string | null };

/** "dd-mm-yyyy" (the current report's due date) */
const ddmmyyyy = (date: string) => `${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)}`;
const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);
const localDateOf = (timeZone: string) => (d: Date) => localToday(timeZone, d);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * Product-Wise Progress (the current app's report and its product detail page, owner plan 2026-10-30), read from the
 * document flow: order → SOB (booked_as) → ArtWork (designed_as) → Job Sheet (planned_in) → Job Card (produced_as),
 * each document's own status and dates, and production's still to plan; nothing copied. The Job Card track shows the
 * sheet's process steps (the process steps module's own view) on their workflows.
 */
/** The latest of these instants, or null */
const lastOf = (dates: (Date | null)[]): Date | null => dates.reduce<Date | null>((m, d) => (d && (!m || d > m) ? d : m), null);

@Injectable()
export class ProductProgressService {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly pending: PendingQtyService,
    private readonly sheets: JobSheetService,
    private readonly steps: ProcessStepsService,
    private readonly settings: SettingsService,
  ) {}

  /** The factory's timing rules: an order's days to deliver when it has none, and how near its due date it is At Risk */
  private async timingRules(ctx: Ctx) {
    return {
      etcDays: (await this.settings.get<number>(ctx, ORDER_DEFAULT_DAYS)).value ?? DEFAULT_ETC_DAYS,
      atRiskDays: (await this.settings.get<number>(ctx, AT_RISK_SETTING)).value ?? AT_RISK_DAYS,
    };
  }

  private async orders(ctx: Ctx, scope: DataScope, query: ProgressQuery, orderIds?: string[]): Promise<OrderRow[]> {
    const clientIds = idsOf(query.clientId, 'client');
    const plantIds = idsOf(query.plantId, 'plant');
    const where: (SQL | undefined)[] = [
      sql`d.status <> 'cancelled'`,
      inScope(scope, sql`o.company_id`, sql`o.plant_id`),
      clientIds.length ? sql`o.client_id in ${clientIds}` : undefined,
      plantIds.length ? sql`o.plant_id in ${plantIds}` : undefined,
      orderIds ? (orderIds.length ? sql`o.id in ${orderIds}` : sql`false`) : undefined,
      onDates(sql`o.order_date`, dateRangeOf(query)),
    ];
    const res = await ctx.tx.execute<OrderRow>(sql`
      select o.id, d.number, d.status, o.order_date::text as order_date, (extract(epoch from o.created_at) * 1000)::float8 as created_at, o.etc_days, o.quantity, o.gsm, o.plant_id, o.company_id,
             c.name as client_name, p.name as product_name, p.code as product_code, pt.name as paper_type_name, m.name as order_mode, co.time_zone
      from orders_received o
      join documents d on d.id = o.id
      join companies co on co.id = o.company_id
      join clients c on c.id = o.client_id
      join products p on p.id = o.product_id
      left join paper_types pt on pt.id = o.paper_type_id
      left join order_modes m on m.id = o.order_mode_id
      where ${sql.join(where.filter((w): w is SQL => !!w), sql` and `)}`);
    return res.rows;
  }

  /** The documents made from these ones by `relation` (the document flow), with the owner table's completion instant */
  private async children(ctx: Ctx, parentIds: string[], relation: string, docType: string, table: string, completed: string, extra = sql``): Promise<Child[]> {
    if (!parentIds.length) return [];
    const res = await ctx.tx.execute<{ parent_id: string; id: string; number: string | null; status: string; created_at: number; updated_at: number; completed_at: number | null; designer: string | null }>(sql`
      select l.from_id as parent_id, d.id, d.number, d.status, (extract(epoch from d.created_at) * 1000)::float8 as created_at,
             (extract(epoch from d.updated_at) * 1000)::float8 as updated_at, (extract(epoch from x.${sql.raw(completed)}) * 1000)::float8 as completed_at ${extra}
      from document_links l join documents d on d.id = l.to_id join ${sql.raw(table)} x on x.id = d.id
      where l.from_id in ${parentIds} and l.relation = ${relation} and d.doc_type = ${docType}
      order by d.created_at, d.number`);
    return res.rows.map((r) => ({ parentId: r.parent_id, id: r.id, number: r.number, status: r.status, createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at), completedAt: r.completed_at === null ? null : new Date(r.completed_at), designer: r.designer }));
  }

  /** The live one (latest), else the latest cancelled one */
  private pick(list: Child[]): Child | null {
    const live = list.filter((d) => d.status !== 'cancelled');
    return live[live.length - 1] ?? list[list.length - 1] ?? null;
  }

  /** Each order's trail through the document flow, now */
  private async trails(ctx: Ctx, orders: OrderRow[]) {
    const ids = orders.map((o) => o.id);
    // Each parent's children grouped once (not filtered per order)
    const byParent = (list: Child[]) => { const m = new Map<string, Child[]>(); for (const c of list) pushTo(m, c.parentId, c); return m; };
    const sobs = byParent(await this.children(ctx, ids, 'booked_as', 'SOB', 'sales_order_bookings', 'completed_at', sql`, null as designer`));
    const sobOf = new Map(ids.map((id) => [id, this.pick(sobs.get(id) ?? [])]));
    const sobIds = [...sobOf.values()].filter((s): s is Child => !!s).map((s) => s.id);
    const artworks = byParent(await this.children(ctx, sobIds, 'designed_as', 'AW', 'artworks', 'approved_at', sql`, (select u.name from users u where u.id = x.designer_id) as designer`));
    const awOf = new Map(sobIds.map((id) => [id, this.pick(artworks.get(id) ?? [])]));
    const liveAwIds = [...awOf.values()].filter((a): a is Child => !!a && a.status !== 'cancelled').map((a) => a.id);
    const sheetList = (await this.children(ctx, liveAwIds, 'planned_in', 'JS', 'job_sheets', 'completed_at', sql`, null as designer`)).filter((s) => s.status !== 'cancelled');
    const sheets = byParent(sheetList);
    const sheetIds = [...new Set(sheetList.map((s) => s.id))];
    const cards = byParent((await this.children(ctx, sheetIds, 'produced_as', 'JC', 'job_cards', 'completed_at', sql`, null as designer`)).filter((c) => c.status !== 'cancelled'));
    const toPlan = await this.pending.stillToPlan(ctx, ids);
    const dispatchBuilt = this.types.has(DISPATCH_TYPE);
    // The order's dispatches (not cancelled), each with the instant it went
    const dispatches = byParent(dispatchBuilt
      ? (await this.children(ctx, ids, 'dispatched_as', DISPATCH_TYPE, 'dispatches', 'dispatched_at', sql`, null as designer`)).filter((d) => d.status !== 'cancelled')
      : []);
    const out = new Map<string, { trail: Trail; designer: string | null }>();
    for (const o of orders) {
      const sob = sobOf.get(o.id) ?? null;
      const aw = sob ? (awOf.get(sob.id) ?? null) : null;
      const mySheets = aw && aw.status !== 'cancelled' ? sheets.get(aw.id) ?? [] : [];
      // The sheets' cards in the order the cards were made
      const sheetSet = new Set(mySheets.map((s) => s.id));
      const myCards = [...sheetSet].flatMap((id) => cards.get(id) ?? []).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || String(a.number).localeCompare(String(b.number)));
      const myDispatches = dispatches.get(o.id) ?? [];
      out.set(o.id, {
        designer: aw?.designer ?? null,
        trail: {
          orderStatus: o.status, orderDate: o.order_date, orderCreatedAt: new Date(o.created_at),
          sob: sob ? { ...sob } : null,
          artwork: aw ? { ...aw, approvedAt: aw.completedAt } : null,
          sheets: mySheets,
          cards: myCards.map((c) => ({ ...c, sheetId: c.parentId })),
          stillToPlan: toPlan.get(o.id) ?? 0,
          // Done once the order is closed (fully dispatched), when its last dispatch went; until then Pending Dispatch
          dispatch: { built: dispatchBuilt, doneAt: o.status === 'closed' ? lastOf(myDispatches.map((x) => x.completedAt)) : null, docs: myDispatches },
        },
      });
    }
    return out;
  }

  /** One order as the current report's row (its stage, the documents behind it, its timing), with the trail */
  private row(o: OrderRow, trail: Trail, designer: string | null, rules: { etcDays?: number; atRiskDays?: number } = {}) {
    const today = localToday(o.time_zone);
    const localDate = localDateOf(o.time_zone);
    const current = stageOf(trail);
    const stage = STAGES[current.step - 1];
    const done = !!trail.dispatch.doneAt;
    const timing = timingOf({ orderDate: o.order_date, etcDays: o.etc_days, today, doneOn: trail.dispatch.doneAt ? localDate(trail.dispatch.doneAt) : null }, rules);
    const sinceDate = current.sinceDate ?? (current.since ? localDate(current.since) : o.order_date);
    const stageDays = daysCounted(sinceDate, today);
    const sob = trail.sob;
    const aw = trail.artwork;
    const live = <T extends { status: string }>(d: T | null) => (d && d.status !== 'cancelled' ? d : null);
    const sheetsDone = trail.sheets.length > 0 && trail.sheets.every((s) => s.status === 'complete');
    const noCardFor = trail.sheets.some((s) => !trail.cards.some((c) => c.sheetId === s.id));
    return {
      id: o.id, orderId: o.id, orderNo: o.number, orderNumber: o.number,
      stageIds: { orderId: o.id, sobId: sob?.id ?? null, artworkId: aw?.id ?? null, jobSheetIds: trail.sheets.map((s) => s.id), jobCardIds: trail.cards.map((c) => c.id) },
      productName: o.product_name, productCode: o.product_code, client: o.client_name, clientName: o.client_name, sobNo: sob?.number ?? '-', orderMode: o.order_mode ?? '-',
      designer: designer ?? '-', artworkNumber: aw?.number ?? '-',
      jobSheetNo: trail.sheets.map((s) => s.number).join(', ') || '-', jobCardNo: trail.cards.map((c) => c.number).join(', ') || '-',
      paperType: o.paper_type_name ?? '-', paperSpec: paperSpecOf(o.paper_type_name, o.gsm) ?? '-', qty: o.quantity, plantId: o.plant_id,
      currentStage: stage.name, currentStageKey: stage.key, stageProgress: { step: current.step, total: STAGES.length, isDone: done },
      isSobCompleted: live(sob)?.status === 'complete', isArtworkCompleted: live(aw)?.status === 'approved', artworkStatus: aw?.status ?? 'pending',
      artworkCompletedDate: iso(live(aw)?.approvedAt), stillToPlan: trail.stillToPlan,
      stageDates: {
        orderReceived: o.order_date, sob: iso(sob?.createdAt), sobCompleted: iso(live(sob)?.completedAt), artwork: iso(aw?.createdAt), artworkCompleted: iso(live(aw)?.approvedAt),
        jobSheet: iso(trail.sheets[0]?.createdAt), jobSheetCompleted: sheetsDone ? iso(trail.sheets.map((s) => s.completedAt).reduce<Date | null>((m, d) => (d && (!m || d > m) ? d : m), null)) : null,
        jobCard: iso(trail.cards[0]?.createdAt), dispatch: iso(trail.dispatch.doneAt),
      },
      daysInStage: done ? 'Done' : days(stageDays), daysElapsed: days(timing.ageDays), orderAgeDays: timing.ageDays, etcDays: timing.etcDays, daysLeft: timing.daysLeft,
      dueDate: ddmmyyyy(timing.dueDate), dueOn: timing.dueDate, status: timing.status as ProgressStatus,
      stageDate: current.since ? current.since.toISOString() : `${sinceDate}T00:00:00.000Z`, stageSince: sinceDate, orderPlacedDate: o.order_date, createdAt: iso(new Date(o.created_at)),
      isJobSheetGenerated: trail.sheets.length > 0,
      jobSheetStatusDisplay: current.step < 4 ? 'Pending' : current.step > 4 ? 'Completed' : !trail.sheets.length ? 'Not Generated' : 'In Progress',
      isJobCardGenerated: trail.cards.length > 0,
      jobCardStatusDisplay: current.step < 5 ? 'Pending' : current.step > 5 ? 'Completed' : noCardFor ? 'Not Generated' : 'In Progress',
    };
  }

  private texts(r: ReturnType<ProductProgressService['row']>) {
    return [r.productName, r.productCode, r.client, r.orderNo, r.sobNo, r.artworkNumber, r.jobSheetNo, r.jobCardNo, r.currentStage];
  }

  /** Where these orders stand: each one's stage and timing, as the report works them out */
  async stagesOf(ctx: Ctx, orderIds: string[]) {
    const orders = await this.orders(ctx, 'all', {}, orderIds);
    const trails = await this.trails(ctx, orders);
    const rules = await this.timingRules(ctx);
    return new Map(orders.map((o) => {
      const t = trails.get(o.id) as { trail: Trail; designer: string | null };
      const r = this.row(o, t.trail, t.designer, rules);
      return [o.id, { stage: r.currentStage, step: r.stageProgress.step, done: r.stageProgress.isDone, timing: r.status, dueOn: r.dueOn }];
    }));
  }

  /**
   * The report: every order not cancelled, where it is (the first of the six stages not done), its timing, the
   * newest stage entry first; the summary counts every order the user may see. Filters: stage (name, key or step),
   * client (name or clientId), status (On Track / At Risk / Overdue / Done), overdueOnly, order dates, plant, search
   */
  async list(ctx: Ctx, query: ProgressQuery, scope: DataScope) {
    const orders = await this.orders(ctx, scope, query);
    const trails = await this.trails(ctx, orders);
    const rules = await this.timingRules(ctx);
    const rows = orders.map((o) => {
      const t = trails.get(o.id) as { trail: Trail; designer: string | null };
      return this.row(o, t.trail, t.designer, rules);
    }).sort((a, b) => b.stageDate.localeCompare(a.stageDate) || b.orderNo.localeCompare(a.orderNo));
    const count = (step: StageStep) => rows.filter((r) => r.stageProgress.step === step && !r.stageProgress.isDone).length;
    const thisMonth = localToday(orders[0]?.time_zone ?? DEFAULT_TIME_ZONE).slice(0, 7);
    const summary = {
      total: [1, 2, 3, 4, 5].reduce((t, s) => t + count(s as StageStep), 0),
      totalPending: [1, 2, 3, 4, 5].reduce((t, s) => t + count(s as StageStep), 0),
      inOrderReceived: count(1), inSob: count(2), inArtwork: count(3), inJobSheet: count(4), inJobCard: count(5), inDispatch: count(6), inPrinting: count(4),
      overdue: rows.filter((r) => r.status === 'Overdue').length, atRisk: rows.filter((r) => r.status === 'At Risk').length, onTrack: rows.filter((r) => r.status === 'On Track').length,
      completedMonth: rows.filter((r) => r.stageProgress.isDone && (r.stageDates.dispatch ?? '').slice(0, 7) === thisMonth).length,
      clients: [...new Set(rows.map((r) => r.client))].sort(),
      dispatchBuilt: this.types.has(DISPATCH_TYPE),
    };
    const wantStage = query.stage && !/^all( stages)?$/i.test(query.stage.trim()) ? stageOfInput(query.stage) : null;
    if (query.stage && !/^all( stages)?$/i.test(query.stage.trim()) && wantStage === null) {
      throw new DomainError(`Stage is one of: ${STAGES.map((s) => s.name).join(', ')}`, 422);
    }
    const client = query.client && !/^all( clients)?$/i.test(query.client.trim()) ? query.client.trim().toLowerCase() : null;
    const status = query.status && !/^all$/i.test(query.status.trim()) ? query.status.trim().toLowerCase().replace(/[\s_-]+/g, ' ') : null;
    const search = String(query.q ?? query.search ?? '');
    const filtered = rows.filter((r) => (!wantStage || r.stageProgress.step === wantStage)
      && (!client || r.client.toLowerCase() === client)
      && (!status || r.status.toLowerCase() === status)
      && (query.overdueOnly !== 'true' || r.status === 'Overdue')
      && matchesSearch(this.texts(r), search));
    const all = query.all === 'true' || query.limit === '0';
    const paging = all ? { page: 1, limit: Math.max(1, filtered.length), offset: 0 } : parsePaging(query);
    return { ...paged(filtered.slice(paging.offset, paging.offset + paging.limit), filtered.length, paging), summary };
  }

  /** The product detail page: the order's row and its six stages (status, start and end, days, target, documents) */
  async detail(ctx: Ctx, orderId: string, scope: DataScope) {
    const [o] = await this.orders(ctx, 'all', {}, [idOf(orderId, 'order')]);
    if (!o || !covers(scope, o.company_id, o.plant_id)) throw new DomainError('Order not found', 404);
    const t = (await this.trails(ctx, [o])).get(o.id) as { trail: Trail; designer: string | null };
    return { ...this.row(o, t.trail, t.designer, await this.timingRules(ctx)), stages: stagesOf(t.trail, localToday(o.time_zone), localDateOf(o.time_zone)) };
  }

  /**
   * The Job Card track (the current app's): the five process steps of a Job Card's sheet on their workflows (step n of
   * its total, its words, the vendor), from the card, the sheet, or the order's latest live Job Card (else its sheet)
   */
  async jobCardTrack(ctx: Ctx, query: { jobCardId?: string; jobSheetId?: string; orderId?: string }, scope: DataScope) {
    let sheetId: string | null = null;
    let cardId: string | null = null;
    if (query.jobCardId) {
      cardId = idOf(query.jobCardId, 'Job Card');
      const res = await ctx.tx.execute<{ sheet_id: string }>(sql`select sheet_id from job_cards where id = ${cardId}`);
      if (!res.rows.length) throw new DomainError('Job Card not found', 404);
      sheetId = res.rows[0].sheet_id;
    } else if (query.jobSheetId) {
      sheetId = idOf(query.jobSheetId, 'Job Sheet');
    } else if (query.orderId) {
      const [o] = await this.orders(ctx, 'all', {}, [idOf(query.orderId, 'order')]);
      if (!o) throw new DomainError('Order not found', 404);
      const t = (await this.trails(ctx, [o])).get(o.id) as { trail: Trail };
      const card = [...t.trail.cards].reverse()[0];
      sheetId = card?.sheetId ?? [...t.trail.sheets].reverse()[0]?.id ?? null;
      cardId = card?.id ?? null;
      if (!sheetId) return { jobSheetId: null, jobSheetNo: '-', jobCardId: null, jobCardNo: '-', hasJobCard: false, products: [], processes: [], availableJobCards: [] };
    } else {
      throw new DomainError('Which Job Card? (jobCardId, jobSheetId or orderId)', 422);
    }
    const sheet = await this.sheets.get(ctx, sheetId);
    if (!covers(scope, sheet.companyId, sheet.plantId)) throw new DomainError('Job Sheet not found', 404);
    const view = await this.steps.ofSheet(ctx, sheetId);
    const liveCards = view.jobCards.filter((c: { status: string }) => c.status !== 'cancelled');
    const card = cardId ? view.jobCards.find((c: { id: string }) => c.id === cardId) : liveCards[liveCards.length - 1];
    const processes = view.needs.flatMap((need) => {
      const ofKind = view.steps.filter((s) => s.kind === need.kind);
      const keys = need.artworks ? [...new Set([...need.artworks.map((a) => a.artworkId), ...ofKind.map((s) => s.artworkId)])] : [null];
      return keys.map((artworkId) => {
        const mine = ofKind.filter((s) => (artworkId ? s.artworkId === artworkId : true));
        const step = [...mine].reverse().find((s) => s.status !== 'cancelled') ?? mine[mine.length - 1] ?? null;
        const track = stepTrackOf(need.kind, step?.status ?? null);
        const needed = artworkId ? !!need.artworks?.some((a) => a.artworkId === artworkId) : need.needed;
        return {
          key: need.kind, name: need.label, workflowType: track.workflow, isRequired: needed, isMovedToProcess: !!step, step: track.step, totalSteps: track.totalSteps,
          label: track.label, decision: track.decision, plateStatus: step?.plateStatus ?? null, artworkId, artworkNumber: step?.artworkNumber ?? need.artworks?.find((a) => a.artworkId === artworkId)?.artworkNumber ?? null,
          processStepId: step?.id ?? null, number: step?.number ?? null, status: step?.status ?? null, vendorName: step?.supplierName ?? null, toolCode: step?.toolCode ?? null,
          startDate: iso(step?.createdAt), lastUpdate: iso(step?.updatedAt), rounds: step?.currentRound ?? 0,
        };
      });
    });
    // Only the steps the sheet needs or already has (none of either: all of them), as the current track
    const shown = processes.filter((p) => p.isRequired || p.isMovedToProcess);
    return {
      jobSheetId: sheet.id, jobSheetNo: sheet.number, jobSheetStatus: sheet.status, jobCardId: card?.id ?? null, jobCardNo: card?.number ?? '-', hasJobCard: !!card,
      products: sheet.rows.map((r) => ({ artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobNo: r.sobNumber, orderNo: r.orderNumber, productName: r.productName, clientName: r.clientName })),
      productName: [...new Set(sheet.rows.map((r) => r.productName))].join(', '), clientName: [...new Set(sheet.rows.map((r) => r.clientName))].join(', '),
      sobNo: [...new Set(sheet.rows.map((r) => r.sobNumber))].join(', '),
      processes: shown.length ? shown : processes,
      availableJobCards: view.jobCards,
    };
  }
}
