import { packSizeOf } from '../../../modules/masters/domain/item-types';
import { assertFresh, versionOf } from '../../compat-version';
import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { qualified } from '../../../db/sql-helpers';
import { parsePaging } from '../../../common/paging';
import { AuditService } from '../../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { departments, documents, grns, items, itemUoms, materialRequisitions, mrLines, poLines, rfqLines } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { ItemsService } from '../../../modules/masters/items.service';
import type { LineFigures } from '../../../modules/stock/domain/mr-rules';
import { StockListsService } from '../../../modules/stock/stock-lists.service';
import { BUYERS, MR_READERS } from '../../../modules/stock/domain/mr-rules';
import { OPEN_RFQ } from '../../../modules/purchasing/domain/open-statuses';
import { MrInput, MrLineInput, MrService } from '../../../modules/stock/mr.service';
import { ProjectedStockService } from '../../../modules/stock/projected-stock.service';
import { ReservationService } from '../../../modules/stock/reservation.service';
import { JobCardService } from '../../../modules/production/job-card.service';
import { JobDemandService } from '../../../modules/production/job-demand.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, oldOk, OldStatus } from '../../compat-http';
import { legacyId, platformId } from '../../compat-ids';
import { oldListQuery } from '../../compat-shapes';
import { dayOf, defaultOrg, idIn, itemByName, itemRows, pageOf, people, person, read, refId, resolveItem, oldUnitOf, run } from '../shared';
import { unitsOf } from '../../../modules/masters/unit-views';
import {
  cannotSubmit, changedInMeantime, decisionCounts, holdSteps, JobRef, mrListQuery, mrSteps, oldMr, oldMrActivity, oldMrMessage, oldMrStats, oldReviewHistory, oldReviewStats,
  oldRfqPlan, PersonOf, PersonRef, platformDecision, platformTypeOf, PlatformMr, reviewLinesMessage, SALES_ORDER_MR_REFUSED,
} from './old-mr';

type Body = Record<string, unknown>;
const NOT_FOUND = 'Material Requisition not found';
const APPROVE = 'materialRequisition_approve';
const UPDATE = 'materialRequisition_update';
/** The review step's decision on one's own MR (the platform's own-work right, the current app's "Approve own MR") */
const SELF_LOCKED = "You raised this MR: only a role with 'Approve own MR' may decide it";
/** A feature of the current app's MR the platform does not have (docs/compat-routes.md): refused with what to do */
const notOnPlatform = (text: string): never => { throw new CompatError(400, text); };

/** A platform refusal in the current app's words (oldMrMessage); 422 is its 400, other codes as the route maps them */
const inOldWords = async <T>(action: 'approve' | 'decide' | 'reject', work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    // The Job Card's paper limit is the current app's 400 (its "already has MR-…" refusal stays 409)
    const paperLimit = / needs [\d.]+ paper sheets\. /.test(e.message);
    throw new CompatError(e.httpStatus === 422 || paperLimit ? 400 : e.httpStatus, oldMrMessage(e.message, action));
  }
};

const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
const lineIdsOf = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).slice(0, 500).map((x) => String(refId(x) ?? x));

/**
 * The current MR screens (MaterialRequisition list, MaterialRequisitionForm, MaterialRequisitionDoc on the MR page and
 * Inventory › Review, MaterialReview, the RFQ form's MR plan) on the platform's MRs: MrService (raise, edit, submit,
 * review line by line, send for RFQ, accept a rejection, cancel, close), StockListsService (the list, its counts,
 * the Review queue), ProjectedStockService and ReservationService (the figures), JobCardService (a Job Card's material
 * and its MR). The current app's whole-MR approve / reject are the review with every open line approved / rejected.
 * What the platform does not have (amend, re-open, undo send, send back, editing a decision taken, resubmitting a
 * rejected line, the earlier-RFQ panel of a re-order MR) answers 400 with what to do instead.
 */
@CompatController('inventory/material-requisition')
export class CompatMrController {
  constructor(
    private readonly db: DbService,
    private readonly mrs: MrService,
    private readonly lists: StockListsService,
    private readonly projected: ProjectedStockService,
    private readonly reservations: ReservationService,
    private readonly audit: AuditService,
    private readonly docs: DocumentService,
    private readonly items: ItemsService,
    private readonly cards: JobCardService,
    private readonly demands: JobDemandService,
  ) {}

  // ------------------------------------------------------------------------------------------- reading an MR as of old

  /** The MR the screens name; a draft deleted (its deletion flag) is not found, as in the current app */
  private async mrOf(ctx: Ctx, id: unknown) {
    const mr = await this.mrs.get(ctx, await platformId(ctx.tx, materialRequisitions, refId(id) ?? '', NOT_FOUND));
    if (mr.deletedAt) throw new CompatError(404, NOT_FOUND);
    return mr;
  }

  /** A Job Card's MR is decided as any MR (MrService.review): the approve right at its plant, and the _own right for one's own */
  private assertMayDecideDemand(who: Principal, mr: PlatformMr) {
    const org = { companyId: mr.companyId, plantId: mr.plantId };
    assertCan(who, APPROVE, org, `decide ${mr.number}`);
    if (mr.requestedBy === who.userId && !can(who, `${APPROVE}_own`, org)) throw new DomainError(`${mr.number} is your own: deciding it needs the right ${APPROVE}_own`, 403);
  }

  private async jobOf(ctx: Ctx, jobDocId: string | null): Promise<JobRef | null> {
    if (!jobDocId) return null;
    const [d] = await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status }).from(documents).where(eq(documents.id, jobDocId)).limit(1);
    if (!d) return null;
    return { id: d.id, number: d.number, status: d.status, rows: (await this.cards.rowsOfCard(ctx, jobDocId)) as JobRef['rows'] };
  }

  /** The MR a supplementary MR adds to (its job's main MR) or a re-order MR replaces goods for */
  private async parentOf(ctx: Ctx, mr: PlatformMr) {
    if (mr.mrType === 'reorder') {
      const parentLine = mr.lines.find((l) => l.parentLineId)?.parentLineId;
      if (!parentLine) return null;
      const [p] = await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status }).from(mrLines).innerJoin(documents, eq(documents.id, mrLines.mrId)).where(eq(mrLines.id, parentLine)).limit(1);
      return p ? { id: p.id, number: p.number ?? '', status: p.status } : null;
    }
    if (mr.mrType !== 'supplementary' || !mr.jobDocId) return null;
    const [p] = await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status }).from(materialRequisitions).innerJoin(documents, eq(documents.id, materialRequisitions.id))
      .where(and(eq(materialRequisitions.jobDocId, mr.jobDocId), eq(materialRequisitions.mrType, 'job'), ne(documents.status, 'cancelled'))).orderBy(materialRequisitions.createdAt).limit(1);
    return p ? { id: p.id, number: p.number ?? '', status: p.status } : null;
  }

  private async personsOf(ctx: Ctx, mr: PlatformMr, more: (string | null)[]): Promise<PersonOf> {
    const ids = [mr.requestedBy, ...more, ...mr.lines.flatMap((l) => [l.decidedBy, l.rejectionAcceptedBy])];
    const map = await people(ctx, ids);
    return (id) => person(map, id) as PersonRef | null;
  }

  private async figuresOf(ctx: Ctx, mrId: string) {
    return new Map<string, LineFigures>((await this.mrs.figures(ctx, mrId)).map((f) => [f.lineId, f.figures]));
  }

  private async itemTypesOf(ctx: Ctx, mr: PlatformMr) {
    return new Map([...(await itemRows(ctx, mr.lines.map((l) => l.itemId))).values()].map((r) => [r.id, r.itemType]));
  }

  /** The MR in the current app's shape (with its live figures unless `figures: false`) */
  private async old(ctx: Ctx, mr: PlatformMr, { figures = true } = {}) {
    const [doc] = await ctx.tx.select({ createdAt: documents.createdAt, updatedAt: documents.updatedAt, createdBy: documents.createdBy }).from(documents).where(eq(documents.id, mr.id)).limit(1);
    // Its version (the current app's __v): when its own row was last written, sent back by the form on save
    const [row] = await ctx.tx.select({ updatedAt: materialRequisitions.updatedAt }).from(materialRequisitions).where(eq(materialRequisitions.id, mr.id)).limit(1);
    const history = await this.audit.history(ctx, mr.id);
    const personOf = await this.personsOf(ctx, mr, [doc?.createdBy ?? null, ...history.map((h) => h.userId)]);
    return { ...oldMr(mr, {
      personOf, history, createdAt: doc?.createdAt ?? null, updatedAt: doc?.updatedAt ?? null, createdBy: doc?.createdBy ?? null,
      job: await this.jobOf(ctx, mr.jobDocId), parent: await this.parentOf(ctx, mr), itemTypes: await this.itemTypesOf(ctx, mr),
      figures: figures ? await this.figuresOf(ctx, mr.id) : undefined,
      // A paper's details (S5c: the MR page's "300 GSM · 36×23 in (91.44×58.42 cm)")
      attributes: new Map((mr.lines.length ? await ctx.tx.select({ id: items.id, attributes: items.attributes }).from(items).where(inArray(items.id, [...new Set(mr.lines.map((l) => l.itemId))])) : [])
        .map((r) => [r.id, r.attributes as Record<string, unknown>])),
      increase: mr.mrType === 'supplementary' ? await this.cards.increaseOfMr(ctx, mr.id) : null,
    }), __v: versionOf(row?.updatedAt) };
  }

  /** RFQs (or POs) with lines for this MR's lines: number, status, made by and when */
  private async buyingDocsOf(ctx: Ctx, mrId: string, kind: 'rfq' | 'po') {
    const table = kind === 'rfq' ? rfqLines : poLines;
    const parent = kind === 'rfq' ? rfqLines.rfqId : poLines.poId;
    const ids = (await ctx.tx.selectDistinct({ id: parent }).from(table).innerJoin(mrLines, eq(mrLines.id, table.mrLineId)).where(eq(mrLines.mrId, mrId))).map((r) => r.id);
    if (!ids.length) return [];
    return ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status, createdBy: documents.createdBy, createdAt: documents.createdAt })
      .from(documents).where(inArray(documents.id, ids)).orderBy(documents.createdAt);
  }

  /** The units its lines can be bought in besides their stock unit: a paper's Kg and Ream */
  private async buyUnitsOf(ctx: Ctx, mr: PlatformMr) {
    const rows = mr.lines.length ? await ctx.tx.select({ itemId: itemUoms.itemId, uom: itemUoms.uom, factor: itemUoms.factor }).from(itemUoms).where(inArray(itemUoms.itemId, mr.lines.map((l) => l.itemId))) : [];
    const out = new Map<string, { unit: string; perUnit: number }[]>();
    for (const r of rows) out.set(r.itemId, [...(out.get(r.itemId) ?? []), { unit: r.uom, perUnit: Number(r.factor) }]);
    return out;
  }

  /** The unit each line's item is bought in (its purchase unit; report 2026-12-01) */
  private async purchaseUomsOf(ctx: Ctx, mr: PlatformMr) {
    const rows = mr.lines.length ? await ctx.tx.select({ id: items.id, purchaseUom: items.purchaseUom }).from(items).where(inArray(items.id, mr.lines.map((l) => l.itemId))) : [];
    return new Map(rows.map((r) => [r.id, r.purchaseUom]));
  }

  /** The packs its inks are bought in */
  private async packsOf(ctx: Ctx, mr: PlatformMr) {
    const rows = mr.lines.length ? await ctx.tx.select({ id: items.id, itemType: items.itemType, attributes: items.attributes }).from(items).where(inArray(items.id, mr.lines.map((l) => l.itemId))) : [];
    return new Map(rows.flatMap((r) => { const pack = packSizeOf(r); return pack ? [[r.id, pack] as const] : []; }));
  }

  private async planOf(ctx: Ctx, mr: PlatformMr) {
    const figures = await this.figuresOf(ctx, mr.id);
    const projected = await this.projected.projectedFor(ctx, mr.companyId, mr.lines.map((l) => l.itemId), { excludeMrId: mr.id });
    const rfqs = (await this.buyingDocsOf(ctx, mr.id, 'rfq')).filter((r) => OPEN_RFQ.includes(r.status));
    return oldRfqPlan(mr, { packs: await this.packsOf(ctx, mr), buyUnits: await this.buyUnitsOf(ctx, mr), purchaseUoms: await this.purchaseUomsOf(ctx, mr), itemTypes: await this.itemTypesOf(ctx, mr), figures, projected, personOf: await this.personsOf(ctx, mr, []), rfqs });
  }

  /** A list page of MRs (the platform's list, each row read in full as the current app's list rows are) */
  private async page(ctx: Ctx, who: Principal, query: Record<string, unknown>, platformQuery: Record<string, string | undefined>) {
    const q = oldListQuery(query);
    // Drafts deleted (their deletion flag) are not in the current app's lists
    const listQuery = { ...mrListQuery(q, platformQuery), deleted: 'exclude', allKinds: platformQuery.allKinds, kinds: platformQuery.kinds };
    const scope = scopeOfAny(who, MR_READERS);
    const got = await pageOf({ page: q.page, limit: q.limit }, (page, limit) => this.lists.mrs(ctx, listQuery, scope, parsePaging({ page, limit })));
    const rows = [];
    for (const row of got.data) {
      const mr = await this.mrs.get(ctx, row.id);
      const old = await this.old(ctx, mr, { figures: mr.status === 'approved' });
      if (old.approvedAt) {
        const plan = mr.status === 'approved' ? await this.planOf(ctx, mr) : null;
        const all = await this.buyingDocsOf(ctx, mr.id, 'rfq');
        const open = all.filter((r) => r.status !== 'cancelled').reverse();
        Object.assign(old, {
          rfqSummary: {
            count: open.length, latest: open[0] ? { _id: legacyId(open[0].id), rfqNumber: open[0].number, rfqStatus: open[0].status } : null, isOpen: !!plan,
            itemsToRfq: plan ? plan.summary.itemsToRfq : 0, readyForIssue: !!plan && plan.summary.hasJobCard && plan.items.length > 0 && plan.items.every((i) => i.need === 0),
          },
        });
      }
      rows.push(old);
    }
    return { data: rows, pagination: got.pagination };
  }

  // ------------------------------------------------------------------------------------------------- the body as of old

  /** The requesting department: the Department master's id (`department`), else a fixed value matched by name */
  private async departmentOf(ctx: Ctx, body: Body): Promise<string | null | undefined> {
    if (body.department !== undefined && body.department !== null && body.department !== '') return idIn(ctx.tx, departments, body.department, 'Department not found');
    const fixed = text(body.requestingDepartment);
    if (fixed === undefined) return body.department === null ? null : undefined;
    if (!fixed) return null;
    const words = fixed.trim().toLowerCase().replace(/[-_]+/g, ' ');
    const [d] = await ctx.tx.select({ id: departments.id }).from(departments)
      .where(and(eq(departments.status, 1), sql`lower(regexp_replace(trim(${departments.name}), '[-_\\s]+', ' ', 'g')) = ${words}`)).limit(1);
    // Owner 2026-11-21: a department only from its master; one it doesn't have is refused, never dropped in silence
    if (!d) throw new CompatError(400, `Department ${fixed.trim()} is not in Master › Department: choose one from the list`);
    return d.id;
  }

  /** The current app's create / edit body as the platform's MrInput (only what is given: an edit keeps the rest) */
  private async inputOf(ctx: Ctx, body: Body, mr: PlatformMr | null): Promise<MrInput> {
    const input: MrInput = {};
    const type = mr ? mr.mrType : platformTypeOf(body);
    if (!mr) {
      if (type === 'sales_order') throw new CompatError(400, SALES_ORDER_MR_REFUSED);
      input.mrType = type;
      input.plantId = (await defaultOrg(ctx)).plantId;
      if (body.jobCard) input.jobDocId = await idIn(ctx.tx, documents, body.jobCard, 'Job Card not found');
    }
    if (type === 'advance' && body.purpose && typeof body.purpose === 'object') {
      const p = body.purpose as Body;
      if (p.category !== undefined) input.purposeCategory = (p.category as string) || null;
      if (p.text !== undefined) input.purpose = (p.text as string) ?? null;
    } else if ((type === 'supplementary' || type === 'reorder') && body.supplementaryReason && typeof body.supplementaryReason === 'object') {
      // The platform keeps a supplementary MR's reason as its purpose text (no category: wastage / extra requirement)
      const r = body.supplementaryReason as Body;
      if (r.text !== undefined) input.purpose = (r.text as string) ?? null;
      // Its reason (wastage / other / order increase), kept as the MR's purpose category (S5c)
      if (type === 'supplementary' && typeof r.category === 'string' && r.category) input.purposeCategory = r.category;
    }
    if (body.requiredDate !== undefined) input.requiredBy = dayOf(body.requiredDate);
    if (body.remarks !== undefined) input.remarks = (body.remarks as string) ?? null;
    const departmentId = await this.departmentOf(ctx, body);
    if (departmentId !== undefined) input.departmentId = departmentId;
    if (body.urgencyLevel !== undefined) input.urgency = (body.urgencyLevel as string) ?? null;
    if (Array.isArray(body.items)) {
      const lines: MrLineInput[] = [];
      for (const [i, raw] of (body.items as Body[]).entries()) {
        const line = raw ?? {};
        const at = `Line ${i + 1}`;
        const itemId = await resolveItem(ctx, this.items, line, { create: true, at, madeFor: 'an MR line' });
        const own = mr && line._id ? mr.lines.find((l) => legacyId(l.id) === String(line._id).toLowerCase() || l.id === line._id) : undefined;
        // Pieces as the current app keeps them (Nos = Pcs), unless the item is kept in Nos on the platform
        let uom = text(line.unit) || undefined;
        const units = await unitsOf(ctx);
        if (uom && oldUnitOf(units, uom) !== uom && (await this.items.get(ctx, itemId)).stockUom !== uom) uom = oldUnitOf(units, uom);
        lines.push({
          ...(own ? { id: own.id } : {}), itemId, quantity: Number(line.quantity), uom,
          specification: text(line.specification) ?? '',
        });
      }
      input.lines = lines;
    }
    return input;
  }

  // ---------------------------------------------------------------------------------------------------- lists (static)

  @Get('stats')
  @RequirePermission(MR_READERS)
  async stats(@Auth() who: Principal, @Query('kinds') kindsRaw?: string) {
    const kinds = kindsRaw === 'prq' ? 'prq' : undefined;
    return oldOk('MR statistics retrieved successfully', await read(this.db, who, async (ctx) => {
      const scope = scopeOfAny(who, MR_READERS);
      const counts = await this.lists.mrCounts(ctx, { deleted: 'exclude', kinds }, scope);
      const pending = await this.lists.mrs(ctx, { status: 'pending_approval', deleted: 'exclude', kinds }, scope, parsePaging({ limit: 1 }));
      return oldMrStats(counts, pending.pagination.total);
    }));
  }

  @Get('review-stats')
  @RequirePermission(MR_READERS)
  async reviewStats(@Auth() who: Principal) {
    return oldOk('Review statistics retrieved successfully', await read(this.db, who, async (ctx) => oldReviewStats((await this.lists.mrCounts(ctx, { deleted: 'exclude', kinds: 'review' }, scopeOfAny(who, MR_READERS))).reviewTabs)));
  }

  /** Inventory › Review: ?reviewStatus=pending | in_process | approved | rejected | ended | all (an unknown tab: all) */
  @Get('review-queue')
  @RequirePermission(MR_READERS)
  async reviewQueue(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const tab = typeof query.reviewStatus === 'string' && ['pending', 'in_process', 'approved', 'rejected', 'ended'].includes(query.reviewStatus) ? query.reviewStatus : 'all';
    return oldOk('Review queue retrieved successfully', await read(this.db, who, (ctx) => this.page(ctx, who, query, { reviewStatus: tab, kinds: 'review' })));
  }

  /** Approved MRs (the Material Issue form's dropdown) */
  @Get('approved')
  @RequirePermission(MR_READERS)
  async approved(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    return oldOk('Approved MRs retrieved successfully', await read(this.db, who, (ctx) => this.page(ctx, who, { ...query, filter: undefined }, { status: 'approved', allKinds: 'yes' })));
  }

  /** Approved MRs with something still to buy (the plan's "To RFQ"), most urgent first, then the earliest Required by */
  @Get('dropdown-for-po')
  @RequirePermission(MR_READERS)
  async dropdownForPo(@Auth() who: Principal) {
    return oldOk('MR dropdown retrieved successfully', await read(this.db, who, async (ctx) => {
      const list = await this.lists.mrs(ctx, { status: 'approved', deleted: 'exclude', allKinds: true }, scopeOfAny(who, MR_READERS), parsePaging({ limit: 200 }));
      const out = [];
      for (const row of list.data) {
        const mr = await this.mrs.get(ctx, row.id);
        const plan = await this.planOf(ctx, mr);
        const needing = plan.items.filter((i) => i.toRfq > 0).length;
        if (!needing) continue;
        const old = await this.old(ctx, mr, { figures: false });
        out.push({ _id: old._id, requisitionNo: old.requisitionNo, requiredDate: old.requiredDate, urgencyLevel: old.urgencyLevel, mrStatus: old.mrStatus, items: plan.items, jobCard: old.jobCard, itemsNeedingPO: needing });
      }
      const rank: Record<string, number> = { critical: 0, high: 1, normal: 2 };
      return out.sort((a, b) => ((rank[a.urgencyLevel] ?? 9) - (rank[b.urgencyLevel] ?? 9)) || String(a.requiredDate ?? '9').localeCompare(String(b.requiredDate ?? '9')));
    }));
  }

  /** Stock of one item for a new MR line: on hand, reserved for open Job Card MRs, free (?itemType, item | itemName) */
  @Get('free-stock')
  @RequirePermission(MR_READERS)
  async freeStock(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const itemType = text(query.itemType);
    if (!itemType || (!query.item && !query.itemName)) throw new CompatError(400, 'Give the item type and the item');
    return oldOk('Free stock', await read(this.db, who, async (ctx) => {
      const itemId = query.item ? await platformId(ctx.tx, items, query.item, 'Item not found') : (await itemByName(ctx, itemType, String(query.itemName)))?.id;
      if (!itemId) return { onHand: 0, reserved: 0, free: 0, reservedFor: [] };
      const a = await this.reservations.allocation(ctx, itemId, (await defaultOrg(ctx)).plantId);
      return {
        onHand: a.onHand, reserved: Math.max(0, a.onHand - a.free), free: a.free,
        reservedFor: a.demands.filter((d) => (a.reserved.get(d.lineId) ?? 0) > 0).map((d) => ({ requisitionNo: d.number, qty: a.reserved.get(d.lineId) ?? 0 })),
      };
    }));
  }

  /** The MRs of a Job Card, newest first */
  @Get('by-job-card/:jobCardId')
  @RequirePermission(MR_READERS)
  async byJobCard(@Auth() who: Principal, @Param('jobCardId') jobCardId: string) {
    return oldOk('MRs by job card retrieved successfully', await read(this.db, who, async (ctx) => {
      const jobDocId = await platformId(ctx.tx, documents, jobCardId, 'Job Card not found');
      const list = await this.lists.mrs(ctx, { jobDocId, deleted: 'exclude', allKinds: 'yes' }, scopeOfAny(who, MR_READERS), parsePaging({ limit: 200 }));
      const out = [];
      for (const row of list.data) out.push(await this.old(ctx, await this.mrs.get(ctx, row.id), { figures: false }));
      return out;
    }));
  }

  /** A Job Card's material lines as its MR asks them (its paper in Sheets, its inks), for the MR form */
  @Get('job-card-lines/:jobCardId')
  @RequirePermission('materialRequisition_read')
  async jobCardLines(@Auth() who: Principal, @Param('jobCardId') jobCardId: string) {
    return oldOk('Job Card material lines', await read(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, documents, jobCardId, 'Job Card not found');
      const m = await inOldWords('decide', () => this.cards.materials(ctx, id));
      const types = await itemRows(ctx, m.materials.map((x) => x.itemId));
      return m.materials.map((x) => {
        const itemType = types.get(x.itemId)?.itemType ?? 'other';
        return {
          itemType, itemModel: itemType === 'paper' ? 'Paper' : itemType === 'ink' ? 'InkAndChemical' : undefined, item: legacyId(x.itemId), itemCode: x.itemCode, itemName: x.itemName,
          quantity: x.needed, unit: x.uom, specification: x.specification ?? '', availableStock: x.free, for: x.for,
        };
      });
    }));
  }

  // ----------------------------------------------------------------------------------------------------- list / create

  /**
   * The MR list (ListingLayout: ?page&limit&search&filter, the list buttons' filters), the RFQ form's MR picker, the
   * Cancelled Records list (?filter mrStatus cancelled)
   */
  @Get()
  @RequirePermission(MR_READERS)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    // ?kinds=prq: the purchase requisitions view; else the extra material requests
    return oldOk('Material requisitions retrieved successfully', await read(this.db, who, (ctx) => this.page(ctx, who, query, { kinds: query.kinds === 'prq' ? 'prq' : undefined })));
  }

  @Post()
  @RequirePermission('materialRequisition_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Material requisition created successfully', await run(this.db, who, async (ctx) => {
      const input = await this.inputOf(ctx, body ?? {}, null);
      // One MR page (owner 2026-11-11): an MR made here is for stock (advance) or extra material for a job (supplementary),
      // an MR as any, reviewed item by item and bought from its review. A Job Card's own MR is made by its Create MR button
      if (input.mrType === 'job') throw new CompatError(400, 'A Job Card\'s MR is made by its Create MR button on Job Card Scheduling');
      const made = await inOldWords('decide', () => this.mrs.create(ctx, input, who));
      return this.old(ctx, made);
    }));
  }

  // ------------------------------------------------------------------------------------------------------- one MR

  @Get(':id')
  @RequirePermission('materialRequisition_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Material requisition retrieved successfully', await read(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, 'materialRequisition_read', { companyId: mr.companyId, plantId: mr.plantId }, 'see this MR');
      return this.old(ctx, mr);
    }));
  }

  /** A draft or rejected MR edited (the current app's after-approval edit of remarks / date is not on the platform) */
  @Put(':id')
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    if (body?.isRevoked) notOnPlatform('Revoking a cancelled MR is not on the platform yet: raise a new MR');
    return oldOk('Material requisition updated successfully', await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, UPDATE, { companyId: mr.companyId, plantId: mr.plantId }, 'edit this MR');
      // Saved on an older copy than someone else's save: refused, never overwritten (the current app's #63)
      await assertFresh(ctx, 'material_requisitions', mr.id, body, mr.number ?? 'This MR');
      const input = await this.inputOf(ctx, body ?? {}, mr);
      await inOldWords('decide', () => this.mrs.update(ctx, mr.id, input));
      return this.old(ctx, await this.mrs.get(ctx, mr.id));
    }));
  }

  /** The list's Delete (?reason=): the platform has no deletion, a draft is cancelled with the reason (kept, as Cancelled) */
  @Delete(':id')
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400 })
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason?: string, @Body() body?: Body) {
    return oldOk('Material requisition deleted successfully', await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, UPDATE, { companyId: mr.companyId, plantId: mr.plantId }, 'cancel this MR');
      const why = (reason || text(body?.reason) || 'No reason provided').trim();
      // A draft is deleted (kept with its deletion flag, cancelled "Deleted while a draft"); a sent MR is cancelled
      if (mr.status === 'draft') return this.old(ctx, await inOldWords('decide', () => this.mrs.deleteDraft(ctx, mr.id, why)), { figures: false });
      return this.old(ctx, await inOldWords('decide', () => this.mrs.cancel(ctx, mr.id, why)), { figures: false });
    }));
  }

  /**
   * Submit for review. A refusal because it is no longer a draft (or rejected): the current app's words, 409 when it
   * was submitted between this page's read and the submit (another tab), else 400
   */
  @Post(':id/submit')
  @RequirePermission(UPDATE)
  @HttpCode(200)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const before = await read(this.db, who, async (ctx) => { const mr = await this.mrOf(ctx, id); return { id: mr.id, status: mr.status, number: mr.number, companyId: mr.companyId, plantId: mr.plantId }; });
    assertCan(who, UPDATE, { companyId: before.companyId, plantId: before.plantId }, 'submit this MR');
    try {
      return oldOk('Material requisition submitted for approval', await run(this.db, who, async (ctx) => {
        await inOldWords('decide', () => this.mrs.submit(ctx, before.id));
        return this.old(ctx, await this.mrs.get(ctx, before.id));
      }));
    } catch (e) {
      if (!(e instanceof CompatError) || e.httpStatus !== 409 || !/^Can't submit /.test(e.message)) throw e;
      const now = await read(this.db, who, async (ctx) => (await this.mrs.get(ctx, before.id)).status);
      if (now !== before.status) throw new CompatError(409, `${before.number} was submitted in the meantime. Reload it.`);
      throw new CompatError(400, cannotSubmit(before.status));
    }
  }

  @Get(':id/rfq-plan')
  @RequirePermission('materialRequisition_read')
  async rfqPlan(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('RFQ plan retrieved successfully', await read(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, 'materialRequisition_read', { companyId: mr.companyId, plantId: mr.plantId }, 'see this MR');
      return this.planOf(ctx, mr);
    }));
  }

  /** Linked documents (counts + numbers) for the MR page's side panel: its Job Card, RFQs, POs and their GRNs */
  @Get(':id/connections')
  @RequirePermission('materialRequisition_read')
  async connections(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Linked documents retrieved successfully', await read(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, 'materialRequisition_read', { companyId: mr.companyId, plantId: mr.plantId }, 'see this MR');
      const ref = (d: { id: string; number: string | null; status: string }) => ({ _id: legacyId(d.id), number: d.number ?? 'Draft', status: d.status });
      const rfq = await this.buyingDocsOf(ctx, mr.id, 'rfq');
      const po = await this.buyingDocsOf(ctx, mr.id, 'po');
      const grn = po.length ? await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status }).from(grns).innerJoin(documents, eq(documents.id, grns.id))
        // A GRN with a line of one of its POs (one GRN may take several POs)
        .where(sql`exists (select 1 from grn_lines gl join po_lines pl on pl.id = gl.po_line_id where gl.grn_id = ${qualified(grns.id)} and pl.po_id in ${po.map((p) => p.id)})`).orderBy(documents.createdAt) : [];
      const docs = { rfq: rfq.map(ref), po: po.map(ref), gateEntry: [], grn: grn.map(ref), issue: [], stockMovement: [], purchaseReturn: [] };
      return {
        counts: { jobCard: mr.jobDocId ? 1 : 0, purchaseReturn: 0, rfq: docs.rfq.length, po: docs.po.length, gateEntry: 0, grn: docs.grn.length, issue: 0, stockMovement: 0 },
        docs, amendment: null,
      };
    }));
  }

  /** The review page's own version check (reviewVersion = the reviewHistory length it was loaded with) */
  private async assertVersion(ctx: Ctx, mr: PlatformMr, body: Body) {
    if (typeof body?.reviewVersion !== 'number') return;
    const history = await this.audit.history(ctx, mr.id);
    const steps = oldReviewHistory(mrSteps(history, (n) => mr.lines.find((l) => l.lineNo === n)), await this.personsOf(ctx, mr, history.map((h) => h.userId)));
    if (steps.length !== body.reviewVersion) throw new CompatError(400, changedInMeantime(mr.number, steps[steps.length - 1]));
  }

  /** Approved lines short of stock after a review (the current app's stockShortfalls) */
  private async shortfalls(ctx: Ctx, mr: PlatformMr) {
    const figures = await this.figuresOf(ctx, mr.id);
    return mr.lines.filter((l) => l.decision === 'approved' && (figures.get(l.id)?.toRfq ?? 0) > 0)
      .map((l) => ({ lineId: legacyId(l.id), itemName: l.itemName, shortage: figures.get(l.id)?.toRfq ?? 0, unit: l.uom }));
  }

  /** Every open line (undecided or held) given one decision: the current app's whole-MR approve / reject */
  private async decideAll(who: Principal, id: string, body: Body, decision: 'approve' | 'reject', reason?: string) {
    return run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      await this.assertVersion(ctx, mr, body);
      // A Job Card's MR (its demand) is approved whole, its stock then held, or sent back for its Job Card to be corrected
      // (owner 2026-11-11): its quantities come from the job's calculation, never decided line by line
      if (mr.systemDemand) {
        this.assertMayDecideDemand(who, mr);
        await inOldWords(decision, () => this.demands.review(ctx, mr.id, decision === 'approve' ? 'approve' : 'send_back', decision === 'approve' ? text(body?.comment) ?? undefined : reason));
        const after = await this.mrs.get(ctx, mr.id);
        return { after, old: await this.old(ctx, after), stockShortfalls: decision === 'approve' ? await this.shortfalls(ctx, after) : [], demand: true };
      }
      const open = mr.lines.filter((l) => l.decision === 'pending' || l.decision === 'held');
      if (!open.length) {
        if (mr.status === 'approved' && decision === 'approve') throw new CompatError(400, 'This MR is already approved.');
        throw new CompatError(400, `Cannot ${decision} MR in '${mr.status}' status.`);
      }
      const decisions = open.map((l) => ({ lineId: l.id, decision, ...(reason ? { reason } : {}) }));
      await inOldWords(decision, () => this.mrs.review(ctx, who, mr.id, decisions, decision === 'approve' ? body?.comment : undefined));
      const after = await this.mrs.get(ctx, mr.id);
      return { after, old: await this.old(ctx, after), stockShortfalls: decision === 'approve' ? await this.shortfalls(ctx, after) : [] };
    });
  }

  @Post(':id/approve')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async approve(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const { old, stockShortfalls, demand } = await this.decideAll(who, id, body ?? {}, 'approve');
    // A Purchase Requisition buys for stock: there is no job to issue it to
    const prq = /^PRQ-/.test(String((old as { requisitionNo?: string }).requisitionNo ?? ''));
    const message = demand
      ? (stockShortfalls.length ? `Job Card's MR approved: its stock is held for the job. ${stockShortfalls.length} item(s) are short: Material Planning buys them.` : 'Job Card\'s MR approved: its stock is held for the job.')
      : prq
      ? (stockShortfalls.length ? `Purchase Requisition approved. Send its ${stockShortfalls.length} item(s) for RFQ in step 3 (Approved).` : 'Purchase Requisition approved. Stock or a purchase already covers it: nothing to buy now.')
      : stockShortfalls.length
        ? `Material requisition approved. ${stockShortfalls.length} item(s) are short in stock: send them for RFQ in step 3 (Approved).`
        : 'Material requisition approved. Stock is available: ready for Material Issue.';
    return oldOk(message, { mr: old, stockShortfalls });
  }

  @Post(':id/reject')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async reject(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const reason = text(body?.reason)?.trim();
    if (!reason) throw new CompatError(400, 'Rejection reason is required');
    const { old, demand } = await this.decideAll(who, id, body ?? {}, 'reject', reason);
    return oldOk(demand ? 'Job Card\'s MR sent back: correct it on Production Planning and it waits for review again' : 'Material requisition rejected', old);
  }

  /** The platform's decisions for the current app's lines ({ lineId, decision, approvedQty?, reason? }) */
  private decisionsOf(mr: PlatformMr, lines: unknown) {
    const list = Array.isArray(lines) ? (lines as Body[]) : [];
    return list.map((d) => {
      const lineId = String(refId(d?.lineId) ?? d?.lineId ?? '').toLowerCase();
      const line = mr.lines.find((l) => legacyId(l.id) === lineId || l.id === lineId);
      if (!line) throw new CompatError(400, `An item is no longer on ${mr.number}. Reload the MR.`);
      return { line, decision: platformDecision(d ?? {}, line) };
    });
  }

  /** Decide line by line: approve (in full or less), hold, reject each item; on an approved MR, its held items */
  @Post(':id/review-lines')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async reviewLines(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const result = await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      await this.assertVersion(ctx, mr, body ?? {});
      const decisions = this.decisionsOf(mr, body?.lines).map((d) => d.decision);
      if (!decisions.length) throw new CompatError(400, 'Give a decision for at least one item.');
      // A Job Card's MR is decided item by item too (owner 2026-11-11), its quantities the Job Card's; a rejected item sends it back
      if (mr.systemDemand) this.assertMayDecideDemand(who, mr);
      if (mr.systemDemand) await inOldWords('decide', () => this.demands.reviewLines(ctx, mr.id, decisions, text(body?.comment) ?? undefined));
      else await inOldWords('decide', () => this.mrs.review(ctx, who, mr.id, decisions, body?.comment));
      const after = await this.mrs.get(ctx, mr.id);
      const outcome = mr.status === 'approved' ? 'released' : after.status === 'approved' ? 'approved' : after.status === 'sent_back' ? 'sent_back' : after.status === 'rejected' ? 'rejected' : 'held';
      const stockShortfalls = outcome === 'approved' ? await this.shortfalls(ctx, after) : [];
      return { mr: await this.old(ctx, after), outcome, counts: decisionCounts(decisions), stockShortfalls };
    });
    return oldOk(reviewLinesMessage(result.outcome, result.counts, result.stockShortfalls.length), result);
  }

  /**
   * Edit decisions on an approved MR (Inventory › Review, step 3): the platform decides again only items on hold (or
   * undecided); changing a decision already taken is refused
   */
  @Put(':id/review-lines/edit')
  @RequirePermission(APPROVE)
  @OldStatus({ 409: 400 })
  async editDecisions(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const result = await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      await this.assertVersion(ctx, mr, body ?? {});
      const chosen = this.decisionsOf(mr, body?.lines);
      if (!chosen.length) throw new CompatError(400, 'Nothing changed: choose a new decision for at least one item.');
      const decisions = chosen.map((c) => c.decision);
      // A decision already taken is changed while nothing holds its line (the platform's changeDecisions); held and
      // pending lines are decided as a review does
      // A Job Card's approved MR (owner 2026-11-23): the item its Job Card added, or the extra it asks, is decided; it stays approved
      if (mr.systemDemand) this.assertMayDecideDemand(who, mr);
      if (mr.systemDemand) await inOldWords('decide', () => this.demands.reviewLines(ctx, mr.id, decisions));
      else await inOldWords('decide', () => this.mrs.changeDecisions(ctx, who, mr.id, decisions));
      const after = await this.mrs.get(ctx, mr.id);
      return { mr: await this.old(ctx, after), outcome: after.status === 'rejected' ? 'rejected' : 'changed', counts: decisionCounts(decisions), changed: decisions.length };
    });
    const n = result.changed;
    return oldOk(result.outcome === 'rejected' ? 'Every item is rejected now: the MR went back to the requester.' : `${n} decision${n === 1 ? '' : 's'} changed.`, result);
  }

  /** What Edit decisions may change: every line but those the platform's decision locks hold (in an RFQ / PO, sent …) */
  @Get(':id/decision-locks')
  @RequirePermission(APPROVE)
  async decisionLocks(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Decision locks', await read(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      const org = { companyId: mr.companyId, plantId: mr.plantId };
      const selfLocked = mr.requestedBy === who.userId && !can(who, `${APPROVE}_own`, org) ? SELF_LOCKED : '';
      const locks = await this.mrs.decisionLocks(ctx, mr);
      return { open: mr.status === 'approved', selfLocked, lines: mr.lines.map((l) => ({ lineId: legacyId(l.id), locked: locks.get(l.id) ?? '' })) };
    }));
  }

  /** Send for RFQ (Inventory › Review, step 3): every approved line waiting, or the ones given */
  @Post(':id/send-for-rfq')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async sendForRfq(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const given = lineIdsOf(body?.lineIds).map((x) => x.toLowerCase());
    const old = await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      const lineIds = given.length ? mr.lines.filter((l) => given.includes(legacyId(l.id) as string) || given.includes(l.id)).map((l) => l.id) : undefined;
      if (given.length && !lineIds?.length) throw new CompatError(400, `An item is no longer on ${mr.number}. Reload the MR.`);
      await inOldWords('decide', () => this.mrs.sendForRfq(ctx, who, mr.id, lineIds));
      return this.old(ctx, await this.mrs.get(ctx, mr.id));
    });
    return oldOk(given.length ? 'Sent for RFQ: it is now waiting on the RFQ page.' : `${old.requisitionNo} sent for RFQ: it is now waiting on the RFQ page.`, old);
  }

  /** Rejected items on an approved MR: accept the rejection (resubmitting a changed line is not on the platform) */
  @Post(':id/rejected-lines')
  @RequirePermission(UPDATE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async rejectedLines(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const lines = Array.isArray(body?.lines) ? (body.lines as Body[]) : [];
    const old = await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, UPDATE, { companyId: mr.companyId, plantId: mr.plantId }, 'accept a rejection on this MR');
      const lineOf = (l: Body) => {
        const lineId = String(refId(l?.lineId) ?? '').toLowerCase();
        const line = mr.lines.find((x) => legacyId(x.id) === lineId || x.id === lineId);
        if (!line) throw new CompatError(400, `An item is no longer on ${mr.number}. Reload the MR.`);
        return line.id;
      };
      const resubmit = lines.filter((l) => l?.action === 'resubmit').map((l) => ({ lineId: lineOf(l), quantity: l.quantity === undefined || l.quantity === null || l.quantity === '' ? null : Number(l.quantity) }));
      const accept = lines.filter((l) => l?.action !== 'resubmit').map(lineOf);
      if (resubmit.length) await inOldWords('decide', () => this.mrs.resubmitRejected(ctx, who, mr.id, resubmit));
      if (accept.length) await inOldWords('decide', () => this.mrs.acceptRejection(ctx, mr.id, accept));
      return { mr: await this.old(ctx, await this.mrs.get(ctx, mr.id)), resubmitted: resubmit.length, accepted: accept.length };
    });
    const { mr } = old;
    const said = [old.resubmitted ? `${old.resubmitted} item${old.resubmitted === 1 ? '' : 's'} resubmitted for review` : '', old.accepted ? 'rejection accepted' : ''].filter(Boolean).join('; ');
    return oldOk(`${mr.requisitionNo}: ${said}.`, mr);
  }

  @Post(':id/cancel')
  @RequirePermission(UPDATE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Material requisition cancelled', await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, UPDATE, { companyId: mr.companyId, plantId: mr.plantId }, 'cancel this MR');
      return this.old(ctx, await inOldWords('decide', () => this.mrs.cancel(ctx, mr.id, text(body?.reason) ?? '')), { figures: false });
    }));
  }

  @Post(':id/close')
  @RequirePermission(UPDATE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async close(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const old = await run(this.db, who, async (ctx) => {
      const mr = await this.mrOf(ctx, id);
      assertCan(who, UPDATE, { companyId: mr.companyId, plantId: mr.plantId }, 'close this MR');
      return this.old(ctx, await inOldWords('decide', () => this.mrs.close(ctx, mr.id, text(body?.reason) ?? '')), { figures: false });
    });
    return oldOk(`${old.requisitionNo} closed: nothing more will be bought or reserved for it`, old);
  }

  // --------------------------------------------------------------------------------------- not on the platform (400)

  /** Re-open a closed MR: approved again (the platform's reopen) */
  @Post(':id/reopen')
  @RequirePermission(UPDATE)
  @HttpCode(200)
  async reopen(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const mr = await run(this.db, who, async (ctx) => {
      const current = await this.mrOf(ctx, id);
      assertCan(who, UPDATE, { companyId: current.companyId, plantId: current.plantId }, 're-open this MR');
      return this.old(ctx, await inOldWords('decide', () => this.mrs.reopen(ctx, current.id, text(body?.reason))));
    });
    return oldOk(`${mr.requisitionNo} re-opened`, mr);
  }

  /** Amend a cancelled MR: a new draft MR from it (the platform's amend), answered as the new one */
  @Post(':id/amend')
  @RequirePermission('materialRequisition_create')
  async amend(@Auth() who: Principal, @Param('id') id: string) {
    const mr = await run(this.db, who, async (ctx) => {
      const current = await this.mrOf(ctx, id);
      assertCan(who, 'materialRequisition_create', { companyId: current.companyId, plantId: current.plantId }, 'amend this MR');
      return this.old(ctx, await inOldWords('decide', () => this.mrs.amend(ctx, who, current.id)));
    });
    return oldOk(`Amended: ${mr.requisitionNo} is a new draft`, mr);
  }

  /** Undo send: { lineIds } → the platform's undo send (the approver; refused while an RFQ or PO buys the line) */
  @Post(':id/undo-send')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  async undoSend(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const mr = await run(this.db, who, async (ctx) => {
      const current = await this.mrOf(ctx, id);
      const lineIds = await this.lineIdsOf(ctx, body?.lineIds);
      return this.old(ctx, await inOldWords('decide', () => this.mrs.undoSend(ctx, who, current.id, lineIds)));
    });
    return oldOk('Send for RFQ taken back', mr);
  }

  /**
   * Send back to Review: { lineIds | itemType, reason } → the platform's send back (the buyer; refused while an RFQ or
   * PO buys the line). By item type: that type's lines waiting to buy (approved and sent for RFQ)
   */
  @Post(':id/send-back')
  @RequirePermission(BUYERS)
  @HttpCode(200)
  async sendBack(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const mr = await run(this.db, who, async (ctx) => {
      const current = await this.mrOf(ctx, id);
      let lineIds = await this.lineIdsOf(ctx, body?.lineIds);
      if (!lineIds.length && typeof body?.itemType === 'string') {
        const types = await itemRows(ctx, current.lines.map((l) => l.itemId));
        lineIds = current.lines.filter((l) => types.get(l.itemId)?.itemType === body.itemType && l.decision === 'approved' && l.sentForRfqAt).map((l) => l.id);
      }
      if (!lineIds.length) throw new CompatError(400, `Nothing of ${current.number} is waiting to buy${typeof body?.itemType === 'string' ? ` (${body.itemType})` : ''}: it may be in Review already.`);
      return this.old(ctx, await inOldWords('decide', () => this.mrs.sendBack(ctx, who, current.id, { lineIds, reason: text(body?.reason) ?? '' })));
    });
    return oldOk('Sent back to Review', mr);
  }

  /**
   * Move hold: { lineId, reason } → the platform's move hold (owner 2026-11-17; the MR approver): the line gets its item's
   * stock first, ahead of every other job's line, with the reason in the MR's history
   */
  @Post(':id/move-hold')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async moveHold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const mr = await run(this.db, who, async (ctx) => {
      const current = await this.mrOf(ctx, id);
      const [lineId] = await this.lineIdsOf(ctx, [body?.lineId]);
      if (!lineId || !current.lines.some((l) => l.id === lineId)) throw new CompatError(400, `That item is not on ${current.number}. Reload the MR.`);
      return this.old(ctx, await inOldWords('decide', () => this.mrs.moveHold(ctx, who, current.id, lineId, text(body?.reason) ?? '')));
    });
    return oldOk('Hold moved: this item gets the stock first', mr);
  }

  /** MR line ids the screens send (24-hex) as the platform's */
  private async lineIdsOf(ctx: Ctx, values: unknown): Promise<string[]> {
    const out: string[] = [];
    for (const v of Array.isArray(values) ? values : []) out.push(await idIn(ctx.tx, mrLines, v, 'That item is not on this MR. Reload and try again.'));
    return out;
  }

  /** Re-order / order-increase MRs' earlier quotes: not on this panel yet; any other MR has none ({ applies: false }) */
}

/**
 * The MR's activity timeline (the current app's GET /inventory/activity/mr/:docId): its change documents in the current
 * app's words (old-mr.ts mrSteps), the RFQs and POs raised for it; for the MR's readers (its type's read rights for its
 * company and plant). The other document types' activity routes are their areas' (@CompatController('inventory/activity')).
 */
@CompatController('inventory/activity')
export class CompatMrActivityController {
  constructor(private readonly db: DbService, private readonly mrs: MrService, private readonly audit: AuditService, private readonly docs: DocumentService) {}

  @Get('mr/:docId')
  @RequirePermission(MR_READERS)
  async mr(@Auth() who: Principal, @Param('docId') docId: string) {
    return oldOk('Activity retrieved successfully', await read(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, materialRequisitions, docId, NOT_FOUND);
      await this.docs.assertRead(ctx, who, await this.docs.get(ctx, id));
      const mr = await this.mrs.get(ctx, id);
      const history = await this.audit.history(ctx, id);
      const docsFor = async (kind: 'rfq' | 'po') => {
        const table = kind === 'rfq' ? rfqLines : poLines;
        const parent = kind === 'rfq' ? rfqLines.rfqId : poLines.poId;
        const ids = (await ctx.tx.selectDistinct({ id: parent }).from(table).innerJoin(mrLines, eq(mrLines.id, table.mrLineId)).where(eq(mrLines.mrId, id))).map((r) => r.id);
        if (!ids.length) return [];
        return (await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status, createdBy: documents.createdBy, createdAt: documents.createdAt })
          .from(documents).where(inArray(documents.id, ids)).orderBy(desc(documents.createdAt))).map((d) => ({ ...d, type: kind }));
      };
      const linked = [...(await docsFor('rfq')), ...(await docsFor('po'))];
      const users = await people(ctx, [...history.map((h) => h.userId), ...linked.map((d) => d.createdBy)]);
      // Its steps, and what its lines hold as it changed (the hold history, owner 2026-11-17)
      const steps = [...mrSteps(history, (n) => mr.lines.find((l) => l.lineNo === n)), ...holdSteps(history)];
      return oldMrActivity(steps, linked, (userId) => (userId ? { id: legacyId(userId) as string, name: users.get(userId)?.name ?? 'Unknown user' } : null), id);
    }));
  }
}
