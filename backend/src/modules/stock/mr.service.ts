import { randomUUID } from 'node:crypto';
import { mrBuyingOf, mrStatusWord } from './domain/mr-status-word';
import { activeReasonsOf, platformReason, reasonCodeSql, reasonIdOf } from '../masters/reason-views';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { OrgService } from '../../core/org/org.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { Ctx } from '../../db/db.service';
import { approvalRequests, companies, departments, items, materialRequisitions, mrLineLots, mrLinePegs, mrLines, plants, storageLocations } from '../../db/schema';
import { idOf, optionalText } from '../../common/fields';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { assertBought, BuyLot, packSizeOf } from '../masters/domain/item-types';
import { roundTo } from '../../common/numbers';
import { WORK_ORDER } from '../manufacturing/manufacturing-types';
import { APPROVED_LESS, LineDecision, LineFigures, LineState, MADE_BY_THE_PLATFORM, MR_RESERVING, MrType, ReviewDecision, assertNoRepeatedLine, checkAcceptRejection, checkPurpose, checkReview, isApprovedLess, isJobDemand, isStockComplete, issueRoomOf, mrOutcome, mrTypeOf, rejectionLogOf, rejectionOpen, reservesStock, reviewNote, stillToIssue, stockCapOf, urgencyOf, withAlternatives } from './domain/mr-rules';
import { StockProjection } from './domain/reorder-rules';
import { localToday } from '../../common/local-dates';
import { MrJobHooks } from './mr-job-hooks';
import { MrFiguresService } from './mr-figures.service';
import { PlanningPolicyService } from './planning-policy.service';
import { figuresOf, ProjectedStockService } from './projected-stock.service';
import { SOURCE_MR_LINE, StockLedgerService } from './stock-ledger.service';
import { ProcurementHooks } from './procurement-hooks';
import { ReservationService } from './reservation.service';
import { HoldHistoryService } from './hold-history.service';

export const MR = 'MR';
/** A Purchase Requisition: permission to buy, kept on the same lines so RFQ and PO read it as any line. Made from MRP's proposals */
export const PRQ = 'PRQ';
/** The most one MR line asks for, in the unit typed (the current app's MAX_QTY) */
export const MAX_LINE_QUANTITY = 10_000_000;
/** 'YYYY-MM-DD' that is a day of the calendar */
const isRealDay = (v: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};
/** An advance purchase must say why it is bought ahead (the current app's mr_advance_purchase_purpose_required) */
export const PURPOSE_REQUIRED = 'mr.advance_purchase_purpose_required';
/** An issue may give this % more than a line asks (owner 2026-11-17: a whole ream, a whole tin); 0: never more */
export const OVER_ISSUE_PERCENT = 'stock.over_issue_percent';
const APPROVE = 'materialRequisition_approve';
/** Another paper's own sign-off (0374) */
const SUBSTITUTE = 'materialRequisition_substitute';
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const n = (v: string | null) => (v === null ? null : Number(v));

/**
 * A line; `id` when editing a line the MR already has (it keeps its identity), none for a new line. `parentLineId`:
 * on a re-order MR, the original MR line it replaces goods for
 */
export interface MrLineInput { id?: string; itemId: string; quantity: number; uom?: string; specification?: string; parentLineId?: string | null }
export interface MrInput {
  mrType?: string;
  plantId?: string;
  jobDocId?: string | null;
  /** An advance purchase's reason: price_increase / bulk_discount / safety_stock / long_lead_time / reorder_level / other */
  purposeCategory?: string | null;
  purpose?: string | null;
  requiredBy?: string | null;
  remarks?: string | null;
  /** The requesting department (a department of the users module), or none; the current screens' `department` too */
  departmentId?: string | null;
  department?: string | null;
  /** normal (default) / high / critical; the current screens' `urgencyLevel` too */
  urgency?: string | null;
  urgencyLevel?: string | null;
  lines?: MrLineInput[];
}

/**
 * Material requisitions, as agreed for the current app: made and edited as a draft (or after a rejection), sent for
 * review, decided line by line at the last approval step, then sent to buying line by line; figures derived per
 * line; the figures a decision was made on frozen with it; stock issued to its lines against their reservations.
 */
/** One other paper of a line's Paper Type (Review › Stock ▸, owner 2026-11-23) */
export interface OtherPaper {
  itemId: string; code: string | null; name: string; uom: string; gsm: number | null; widthIn: number | null; lengthIn: number | null; mill: string | null;
  inStore: number; freeToTake: number; taken: number; lineId: string | null;
}

@Injectable()
export class MrService {
  constructor(
    private readonly docs: DocumentService,
    private readonly workflow: WorkflowService,
    private readonly items: ItemsService,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditService,
    private readonly procurement: ProcurementHooks,
    private readonly jobHooks: MrJobHooks,
    private readonly settings: SettingsService,
    private readonly projected: ProjectedStockService,
    private readonly mrFigures: MrFiguresService,
    private readonly policies: PlanningPolicyService,
    private readonly org: OrgService,
    private readonly reservations: ReservationService,
    private readonly holds: HoldHistoryService,
  ) {}

  /** The hold locks of an MR's items at its plant (ReservationService.lockHolds), after the MR's own lock */
  private async lockHoldsOf(ctx: Ctx, mrId: string) {
    const rows = await ctx.tx.select({ itemId: mrLines.itemId, plantId: materialRequisitions.plantId }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.mrId, mrId));
    await this.reservations.lockHolds(ctx, rows);
  }

  /** What a job's demand holds before its decisions (the hold history, owner 2026-11-17) */
  private async touchApproved(ctx: Ctx, mrId: string) {
    const doc = await this.docs.get(ctx, mrId);
    await this.holds.touchMrs(ctx, [mrId], { kind: 'approved', act: `Approved ${doc.label}`, by: { id: mrId, label: doc.label } });
  }

  /** The hold locks of every MR of a job (its submit changes where it stands in the queue: owner 2026-11-17) */
  async lockHoldsOfJob(ctx: Ctx, jobDocId: string) {
    const rows = await ctx.tx.select({ itemId: mrLines.itemId, plantId: materialRequisitions.plantId }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(materialRequisitions.jobDocId, jobDocId));
    await this.reservations.lockHolds(ctx, rows);
  }

  /** The module owning the MR's job document may refuse an approved MR being taken apart */
  private async jobAllows(ctx: Ctx, mr: { number: string | null; mrType: string; jobDocId: string | null }, action: string) {
    if (!mr.jobDocId) return;
    const job = await this.docs.get(ctx, mr.jobDocId);
    await this.jobHooks.changing(ctx, job.docType, { mrNumber: mr.number as string, mrType: mr.mrType as MrType, jobDocId: mr.jobDocId, action });
  }

  /** A customer's own paper (0373) goes only to a job of that customer: refused on the MR, and again when it is issued */
  async assertOwnPaper(ctx: Ctx, jobDocId: string | null, itemIds: string[]) {
    if (!itemIds.length) return;
    const owned = await ctx.tx.select({ name: items.name, clientId: items.ownerClientId }).from(items).where(and(inArray(items.id, [...new Set(itemIds)]), isNotNull(items.ownerClientId)));
    if (!owned.length) return;
    const [job] = jobDocId ? (await ctx.tx.execute<{ client_id: string }>(sql`select o.client_id from work_orders w join orders_received o on o.id = w.order_id where w.id = ${jobDocId}`)).rows : [];
    const other = owned.find((o) => o.clientId !== job?.client_id);
    if (other) throw new DomainError(`${other.name} is the customer's own paper: it goes only to that customer's job`, 422);
  }

  /** The module owning the MR's job document checks the MR (an open Job Card, its paper limit …) */
  private async checkJob(ctx: Ctx, e: { stage: 'create' | 'update' | 'submit'; mrId: string | null; mrType: MrType; plantId: string; jobDocId: string | null; lines: { itemId: string; quantity: number }[]; purposeCategory?: string | null }) {
    await this.assertOwnPaper(ctx, e.jobDocId, e.lines.map((l) => l.itemId));
    if (!e.jobDocId) return;
    const job = await this.docs.get(ctx, e.jobDocId);
    await this.jobHooks.check(ctx, job.docType, { ...e, jobDocId: e.jobDocId });
  }

  private async plant(ctx: Ctx, plantId: string | undefined) {
    if (!plantId) throw new DomainError('Which plant is the MR for?', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, status: plants.status, timeZone: companies.timeZone })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
    return p;
  }

  /**
   * The requesting department given (`departmentId`, or the current screens' `department`): undefined when neither is
   * given, null to have none; a new one must be an active department of the tenant (one the MR already has is kept as
   * it is, even if made inactive since)
   */
  private async departmentOf(ctx: Ctx, input: MrInput, kept: string | null = null): Promise<string | null | undefined> {
    const given = input.departmentId !== undefined ? input.departmentId : input.department;
    if (given === undefined) return undefined;
    if (given === null || given === '') return null;
    const id = idOf(given, 'department');
    if (id === kept) return id;
    const [d] = await ctx.tx.select({ name: departments.name, status: departments.status }).from(departments).where(eq(departments.id, id)).limit(1);
    if (!d) throw new DomainError('Department not found', 404);
    if (d.status !== 1) throw new DomainError(`${d.name} is an inactive department`, 422);
    return id;
  }

  /** The urgency given (`urgency`, or the current screens' `urgencyLevel`): undefined when neither is given */
  private urgencyGiven(input: MrInput) {
    const given = input.urgency !== undefined ? input.urgency : input.urgencyLevel;
    return given === undefined ? undefined : urgencyOf(given);
  }

  /**
   * The lines as stored: checked items, stock units rounded to the unit, no item + specification twice (spaces and
   * case aside), the item's HSN code as it is when the line is made (a line kept by its id, of the same item, keeps
   * the one it has: `kept`)
   */
  private async lineValues(ctx: Ctx, lines: MrLineInput[] | undefined, kept: Map<string, { itemId: string; hsnCode: string | null }> = new Map()) {
    if (!Array.isArray(lines) || lines.length === 0) throw new DomainError('An MR needs at least one item', 422);
    if (lines.length > 500) throw new DomainError('An MR has at most 500 items', 422);
    const out = [];
    for (const [i, line] of lines.entries()) {
      const at = `Line ${i + 1}`;
      if (!(typeof line.quantity === 'number' && Number.isFinite(line.quantity) && line.quantity > 0)) throw new DomainError(`${at}: the quantity must be more than 0`, 422);
      // The current app's limit on a line (MAX_QTY): a 25-digit quantity is refused, never stored rounded
      if (line.quantity > MAX_LINE_QUANTITY) throw new DomainError(`${at}: Quantity cannot be more than ${MAX_LINE_QUANTITY.toLocaleString('en-IN')}`, 422);
      const item = await this.items.get(ctx, line.itemId);
      if (item.status !== 1) throw new DomainError(`${at}: ${item.name} is inactive`, 422);
      assertBought(item, at);
      const specification = (line.specification || '').trim();
      assertNoRepeatedLine([...out, { lineNo: i + 1, itemId: item.id, specification }]);
      const units = await unitsOf(ctx);
      const uom = units.of(line.uom || item.stockUom);
      units.assertQuantity(line.quantity, uom, at);
      const quantity = units.round(await this.items.toStockUnits(ctx, item.id, line.quantity, uom), item.stockUom);
      if (quantity <= 0) throw new DomainError(`${at}: ${line.quantity} ${uom} is less than one ${item.stockUom}`, 422);
      const before = line.id ? kept.get(line.id) : undefined;
      const hsnCode = before && before.itemId === item.id ? before.hsnCode : item.hsnCode;
      out.push({ id: line.id, lineNo: i + 1, itemId: item.id, specification, quantity, entryQuantity: line.quantity, entryUom: uom, hsnCode, parentLineId: line.parentLineId ?? null });
    }
    return out;
  }

  /** Only a re-order MR's lines point at an original MR line, of the same item */
  private async checkParents(ctx: Ctx, type: MrType, lines: { lineNo: number; itemId: string; parentLineId: string | null }[]) {
    for (const l of lines.filter((x) => x.parentLineId)) {
      if (type !== 'reorder') throw new DomainError(`Line ${l.lineNo}: only a re-order MR replaces another MR's line`, 422);
      const [parent] = await ctx.tx.select({ itemId: mrLines.itemId }).from(mrLines).where(eq(mrLines.id, l.parentLineId as string)).limit(1);
      if (!parent) throw new DomainError(`Line ${l.lineNo}: the MR line it replaces goods for was not found`, 404);
      if (parent.itemId !== l.itemId) throw new DomainError(`Line ${l.lineNo}: a re-order is for the same item as the line it replaces goods for`, 422);
    }
  }

  /** The header checked; the advance purchase's purpose category (null for the other types) */
  private async checkHeader(ctx: Ctx, type: MrType, input: MrInput, plantId: string, today: string) {
    if ((type === 'job' || type === 'supplementary') && !input.jobDocId) throw new DomainError(`A ${type} MR is for a job: which one?`, 422);
    const required = type === 'advance' && (await this.settings.get<boolean>(ctx, PURPOSE_REQUIRED, { plantId })).value;
    const category = checkPurpose(type, input.purposeCategory, input.purpose, required,
      { purposes: await activeReasonsOf(ctx, 'mr_purpose'), supplementary: await activeReasonsOf(ctx, 'mr_supplementary') });
    // A real calendar day (31 Feb is refused, never turned into 3 Mar), as the current app's strictDate
    if (input.requiredBy && !isRealDay(input.requiredBy)) throw new DomainError('Required date must be a real date (YYYY-MM-DD)', 422);
    if (input.requiredBy && input.requiredBy < today) throw new DomainError(`Required by can't be in the past (${input.requiredBy})`, 422);
    return category;
  }

  /** The purpose (an advance purchase's) or reason (a supplementary MR's) as the MR keeps it: the Reasons master's row */
  private async purposeReasonId(ctx: Ctx, type: MrType, code: string | null): Promise<string | null> {
    if (!code) return null;
    const kind = type === 'supplementary' ? 'mr_supplementary' : 'mr_purpose';
    // One the platform gives (a reorder, an order increase, Material Planning) is there whatever the master keeps
    return MADE_BY_THE_PLATFORM.includes(code) ? (await platformReason(ctx, kind, code)).id : reasonIdOf(ctx, kind, code);
  }

  /**
   * A new MR (a draft). `inherited`: the department of the MR it is made from (a re-order, an order increase), kept
   * even when that department was made inactive since
   */
  async create(ctx: Ctx, input: MrInput, actor?: Principal, inherited: { departmentId?: string | null; number?: string | null; docType?: string } = {}) {
    const type = mrTypeOf(String(input.mrType || ''));
    const plant = await this.plant(ctx, input.plantId);
    if (actor) assertCan(actor, 'materialRequisition_create', { companyId: plant.companyId, plantId: plant.id }, 'raise an MR');
    const purposeCategory = await this.checkHeader(ctx, type, input, plant.id, localToday(plant.timeZone));
    if (input.jobDocId) await this.docs.get(ctx, input.jobDocId);
    const lines = await this.lineValues(ctx, input.lines);
    await this.checkParents(ctx, type, lines);
    await this.checkJob(ctx, { stage: 'create', mrId: null, mrType: type, plantId: plant.id, jobDocId: input.jobDocId ?? null, lines, purposeCategory });
    const departmentId = (await this.departmentOf(ctx, input, inherited.departmentId ?? null)) ?? null;
    const urgency = this.urgencyGiven(input) ?? 'normal';
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: inherited.docType ?? MR, companyId: plant.companyId, plantId: plant.id, from: input.jobDocId ? { id: input.jobDocId, relation: 'material_for' } : undefined, number: inherited.number ?? null });
    await ctx.tx.insert(materialRequisitions).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, mrType: type, jobDocId: input.jobDocId ?? null, purposeReasonId: await this.purposeReasonId(ctx, type, purposeCategory),
      purpose: input.purpose?.trim() || null, requiredBy: input.requiredBy || null, remarks: input.remarks?.trim() || null, requestedBy: ctx.userId, departmentId, urgency,
    });
    await ctx.tx.insert(mrLines).values(lines.map(({ id: _given, ...l }) => ({ tenantId: ctx.tenantId, mrId: id, ...l, quantity: String(l.quantity), entryQuantity: String(l.entryQuantity) })));
    return this.get(ctx, id);
  }

  /** A draft or rejected MR only: one waiting for review is the approver's to send back (by rejecting it) */
  async update(ctx: Ctx, mrId: string, input: MrInput) {
    await this.assertNotDemand(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    if (mr.status === 'pending_approval' || mr.status === 'under_review') throw new DomainError(`${mr.number} is waiting for review: to change it, the approver rejects it`, 409);
    if (mr.status !== 'draft' && mr.status !== 'rejected') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: it can't be edited`, 409);
    if (input.mrType && input.mrType !== mr.mrType) throw new DomainError('An MR\'s type can\'t change', 422);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, mr.companyId));
    const next = { ...mr, ...input, mrType: mr.mrType };
    const purposeCategory = await this.checkHeader(ctx, mr.mrType as MrType, next, mr.plantId, localToday(company.timeZone));
    const changes = [];
    for (const field of ['purposeCategory', 'purpose', 'requiredBy', 'remarks'] as const) {
      const to = typeof next[field] === 'string' ? (next[field] as string).trim() || null : null;
      if (to !== mr[field]) changes.push({ field, from: mr[field], to });
    }
    // The department and urgency: changed only when given (the department by its name in the change history)
    const departmentId = await this.departmentOf(ctx, input, mr.departmentId);
    const urgency = this.urgencyGiven(input);
    if (departmentId !== undefined && departmentId !== mr.departmentId) {
      const [to] = departmentId ? await ctx.tx.select({ name: departments.name }).from(departments).where(eq(departments.id, departmentId)) : [];
      changes.push({ field: 'department', from: mr.departmentName, to: to?.name ?? null });
    }
    if (urgency !== undefined && urgency !== mr.urgency) changes.push({ field: 'urgency', from: mr.urgency, to: urgency });
    await ctx.tx.update(materialRequisitions).set({
      purposeReasonId: await this.purposeReasonId(ctx, mr.mrType as MrType, purposeCategory), purpose: next.purpose?.trim() || null, requiredBy: next.requiredBy || null, remarks: next.remarks?.trim() || null,
      ...(departmentId !== undefined ? { departmentId } : {}), ...(urgency !== undefined ? { urgency } : {}), updatedAt: new Date(),
    }).where(eq(materialRequisitions.id, mrId));
    if (input.lines) {
      const lines = await this.lineValues(ctx, input.lines, new Map(mr.lines.map((l) => [l.id, { itemId: l.itemId, hsnCode: l.hsnCode }])));
      const before = mr.lines.map((l) => ({ itemId: l.itemId, specification: l.specification, quantity: l.quantity }));
      const after = lines.map((l) => ({ itemId: l.itemId, specification: l.specification, quantity: l.quantity }));
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'lines', from: before, to: after });
      // A line sent with its id keeps it (its history and the screen's reference stay); lines left out are removed
      const own = new Set(mr.lines.map((l) => l.id));
      if (lines.some((l) => l.id && !own.has(l.id))) throw new DomainError('A line is not on this MR', 422);
      // A line kept by its id keeps the original line it replaces goods for (a re-order MR edited after a rejection)
      const parents = new Map(mr.lines.map((l) => [l.id, l.parentLineId]));
      for (const l of lines) if (l.id && !l.parentLineId) l.parentLineId = parents.get(l.id) ?? null;
      await this.checkParents(ctx, mr.mrType as MrType, lines);
      await this.checkJob(ctx, { stage: 'update', mrId, mrType: mr.mrType as MrType, plantId: mr.plantId, jobDocId: mr.jobDocId, lines, purposeCategory });
      await ctx.tx.delete(mrLines).where(eq(mrLines.mrId, mrId));
      await ctx.tx.insert(mrLines).values(lines.map(({ id: given, ...l }) => ({ ...(given ? { id: given } : {}), tenantId: ctx.tenantId, mrId, ...l, quantity: String(l.quantity), entryQuantity: String(l.entryQuantity) })));
    }
    if (changes.length) await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', changes });
    return this.get(ctx, mrId);
  }

  /**
   * Send for review: its lines start undecided again, and it takes its place in the reservation queue now. The same
   * item + specification twice is refused here too (lines saved before the rule)
   */
  /**
   * A PRQ's lines pegged to the job lines they were raised for (owner 2026-11-17, decision 3): what each receives is
   * theirs. A job line gone since (its Job Card asks it no more) is left out; a peg made already stays as it is
   */
  /**
   * ERPNext's Work Order › Stock Reservation › Unreserve: approved job lines give up their hold, with a reason; each then
   * holds only its own goods (bought and received for it), as a stopped job's lines do, until Reserve. Recorded on the MR
   */
  async unreserveLines(ctx: Ctx, mrId: string, lineIds: string[], reason: string) {
    const text = String(reason ?? '').trim();
    if (text.length < 3) throw new DomainError('Give the reason for unreserving (at least 3 characters)', 422);
    const lines = await ctx.tx.select({ id: mrLines.id, lineNo: mrLines.lineNo, decision: mrLines.decision, released: mrLines.holdReleasedAt }).from(mrLines)
      .where(and(eq(mrLines.mrId, mrId), inArray(mrLines.id, lineIds))).for('update');
    if (lines.length !== new Set(lineIds).size) throw new DomainError('A line is not on this MR', 404);
    const live = lines.filter((l) => l.decision === 'approved' && !l.released);
    if (!live.length) throw new DomainError('Nothing to unreserve: no approved line holds stock now', 409);
    await ctx.tx.update(mrLines).set({ holdReleasedAt: new Date(), holdReleasedBy: ctx.userId, holdReleaseReason: text }).where(inArray(mrLines.id, live.map((l) => l.id)));
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', changes: live.map((l) => ({ field: `line ${l.lineNo} stock`, from: 'reserved', to: 'unreserved' })), reason: text });
    return live.length;
  }

  /**
   * Stock Reservations › Extend (0369): approved job lines of an open MR hold until the day given (today or later), with
   * the reason. A line whose hold was already past its last day comes back behind the lines holding now (the first held
   * keeps it). Recorded on the MR
   */
  async extendHold(ctx: Ctx, mrId: string, lineIds: string[], until: unknown, reason: unknown) {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (text.length < 3) throw new DomainError('Give the reason for keeping the stock longer (at least 3 characters)', 422);
    const day = typeof until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(until) && !Number.isNaN(Date.parse(`${until}T00:00:00Z`)) ? until : null;
    if (!day) throw new DomainError('Give the day the stock is kept until', 422);
    await this.lock(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, mr.companyId));
    if (day < localToday(company.timeZone)) throw new DomainError('The day the stock is kept until can\'t be before today', 422);
    if (!isJobDemand(mr.mrType as MrType, mr.jobDocId) || !MR_RESERVING.includes(mr.status)) throw new DomainError(`${mr.number} holds no stock now: only an open job MR's lines do`, 409);
    const lines = mr.lines.filter((l) => lineIds.includes(l.id));
    if (lines.length !== new Set(lineIds).size) throw new DomainError('A line is not on this MR', 404);
    const live = lines.filter((l) => l.decision === 'approved' && l.stillToIssue > 0);
    if (!live.length) throw new DomainError('Nothing to extend: no approved line still needs stock', 409);
    const pairs = live.map((l) => ({ itemId: l.itemId, plantId: mr.plantId }));
    await this.holds.touch(ctx, pairs, { kind: 'status', act: `Kept the stock of ${mr.number} until ${day}`, lineIds: live.map((l) => l.id), by: { id: mrId, label: mr.number as string }, reason: text });
    // The lines past their last day now: they hold again from this moment, behind the others
    const past = new Set<string>();
    for (const itemId of new Set(live.map((l) => l.itemId))) {
      for (const d of await this.reservations.demands(ctx, itemId, mr.plantId)) if (d.expired) past.add(d.lineId);
    }
    const before = await ctx.tx.select({ id: mrLines.id, holdUntil: mrLines.holdUntil }).from(mrLines).where(inArray(mrLines.id, live.map((l) => l.id)));
    await ctx.tx.update(mrLines).set({ holdUntil: day }).where(inArray(mrLines.id, live.map((l) => l.id)));
    const back = live.filter((l) => past.has(l.id)).map((l) => l.id);
    if (back.length) await ctx.tx.update(mrLines).set({ heldSince: new Date() }).where(inArray(mrLines.id, back));
    await this.audit.record(ctx, {
      docType: MR, docId: mrId, action: 'update', reason: text,
      changes: live.map((l) => ({ field: `line ${l.lineNo} stock kept until`, from: before.find((b) => b.id === l.id)?.holdUntil ?? null, to: day })),
    });
    return live.length;
  }

  /** ERPNext's Reserve: lines given up hold again, behind the lines holding now (the first held keeps it, owner 2026-11-17) */
  async reserveLines(ctx: Ctx, mrId: string, lineIds: string[]) {
    const lines = await ctx.tx.select({ id: mrLines.id, lineNo: mrLines.lineNo, released: mrLines.holdReleasedAt }).from(mrLines)
      .where(and(eq(mrLines.mrId, mrId), inArray(mrLines.id, lineIds))).for('update');
    const back = lines.filter((l) => l.released);
    if (!back.length) throw new DomainError('Nothing to reserve: no line was unreserved', 409);
    await ctx.tx.update(mrLines).set({ holdReleasedAt: null, holdReleasedBy: null, holdReleaseReason: null, heldSince: new Date() }).where(inArray(mrLines.id, back.map((l) => l.id)));
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', changes: back.map((l) => ({ field: `line ${l.lineNo} stock`, from: 'unreserved', to: 'reserved' })), reason: 'Reserved again: behind the lines holding now' });
    return back.length;
  }

  /**
   * A stock MR made from the Buying List for what approved jobs are short of (floor items, PDF page 19: the work order
   * tag): each of its lines pegged to those job lines, in their hold order, for what each is short now. Its goods,
   * received, are then theirs (held for them even when the reviewer chose to buy rather than take stock), and its PO
   * says which work order they are for. What it buys over their shortage stays plain stock
   */
  async pegForJobs(ctx: Ctx, mrId: string, lineIds: string[]) {
    const mr = await this.get(ctx, mrId);
    if (mr.mrType !== 'advance' || !lineIds.length) return;
    const pegs: { supplyLineId: string; demandLineId: string; seq: number; quantity: number }[] = [];
    for (const line of mr.lines.filter((l) => lineIds.includes(l.id))) {
      const { demands, reserved } = await this.reservations.allocation(ctx, line.itemId, mr.plantId);
      const live = demands.filter((d) => !d.ownOnly);
      if (!live.length) continue;
      // What other lines already bring them and has not come yet (what came is their own goods, held above)
      const before = (await ctx.tx.execute<{ id: string; q: string }>(sql`
        select demand_line_id as id, sum(quantity) as q from mr_line_pegs where demand_line_id in ${live.map((d) => d.lineId)} group by 1`)).rows;
      const coming = new Map(before.map((r) => [r.id, Number(r.q)]));
      let left = line.quantity;
      let seq = 0;
      for (const d of live) {
        const short = roundTo(d.quantity - (reserved.get(d.lineId) ?? 0) - Math.max(0, (coming.get(d.lineId) ?? 0) - d.own), 3);
        const give = roundTo(Math.min(left, short), 3);
        if (give <= 0) continue;
        pegs.push({ supplyLineId: line.id, demandLineId: d.lineId, seq: ++seq, quantity: give });
        left = roundTo(left - give, 3);
        if (left <= 0) break;
      }
    }
    await this.pegSupply(ctx, pegs);
  }

  async pegSupply(ctx: Ctx, pegs: { supplyLineId: string; demandLineId: string; seq: number; quantity: number }[]) {
    if (!pegs.length) return;
    const still = new Set((await ctx.tx.select({ id: mrLines.id }).from(mrLines).where(inArray(mrLines.id, pegs.map((x) => x.demandLineId)))).map((r) => r.id));
    const kept = pegs.filter((x) => still.has(x.demandLineId)).map((x) => ({ tenantId: ctx.tenantId, supplyLineId: x.supplyLineId, demandLineId: x.demandLineId, seq: x.seq, quantity: String(x.quantity) }));
    if (kept.length) await ctx.tx.insert(mrLinePegs).values(kept).onConflictDoNothing();
  }

  /**
   * The reviewer's choice on a job line (owner 2026-11-19, the Review line's Stock ▸): how much it takes from stock, the
   * rest bought. Saved on the line; it holds (on approval) only that much of the free stock. While the MR is being
   * reviewed or approved and the line still needs something; the approver's right
   */
  /**
   * The other papers of a paper line's Paper Type with stock at the MR's plant (owner 2026-11-23: an FBB line lists every
   * FBB in the store), the closest first (same GSM, then the nearest size): each with what it has, what is free to take
   * for this line (free stock, and what its own linked line holds already) and what this line takes of it now. None for a
   * line that is not paper, or a paper with no Paper Type
   */
  async otherPapers(ctx: Ctx, mr: { id: string; plantId: string; lines: { id: string; itemId: string; alternativeOf: string | null; quantity: number }[] }, lineId: string) {
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) return { paperTypeName: null as string | null, papers: [] as OtherPaper[] };
    const [it] = await ctx.tx.select({ itemType: items.itemType, attributes: items.attributes, paperTypeId: items.paperTypeId }).from(items).where(eq(items.id, line.itemId)).limit(1);
    const attrs = (it?.attributes ?? {}) as { gsm?: number; widthIn?: number; lengthIn?: number };
    if (it?.itemType !== 'paper' || !it.paperTypeId) return { paperTypeName: null as string | null, papers: [] as OtherPaper[] };
    const [type] = (await ctx.tx.execute<{ name: string }>(sql`select name from paper_types where id = ${it.paperTypeId}`)).rows;
    const rows = await ctx.tx.select({ id: items.id, name: items.name, code: items.code, uom: items.stockUom, attributes: items.attributes }).from(items)
      .where(and(eq(items.itemType, 'paper'), eq(items.status, 1), eq(items.hasVariants, false), eq(items.paperTypeId, it.paperTypeId), sql`${items.id} <> ${line.itemId}`,
        // A customer's own paper (0373): offered only to that customer's job
        sql`(${items.ownerClientId} is null or ${items.ownerClientId} in (select c.client_id from material_requisitions m join work_orders w on w.id = m.job_doc_id join orders_received c on c.id = w.order_id where m.id = ${mr.id}))`));
    if (!rows.length) return { paperTypeName: type?.name ?? null, papers: [] as OtherPaper[] };
    const alloc = await this.reservations.allocations(ctx, rows.map((r) => r.id), [mr.plantId]);
    const mine = new Map(mr.lines.filter((l) => l.alternativeOf === lineId).map((l) => [l.itemId, l]));
    const area = (a: { widthIn?: number | null; lengthIn?: number | null }) => (Number(a.widthIn) || 0) * (Number(a.lengthIn) || 0);
    const papers: OtherPaper[] = rows.map((r) => {
      const a = (r.attributes ?? {}) as { gsm?: number; widthIn?: number; lengthIn?: number; mill?: string };
      const got = alloc.get(`${r.id}|${mr.plantId}`);
      const own = mine.get(r.id);
      const free = round3((got?.free ?? 0) + (own ? got?.reserved.get(own.id) ?? 0 : 0));
      return {
        itemId: r.id, code: r.code, name: r.name, uom: r.uom, gsm: a.gsm ?? null, widthIn: a.widthIn ?? null, lengthIn: a.lengthIn ?? null, mill: a.mill ?? null,
        inStore: round3(got?.onHand ?? 0), freeToTake: free, taken: own ? own.quantity : 0, lineId: own?.id ?? null,
      };
    }).filter((p) => p.freeToTake > 0 || p.taken > 0)
      .sort((x, y) => Math.abs((x.gsm ?? 0) - (attrs.gsm ?? 0)) - Math.abs((y.gsm ?? 0) - (attrs.gsm ?? 0))
        || Math.abs(area(x) - area(attrs)) - Math.abs(area(y) - area(attrs)) || x.name.localeCompare(y.name));
    return { paperTypeName: type?.name ?? null, papers };
  }

  async setStockChoice(ctx: Ctx, actor: Principal, mrId: string, lineId: string, input: { approvedQty?: unknown; fromStock?: unknown; buy?: unknown; lots?: { storageLocationId: string; batch?: string | null; quantity: unknown }[] | null; reasonId?: string | null; note?: string | null; reason?: string | null; alternatives?: { itemId: string; quantity: unknown }[] | null; altReasonId?: string | null; altNote?: string | null }) {
    const mr = await this.get(ctx, mrId);
    assertCan(actor, APPROVE, { companyId: mr.companyId, plantId: mr.plantId }, `choose the stock of ${mr.number}`);
    if (!['pending_approval', 'under_review', 'approved'].includes(mr.status)) throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: its stock is chosen while it is reviewed or approved`, 409);
    if (!reservesStock(mr.mrType as MrType)) throw new DomainError(`${mr.number} buys for stock: it holds nothing, so there is no stock to choose`, 422);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    if (line.alternativeOf) throw new DomainError(`${line.itemName} is taken instead of another line's paper: choose it on that line (Stock ▸)`, 409);
    if (line.decision === 'rejected') throw new DomainError(`${line.itemName} is rejected: nothing to choose`, 409);
    const num = (v: unknown) => (typeof v === 'string' && v.trim() ? Number(v) : v);
    const units = await unitsOf(ctx);
    const unit = units.of(line.uom);
    const at = `${line.itemName}`;
    const existing = mr.lines.filter((l) => l.alternativeOf === lineId);
    const altBefore = round3(existing.reduce((t, l) => t + (l.decision === 'approved' ? (l.approvedQty ?? l.quantity) : l.quantity), 0));
    // 1. What is approved for the job in all (owner 2026-11-23: approve 800 of the 1000 asked, enough for the job), this
    // paper and the other papers taken for it together: more than 0, never more than asked, never less than issued
    const decided = line.decision === 'approved' ? (line.approvedQty ?? line.quantity) : (line.reviewQty ?? line.quantity);
    const decidedTotal = round3(decided + altBefore);
    const rawApproved = input.approvedQty === undefined || input.approvedQty === null || input.approvedQty === '' ? decidedTotal : num(input.approvedQty);
    if (!(typeof rawApproved === 'number' && Number.isFinite(rawApproved) && rawApproved > 0)) throw new DomainError(`${at}: the quantity to approve is a number more than 0 (to approve none of it, reject it)`, 422);
    const approvedQty = round3(rawApproved);
    units.assertQuantity(approvedQty, unit, `${at}: the quantity to approve`);
    if (approvedQty > line.quantity + 1e-9) throw new DomainError(`${at}: no more than the ${round3(line.quantity)} ${line.uom} asked can be approved (for more, change the MR or raise a supplementary MR)`, 422);
    // 2. The other papers taken (same Paper Type, owner 2026-11-23): each one of the list, no more than is free to take of it
    const others = await this.otherPapers(ctx, mr, lineId);
    const givenAlts = input.alternatives === undefined || input.alternatives === null
      ? existing.map((l) => ({ itemId: l.itemId, quantity: l.decision === 'approved' ? (l.approvedQty ?? l.quantity) : l.quantity }))
      : input.alternatives;
    if (!Array.isArray(givenAlts)) throw new DomainError(`${at}: the other papers are a list`, 422);
    const alts: { itemId: string; quantity: number; name: string; uom: string; lineId: string | null }[] = [];
    for (const [i, g] of givenAlts.entries()) {
      const q = num(g?.quantity);
      if (q === undefined || q === null || q === '' || q === 0) continue;
      const paper = others.papers.find((p) => p.itemId === g?.itemId);
      if (!paper) throw new DomainError(`Other paper ${i + 1}: not a ${others.paperTypeName ?? 'paper of this Paper Type'} with stock at this plant (reload the stock)`, 422);
      if (alts.some((a) => a.itemId === paper.itemId)) throw new DomainError(`${paper.name} is taken twice`, 422);
      if (!(typeof q === 'number' && Number.isFinite(q) && q > 0)) throw new DomainError(`${paper.name}: a quantity more than 0`, 422);
      const quantity = round3(q);
      units.assertQuantity(quantity, units.of(paper.uom), paper.name);
      if (quantity > paper.freeToTake + 1e-9) throw new DomainError(`${paper.name}: only ${paper.freeToTake} ${paper.uom} is free to take now, not ${quantity}`, 409);
      const had = existing.find((l) => l.itemId === paper.itemId);
      if (had && had.issuedQty > quantity + 1e-9) throw new DomainError(`${paper.name}: ${had.issuedQty} ${paper.uom} is issued already: no less than that`, 409);
      alts.push({ itemId: paper.itemId, quantity, name: paper.name, uom: paper.uom, lineId: had?.id ?? null });
    }
    const altTotal = round3(alts.reduce((t, a) => t + a.quantity, 0));
    // A taken paper given up: never once issued or bought for it
    const dropped = existing.filter((l) => !alts.some((a) => a.itemId === l.itemId));
    const allFigures = await this.figures(ctx, mrId);
    for (const d of dropped) {
      const f = allFigures.find((x) => x.lineId === d.id)?.figures;
      if (d.issuedQty > 0 || (f?.inRfq ?? 0) + (f?.onOrder ?? 0) > 0) throw new DomainError(`${d.itemName} is issued or being bought for this job already: it can't be given up`, 409);
    }
    // This paper's own part: what is approved less what the other papers give
    const ownQty = round3(approvedQty - altTotal);
    if (ownQty < -1e-9) throw new DomainError(`${at}: the other papers come to ${altTotal} ${line.uom}, more than the ${approvedQty} ${line.uom} approved`, 422);
    const figures = allFigures.find((x) => x.lineId === lineId)?.figures;
    const received = (await this.procurement.received(ctx, [lineId])).get(lineId) ?? 0;
    const buying = round3((figures?.inRfq ?? 0) + (figures?.onOrder ?? 0));
    const done = round3(line.issuedQty + line.reorderedQty);
    if (ownQty < done - 1e-9) throw new DomainError(`${at}: ${done} ${line.uom} of it is issued already: the other papers can cover only the rest`, 422);
    const toIssue = round3(Math.max(0, ownQty - done));
    // 3. From stock and Buy: this paper's own part, split
    const rawStock = input.fromStock === undefined || input.fromStock === null || input.fromStock === '' ? null : num(input.fromStock);
    const rawBuy = input.buy === undefined || input.buy === null || input.buy === '' ? null : num(input.buy);
    if (rawStock === null && rawBuy === null) throw new DomainError(`${at}: say how much comes from stock (the rest is bought)`, 422);
    if (rawStock !== null && !(typeof rawStock === 'number' && Number.isFinite(rawStock) && rawStock >= 0)) throw new DomainError(`${at}: how much comes from stock is a number, 0 or more`, 422);
    if (rawBuy !== null && !(typeof rawBuy === 'number' && Number.isFinite(rawBuy) && rawBuy >= 0)) throw new DomainError(`${at}: how much is bought is a number, 0 or more`, 422);
    const fromStock = round3(rawStock !== null ? rawStock as number : toIssue - (rawBuy as number));
    const buy = round3(rawBuy !== null ? rawBuy as number : toIssue - fromStock);
    if (fromStock < -1e-9) throw new DomainError(`${at}: ${buy} ${line.uom} to buy is more than the ${toIssue} ${line.uom} it still needs`, 422);
    if (buy < -1e-9) throw new DomainError(`${at}: ${fromStock} ${line.uom} from stock is more than the ${toIssue} ${line.uom} it still needs`, 422);
    if (Math.abs(fromStock + buy - toIssue) > 1e-6) {
      throw new DomainError(`${at}: from stock ${fromStock} + ${altTotal ? `other papers ${altTotal} + ` : ''}buy ${buy} must come to the ${round3(toIssue + altTotal)} ${line.uom} it still needs at ${approvedQty} ${line.uom} approved`, 422);
    }
    units.assertQuantity(fromStock, unit, `${at}: from stock`);
    const a = await this.reservations.allocation(ctx, line.itemId, mr.plantId);
    const freeToTake = round3(a.free + (a.reserved.get(lineId) ?? 0));
    if (fromStock > freeToTake + 1e-9) throw new DomainError(`${at}: only ${freeToTake} ${line.uom} is free to take from stock now, not ${fromStock}: buy the rest`, 409);
    // 4. Buy: never less than what is in an RFQ or on order for it already (undo that RFQ to buy less)
    if (buy < buying - 1e-9) throw new DomainError(`${at}: ${buying} ${line.uom} is in an RFQ or on order for it already: buy at least that (undo the RFQ to buy less)`, 409);
    // 5. Why: less than asked (Approved less than asked), another paper (Other paper used)
    const why = async (kind: 'mr_cut' | 'paper_alternative', reasonId: unknown, noteIn: unknown, what: string) => {
      const reasons = await activeReasonsOf(ctx, kind);
      const chosen = reasons.find((r) => r.code === String(reasonId ?? '').toLowerCase());
      const note = typeof noteIn === 'string' ? noteIn.trim() : '';
      if (!chosen) throw new DomainError(`${at}: say why ${what} (${reasons.map((r) => r.label).join(', ') || `Master › Reasons › ${kind === 'mr_cut' ? 'Approved less than asked' : 'Other paper used'}`})`, 422);
      if (chosen.needsNote && note.length < 3) throw new DomainError(`${at}: "${chosen.label}" needs a note`, 422);
      return chosen.needsNote ? note : note ? `${chosen.label}: ${note}` : chosen.label;
    };
    const cutWhy = approvedQty < line.quantity - 1e-9 ? await why('mr_cut', input.reasonId, input.note, `${approvedQty} of the ${round3(line.quantity)} ${line.uom} asked is approved`) : null;
    const altWhy = altTotal > 0 ? await why('paper_alternative', input.altReasonId, input.altNote, 'another paper is used') : null;
    const altWords = alts.length ? `${alts.map((x) => `${x.name} ${x.quantity} ${x.uom}`).join(', ')} instead${altWhy ? ` (${altWhy})` : ''}` : null;
    const reasonText = [cutWhy, altWords].filter(Boolean).join('; ') || null;
    if (line.decision === 'approved' && Math.abs(approvedQty - decidedTotal) > 1e-9) {
      throw new DomainError(`${at} is approved for ${decidedTotal} ${line.uom} already: change that with Edit decisions, then its stock here`, 409);
    }
    if (line.decision === 'approved' && Math.abs(altTotal - altBefore) > 1e-9) {
      throw new DomainError(`${at} is approved already: the other papers are chosen before it is approved`, 409);
    }
    const buyQty = buy <= 1e-9 ? null : round3(received + buy);
    const reviewQty = line.decision === 'approved' || Math.abs(ownQty - line.quantity) < 1e-9 ? null : ownQty;
    const was = stockCapOf(toIssue, line.buyQty, received);
    const lots = await this.checkedLots(mr.plantId, line, fromStock, input.lots ?? [], ctx);
    const before = (await this.reservations.chosenLotsOf(ctx, [lineId])).get(lineId) ?? [];
    const sameLots = before.length === lots.length && before.every((b, i) => b.storageLocationId === lots[i].storageLocationId && b.batch === lots[i].batch && Math.abs(b.quantity - lots[i].quantity) < 1e-9);
    const sameQty = (line.reviewQty ?? null) === reviewQty;
    const sameAlts = dropped.length === 0 && alts.every((x) => { const h = existing.find((l) => l.itemId === x.itemId); return h && Math.abs(h.quantity - x.quantity) < 1e-9; });
    const result = { lineId, approvedQty, ownQty, fromStock, buy, lots, alternatives: alts.map(({ itemId, quantity, name }) => ({ itemId, quantity, name })), reason: reasonText };
    if ((was ?? toIssue) === fromStock && (line.buyQty === null) === (buyQty === null) && sameLots && sameQty && sameAlts) return result;
    await ctx.tx.update(mrLines).set({ buyQty: buyQty === null ? null : String(buyQty), reviewQty: reviewQty === null ? null : String(reviewQty) }).where(eq(mrLines.id, lineId));
    await ctx.tx.delete(mrLineLots).where(eq(mrLineLots.lineId, lineId));
    if (lots.length) await ctx.tx.insert(mrLineLots).values(lots.map((l, i) => ({ tenantId: ctx.tenantId, lineId, seq: i + 1, storageLocationId: l.storageLocationId, batch: l.batch, quantity: String(l.quantity), createdBy: ctx.userId })));
    // The other papers' own lines: each linked to this line, following its decision (pending until it is decided)
    for (const d of dropped) await ctx.tx.delete(mrLines).where(eq(mrLines.id, d.id));
    let lineNo = mr.lines.reduce((t, l) => Math.max(t, l.lineNo), 0);
    for (const x of alts) {
      if (x.lineId) {
        // Another quantity of it: signed again
        const same = Math.abs((existing.find((l) => l.id === x.lineId)?.quantity ?? 0) - x.quantity) < 1e-9;
        await ctx.tx.update(mrLines).set({ quantity: String(x.quantity), entryQuantity: String(x.quantity), entryUom: x.uom, ...(same ? {} : { substituteBy: actor.userId, substituteOkBy: null, substituteOkAt: null, substituteNote: null }) }).where(eq(mrLines.id, x.lineId));
        continue;
      }
      lineNo += 1;
      await ctx.tx.insert(mrLines).values({
        tenantId: ctx.tenantId, mrId, lineNo, itemId: x.itemId, specification: `Instead of ${line.itemName}`.slice(0, 200), quantity: String(x.quantity), entryQuantity: String(x.quantity), entryUom: x.uom,
        decision: 'pending', alternativeOf: lineId, substituteBy: actor.userId,
      });
    }
    await this.audit.record(ctx, {
      docType: MR, docId: mrId, action: 'update', reason: reasonText ?? (typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : null),
      changes: [
        ...(sameQty ? [] : [{ field: `line ${line.lineNo} ${line.itemName}: to approve`, from: `${round3((line.reviewQty ?? line.quantity) + altBefore)} ${line.uom}`, to: `${approvedQty} of ${round3(line.quantity)} ${line.uom} asked` }]),
        ...(sameAlts ? [] : [{ field: `line ${line.lineNo} ${line.itemName}: other papers`, from: existing.map((l) => `${l.itemName} ${l.quantity}`).join(', ') || 'none', to: alts.map((x) => `${x.name} ${x.quantity}`).join(', ') || 'none' }]),
        { field: `line ${line.lineNo} ${line.itemName}: from stock`, from: `${round3(was ?? toIssue)} ${line.uom}`, to: `${fromStock} ${line.uom}, ${buy} ${line.uom} bought` },
        ...(sameLots ? [] : [{ field: `line ${line.lineNo} ${line.itemName}: lots`, from: before.map((b) => `${b.batch || 'no batch'} ${b.quantity}`).join(', ') || 'oldest first', to: lots.map((l) => `${l.batch || 'no batch'} ${l.quantity}`).join(', ') || 'oldest first' }]),
      ],
    });
    return result;
  }

  /** The lots a reviewer chose: each a usable lot of the item at the plant, not more than it has, all of them what comes from stock */
  private async checkedLots(plantId: string, line: { itemId: string; itemName: string; uom: string }, fromStock: number, given: { storageLocationId: string; batch?: string | null; quantity: unknown }[], ctx: Ctx) {
    if (!Array.isArray(given) || !given.length) return [];
    const usable = (await this.reservations.usableLots(ctx, [line.itemId], [plantId])).get(`${line.itemId}|${plantId}`) ?? [];
    const seen = new Set<string>();
    const lots = given.map((g, i) => {
      const batch = g.batch ?? '';
      const lot = usable.find((u) => u.storageLocationId === g.storageLocationId && u.batch === batch);
      if (!lot) throw new DomainError(`Lot ${i + 1}: not usable stock of ${line.itemName} at this plant (reload the stock)`, 422);
      const key = `${g.storageLocationId}|${batch}`;
      if (seen.has(key)) throw new DomainError(`Lot ${batch || lot.locationName} is chosen twice`, 422);
      seen.add(key);
      const q = typeof g.quantity === 'string' && g.quantity.trim() ? Number(g.quantity) : g.quantity;
      if (!(typeof q === 'number' && Number.isFinite(q) && q > 0)) throw new DomainError(`Lot ${batch || lot.locationName}: a quantity more than 0`, 422);
      if (q > lot.quantity + 1e-9) throw new DomainError(`Lot ${batch || lot.locationName} has ${round3(lot.quantity)} ${line.uom}, not ${round3(q)}`, 422);
      return { storageLocationId: g.storageLocationId, batch, quantity: round3(q) };
    });
    const total = round3(lots.reduce((t, l) => t + l.quantity, 0));
    if (Math.abs(total - fromStock) > 1e-6) throw new DomainError(`The lots chosen come to ${total} ${line.uom}, but ${fromStock} ${line.uom} comes from stock: make them the same`, 422);
    return lots;
  }

  /**
   * Another paper signed for (owner 2027-01-01): whoever may sign says how it was agreed (the customer, the press); until
   * then it is not issued. Who chose it signs only with the right to sign their own
   */
  async signSubstitute(ctx: Ctx, actor: Principal, mrId: string, lineId: string, note: unknown) {
    const mr = await this.get(ctx, mrId);
    const org = { companyId: mr.companyId, plantId: mr.plantId };
    assertCan(actor, SUBSTITUTE, org, `sign for another paper on ${mr.number}`);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line?.alternativeOf) throw new DomainError('That line is not another paper used instead', 422);
    if (line.substituteOkAt) throw new DomainError(`${line.itemName} is signed already`, 409);
    if (line.substituteBy === actor.userId && !can(actor, `${SUBSTITUTE}_own`, org)) throw new DomainError(`You chose ${line.itemName}: someone else signs for it`, 403);
    const said = typeof note === 'string' ? note.trim() : '';
    if (said.length < 5) throw new DomainError('Say how it was agreed (at least 5 characters)', 422);
    await ctx.tx.update(mrLines).set({ substituteOkBy: actor.userId, substituteOkAt: new Date(), substituteNote: said.slice(0, 500) }).where(eq(mrLines.id, lineId));
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', reason: said.slice(0, 500), changes: [{ field: `line ${line.lineNo} ${line.itemName}: used instead`, from: 'not signed', to: 'signed' }] });
    return this.get(ctx, mrId);
  }

  async submit(ctx: Ctx, mrId: string) {
    await this.assertNotDemand(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    assertNoRepeatedLine(mr.lines);
    await ctx.tx.update(mrLines).set({
      decision: 'pending', approvedQty: null, reviewQty: null, decisionReason: null, decidedBy: null, decidedAt: null, heldSince: null, atReview: null, sentForRfqAt: null, rejectionAcceptedBy: null, rejectionAcceptedAt: null,
    }).where(eq(mrLines.mrId, mrId));
    await ctx.tx.update(materialRequisitions).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(materialRequisitions.id, mrId));
    await this.workflow.submit(ctx, { docId: mrId, amount: null });
    // After the lifecycle's own refusal (it may not be submitted now), in the same transaction
    await this.checkJob(ctx, { stage: 'submit', mrId, mrType: mr.mrType as MrType, plantId: mr.plantId, jobDocId: mr.jobDocId, lines: mr.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })), purposeCategory: mr.purposeCategory });
    return this.get(ctx, mr.id);
  }

  /**
   * The reviewer's decisions, line by line (at the last approval step; an MR with held lines afterwards). The MR
   * follows: a line approved → approved; only holds → under review; all rejected → rejected. Each decided line keeps
   * the figures it was decided on: an approved or rejected line its figures with the decision made (approved less: to
   * buy only for that), a held line the need it was held on (the current app). The review's note, kept as its change
   * document's reason, is the current app's: the reviewer's own comment, then what was approved for less, held and
   * rejected (reviewNote)
   */
  async review(ctx: Ctx, actor: Principal, mrId: string, decisions: ReviewDecision[], comment?: unknown) {
    await this.assertNotDemand(ctx, mrId);
    const text = optionalText(comment, 'The comment', 2000);
    // The MR, then its items' holds: an approval changes them, so it waits for (and holds back) any posting of its items
    await this.lock(ctx, mrId);
    await this.lockHoldsOf(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    // What its lines hold before the decisions (the hold history, owner 2026-11-17)
    await this.holds.touchMrs(ctx, [mrId], { kind: 'approved', act: `Approved ${mr.number}`, by: { id: mrId, label: mr.number as string } });
    let requestId: string | null = null;
    if (mr.status === 'pending_approval' || mr.status === 'under_review') {
      const [request] = await ctx.tx.select({ id: approvalRequests.id, steps: approvalRequests.steps, currentStep: approvalRequests.currentStep })
        .from(approvalRequests).where(and(eq(approvalRequests.docId, mrId), eq(approvalRequests.status, 'pending'))).limit(1);
      if (!request) throw new DomainError(`${mr.number} has no approval waiting`, 409);
      const steps = request.steps as { label: string }[];
      if (request.currentStep < steps.length - 1) {
        throw new DomainError(`${mr.number} is at approval step ${request.currentStep + 1} of ${steps.length} (${steps[request.currentStep].label}): that step approves or rejects the whole MR`, 409);
      }
      await this.workflow.assertMayDecide(ctx, actor, request.id);
      requestId = request.id;
    } else if (mr.status === 'approved') {
      const org = { companyId: mr.companyId, plantId: mr.plantId };
      assertCan(actor, APPROVE, org, `decide held lines of ${mr.number}`);
      if (mr.requestedBy === actor.userId && !can(actor, `${APPROVE}_own`, org)) throw new DomainError(`${mr.number} is your own: deciding it needs the right ${APPROVE}_own`, 403);
    } else {
      throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: nothing to review`, 409);
    }

    const chosen = checkReview(mr.lines, withAlternatives(mr.lines, decisions || []));
    if (chosen.size === 0) throw new DomainError('Nothing to decide', 422);
    // The reviewer chose how much comes from stock (owner 2026-11-19): approved only while that much is still free
    await this.assertChosenStock(ctx, mr, [...chosen].filter(([, d]) => d.decision === 'approve').map(([lineId, d]) => ({ lineId, quantity: d.quantity ?? null })));
    const figures = await this.figures(ctx, mrId);
    // The item's projected stock without this MR, frozen with every decision (point in time, owner decision 2026-10-26)
    const projections = await this.projected.projectedFor(ctx, mr.companyId, mr.lines.map((l) => l.itemId), { excludeMrId: mrId });
    const projection = (itemId: string) => {
      const p = projections.get(itemId);
      return p ? { projected: p.projected, projection: figuresOf(p) } : {};
    };
    const at = new Date();
    const changes = [];
    const after = new Map(mr.lines.map((l) => [l.id, l.decision as LineDecision]));
    for (const [lineId, d] of chosen) {
      const line = mr.lines.find((l) => l.id === lineId) as (typeof mr.lines)[number];
      const f = figures.find((x) => x.lineId === lineId)?.figures;
      const decision: LineDecision = d.decision === 'approve' ? 'approved' : d.decision === 'hold' ? 'held' : 'rejected';
      const approvedQty = decision === 'approved' ? (d.quantity ?? line.quantity) : null;
      await ctx.tx.update(mrLines).set({
        decision, approvedQty: approvedQty === null ? null : String(approvedQty), reviewQty: null,
        decisionReason: approvedQty !== null && approvedQty < line.quantity - 1e-9 && d.reason?.trim() ? `${APPROVED_LESS} ${d.reason.trim()}` : d.reason?.trim() || null, decidedBy: actor.userId,
        // Held from the first approval on, kept when approved again (owner 2026-11-17); held or rejected, it holds nothing
        heldSince: decision === 'approved' ? sql`coalesce(${mrLines.heldSince}, ${at.toISOString()}::timestamptz)` : null,
        decidedAt: at, atReview: decision === 'held' ? { available: f?.available ?? 0, toRfq: f?.toRfq ?? 0, at: at.toISOString(), ...projection(line.itemId) } : null,
      }).where(eq(mrLines.id, lineId));
      after.set(lineId, decision);
      changes.push({ field: `line ${line.lineNo}`, from: line.decision, to: approvedQty !== null && approvedQty !== line.quantity ? `approved ${approvedQty} of ${line.quantity}` : decision });
    }
    // The figures with the decisions made, for the approved and rejected lines
    const decided = [...chosen].filter(([, d]) => d.decision !== 'hold').map(([lineId]) => lineId);
    if (decided.length) {
      const now = await this.figures(ctx, mrId);
      for (const lineId of decided) {
        const f = now.find((x) => x.lineId === lineId)?.figures;
        const itemId = (mr.lines.find((l) => l.id === lineId) as (typeof mr.lines)[number]).itemId;
        await ctx.tx.update(mrLines).set({ atReview: { available: f?.available ?? 0, toRfq: f?.toRfq ?? 0, at: at.toISOString(), ...projection(itemId) } }).where(eq(mrLines.id, lineId));
      }
    }
    const note = reviewNote(mr.lines, chosen, text);
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', changes, reason: note });

    const outcome = mrOutcome([...after.values()]);
    // As the current app: the approval keeps the reviewer's own comment, a rejection the whole note
    if (requestId && outcome === 'approved') await this.workflow.decide(ctx, actor, { requestId, decision: 'approve', comment: text ?? undefined });
    else if (requestId && outcome === 'rejected') await this.workflow.decide(ctx, actor, { requestId, decision: 'reject', comment: note || 'All lines rejected' });
    else if (requestId && outcome === 'under_review' && mr.status === 'pending_approval') await this.docs.transition(ctx, { id: mrId, action: 'hold' });
    else if (!requestId && mr.status === 'approved' && outcome === 'rejected') {
      // An approved MR whose every item is now rejected (the only item sent back by the buyer, then rejected) while
      // nothing was bought or issued for it: the approval is withdrawn and it goes back to the requester as a first
      // review's rejection does (Rejected; edited and submitted again), the current app's rule (forward-back ladder)
      const now = await this.figures(ctx, mrId);
      const bought = mr.lines.some((l) => l.issuedQty > 0) || now.some((x) => x.figures.inRfq + x.figures.onOrder + x.figures.received > 0);
      if (!bought) await this.docs.transition(ctx, { id: mrId, action: 'withdraw_approval', reason: note || 'Every item rejected' });
    }
    return this.get(ctx, mrId);
  }

  /** The approver sends approved lines to buying; lines that stock already covers are not sent */
  async sendForRfq(ctx: Ctx, actor: Principal, mrId: string, lineIds?: string[]) {
    const mr = await this.get(ctx, mrId);
    if (mr.status !== 'approved') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: only an approved MR goes to buying`, 409);
    assertCan(actor, APPROVE, { companyId: mr.companyId, plantId: mr.plantId }, `send ${mr.number} for RFQ`);
    const figures = await this.figures(ctx, mrId);
    const candidates = mr.lines.filter((l) => l.decision === 'approved' && !l.sentForRfqAt && (!lineIds || lineIds.includes(l.id)));
    const toSend = candidates.filter((l) => (figures.find((f) => f.lineId === l.id)?.figures.toRfq ?? 0) > 0);
    if (!toSend.length) throw new DomainError(`Nothing to buy on ${mr.number}: ${candidates.length ? 'stock or a purchase coming covers the approved lines' : 'no approved line is waiting to be sent'}`, 409);
    await ctx.tx.update(mrLines).set({ sentForRfqAt: new Date() }).where(inArray(mrLines.id, toSend.map((l) => l.id)));
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', changes: toSend.map((l) => ({ field: `line ${l.lineNo}`, from: 'approved', to: 'sent for RFQ' })) });
    return this.get(ctx, mrId);
  }

  /**
   * The requester accepts rejected lines (the current app's "Accept rejection", 2026-10-23): on an approved, open MR,
   * a rejected line not accepted yet stops waiting for them. It needs nothing either way and is never decided or
   * bought again on this MR; what is still needed is raised on a new MR. Its change history says who and when
   */
  async acceptRejection(ctx: Ctx, mrId: string, lineIds: unknown) {
    const mr = await this.get(ctx, mrId);
    const lines = checkAcceptRejection(mr, lineIds);
    const at = new Date();
    await ctx.tx.update(mrLines).set({ rejectionAcceptedBy: ctx.userId, rejectionAcceptedAt: at }).where(inArray(mrLines.id, lines.map((l) => l.id)));
    await this.audit.record(ctx, {
      docType: MR, docId: mrId, action: 'update', changes: lines.map((l) => ({ field: `line ${l.lineNo}`, from: 'rejected', to: 'rejection accepted' })),
      reason: `Rejection accepted: ${lines.map((l) => l.itemName).join(', ')}`,
    });
    // The last answer a job's MR waited for: fulfilled when all it approved is issued
    return mr.mrType === 'job' ? this.fulfilIfDone(ctx, mrId) : this.get(ctx, mrId);
  }

  /**
   * Cancelled with a reason: a draft or rejected MR, or an approved one while nothing is issued to it and no RFQ or
   * PO for it is open (its reservations go to the next job; stock issued: close it instead)
   */
  /**
   * The approved lines of an MR chosen for a step back (undo send, send back): every one of them in no open RFQ or PO
   * (the refusal names the document to cancel first, the current app's assertNotBeingBought)
   */
  private async backStep(ctx: Ctx, mrId: string, lineIds: string[] | undefined, hint: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
    const mr = await this.get(ctx, mrId);
    if (mr.status !== 'approved') throw new DomainError(`${mr.number} is not approved and open.`, 422);
    const ids = Array.isArray(lineIds) ? lineIds : [];
    const lines = mr.lines.filter((l) => ids.includes(l.id));
    if (!lines.length) throw new DomainError('Choose the item to take back.', 422);
    const busy = await this.procurement.buyingDocs(ctx, lines.map((l) => l.id));
    for (const l of lines) {
      const docs = busy.get(l.id);
      if (docs?.length) throw new DomainError(`"${l.itemName}" is in ${docs.join(', ')}. ${hint}`, 422);
    }
    return { mr, lines };
  }

  /**
   * The approver takes back Send for RFQ (the current app's Undo send) while no RFQ or PO buys the line: it waits on
   * Review again (approved, not sent); materialRequisition_approve
   */
  async undoSend(ctx: Ctx, actor: Principal, mrId: string, lineIds?: string[]) {
    const { mr, lines } = await this.backStep(ctx, mrId, lineIds, 'Cancel that first.');
    assertCan(actor, APPROVE, { companyId: mr.companyId, plantId: mr.plantId }, `take back a send of ${mr.number}`);
    for (const l of lines) {
      if (l.decision !== 'approved' || !l.sentForRfqAt) throw new DomainError(`"${l.itemName}" is not sent for RFQ, so there is nothing to take back.`, 422);
    }
    await ctx.tx.update(mrLines).set({ sentForRfqAt: null }).where(inArray(mrLines.id, lines.map((l) => l.id)));
    await this.audit.record(ctx, {
      docType: MR, docId: mrId, action: 'update', reason: `Taken back from the RFQ list: ${lines.map((l) => l.itemName).join(', ')}`,
      changes: lines.map((l) => ({ field: `line ${l.lineNo} sent for RFQ`, from: l.sentForRfqAt, to: null })),
    });
    return this.get(ctx, mrId);
  }

  /**
   * The buyer sends approved lines back to Review (the current app's Send back, with a reason of 5 characters at
   * least) while no RFQ or PO buys them: each line waits for the approver's decision again (pending, its earlier
   * approval and its reason in the change documents), not sent for RFQ; rfq_create or rfq_send (the buyer's)
   */
  async sendBack(ctx: Ctx, actor: Principal, mrId: string, input: { lineIds?: string[]; reason?: string }) {
    await this.assertNotDemand(ctx, mrId);
    const why = String(input.reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason for sending it back (at least ${MIN_REASON} characters).`, 422);
    const { mr, lines } = await this.backStep(ctx, mrId, input.lineIds, 'Cancel that first, then send it back.');
    await this.jobAllows(ctx, mr, 'sent back');
    const org = { companyId: mr.companyId, plantId: mr.plantId };
    if (!can(actor, 'rfq_create', org) && !can(actor, 'rfq_send', org)) assertCan(actor, 'rfq_create', org, `send ${mr.number} back to Review`);
    for (const l of lines) {
      if (l.decision !== 'approved' || !l.sentForRfqAt) throw new DomainError(`Nothing of ${mr.number} is waiting to buy: it may be in Review already.`, 422);
    }
    // Its lines back to pending hold nothing (the hold history, owner 2026-11-17)
    await this.holds.touchMrs(ctx, [mrId], { kind: 'approved', act: `Sent ${mr.number} back to Review`, lineIds: lines.map((l) => l.id), mrIds: undefined, by: { id: mrId, label: mr.number as string }, reason: why });
    await ctx.tx.update(mrLines).set({ decision: 'pending', approvedQty: null, reviewQty: null, decisionReason: `Sent back by the buyer: ${why}`, sentForRfqAt: null, atReview: null })
      .where(inArray(mrLines.id, lines.map((l) => l.id)));
    await this.audit.record(ctx, {
      docType: MR, docId: mrId, action: 'update', reason: `Sent back to Review: ${lines.map((l) => l.itemName).join(', ')} (${why})`,
      changes: lines.flatMap((l) => [{ field: `line ${l.lineNo} decision`, from: l.decision, to: 'pending' }, { field: `line ${l.lineNo} sent for RFQ`, from: l.sentForRfqAt, to: null }]),
    });
    return this.get(ctx, mrId);
  }

  /**
   * The requester resubmits rejected lines of an approved MR (the current app's Resubmit on "Rejected items"), each
   * with a new quantity in its own unit (or as it was): the line waits for the approver's decision again (pending; the
   * rejection's reason kept in its change documents and the line's reason), its frozen review figures cleared. Only
   * a rejection not accepted yet; materialRequisition_update at the MR's plant
   */
  async resubmitRejected(ctx: Ctx, actor: Principal, mrId: string, lines: { lineId: string; quantity?: number | null }[]) {
    await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
    const mr = await this.get(ctx, mrId);
    assertCan(actor, 'materialRequisition_update', { companyId: mr.companyId, plantId: mr.plantId }, `resubmit lines of ${mr.number}`);
    if (mr.status !== 'approved') {
      throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: rejected items are resubmitted on an approved, open MR (a fully rejected MR is edited and submitted again).`, 422);
    }
    if (!lines.length) throw new DomainError('Choose Resubmit or Accept rejection for at least one rejected item.', 422);
    const seen = new Set<string>();
    const changes = [];
    for (const r of lines) {
      const line = mr.lines.find((l) => l.id === r.lineId);
      if (!line) throw new DomainError(`An item is no longer on ${mr.number}. Reload the MR.`, 422);
      if (seen.has(line.id)) throw new DomainError(`"${line.itemName}" was given twice.`, 422);
      seen.add(line.id);
      if (!line.rejectionOpen) throw new DomainError(`"${line.itemName}" is not a rejected item waiting for you.`, 422);
      const entry = r.quantity === undefined || r.quantity === null ? line.entryQuantity : r.quantity;
      if (!(typeof entry === 'number' && Number.isFinite(entry) && entry > 0)) throw new DomainError(`"${line.itemName}": enter a quantity above 0 to resubmit it, or accept the rejection.`, 422);
      if (entry > MAX_LINE_QUANTITY) throw new DomainError(`"${line.itemName}": Quantity cannot be more than ${MAX_LINE_QUANTITY.toLocaleString('en-IN')}`, 422);
      const units = await unitsOf(ctx);
      units.assertQuantity(entry, line.entryUom, `"${line.itemName}"`);
      const quantity = units.round(await this.items.toStockUnits(ctx, line.itemId, entry, line.entryUom), line.uom);
      await ctx.tx.update(mrLines).set({
        decision: 'pending', quantity: String(quantity), entryQuantity: String(entry), approvedQty: null, atReview: null,
        decisionReason: `Resubmitted (rejected: ${line.decisionReason ?? 'no reason'})`,
      }).where(eq(mrLines.id, line.id));
      changes.push({ field: `line ${line.lineNo} decision`, from: 'rejected', to: 'pending' });
      // The rejection's reason, kept with the resubmit (the current app's rejectionLog: rejected (why) → resubmitted)
      changes.push({ field: `line ${line.lineNo} rejection reason`, from: line.decisionReason ?? null, to: null });
      if (quantity !== line.quantity) changes.push({ field: `line ${line.lineNo} quantity`, from: line.quantity, to: quantity });
    }
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', changes, reason: 'Rejected items resubmitted for review' });
    return this.get(ctx, mrId);
  }

  /**
   * Why each decided line of an approved MR keeps its decision (the current app's decision locks), or none: in an open
   * RFQ or PO, sent for RFQ, stock issued to it, a rejection the requester accepted
   */
  async decisionLocks(ctx: Ctx, mr: Awaited<ReturnType<MrService['get']>>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (mr.status !== 'approved') return out;
    const decided = mr.lines.filter((l) => l.decision === 'approved' || l.decision === 'rejected');
    const busy = await this.procurement.buyingDocs(ctx, decided.map((l) => l.id));
    for (const l of decided) {
      const docs = busy.get(l.id);
      if (docs?.length) out.set(l.id, `In ${docs.join(', ')}: cancel ${docs.length > 1 ? 'them' : 'it'} first`);
      else if (l.sentForRfqAt) out.set(l.id, 'Sent for RFQ: Undo send first, or the buyer sends it back');
      else if (l.issuedQty > 0) out.set(l.id, 'Stock is issued to it');
      else if (l.decision === 'rejected' && !l.rejectionOpen) out.set(l.id, 'Its rejection was accepted by the requester');
    }
    return out;
  }

  /**
   * Decisions changed on an approved MR (the current app's Edit decisions): an approved or rejected line decided again
   * (approve / approve less / hold / reject) while nothing holds it: not sent for RFQ, in no open RFQ or PO, nothing
   * issued, a rejection not accepted by the requester yet; held and pending lines as a review decides them. Each
   * through the review (its rights, own-work right, reasons, the figures frozen anew), the earlier decision in the
   * change documents
   */
  async changeDecisions(ctx: Ctx, actor: Principal, mrId: string, decisions: ReviewDecision[]) {
    await this.assertNotDemand(ctx, mrId);
    await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
    const mr = await this.get(ctx, mrId);
    await this.jobAllows(ctx, mr, 'changed');
    if (mr.status !== 'approved') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: decisions are changed on an approved, open MR.`, 422);
    const ids = (decisions || []).map((d) => d.lineId);
    const locks = await this.decisionLocks(ctx, mr);
    const locked = mr.lines.filter((l) => ids.includes(l.id) && locks.get(l.id)).map((l) => `"${l.itemName}": ${locks.get(l.id)}`);
    if (locked.length) throw new DomainError(`${locked.join('; ')}, then change its decision.`, 422);
    const reopened = mr.lines.filter((l) => ids.includes(l.id) && (l.decision === 'approved' || l.decision === 'rejected'));
    // What its lines hold before the decisions change (the hold history, owner 2026-11-17)
    await this.holds.touchMrs(ctx, [mrId], { kind: 'approved', act: `Changed the decisions on ${mr.number}`, by: { id: mrId, label: mr.number as string } });
    if (reopened.length) {
      // Open again for the review below, which decides them with its own checks (the earlier decision stays in the
      // change documents)
      await ctx.tx.update(mrLines).set({ decision: 'pending', approvedQty: null, reviewQty: null }).where(inArray(mrLines.id, reopened.map((l) => l.id)));
      await this.audit.record(ctx, {
        docType: MR, docId: mrId, action: 'update', reason: 'Decisions changed', changes: reopened.map((l) => ({ field: `line ${l.lineNo} decision`, from: l.decision, to: 'pending' })),
      });
    }
    const after = await this.review(ctx, actor, mrId, decisions);
    // One change document per line changed, with its own reason (the current app's "changed <item> from Approved to
    // On hold: <reason>"): what it was before this edit and what it is now
    const code = (l: { decision: string; approvedQty: number | null; quantity: number }) => (l.decision === 'approved' && l.approvedQty !== null && l.approvedQty !== l.quantity ? `approved ${l.approvedQty} of ${l.quantity}` : l.decision);
    for (const d of decisions || []) {
      const was = mr.lines.find((l) => l.id === d.lineId);
      const now = after.lines.find((l) => l.id === d.lineId);
      if (!was || !now || code(was) === code(now)) continue;
      await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', reason: d.reason?.trim() || null, changes: [{ field: `line ${was.lineNo} decision changed`, from: code(was), to: code(now) }] });
    }
    return after;
  }

  /**
   * A draft deleted (SAP deletion flag, lead decision 2026-10-31; the current app's Delete on its MR list): the MR is
   * kept and cancelled with the reason "Deleted while a draft", and flagged deleted with its change document (the
   * reason given, if any); the current screens no longer show it (compat). Only a draft
   */
  async deleteDraft(ctx: Ctx, mrId: string, reason?: string) {
    const before = await this.get(ctx, mrId);
    if (before.status !== 'draft') throw new DomainError(`${before.number} is ${before.status.replace(/_/g, ' ')}: only a draft is deleted (cancel it instead)`, 422);
    await this.cancel(ctx, mrId, 'Deleted while a draft');
    const at = new Date();
    await ctx.tx.update(materialRequisitions).set({ deletedAt: at, deletedBy: ctx.userId, updatedAt: at }).where(eq(materialRequisitions.id, mrId));
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'delete', changes: [{ field: 'deletedAt', from: null, to: at.toISOString() }], reason: reason?.trim() || 'Deleted while a draft' });
    return this.get(ctx, mrId);
  }

  async cancel(ctx: Ctx, mrId: string, given: string) {
    await this.assertNotDemand(ctx, mrId);
    await this.lock(ctx, mrId);
    const before = await this.get(ctx, mrId);
    // A draft is cancelled without a reason, as in the current app (only a submitted MR needs one)
    const reason = before.status === 'draft' && !given?.trim() ? 'Cancelled while a draft' : given;
    if (before.status === 'rejected') throw new DomainError(`${before.number} is rejected, so there is nothing to cancel: edit it and submit it again, or leave it rejected.`, 409);
    if (before.status === 'approved' && before.lines.some((l) => l.issuedQty > 0)) throw new DomainError(`${before.number} has stock issued to it: close it instead (what was issued stays issued)`, 409);
    await this.docs.transition(ctx, { id: mrId, action: 'cancel', reason });
    // Cancelled while it waited for its review: the approval request ends with it (no approver keeps it in the inbox)
    if (before.status === 'pending_approval' || before.status === 'under_review') await this.workflow.withdraw(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    if (mr.jobDocId) {
      const job = await this.docs.get(ctx, mr.jobDocId);
      await this.jobHooks.cancelled(ctx, job.docType, { mrId, mrNumber: mr.number, mrType: mr.mrType as MrType, jobDocId: mr.jobDocId, reason });
    }
    return mr;
  }

  /**
   * A re-order MR withdrawn with its debit note (the debit note cancelled after a dispute: the old supplier owes the
   * goods again, so the re-order would buy them twice): while nothing was issued to it and no RFQ / PO buys it
   */
  async withdraw(ctx: Ctx, mrId: string, reason: string) {
    await this.assertNotDemand(ctx, mrId);
    await this.lock(ctx, mrId);
    const before = await this.get(ctx, mrId);
    if (before.lines.some((l) => l.issuedQty > 0)) throw new DomainError(`${before.number} has stock issued to it: it can't be withdrawn`, 409);
    await this.docs.transition(ctx, { id: mrId, action: 'withdraw', reason });
    if (before.status === 'pending_approval' || before.status === 'under_review') await this.workflow.withdraw(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    if (mr.jobDocId) {
      const job = await this.docs.get(ctx, mr.jobDocId);
      await this.jobHooks.cancelled(ctx, job.docType, { mrId, mrNumber: mr.number, mrType: mr.mrType as MrType, jobDocId: mr.jobDocId, reason });
    }
    return mr;
  }

  /**
   * The MRs raised for a job document, with their lines (for the job's own module: its limits and its material
   * figures), oldest first
   */
  async ofJob(ctx: Ctx, jobDocId: string) {
    const heads = await ctx.tx.select({ id: materialRequisitions.id }).from(materialRequisitions)
      .where(eq(materialRequisitions.jobDocId, jobDocId)).orderBy(asc(materialRequisitions.createdAt), asc(materialRequisitions.id));
    const out = [];
    for (const h of heads) {
      const mr = await this.get(ctx, h.id);
      const types = await ctx.tx.select({ id: items.id, itemType: items.itemType }).from(items).where(inArray(items.id, [...new Set(mr.lines.map((l) => l.itemId))]));
      out.push({
        id: mr.id, number: mr.number, status: mr.status, mrType: mr.mrType as MrType, systemDemand: mr.systemDemand, purposeCategory: mr.purposeCategory ?? null,
        lines: mr.lines.map((l) => ({
          id: l.id, itemId: l.itemId, itemType: types.find((x) => x.id === l.itemId)?.itemType ?? null, uom: l.uom, quantity: l.quantity,
          decision: l.decision, approvedQty: l.approvedQty, issuedQty: l.issuedQty, decisionReason: l.decisionReason ?? null, alternativeOf: l.alternativeOf ?? null,
        })),
      });
    }
    return out;
  }

  /** A job's demand follows its calculation: nobody edits, reviews, sends back, closes or cancels it as an MR */
  private async assertNotDemand(ctx: Ctx, mrId: string) {
    const [row] = await ctx.tx.select({ systemDemand: materialRequisitions.systemDemand }).from(materialRequisitions).where(eq(materialRequisitions.id, mrId)).limit(1);
    if (row?.systemDemand) throw new DomainError(`${(await this.docs.get(ctx, mrId)).label} is a job's demand: it follows the job's calculation and moves with the job`, 409);
  }

  /**
   * A Job Material Demand's lines, kept here so stock holds, issues and returns read them as any line: one per material,
   * in stock units, as the calculation stands. Never below what is already out; a material the job no longer asks goes
   * unless some of it is out. The demand document is registered by its caller, with this id.
   * review (owner 2026-11-11: every Job Card's MR is reviewed before stock is held for it): off, every line is approved as
   * it stands (the way it was). On, a new line waits for the review (pending: nothing held); an approved line that grows
   * keeps its approved quantity held and the extra waits (grew: true, the caller sends the demand back to review); one that
   * shrinks is lowered at once, its stock freed; a pending line follows the calculation.
   */
  async syncDemand(ctx: Ctx, d: { id: string; companyId: string; plantId: string; jobDocId: string; requiredBy: string | null; lines: { itemId: string; quantity: number; uom: string; specification: string }[] }, opts: { review?: boolean } = {}): Promise<{ grew: boolean }> {
    const review = opts.review === true;
    let grew = false;
    // Its items' holds first (owner 2026-11-17): what it holds changes with its lines (the hold history sees them before)
    const kept = await ctx.tx.select({ itemId: mrLines.itemId }).from(mrLines).where(eq(mrLines.mrId, d.id));
    const job = await this.docs.get(ctx, d.jobDocId);
    await this.holds.touch(ctx, [...kept, ...d.lines].map((l) => ({ itemId: l.itemId, plantId: d.plantId })), { kind: 'demand', act: `Changed the material of ${job.label}`, mrIds: [d.id], by: { id: job.id, label: job.label } });
    const [head] = await ctx.tx.select({ id: materialRequisitions.id }).from(materialRequisitions).where(eq(materialRequisitions.id, d.id)).limit(1);
    if (!head) {
      await ctx.tx.insert(materialRequisitions).values({ id: d.id, tenantId: ctx.tenantId, companyId: d.companyId, plantId: d.plantId, mrType: 'job', systemDemand: true, jobDocId: d.jobDocId, requiredBy: d.requiredBy, requestedBy: ctx.userId, submittedAt: new Date() });
    } else {
      await ctx.tx.update(materialRequisitions).set({ requiredBy: d.requiredBy, updatedAt: new Date() }).where(eq(materialRequisitions.id, d.id));
    }
    // The other papers taken for a line (owner 2026-11-23) are the reviewer's, not the calculation's: kept as they are
    const had = (await ctx.tx.select().from(mrLines).where(eq(mrLines.mrId, d.id)).orderBy(asc(mrLines.lineNo))).filter((l) => !l.alternativeOf);
    for (const l of had.filter((x) => !d.lines.some((n) => n.itemId === x.itemId))) {
      if (Number(l.issuedQty) > 0) await ctx.tx.update(mrLines).set({ quantity: l.issuedQty, entryQuantity: l.issuedQty, approvedQty: l.issuedQty }).where(eq(mrLines.id, l.id));
      else await ctx.tx.delete(mrLines).where(eq(mrLines.id, l.id));
    }
    let lineNo = (await ctx.tx.select({ n: sql<number>`coalesce(max(${mrLines.lineNo}), 0)::int` }).from(mrLines).where(eq(mrLines.mrId, d.id)))[0]?.n ?? 0;
    for (const n of d.lines) {
      const before = had.find((l) => l.itemId === n.itemId);
      const quantity = String(Math.max(n.quantity, Number(before?.issuedQty ?? 0)));
      if (before) {
        if (!review) {
          await ctx.tx.update(mrLines).set({ quantity, entryQuantity: quantity, approvedQty: quantity, specification: n.specification }).where(eq(mrLines.id, before.id));
        } else if (before.decision === 'approved' && isApprovedLess(before) && Number(quantity) <= Number(before.quantity) + 1e-9) {
          // Approved for less by the reviewer (owner 2026-11-23): the cut stays while the Job Card asks no more than before
          await ctx.tx.update(mrLines).set({ quantity, entryQuantity: quantity, approvedQty: String(Math.min(Number(before.approvedQty ?? quantity), Number(quantity))), specification: n.specification }).where(eq(mrLines.id, before.id));
        } else if (before.decision === 'approved' && Number(quantity) > Number(before.approvedQty ?? 0) + 1e-9) {
          // More than approved: the approved part stays held, the extra waits for the review (a reviewer's cut is decided again)
          await ctx.tx.update(mrLines).set({ quantity, entryQuantity: quantity, specification: n.specification, ...(isApprovedLess(before) ? { decisionReason: null } : {}) }).where(eq(mrLines.id, before.id));
          grew = true;
        } else if (before.decision === 'approved') {
          await ctx.tx.update(mrLines).set({ quantity, entryQuantity: quantity, approvedQty: quantity, specification: n.specification }).where(eq(mrLines.id, before.id));
        } else {
          await ctx.tx.update(mrLines).set({ quantity, entryQuantity: quantity, specification: n.specification }).where(eq(mrLines.id, before.id));
        }
        continue;
      }
      lineNo += 1;
      const item = await this.items.get(ctx, n.itemId);
      await ctx.tx.insert(mrLines).values({
        tenantId: ctx.tenantId, mrId: d.id, lineNo, itemId: n.itemId, specification: n.specification, quantity, entryQuantity: quantity, entryUom: n.uom, hsnCode: item.hsnCode,
        ...(review ? { decision: 'pending' as const, approvedQty: null } : { decision: 'approved' as const, approvedQty: quantity, decidedAt: new Date(), heldSince: new Date() }),
      });
      if (review && had.length) grew = true;
    }
    return { grew };
  }

  /**
   * A Job Card's MR decided item by item (JobDemandService.reviewLines checks the decisions): each line's decision,
   * approved quantity and reason as given, by whoever decided (owner 2026-11-11)
   */
  /**
   * Approving lines whose reviewer chose how much comes from stock (owner 2026-11-19, Stock ▸): refused while less than
   * that is free now (another job took it meanwhile), saying so: stock never moves silently
   */
  private async assertChosenStock(ctx: Ctx, mr: Awaited<ReturnType<MrService['get']>>, approving: { lineId: string; quantity: number | null }[]) {
    for (const { lineId, quantity } of approving) {
      const line = mr.lines.find((l) => l.id === lineId);
      if (!line) continue;
      // The quantity chosen in Stock ▸ (owner 2026-11-23): the approval is for it, so its stock and buy add up
      if (line.reviewQty !== null && Math.abs((quantity ?? line.quantity) - line.reviewQty) > 1e-9) {
        throw new DomainError(`${line.itemName}: its stock was chosen for ${round3(line.reviewQty)} ${line.uom} approved, not ${round3(quantity ?? line.quantity)}: approve ${round3(line.reviewQty)} or choose again (Stock ▸)`, 409);
      }
      // Another paper taken for a line: what was taken is free to take now
      if (line.alternativeOf) {
        const alt = await this.reservations.allocation(ctx, line.itemId, mr.plantId);
        const can = alt.free + (alt.reserved.get(lineId) ?? 0);
        const want = Math.max(0, (quantity ?? line.quantity) - line.issuedQty);
        if (want > can + 1e-9) throw new DomainError(`${line.itemName}: ${round3(want)} ${line.uom} was taken instead, but only ${round3(can)} ${line.uom} is free now: change your choice (Stock ▸)`, 409);
        continue;
      }
      if (line.buyQty === null) continue;
      const toIssue = Math.max(0, (quantity ?? line.quantity) - line.issuedQty);
      const received = (await this.procurement.received(ctx, [lineId])).get(lineId) ?? 0;
      const fromStock = stockCapOf(toIssue, line.buyQty, received) ?? toIssue;
      const a = await this.reservations.allocation(ctx, line.itemId, mr.plantId);
      const can = a.free + (a.reserved.get(lineId) ?? 0);
      if (fromStock > can + 1e-9) {
        throw new DomainError(`${line.itemName}: you chose ${round3(fromStock)} ${line.uom} from stock, but only ${round3(can)} ${line.uom} is free now: change your choice (Stock ▸)`, 409);
      }
    }
  }

  async setDemandDecisions(ctx: Ctx, mrId: string, decisions: { lineId: string; decision?: LineDecision; approvedQty?: number | null; reason: string | null }[]) {
    // The MR and its items' holds locked first, then the free stock checked (as review does): two MRs approving the
    // same paper at once cannot both take it
    await this.lock(ctx, mrId);
    await this.lockHoldsOf(ctx, mrId);
    await this.assertChosenStock(ctx, await this.get(ctx, mrId), decisions.filter((d) => d.decision === 'approved').map((d) => ({ lineId: d.lineId, quantity: d.approvedQty ?? null })));
    await this.touchApproved(ctx, mrId);
    const at = new Date();
    for (const d of decisions) {
      await ctx.tx.update(mrLines).set({
        ...(d.decision ? { decision: d.decision, approvedQty: d.approvedQty === null || d.approvedQty === undefined ? null : String(d.approvedQty), reviewQty: null } : {}),
        // Held from its first approval, kept when its extra is approved (owner 2026-11-17); held or rejected, nothing held
        ...(d.decision ? { heldSince: d.decision === 'approved' ? sql`coalesce(${mrLines.heldSince}, ${at.toISOString()}::timestamptz)` : null } : {}),
        decisionReason: d.reason, decidedBy: ctx.userId, decidedAt: at,
      }).where(and(eq(mrLines.id, d.lineId), eq(mrLines.mrId, mrId)));
    }
  }

  /** A Job Card's MR sent back and its Job Card corrected: the items rejected are asked again, saying why they were rejected */
  async reaskRejected(ctx: Ctx, mrId: string, extraRejected: string) {
    await ctx.tx.execute(sql`update mr_lines set decision = 'pending', approved_qty = null, decision_reason = 'Resubmitted (rejected: ' || coalesce(decision_reason, 'no reason') || ')'
      where mr_id = ${mrId} and decision = 'rejected'`);
    await ctx.tx.execute(sql`update mr_lines set decision_reason = null where mr_id = ${mrId} and decision_reason like ${`${extraRejected}%`}`);
  }

  /**
   * A Job Material Demand reviewed and approved: each line not rejected approved for all it asks (its stock then held). A
   * line approved already only follows its quantity: it keeps when it was decided and its place in the queue (owner
   * 2026-11-17; it used to start again behind every other job)
   */
  async approveDemandLines(ctx: Ctx, mrId: string) {
    await this.lock(ctx, mrId);
    await this.lockHoldsOf(ctx, mrId);
    await this.touchApproved(ctx, mrId);
    const at = new Date();
    await ctx.tx.update(mrLines).set({ approvedQty: sql`${mrLines.quantity}` }).where(and(eq(mrLines.mrId, mrId), eq(mrLines.decision, 'approved')));
    await ctx.tx.update(mrLines).set({ decision: 'approved', approvedQty: sql`${mrLines.quantity}`, decidedBy: ctx.userId, decidedAt: at, heldSince: sql`coalesce(${mrLines.heldSince}, ${at.toISOString()}::timestamptz)` })
      .where(and(eq(mrLines.mrId, mrId), sql`${mrLines.decision} not in ('rejected', 'approved')`));
  }

  /**
   * Move hold (owner 2026-11-17): an urgent job's line gets the stock first, on purpose and with a reason. The line goes
   * ahead of every other line holding its item at its plant (its held-since just before the earliest of them); each line
   * still keeps its own goods (received for it). Only with the hold order "first held keeps it" (with the need date the
   * job's date decides: change that instead); only an approved line of an open MR; the MR approver's right. Written in the
   * MR's history with the reason and the lines it went ahead of
   */
  async moveHold(ctx: Ctx, actor: Principal, mrId: string, lineId: string, given: unknown) {
    const why = typeof given === 'string' ? given.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why this line should get the stock first (at least ${MIN_REASON} characters)`, 422);
    await this.lock(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    assertCan(actor, APPROVE, { companyId: mr.companyId, plantId: mr.plantId }, `move a hold on ${mr.number}`);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError(`That line is not on ${mr.number}: reload the MR`, 404);
    const at = `Line ${line.lineNo} (${line.itemName}) of ${mr.number}`;
    if (!isJobDemand(mr.mrType as MrType, mr.jobDocId)) throw new DomainError(`${mr.number} is not for a job, so it holds no stock: there is no hold to move`, 409);
    if (!MR_RESERVING.includes(mr.status)) throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: only an open MR's lines hold stock, so there is no hold to move`, 409);
    if (line.decision !== 'approved') throw new DomainError(`${at} is ${line.decision}: only an approved line holds stock. Approve it first`, 409);
    if (line.stillToIssue <= 0) throw new DomainError(`${at} has everything issued: it needs no more stock`, 409);
    if ((await this.reservations.holdOrder(ctx, mr.plantId)) !== 'first_held') {
      throw new DomainError('Here the job needing the stock soonest gets it first (setting Hold order: need date), so a hold is not moved by hand: change the job\'s required-by date instead', 409);
    }
    await this.reservations.lockHolds(ctx, [{ itemId: line.itemId, plantId: mr.plantId }]);
    const queue = await this.reservations.demands(ctx, line.itemId, mr.plantId);
    const place = queue.findIndex((d) => d.lineId === lineId);
    if (place < 0) throw new DomainError(`${at} holds no stock now: reload the MR`, 409);
    const ahead = queue.slice(0, place).filter((d) => d.heldSince);
    if (!ahead.length) throw new DomainError(`${at} is already first for ${line.itemName}: no other line comes before it`, 409);
    const first = ahead.reduce((t, d) => (d.heldSince && d.heldSince < t ? d.heldSince : t), ahead[0].heldSince as Date);
    const [before] = await ctx.tx.select({ heldSince: mrLines.heldSince, decidedAt: mrLines.decidedAt }).from(mrLines).where(eq(mrLines.id, lineId));
    const to = new Date(first.getTime() - 1);
    // In the hold history (owner 2026-11-17), with the reason: this line "moved ahead of …", each line it overtook
    // "moved <MR> ahead of this line" with what went to it
    const by = { id: mrId, label: mr.number as string };
    await this.holds.touch(ctx, [{ itemId: line.itemId, plantId: mr.plantId }], {
      kind: 'moved', act: `Moved ${mr.number}`, lineIds: [lineId], always: true, by, reason: why, ahead: ahead.map((d) => ({ lineId: d.lineId, mrId: d.mrId, number: d.number })),
      heldSince: { from: (before.heldSince ?? before.decidedAt)?.toISOString() ?? null, to: to.toISOString() },
    });
    await this.holds.touch(ctx, [], { kind: 'overtaken', act: `Moved ${mr.number}`, by, reason: why });
    await ctx.tx.update(mrLines).set({ heldSince: to }).where(eq(mrLines.id, lineId));
    return this.get(ctx, mrId);
  }

  /**
   * One change of an MR's issued figures at a time, so each reads what the one before it counted. Always taken before
   * the job card and the stock, the order of an issue (slip, MR, card, stock), or two of them can deadlock
   */
  async lock(ctx: Ctx, mrId: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${mrId} for update`);
  }

  /**
   * A cancelled return puts the stock out again: refused as a new issue would be (only an approved MR, never past what
   * the line still needs, only to a released job). Before its posting, so the locks keep their order
   */
  async assertIssuableAgain(ctx: Ctx, mrId: string, lineId: string, stockQty: number) {
    await this.lock(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    if (mr.status !== 'approved') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: this return can't be cancelled`, 409);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    if (roundTo(stockQty - line.stillToIssue, 3) > 0) throw new DomainError(`Line ${line.lineNo} of ${mr.number} needs only ${line.stillToIssue} ${line.uom} more: this return of ${stockQty} can't be cancelled`, 409);
    if (mr.jobDocId) await this.jobHooks.issuing(ctx, (await this.docs.get(ctx, mr.jobDocId)).docType, { mrNumber: mr.number as string, jobDocId: mr.jobDocId, mrLineIds: [lineId] });
  }

  /** Issue stock to an approved MR line: from its own reservation and free stock, never more than it still needs */
  async issue(ctx: Ctx, input: { mrId: string; lineId: string; storageLocationId: string; quantity: number; uom?: string; batch?: string; postingDate?: string; referenceDocId?: string; idempotencyKey?: string; reason?: string; usedAtStep?: boolean }, actor?: Principal) {
    await this.lock(ctx, input.mrId);
    const mr = await this.get(ctx, input.mrId);
    if (mr.status === 'fulfilled') throw new DomainError(`${mr.number} is fulfilled: everything approved on it is issued`, 409);
    if (mr.status !== 'approved') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: stock is issued to an approved MR`, 409);
    const line = mr.lines.find((l) => l.id === input.lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    if (line.decision !== 'approved') throw new DomainError(`Line ${line.lineNo} is ${line.decision}: only approved lines are issued`, 409);
    const [location] = await ctx.tx.select({ plantId: storageLocations.plantId }).from(storageLocations).where(eq(storageLocations.id, input.storageLocationId)).limit(1);
    if (!location) throw new DomainError('Storage location not found', 404);
    if (location.plantId !== mr.plantId) throw new DomainError(`${mr.number} is for another plant: issue from its own plant's store`, 422);
    if (!(typeof input.quantity === 'number' && input.quantity > 0)) throw new DomainError('The quantity must be more than 0', 422);
    const units = await unitsOf(ctx);
    units.assertQuantity(input.quantity, units.of(input.uom || line.uom), `Line ${line.lineNo}`);
    const asked = units.round(await this.items.toStockUnits(ctx, line.itemId, input.quantity, input.uom || line.uom), line.uom);
    if (roundTo(asked - line.issueRoom, 3) > 0) throw new DomainError(`Line ${line.lineNo} needs only ${line.stillToIssue} ${line.uom} more${line.issueRoom > line.stillToIssue ? ` (${line.issueRoom} with the over-issue allowance)` : ''} (${asked} asked)`, 422);
    const way = mr.jobDocId ? await this.jobHooks.issuing(ctx, (await this.docs.get(ctx, mr.jobDocId)).docType, { mrNumber: mr.number as string, jobDocId: mr.jobDocId, mrLineIds: [input.lineId], usedAtStep: input.usedAtStep }) : { intoWip: false };
    // Into the job's work in process (manufacturing F3; ERPNext: Material Transfer for Manufacture, SAP 311 to the order):
    // its own lots at the plant's WIP, still stock until a step uses it; else plainly out of the store (SAP 261)
    // Floor stock used at a job's step (manufacturing F4, D4): plainly out of the Production Floor, never into the WIP
    const wip = way.intoWip && mr.jobDocId && !input.usedAtStep ? await this.org.wipOf(ctx, mr.plantId) : null;
    // Its own goods before the issue, under the item's hold lock (taken again by the posting): the issue takes them first.
    // The hold history sees the line before it (owner 2026-11-17)
    const slip = input.referenceDocId && input.referenceDocId !== mr.id ? await this.docs.get(ctx, input.referenceDocId).catch(() => null) : null;
    await this.holds.touch(ctx, [{ itemId: line.itemId, plantId: mr.plantId }], { kind: 'issued', act: `Issued on ${slip?.label ?? mr.number}`, lineIds: [line.id], by: slip ? { id: slip.id, label: slip.label } : { id: mr.id, label: mr.number as string } });
    const own = (await this.reservations.ownOfLines(ctx, [line.id])).get(line.id) ?? 0;
    // Posted from the MR, or from the issue slip that carries it (MaterialIssueService)
    const posted = await this.ledger.post(ctx, {
      postingDate: input.postingDate, reference: { docId: input.referenceDocId ?? mr.id }, idempotencyKey: input.idempotencyKey, reason: input.reason,
      lines: [wip
        ? { movementType: 'issue_to_job', itemId: line.itemId, storageLocationId: input.storageLocationId, batch: input.batch, quantity: input.quantity, uom: input.uom, toStorageLocationId: wip.id, toSpecialStock: 'job', toSpecialRef: mr.jobDocId as string, source: { docType: SOURCE_MR_LINE, lineId: line.id } }
        : { movementType: 'issue', itemId: line.itemId, storageLocationId: input.storageLocationId, batch: input.batch, quantity: input.quantity, uom: input.uom, source: { docType: SOURCE_MR_LINE, lineId: line.id } }],
    }, { actor, forMrLineId: line.id, ...(wip ? { fromDocument: true } : {}) });
    // What left the store (a transfer's legs add up to nothing)
    const issued = -posted.movements.filter((m) => m.quantity < 0).reduce((t, m) => t + m.quantity, 0);
    // What of it came from the line's own goods (owner 2026-11-17): an issue from free stock never eats them
    await ctx.tx.update(mrLines).set({ issuedQty: sql`${mrLines.issuedQty} + ${issued}`, issuedOwnQty: sql`${mrLines.issuedOwnQty} + ${roundTo(Math.min(issued, own), 3)}` }).where(eq(mrLines.id, line.id));
    await this.fulfilIfDone(ctx, mr.id);
    return { materialDocument: posted, mr: await this.get(ctx, mr.id), wipLocationId: wip?.id ?? null };
  }

  /**
   * A floor item supplied to a job worker on a job work order's challan (owner 2026-12-25; ERPNext: Send to
   * Subcontractor, SAP 541 supplied): issued on its line as it leaves the floor, never more than the line has room for;
   * what comes back unused is taken back on the line (takeReturn). The posting (naming the line) is the caller's
   */
  async countSupplied(ctx: Ctx, mrId: string, lineId: string, stockQty: number, act: string) {
    await this.lock(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    if (mr.status !== 'approved' || line.decision !== 'approved') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: line ${line.lineNo} can't be issued to the job worker`, 409);
    if (!(stockQty > 0)) return;
    if (roundTo(stockQty - line.issueRoom, 3) > 0) throw new DomainError(`"${line.itemName}": only ${line.issueRoom} ${line.uom} more of it ${line.issueRoom === 1 ? 'is' : 'are'} planned for the job (${stockQty} to the job worker): ask for extra (Extra material) first`, 422);
    await this.holds.touch(ctx, [{ itemId: line.itemId, plantId: mr.plantId }], { kind: 'issued', act, lineIds: [line.id] });
    await ctx.tx.update(mrLines).set({ issuedQty: sql`${mrLines.issuedQty} + ${stockQty}` }).where(eq(mrLines.id, line.id));
    await this.fulfilIfDone(ctx, mr.id);
  }

  /**
   * Stock back from the floor on a line (SAP 262: the reservation's withdrawn quantity goes down): what it still needs
   * grows again, its reservation with it; a fulfilled MR is approved again (it waits for that stock again). The
   * posting is the caller's (the issue slip's return)
   */
  async takeReturn(ctx: Ctx, mrId: string, lineId: string, stockQty: number) {
    const mr = await this.get(ctx, mrId);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    if (roundTo(stockQty - line.issuedQty, 3) > 0) throw new DomainError(`Line ${line.lineNo} of ${mr.number} has only ${line.issuedQty} ${line.uom} issued (${stockQty} back)`, 409);
    // In the hold history: back from the floor, it holds again (owner 2026-11-17)
    await this.holds.touch(ctx, [{ itemId: line.itemId, plantId: mr.plantId }], { kind: 'issued', act: `Took stock back on ${mr.number}`, lineIds: [line.id] });
    // The goods back are the line's own first (they were bought for it): its own goods grow by them (owner 2026-11-17)
    await ctx.tx.update(mrLines).set({ issuedQty: sql`${mrLines.issuedQty} - ${stockQty}`, issuedOwnQty: sql`greatest(0, ${mrLines.issuedOwnQty} - ${stockQty})` }).where(eq(mrLines.id, line.id));
    if (mr.status === 'fulfilled') await this.docs.transition(ctx, { id: mr.id, action: 'unfulfil', reason: 'stock came back from the floor' });
    return this.get(ctx, mr.id);
  }

  /**
   * A job's approved line asks more than planned (manufacturing step 12, an extra approved on the shop floor: the 40-page
   * PDF pages 23 and 26): its asked and approved quantities grow by it, so it holds that much more stock, or is short of it
   * and waits to be bought; a fulfilled MR is approved again. The job's module checked and approved it
   */
  async addToLine(ctx: Ctx, mrId: string, lineId: string, stockQty: number, act: string) {
    await this.lock(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    if (!['approved', 'fulfilled'].includes(mr.status) || line.decision !== 'approved') throw new DomainError(`Line ${line.lineNo} of ${mr.number} is not approved: more of it can't be added`, 409);
    if (!(stockQty > 0)) throw new DomainError('The extra is more than 0', 422);
    await this.reservations.lockHolds(ctx, [{ itemId: line.itemId, plantId: mr.plantId }]);
    const ratio = line.quantity > 0 ? line.entryQuantity / line.quantity : 1;
    await ctx.tx.update(mrLines).set({
      quantity: sql`${mrLines.quantity} + ${stockQty}`, entryQuantity: sql`${mrLines.entryQuantity} + ${roundTo(stockQty * ratio, 3)}`,
      approvedQty: sql`coalesce(${mrLines.approvedQty}, ${mrLines.quantity}) + ${stockQty}`,
    }).where(eq(mrLines.id, lineId));
    if (mr.status === 'fulfilled') await this.docs.transition(ctx, { id: mrId, action: 'unfulfil', reason: act });
    await this.holds.touch(ctx, [{ itemId: line.itemId, plantId: mr.plantId }], { kind: 'demand', act, lineIds: [lineId] });
    await this.audit.record(ctx, { docType: MR, docId: mrId, action: 'update', changes: [{ field: `line ${line.lineNo} quantity`, from: String(line.quantity), to: String(roundTo(line.quantity + stockQty, 3)) }], reason: act });
    return this.get(ctx, mrId);
  }

  /**
   * Unused stock back from a job that it will not need again (manufacturing step 12, PDF page 23: return unused, release
   * its reservation): after the return its approved quantity is that much less, so the line does not hold it again
   */
  async releaseFromLine(ctx: Ctx, mrId: string, lineId: string, stockQty: number, act: string) {
    const mr = await this.get(ctx, mrId);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    await this.reservations.lockHolds(ctx, [{ itemId: line.itemId, plantId: mr.plantId }]);
    await ctx.tx.update(mrLines).set({ approvedQty: sql`greatest(${mrLines.issuedQty}, coalesce(${mrLines.approvedQty}, ${mrLines.quantity}) - ${stockQty})` }).where(eq(mrLines.id, lineId));
    await this.holds.touch(ctx, [{ itemId: line.itemId, plantId: mr.plantId }], { kind: 'demand', act, lineIds: [lineId] });
    return this.fulfilIfDone(ctx, mrId);
  }

  /**
   * A Purchase Requisition's buying followed, after its PO lines received goods or a receipt was taken back (SAP: a
   * requisition is done once its follow-on documents delivered it). Nothing is ever issued to a requisition, so the MR
   * rule (fulfilled on the last issue) never comes for it: it is fulfilled once every line is decided and every approved
   * one has all it asks received, and approved again when a receipt for it is cancelled. Other MRs keep their own rule
   */
  async followReceipts(ctx: Ctx, mrLineIds: string[]) {
    if (!mrLineIds.length) return;
    const ids = (await ctx.tx.selectDistinct({ id: mrLines.mrId }).from(mrLines).where(inArray(mrLines.id, mrLineIds))).map((r) => r.id);
    for (const id of ids.sort()) {
      const doc = await this.docs.get(ctx, id);
      if (doc.docType !== PRQ || !['approved', 'fulfilled'].includes(doc.status)) continue;
      await this.lock(ctx, id);
      const mr = await this.get(ctx, id);
      const approved = mr.lines.filter((l) => l.decision === 'approved');
      const received = await this.procurement.received(ctx, approved.map((l) => l.id));
      const all = approved.length > 0 && mr.lines.every((l) => l.decision === 'approved' || l.decision === 'rejected')
        && approved.every((l) => roundTo((received.get(l.id) ?? 0) - ((l.approvedQty ?? l.quantity) - l.reorderedQty), 3) >= 0);
      if (all && mr.status === 'approved') await this.docs.transition(ctx, { id, action: 'fulfil', reason: 'Everything it asks is received' });
      else if (!all && mr.status === 'fulfilled') await this.docs.transition(ctx, { id, action: 'unfulfil', reason: 'A receipt for it was taken back: it waits for those goods again' });
    }
  }

  /**
   * How far an approved MR's buying got, for the lists: every approved line received (received), on POs or received
   * (ordered: the POs carry it now), some of it (partly ordered), none (to buy); null while not approved or fulfilled
   */
  async buyingOf(_ctx: Ctx, mr: Awaited<ReturnType<MrService['get']>>): Promise<'to_buy' | 'partly_ordered' | 'ordered' | 'received' | null> {
    // From its stored per_ordered / per_received (report 2026-12-01 item 19; MrProgressService keeps them)
    return mrBuyingOf(mr);
  }

  /** An issue reversed (its slip cancelled, a return cancelled): issued again on the line, fulfilled when complete */
  async takeIssueAgain(ctx: Ctx, mrId: string, lineId: string, stockQty: number) {
    const [l] = await ctx.tx.select({ itemId: mrLines.itemId, plantId: materialRequisitions.plantId }).from(mrLines).innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.id, lineId));
    if (l) await this.holds.touch(ctx, [l], { kind: 'issued', act: 'Issued again', lineIds: [lineId] });
    // Out again, its own goods first, as an issue (owner 2026-11-17)
    const own = (await this.reservations.ownOfLines(ctx, [lineId])).get(lineId) ?? 0;
    await ctx.tx.update(mrLines).set({ issuedQty: sql`${mrLines.issuedQty} + ${stockQty}`, issuedOwnQty: sql`${mrLines.issuedOwnQty} + ${roundTo(Math.min(stockQty, own), 3)}` }).where(eq(mrLines.id, lineId));
    return this.fulfilIfDone(ctx, mrId);
  }

  /**
   * Every line decided and every approved one issued in full: an approved MR is fulfilled (SAP: final issue). After an
   * issue, and after a job's demand changed without one (ERP deep dive 2026-12-22): its extra item rejected at Review, or
   * its Job Card needing no more than was issued, leaves nothing to issue. A Work Order's MR waits for the requester's
   * answer on a rejected line first (owner 2027-01-02): fulfilled, it could be neither resubmitted nor accepted
   */
  async fulfilIfDone(ctx: Ctx, mrId: string) {
    const after = await this.get(ctx, mrId);
    const answers = after.status === 'approved' && after.jobDocId && after.lines.some((l) => l.rejectionOpen && !l.alternativeOf) && (await this.docs.get(ctx, after.jobDocId)).docType === WORK_ORDER;
    const done = after.lines.some((l) => l.decision === 'approved') && after.lines.every((l) => (l.decision === 'rejected' && !(answers && l.rejectionOpen && !l.alternativeOf)) || (l.decision === 'approved' && l.stillToIssue === 0));
    if (after.status !== 'approved' || !done) return after;
    await this.docs.transition(ctx, { id: mrId, action: 'fulfil' });
    return this.get(ctx, mrId);
  }

  /**
   * Closed by hand with a reason (an approved MR that will not be issued in full: the job needed less); refused while
   * an RFQ or PO for it is open. What was issued stays issued; its reservations go to the next job
   */
  /**
   * A closed MR opened again (the current app's Re-open): approved, what its lines still need waits to be bought again;
   * a job MR's job checks it again (its limits). Only a closed one
   */
  async reopen(ctx: Ctx, mrId: string, reason?: string) {
    await this.lock(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    if (mr.status !== 'closed') throw new DomainError(`${mr.number} is not closed.`, 422);
    await this.checkJob(ctx, { stage: 'submit', mrId, mrType: mr.mrType as MrType, plantId: mr.plantId, jobDocId: mr.jobDocId, lines: mr.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })), purposeCategory: mr.purposeCategory });
    await this.docs.transition(ctx, { id: mrId, action: 'reopen', reason: reason?.trim() || undefined });
    return this.get(ctx, mrId);
  }

  /**
   * A cancelled MR amended (the current app's Amend): a new draft MR with its lines, type, job, purpose, department and
   * urgency (its required-by date when still ahead), made from the cancelled one in the document flow; the original
   * stays cancelled (a cancelled MR never changes status again, owner rule 2026-10-15)
   */
  async amend(ctx: Ctx, actor: Principal, mrId: string) {
    await this.assertNotDemand(ctx, mrId);
    const mr = await this.get(ctx, mrId);
    if (mr.status !== 'cancelled') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: only a cancelled MR is amended (edit it instead)`, 422);
    // A Purchase Requisition's amendment is a Purchase Requisition (its own numbers and list), an MR's an MR
    const { docType } = await this.docs.get(ctx, mrId);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, mr.companyId));
    const ahead = mr.requiredBy && mr.requiredBy >= localToday(company.timeZone) ? mr.requiredBy : null;
    const made = await this.create(ctx, {
      mrType: mr.mrType, plantId: mr.plantId, jobDocId: mr.jobDocId, purposeCategory: mr.purposeCategory, purpose: mr.purpose, requiredBy: ahead,
      remarks: mr.remarks && !/^Cancelled:/.test(mr.remarks) ? mr.remarks : null, departmentId: mr.departmentId, urgency: mr.urgency,
      lines: mr.lines.map((l) => ({ itemId: l.itemId, quantity: l.entryQuantity, uom: l.entryUom, specification: l.specification ?? undefined, parentLineId: l.parentLineId })),
      // Numbered <number>-1 (the next free), as the current app's amendment
    }, actor, { number: mr.number ? await this.docs.amendmentNumber(ctx, docType, { id: mrId, number: mr.number as string }) : null, docType });
    await this.docs.link(ctx, { fromId: mrId, toId: made.id, relation: 'amended_as' });
    await this.audit.record(ctx, { docType, docId: made.id, action: 'update', changes: [{ field: 'amended from', from: null, to: mr.number }], reason: `Amended from ${mr.number}` });
    return this.get(ctx, made.id);
  }

  async close(ctx: Ctx, mrId: string, reason: string) {
    await this.assertNotDemand(ctx, mrId);
    await this.lock(ctx, mrId);
    await this.jobAllows(ctx, await this.get(ctx, mrId), 'closed');
    // A Purchase Return of rejected goods is the supplier's matter: it goes on after the MR closes (run 2026-12-25,
    // S05: a job could not complete while the return of its rejected sheets was a draft). An open PO still holds it
    await this.docs.transition(ctx, { id: mrId, action: 'close', reason, ignoreOpen: ['PR'] });
    return this.get(ctx, mrId);
  }

  async get(ctx: Ctx, mrId: string) {
    const doc = await this.docs.get(ctx, mrId);
    const [row] = await ctx.tx.select({ head: materialRequisitions, departmentName: departments.name, purposeCategory: reasonCodeSql(materialRequisitions.purposeReasonId) }).from(materialRequisitions)
      .leftJoin(departments, eq(departments.id, materialRequisitions.departmentId)).where(eq(materialRequisitions.id, mrId)).limit(1);
    if (!row) throw new DomainError('MR not found', 404);
    const { head } = row;
    const lines = await ctx.tx.select({ line: mrLines, itemCode: items.code, itemName: items.name, uom: items.stockUom })
      .from(mrLines).innerJoin(items, eq(items.id, mrLines.itemId)).where(eq(mrLines.mrId, mrId)).orderBy(asc(mrLines.lineNo));
    // Covered by re-order MRs: derived from their lines, never stored on this one
    const cover = await this.procurement.reorderCover(ctx, lines.map((l) => l.line.id));
    // The re-order MRs asking again for a line's goods (rejected at QC, settled by a debit note): named on the line
    const reorders = lines.length ? (await ctx.tx.execute<{ parent_line_id: string; mr_id: string; number: string | null; status: string; quantity: string }>(sql`
      select c.parent_line_id, m.id as mr_id, d.number, d.status, c.quantity from mr_lines c join material_requisitions m on m.id = c.mr_id join documents d on d.id = m.id
      where c.parent_line_id in ${lines.map((l) => l.line.id)} and m.mr_type = 'reorder' and d.status <> 'cancelled' order by d.created_at`)).rows : [];
    const open = (l: (typeof lines)[number]['line']) => rejectionOpen({ decision: l.decision as LineDecision, rejectionAcceptedAt: l.rejectionAcceptedAt }, doc.status);
    const overIssue = (await this.settings.get<number>(ctx, OVER_ISSUE_PERCENT, { companyId: head.companyId, plantId: head.plantId })).value;
    return {
      id: head.id, number: doc.label, status: doc.status, mrType: head.mrType, systemDemand: head.systemDemand, companyId: head.companyId, plantId: head.plantId, jobDocId: head.jobDocId,
      purposeCategory: row.purposeCategory, purpose: head.purpose, requiredBy: head.requiredBy, remarks: head.remarks, requestedBy: head.requestedBy, submittedAt: head.submittedAt,
      departmentId: head.departmentId, departmentName: row.departmentName ?? null, urgency: head.urgency,
      // A draft deleted (its deletion flag): kept, cancelled
      deletedAt: head.deletedAt,
      // Its stored progress (report 2026-12-01 item 19; kept by the progress queue) and ERPNext's word for it
      perOrdered: Number(head.perOrdered), perReceived: Number(head.perReceived), perIssued: Number(head.perIssued),
      statusWord: mrStatusWord({ status: doc.status, perOrdered: Number(head.perOrdered), perReceived: Number(head.perReceived), perIssued: Number(head.perIssued) }),
      // Rejected lines waiting for the requester to accept them (the current app's "partly rejected")
      rejectedOpen: lines.filter((l) => open(l.line)).length,
      lines: lines.map(({ line: l, itemCode, itemName, uom }) => {
        const state: LineState = { quantity: Number(l.quantity), decision: l.decision as LineDecision, approvedQty: n(l.approvedQty), issuedQty: Number(l.issuedQty), reorderedQty: cover.get(l.id) ?? 0 };
        return {
          id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemCode, itemName, uom, hsnCode: l.hsnCode, specification: l.specification, quantity: state.quantity,
          entryQuantity: Number(l.entryQuantity), entryUom: l.entryUom, decision: state.decision, approvedQty: state.approvedQty, decisionReason: l.decisionReason,
          decidedBy: l.decidedBy, decidedAt: l.decidedAt, heldSince: l.heldSince ?? null, rejectionOpen: open(l), rejectionAcceptedBy: l.rejectionAcceptedBy, rejectionAcceptedAt: l.rejectionAcceptedAt,
          // Rejected → accepted, from the line (the current app's rejectionLog)
          rejectionLog: rejectionLogOf({ ...l, decision: state.decision }),
          atReview: l.atReview as { available: number; toRfq: number; at: string; projected?: number; projection?: StockProjection } | null,
          issuedQty: state.issuedQty, reorderedQty: state.reorderedQty, parentLineId: l.parentLineId, sentForRfqAt: l.sentForRfqAt,
          reorderedOn: reorders.filter((r) => r.parent_line_id === l.id).map((r) => ({ mrId: r.mr_id, number: r.number, status: r.status, quantity: Number(r.quantity) })),
          stillToIssue: stillToIssue(state),
          // The reviewer's choice (owner 2026-11-19): how much is bought rather than taken from stock (none: no limit)
          buyQty: l.buyQty === null ? null : Number(l.buyQty),
          // The quantity the reviewer chose to approve in the Stock ▸ popup (owner 2026-11-23); none: as asked
          reviewQty: l.reviewQty === null ? null : Number(l.reviewQty),
          // Another paper taken for that line (owner 2026-11-23): this line stands in for it, following its decision
          alternativeOf: l.alternativeOf ?? null, substituteBy: l.substituteBy ?? null, substituteOkBy: l.substituteOkBy ?? null, substituteOkAt: l.substituteOkAt ?? null, substituteNote: l.substituteNote ?? null,
          // The most an issue may give it now: what it still needs and the over-issue allowance (stock.over_issue_percent)
          issueRoom: issueRoomOf(state, overIssue),
        };
      }),
    };
  }

  /** How an item is bought (buyLot): its pack, its company's Reorder Quantity and MOQ (its planning policy), whether it is floor material */
  async lotOf(ctx: Ctx, companyId: string, itemId: string): Promise<BuyLot> {
    const [item] = await ctx.tx.select({ itemType: items.itemType, attributes: items.attributes, stockSection: items.stockSection }).from(items).where(eq(items.id, itemId));
    const policy = await this.policies.of(ctx, { companyId, item: { id: itemId, itemType: item.itemType } });
    return { pack: policy.packMultiple ?? packSizeOf(item), reorderQty: policy.reorderQty, moq: policy.moq, floor: item.stockSection === 'floor' };
  }

  /** Whether all an MR needs is held for it now (isStockComplete) */
  async stockComplete(ctx: Ctx, mrId: string) {
    const mr = await this.get(ctx, mrId);
    const figures = new Map((await this.figures(ctx, mrId)).map((f) => [f.lineId, f.figures]));
    return isStockComplete({ ...mr, mrType: mr.mrType as MrType, lines: mr.lines }, figures);
  }

  /** Each line's figures now (live; the ones a decision was made on are in atReview) */
  async figures(ctx: Ctx, mrId: string, options: { exceptRfqId?: string } = {}) {
    const mr = await this.get(ctx, mrId);
    const figures = await this.mrFigures.ofLines(ctx, mr.lines.map((l) => ({
      lineId: l.id, itemId: l.itemId, plantId: mr.plantId, mrType: mr.mrType as MrType, mrStatus: mr.status,
      state: { quantity: l.quantity, decision: l.decision, approvedQty: l.approvedQty, issuedQty: l.issuedQty, reorderedQty: l.reorderedQty },
    })), options);
    return mr.lines.map((l) => ({ lineId: l.id, lineNo: l.lineNo, figures: figures.get(l.id) as LineFigures }));
  }
}
