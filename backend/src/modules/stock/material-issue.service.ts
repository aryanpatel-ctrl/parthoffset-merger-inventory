import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, SQL } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, Paging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { assertNotGroup } from '../../core/org/location-tree';
import { Ctx } from '../../db/db.service';
import { companies, documents, items, materialIssueLines, materialIssueLots, materialIssueReturns, materialIssues, stockBalances, storageLocations, users } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { assertOffered } from '../masters/reason-views';
import { ItemsService } from '../masters/items.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { BatchService } from './batch.service';
import { isHeld, unusableWhy } from './domain/batch-rules';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { MrService } from './mr.service';
import { MrJobHooks, MrJobReturnable } from './mr-job-hooks';
import { PlanningPolicyService } from './planning-policy.service';
import { isJobDemand, MrType } from './domain/mr-rules';
import { ReservationService, USABLE_KINDS } from './reservation.service';
import { claimOrderOf } from './domain/lot-claims';
import { SOURCE_MR_LINE, StockLedgerService } from './stock-ledger.service';
import { StoragePolicyService } from './storage-policy.service';
import { issueOrderOf, takenFrom } from './domain/storage-policy-rules';

export const MI = 'MI';
/** A short handover: post what is there, the rest open on the MR (`post`, the default), or refuse the slip (`refuse`) */
export const SHORT_ISSUE = 'stock.short_issue';
/** The floor confirms what arrived (owner 2026-12-13, the workflow PDF): an issued slip waits for its Confirm receipt */
export const ISSUE_RECEIVER_CONFIRMS = 'stock.issue_receiver_confirms';
/** Who confirms on the floor: production's right, or the store's own */
const READ = 'stock_read';
const POST = 'stock_post';
const MIN_REASON = 5;
const q3 = (n: number) => roundTo(n, 3);

export interface IssueLineInput { mrLineId?: string; quantity?: number; uom?: string; storageLocationId?: string | null; batch?: string | null; remarks?: string | null }
export interface IssueInput { mrId?: string; issueDate?: string | null; issuedTo?: string; operatorId?: string | null; departmentId?: string | null; remarks?: string | null; lines?: IssueLineInput[] }
export interface IssueReturnInput { returnDate?: string | null; lines?: { lineId: string; quantity: number; uom?: string; returnTo?: 'stock' | 'quarantine'; reason?: string }[] }
export interface IssueReceiveInput { note?: string | null; lines?: { lineId: string; quantity: number }[] }
export interface IssueListQuery { q?: string; status?: string; mrId?: string; jobsOnly?: boolean }

/**
 * Material issue slips, as the current app (materialIssue.service.js; SAP: goods issue 261 to the order's reservation
 * and its 262 returns; Dynamics 365: picking list journal): a slip of an approved MR's lines for the person who takes
 * the goods. A draft is edited; Issue posts it through MrService.issue (from the line's own reservation and free stock,
 * never more than the line still needs), lot by lot: from the place (and batch) the line asks, else from the item's
 * issue location by its storage policy first and the plant's other usable places only for what that is short of; in
 * each, the earliest expiry first, then the oldest (expired or blocked batches never). A draft says where each line
 * will be taken from. Stock back from the floor is a return, into the lot it left (usable) or the
 * plant's quarantine (blocked: damaged at the machine), with the reason; the MR line's issued quantity goes down. An
 * issue with nothing back is cancelled by reversing its postings; a return is cancelled the same way. Rights: stock_read
 * to see, stock_post to make, issue, return and cancel (the current keys read in by rights-map.ts).
 */
@Injectable()
export class MaterialIssueService {
  constructor(
    private readonly docs: DocumentService,
    private readonly mrs: MrService,
    private readonly ledger: StockLedgerService,
    private readonly items: ItemsService,
    private readonly batches: BatchService,
    private readonly audit: AuditService,
    private readonly storage: StoragePolicyService,
    private readonly policies: PlanningPolicyService,
    private readonly reservations: ReservationService,
    private readonly jobHooks: MrJobHooks,
    private readonly settings: SettingsService,
  ) {}

  /** What of the job's work in process may go back, by pool (the job's module says: only paper still blank) */
  private async returnableOf(ctx: Ctx, jobDocId: string | null): Promise<(MrJobReturnable & { left: number })[]> {
    if (!jobDocId) return [];
    const doc = await this.docs.get(ctx, jobDocId);
    return (await this.jobHooks.returnable(ctx, doc.docType, jobDocId)).map((p) => ({ ...p, left: q3(Math.max(0, p.most)) }));
  }

  /**
   * The lines of a job's MR not sent to its work in process but used at its Operation Card (manufacturing F3/F4, D4):
   * floor stock (inks, glue; the items bought for stock), as ERPNext's material consumption and SAP's production
   * supply area. Their MR line still holds them
   */
  async usedAtStep(ctx: Ctx, mr: { mrType: string; jobDocId: string | null; plantId: string; lines: { itemId: string }[] }): Promise<Set<string>> {
    if (!isJobDemand(mr.mrType as MrType, mr.jobDocId)) return new Set();
    return this.policies.boughtForStock(ctx, [...new Set(mr.lines.map((l) => l.itemId))], [mr.plantId]);
  }

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  private async day(ctx: Ctx, companyId: string, value: string | null | undefined, what: string) {
    const today = await this.today(ctx, companyId);
    if (!value) return today;
    const d = String(value).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new DomainError(`${what} is a date like ${today}`, 422);
    if (d > today) throw new DomainError(`${what} cannot be in the future`, 422);
    return d;
  }

  /** The MR (approved, its plant) and the slip's lines: its approved lines, never more than each still needs */
  private async check(ctx: Ctx, input: IssueInput) {
    if (!input.mrId) throw new DomainError('Which MR is issued? (materialRequisition)', 422);
    const mr = await this.mrs.get(ctx, input.mrId);
    if (mr.status === 'fulfilled') throw new DomainError(`${mr.number} is fulfilled: everything approved on it is issued`, 409);
    // A stopped job's MR is closed while it is stopped (its holds freed): said as the job's stop
    if (mr.status === 'closed' && mr.jobDocId) {
      const job = await this.docs.get(ctx, mr.jobDocId);
      if (job.status === 'stopped') throw new DomainError(`Transaction not allowed against stopped Work Order ${job.label}: ${mr.number} can't be issued, open it again first`, 409);
    }
    if (mr.status !== 'approved') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: stock is issued to an approved MR`, 409);
    // The job decides when its material may go out (a work order: only once released): refused at the draft, not first at Issue
    if (mr.jobDocId) await this.jobHooks.issuing(ctx, (await this.docs.get(ctx, mr.jobDocId)).docType, { mrNumber: mr.number as string, jobDocId: mr.jobDocId, mrLineIds: Array.isArray(input.lines) ? input.lines.map((l) => l.mrLineId).filter((x): x is string => typeof x === 'string') : [] });
    if (!input.issuedTo) throw new DomainError('Who takes the goods? (issued to)', 422);
    const [person] = await ctx.tx.select({ id: users.id }).from(users).where(eq(users.id, input.issuedTo)).limit(1);
    if (!person) throw new DomainError('The person the goods are issued to was not found', 404);
    if (!Array.isArray(input.lines) || !input.lines.length) throw new DomainError('Add at least one item to issue', 422);
    await this.mrs.assertOwnPaper(ctx, mr.jobDocId, mr.lines.filter((x) => input.lines?.some((l) => l?.mrLineId === x.id)).map((x) => x.itemId));
    const seen = new Set<string>();
    const lines = [];
    const atStep = await this.usedAtStep(ctx, mr);
    for (const [i, l] of input.lines.entries()) {
      const line = mr.lines.find((x) => x.id === l?.mrLineId);
      if (!line) throw new DomainError(`Line ${i + 1} is not a line of ${mr.number}`, 422);
      if (atStep.has(line.itemId)) throw new DomainError(`"${line.itemName}" is floor stock: what the job uses is recorded at its Operation Card, not issued`, 422);
      if (seen.has(line.id)) throw new DomainError(`"${line.itemName}" is on the slip twice: change the quantity there instead`, 422);
      seen.add(line.id);
      if (line.decision !== 'approved') throw new DomainError(`"${line.itemName}" is ${line.decision} on ${mr.number}: only approved lines are issued`, 409);
      if (line.alternativeOf && !line.substituteOkAt) throw new DomainError(`"${line.itemName}" is used instead of another paper: it is issued once that is signed on ${mr.number} (Inventory › Review)`, 409);
      if (!(typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0)) throw new DomainError(`"${line.itemName}": the quantity to issue must be more than 0`, 422);
      const units = await unitsOf(ctx);
      units.assertQuantity(l.quantity, units.of(l.uom || line.uom), `"${line.itemName}"`);
      const quantity = q3(units.round(await this.items.toStockUnits(ctx, line.itemId, l.quantity, l.uom || line.uom), line.uom));
      // ERPNext's words (Stock Entry: Excess Material Transfer): the row, the item, the most it may take and its Material Request
      if (q3(quantity - line.issueRoom) > 0) throw new DomainError(`Row #${i + 1}: Item ${line.itemName} cannot be transferred more than ${line.issueRoom} ${line.uom} against Material Request ${mr.number} (${line.stillToIssue} still to issue${line.issueRoom > line.stillToIssue ? `, the rest the over-issue allowance` : ''}; ${quantity} asked)`, 422);
      if (l.storageLocationId) {
        const [loc] = await ctx.tx.select({ plantId: storageLocations.plantId, name: storageLocations.name, kind: storageLocations.kind, status: storageLocations.status, isGroup: storageLocations.isGroup }).from(storageLocations).where(eq(storageLocations.id, l.storageLocationId)).limit(1);
        if (!loc || loc.plantId !== mr.plantId) throw new DomainError(`"${line.itemName}": issue from ${mr.number}'s own plant's store`, 422);
        if (!USABLE_KINDS.includes(loc.kind) || loc.status !== 1) throw new DomainError(`"${line.itemName}": ${loc.name} is not a place stock is issued from (a store or the production floor)`, 422);
        assertNotGroup(loc, `"${line.itemName}"`);
      }
      // A batch asked for (with or without its place); none: the lots in their order
      const batch = typeof l.batch === 'string' && l.batch.trim() ? l.batch.trim() : null;
      lines.push({ lineNo: i + 1, mrLineId: line.id, itemId: line.itemId, quantity, storageLocationId: l.storageLocationId ?? null, batch, remarks: l.remarks?.trim() || null });
    }
    return { mr, lines };
  }

  async create(ctx: Ctx, input: IssueInput, actor?: Principal) {
    const { mr, lines } = await this.check(ctx, input);
    if (actor) assertCan(actor, POST, { companyId: mr.companyId, plantId: mr.plantId }, `issue stock to ${mr.number}`);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: MI, companyId: mr.companyId, plantId: mr.plantId, from: { id: mr.id, relation: 'issued_as' } });
    await ctx.tx.insert(materialIssues).values({
      id, tenantId: ctx.tenantId, companyId: mr.companyId, plantId: mr.plantId, mrId: mr.id, issueDate: await this.day(ctx, mr.companyId, input.issueDate, 'The issue date'),
      issuedTo: input.issuedTo as string, operatorId: input.operatorId ?? null, departmentId: input.departmentId ?? mr.departmentId ?? null, remarks: input.remarks?.trim() || null, createdBy: ctx.userId,
    });
    await ctx.tx.insert(materialIssueLines).values(lines.map((l) => ({ tenantId: ctx.tenantId, issueId: id, ...l, quantity: String(l.quantity) })));
    return this.get(ctx, id);
  }

  /** Locked for a step: read without a draft's plan (the step reads its lots itself, at once) */
  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from material_issues where id = ${id} for update`);
    return this.get(ctx, id, { plan: false });
  }

  /** A draft only: who takes it, the date, remarks and lines as given (checked again against the MR) */
  async update(ctx: Ctx, id: string, input: IssueInput, actor?: Principal) {
    const mi = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }, `edit ${mi.number}`);
    if (mi.status !== 'draft') throw new DomainError(`${mi.number} is ${mi.status.replace(/_/g, ' ')}; only a draft issue can be edited.`, 409);
    const merged: IssueInput = {
      mrId: mi.mrId, issuedTo: input.issuedTo ?? mi.issuedTo, operatorId: input.operatorId !== undefined ? input.operatorId : mi.operatorId,
      departmentId: input.departmentId !== undefined ? input.departmentId : mi.departmentId, remarks: input.remarks !== undefined ? input.remarks : mi.remarks,
      lines: input.lines ?? mi.lines.map((l) => ({ mrLineId: l.mrLineId, quantity: l.quantity, uom: l.stockUom, storageLocationId: l.storageLocationId, batch: l.batch, remarks: l.remarks })),
    };
    const { lines } = await this.check(ctx, merged);
    const issueDate = input.issueDate !== undefined ? await this.day(ctx, mi.companyId, input.issueDate, 'The issue date') : mi.issueDate;
    await ctx.tx.update(materialIssues).set({ issuedTo: merged.issuedTo as string, operatorId: merged.operatorId ?? null, departmentId: merged.departmentId ?? null, remarks: merged.remarks?.trim() || null, issueDate, updatedAt: new Date() }).where(eq(materialIssues.id, id));
    await ctx.tx.delete(materialIssueLines).where(eq(materialIssueLines.issueId, id));
    await ctx.tx.insert(materialIssueLines).values(lines.map((l) => ({ tenantId: ctx.tenantId, issueId: id, ...l, quantity: String(l.quantity) })));
    const before = mi.lines.map((l) => [l.mrLineId, l.quantity]);
    const after = lines.map((l) => [l.mrLineId, l.quantity]);
    const changes = [];
    if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'lines', from: before, to: after });
    if (merged.issuedTo !== mi.issuedTo) changes.push({ field: 'issued to', from: mi.issuedTo, to: merged.issuedTo });
    if (issueDate !== mi.issueDate) changes.push({ field: 'issue date', from: mi.issueDate, to: issueDate });
    if (changes.length) await this.audit.record(ctx, { docType: MI, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /**
   * The lots a line is issued from, in order (issueOrderOf): one place and batch asked for is that lot; else the usable
   * lots with stock (of the place or batch asked, if one is), the item's issue location first when nothing is asked. For
   * an MR line with goods bought for it, its own lots first (owner 2026-11-17: the lots its GRNs received, in that order),
   * and another job's own lots only after the free ones; a batch asked is kept as asked
   */
  private async lotsFor(ctx: Ctx, companyId: string, plantId: string, line: { mrLineId?: string | null; itemId: string; itemName: string; itemType: string; storageLocationId: string | null; batch: string | null }, onDate: string) {
    if (line.storageLocationId && line.batch !== null) {
      const [loc] = await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, line.storageLocationId)).limit(1);
      return [{ storageLocationId: line.storageLocationId, locationName: loc?.name ?? '', batch: line.batch, quantity: null as number | null }];
    }
    const res = await ctx.tx.execute<{ storage_location_id: string; location_name: string; batch: string; quantity: string; expiry: string | null }>(sql`
      select b.storage_location_id, l.name as location_name, b.batch, b.quantity, sb.expiry_date as expiry
      from stock_balances b join storage_locations l on l.id = b.storage_location_id
      left join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      where b.item_id = ${line.itemId} and b.plant_id = ${plantId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 and l.kind in ${USABLE_KINDS} and l.status = 1
      order by sb.expiry_date asc nulls last,
        (select min(m.moment) from stock_movements m where m.storage_location_id = b.storage_location_id and m.item_id = b.item_id and m.batch = b.batch and m.stock_type = b.stock_type and m.special_stock = b.special_stock and m.special_ref = b.special_ref and m.quantity > 0) asc nulls last,
        b.batch, b.storage_location_id`);
    const out: { storageLocationId: string; locationName: string; batch: string; quantity: number | null }[] = [];
    for (const r of res.rows) {
      const state = r.batch ? (await this.batches.record(ctx, companyId, line.itemId, r.batch))?.state ?? null : null;
      if (unusableWhy(line.itemName, state, onDate)) continue;
      out.push({ storageLocationId: r.storage_location_id, locationName: r.location_name, batch: r.batch, quantity: q3(Number(r.quantity)) });
    }
    const issueLocationId = line.storageLocationId ? null : (await this.storage.of(ctx, { plantId, item: { id: line.itemId, itemType: line.itemType } })).issueLocationId;
    const ordered = issueOrderOf(out, { askedLocationId: line.storageLocationId, askedBatch: line.batch, issueLocationId });
    if (line.batch !== null || ordered.length < 2) return ordered;
    return claimOrderOf(ordered, await this.reservations.claimsFor(ctx, line.itemId, plantId, line.mrLineId ?? null));
  }

  /**
   * The store lots an MR line would be taken from now, in the order Issue takes them (expiry, oldest first; its own goods
   * first, another job's after the free ones): for store material that goes straight to a job worker on a job work
   * challan (owner 2026-12-25), with no issue slip
   */
  async storeLotsOf(ctx: Ctx, h: { companyId: string; plantId: string; onDate: string }, line: { mrLineId: string; itemId: string; itemName: string; itemType: string }) {
    const lots = await this.lotsFor(ctx, h.companyId, h.plantId, { ...line, storageLocationId: null, batch: null }, h.onDate);
    return lots.map((l) => ({ storageLocationId: l.storageLocationId, locationName: l.locationName, batch: l.batch, quantity: l.quantity ?? 0 }));
  }

  /** Where a draft's line will be taken from as stock stands now (what Issue would do), and what it is short of */
  private async plannedFrom(ctx: Ctx, h: { companyId: string; plantId: string; issueDate: string }, line: { mrLineId?: string | null; itemId: string; itemName: string; itemType: string; storageLocationId: string | null; batch: string | null; quantity: number }) {
    const lots = await this.lotsFor(ctx, h.companyId, h.plantId, line, h.issueDate);
    if (lots.length === 1 && lots[0].quantity === null) return { from: [{ storageLocationId: lots[0].storageLocationId, locationName: lots[0].locationName, batch: lots[0].batch, quantity: line.quantity }], short: 0 };
    const { picks, short } = takenFrom(lots.map((l) => ({ ...l, quantity: l.quantity ?? 0 })), line.quantity);
    return { from: picks.map((p) => ({ storageLocationId: p.storageLocationId, locationName: p.locationName, batch: p.batch, quantity: p.take })), short };
  }

  /**
   * The places an MR's open lines can be issued from (the slip line's From): per approved line still to issue, the
   * usable stock by place and the item's issue location (none: the lots in their order wherever they are)
   */
  async placesFor(ctx: Ctx, mrId: string) {
    const mr = await this.mrs.get(ctx, mrId);
    const today = await this.today(ctx, mr.companyId);
    const out = [];
    const atStep = await this.usedAtStep(ctx, mr);
    for (const line of mr.lines.filter((l) => l.decision === 'approved' && l.stillToIssue > 0)) {
      const [item] = await ctx.tx.select({ itemType: items.itemType }).from(items).where(eq(items.id, line.itemId)).limit(1);
      const lots = await this.lotsFor(ctx, mr.companyId, mr.plantId, { mrLineId: line.id, itemId: line.itemId, itemName: line.itemName, itemType: item.itemType, storageLocationId: null, batch: null }, today);
      const { issueLocationId } = await this.storage.of(ctx, { plantId: mr.plantId, item: { id: line.itemId, itemType: item.itemType } });
      const places = new Map<string, { storageLocationId: string; locationName: string; quantity: number }>();
      for (const l of lots) {
        const at = places.get(l.storageLocationId) ?? { storageLocationId: l.storageLocationId, locationName: l.locationName, quantity: 0 };
        at.quantity = q3(at.quantity + (l.quantity ?? 0));
        places.set(l.storageLocationId, at);
      }
      const [issueAt] = issueLocationId ? await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, issueLocationId)).limit(1) : [];
      out.push({ mrLineId: line.id, itemId: line.itemId, uom: line.uom, issueLocationId, issueLocationName: issueAt?.name ?? null, places: [...places.values()], atStep: atStep.has(line.itemId) });
    }
    return out;
  }

  /**
   * A Pick List of MRs (ERPNext: Pick List, Get Item Locations; Dynamics 365: the picking list): each approved line still
   * to issue (but floor stock used at a step), where it would be taken from now (the lots Issue takes: earliest expiry,
   * then the oldest, the item's issue location first) and what is short; and the walk: every pick sorted by bin
   */
  async pickList(ctx: Ctx, mrIds: string[]) {
    const mrsOut = [];
    const walk: { locationName: string; storageLocationId: string; itemName: string; uom: string; batch: string; quantity: number; mrId: string; mrNumber: string; lineNo: number }[] = [];
    const short: { itemName: string; uom: string; short: number; mrNumber: string; lineNo: number }[] = [];
    let today: string | null = null;
    for (const mrId of mrIds) {
      const mr = await this.mrs.get(ctx, mrId);
      if (mr.status !== 'approved') continue;
      today = today ?? await this.today(ctx, mr.companyId);
      const atStep = await this.usedAtStep(ctx, mr);
      const lines = [];
      for (const line of mr.lines.filter((l) => l.decision === 'approved' && l.stillToIssue > 0 && !atStep.has(l.itemId))) {
        const [item] = await ctx.tx.select({ itemType: items.itemType }).from(items).where(eq(items.id, line.itemId)).limit(1);
        const plan = await this.plannedFrom(ctx, { companyId: mr.companyId, plantId: mr.plantId, issueDate: today }, { mrLineId: line.id, itemId: line.itemId, itemName: line.itemName, itemType: item.itemType, storageLocationId: null, batch: null, quantity: line.stillToIssue });
        lines.push({ lineNo: line.lineNo, itemId: line.itemId, itemName: line.itemName, uom: line.uom, quantity: line.stillToIssue, from: plan.from, short: plan.short });
        for (const f of plan.from) walk.push({ locationName: f.locationName, storageLocationId: f.storageLocationId, itemName: line.itemName, uom: line.uom, batch: f.batch ?? '', quantity: f.quantity, mrId: mr.id, mrNumber: mr.number as string, lineNo: line.lineNo });
        if (plan.short > 0) short.push({ itemName: line.itemName, uom: line.uom, short: plan.short, mrNumber: mr.number as string, lineNo: line.lineNo });
      }
      if (lines.length) mrsOut.push({ id: mr.id, number: mr.number, lines });
    }
    walk.sort((a, b) => a.locationName.localeCompare(b.locationName) || a.itemName.localeCompare(b.itemName) || a.batch.localeCompare(b.batch));
    return { today, mrs: mrsOut, walk, short };
  }

  /**
   * Issued: every line through MrService.issue, lot by lot, on the issue date; what each lot gave is kept. `scanned`
   * (owner 2027-01-01): by MR line, the pallets the store scanned, in that order: only those are taken
   */
  async issue(ctx: Ctx, id: string, actor?: Principal, scanned: Map<string, { storageLocationId: string; batch: string }[]> = new Map()) {
    const mi = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }, `issue ${mi.number}`);
    if (mi.status !== 'draft') throw new DomainError(`${mi.number} is already ${mi.status.replace(/_/g, ' ')}.`, 409);
    await this.check(ctx, { mrId: mi.mrId, issuedTo: mi.issuedTo, lines: mi.lines.map((l) => ({ mrLineId: l.mrLineId, quantity: l.quantity, uom: l.stockUom, storageLocationId: l.storageLocationId, batch: l.batch })) });
    // A short handover (audit 2026-12-13, the PDF: "post only what arrived and leave the remaining request open"): each
    // line issues what is there and says what it lacks; the MR line keeps the rest to issue. Refused only when nothing is
    // there at all (or the setting says refuse, as before)
    const postShort = (await this.settings.get<string>(ctx, SHORT_ISSUE, { companyId: mi.companyId, plantId: mi.plantId })).value !== 'refuse';
    const shorts: { line: (typeof mi.lines)[number]; got: number; message: string }[] = [];
    for (const line of mi.lines) {
      let left = line.quantity;
      const here = await this.lotsFor(ctx, mi.companyId, mi.plantId, line, mi.issueDate);
      const picks = scanned.get(line.mrLineId);
      const lots = picks ? picks.flatMap((p) => here.find((l) => l.storageLocationId === p.storageLocationId && l.batch === p.batch) ?? []) : here;
      for (const [n, lot] of lots.entries()) {
        if (left <= 0) break;
        const take = lot.quantity === null ? left : Math.min(left, lot.quantity);
        const { materialDocument, wipLocationId } = await this.mrs.issue(ctx, {
          mrId: mi.mrId, lineId: line.mrLineId, storageLocationId: lot.storageLocationId, batch: lot.batch, quantity: q3(take), uom: line.stockUom, postingDate: mi.issueDate,
          referenceDocId: id, idempotencyKey: `MI:${id}:line-${line.lineNo}:lot-${n}`, reason: `${mi.number}: issued to ${mi.issuedToName ?? 'the floor'} for ${mi.mrNumber}`,
        }, actor);
        // What left the store, at its value (a transfer into the job's work in process carries it there)
        const value = -materialDocument.movements.filter((m) => m.quantity < 0).reduce((t, m) => t + m.value, 0);
        await ctx.tx.insert(materialIssueLots).values({ tenantId: ctx.tenantId, lineId: line.id, storageLocationId: lot.storageLocationId, batch: lot.batch, quantity: String(q3(take)), value: String(roundTo(value, 4)), materialDocId: materialDocument.id, wipLocationId });
        left = q3(left - take);
      }
      if (left > 0) {
        const got = q3(line.quantity - left);
        const at = line.storageLocationId ? ` at ${lots[0]?.locationName || (await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, line.storageLocationId)).limit(1))[0]?.name || 'the place asked'}` : '';
        const message = `Not enough stock of ${line.itemName}${at}: ${got} ${line.stockUom} available to issue (${line.quantity} asked)`;
        if (!postShort) throw new DomainError(message, 409);
        shorts.push({ line, got, message });
      }
    }
    if (shorts.length) {
      if (shorts.length === mi.lines.length && shorts.every((x) => x.got <= 0)) throw new DomainError(shorts.length === 1 ? shorts[0].message : `Nothing to issue: ${shorts.map((x) => x.message).join('; ')}`, 409);
      // The slip says what was handed over: a short line its quantity, a line with none taken off; the MR keeps the rest open
      for (const x of shorts) {
        if (x.got > 0) await ctx.tx.update(materialIssueLines).set({ quantity: String(x.got) }).where(eq(materialIssueLines.id, x.line.id));
        else await ctx.tx.delete(materialIssueLines).where(eq(materialIssueLines.id, x.line.id));
      }
      await this.audit.event(ctx, { docType: MI, docId: id, kind: 'short', text: `issued short: ${shorts.map((x) => `${x.line.itemName} ${x.got} of ${x.line.quantity} ${x.line.stockUom}`).join('; ')} (the rest stays open on the MR)` });
    }
    await this.docs.transition(ctx, { id, action: 'issue' });
    // The floor confirms what arrived (decided now: turning the setting off later leaves this slip waiting as it was)
    const needsReceipt = (await this.settings.get<boolean>(ctx, ISSUE_RECEIVER_CONFIRMS, { companyId: mi.companyId, plantId: mi.plantId })).value === true;
    await ctx.tx.update(materialIssues).set({ issuedAt: new Date(), issuedBy: ctx.userId, needsReceipt, updatedAt: new Date() }).where(eq(materialIssues.id, id));
    return this.get(ctx, id);
  }

  /**
   * Confirm receipt (owner 2026-12-13, the workflow PDF: "receiver confirms actual qty; short handover posts only what
   * arrived and leaves the rest open"): the floor says, line by line, what arrived (all of it when a line is not given).
   * What did not arrive goes back into the lot it left, as the slip's return with the floor's note, and its MR line needs
   * it again; what arrived counts for the job. Production's right (jobcardgenerate_update) or the store's (stock_post)
   */
  async receive(ctx: Ctx, id: string, input: IssueReceiveInput, actor?: Principal) {
    const mi = await this.locked(ctx, id);
    if (actor && !can(actor, 'jobcardgenerate_update', { companyId: mi.companyId, plantId: mi.plantId })) assertCan(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }, `confirm receipt of ${mi.number}`);
    if (mi.status !== 'issued') throw new DomainError(`${mi.number} is ${mi.status.replace(/_/g, ' ')}: only an issued slip is received`, 409);
    if (!mi.needsReceipt) throw new DomainError(`${mi.number} was posted to the floor at once: nothing to confirm`, 409);
    if (mi.receivedAt) throw new DomainError(`${mi.number}: its receipt is already confirmed`, 409);
    const given = new Map((Array.isArray(input.lines) ? input.lines : []).map((l) => [String(l?.lineId), Number(l?.quantity)]));
    for (const lineId of given.keys()) if (!mi.lines.some((l) => l.id === lineId)) throw new DomainError('That line is not on this issue', 422);
    const got = mi.lines.map((l) => {
      const q = given.has(l.id) ? given.get(l.id) as number : l.issuedQty;
      if (!Number.isFinite(q) || q < 0) throw new DomainError(`"${l.itemName}": enter what arrived (0 or more)`, 422);
      if (q3(q - l.issuedQty) > 0) throw new DomainError(`"${l.itemName}": ${q} ${l.stockUom} arrived is more than the ${l.issuedQty} issued`, 422);
      return { line: l, received: q3(q), missing: q3(l.issuedQty - q) };
    });
    const note = String(input.note ?? '').trim();
    const short = got.filter((x) => x.missing > 0);
    if (short.length && note.length < MIN_REASON) throw new DomainError(`Say what happened to what did not arrive (at least ${MIN_REASON} characters)`, 422);
    for (const x of got) await ctx.tx.update(materialIssueLines).set({ receivedQty: String(x.received) }).where(eq(materialIssueLines.id, x.line.id));
    await ctx.tx.update(materialIssues).set({ receivedAt: new Date(), receivedBy: ctx.userId, receiveNote: note || null, updatedAt: new Date() }).where(eq(materialIssues.id, id));
    // What did not arrive: back to the store, the MR line open for it again
    if (short.length) {
      await this.recordReturn(ctx, id, {
        returnDate: await this.today(ctx, mi.companyId),
        lines: short.map((x) => ({ lineId: x.line.id, quantity: x.missing, uom: x.line.stockUom, returnTo: 'stock' as const, reason: `did not arrive on the floor: ${note}` })),
      }, actor && can(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }) ? actor : undefined);
    }
    await this.audit.event(ctx, { docType: MI, docId: id, kind: 'receive', text: short.length
      ? `received on the floor: ${got.map((x) => `${x.line.itemName} ${x.received} of ${x.line.issuedQty} ${x.line.stockUom}`).join('; ')}; the rest went back to the store and stays open on the MR (${note})`
      : `received on the floor in full${note ? ` (${note})` : ''}` });
    return this.get(ctx, id);
  }

  /** The plant's quarantine location (damaged goods back from the floor go there as blocked stock) */
  private async quarantineOf(ctx: Ctx, plantId: string) {
    const [q] = await ctx.tx.select({ id: storageLocations.id }).from(storageLocations)
      .where(and(eq(storageLocations.plantId, plantId), eq(storageLocations.kind, 'quarantine'), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false))).orderBy(asc(storageLocations.code)).limit(1);
    if (!q) throw new DomainError('The plant has no quarantine location for goods damaged at the machine: set one up first, or return them to stock', 409);
    return q.id;
  }

  /**
   * Stock back from the floor (SAP 262): per line, never more than is out on it; into the lots it left (the last one
   * first) at the value it left with, or into the plant's quarantine as blocked stock; the MR line needs it again
   */
  async recordReturn(ctx: Ctx, id: string, input: IssueReturnInput, actor?: Principal) {
    const mi = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }, `record a return on ${mi.number}`);
    await this.mrs.lock(ctx, mi.mrId);
    if (mi.status !== 'issued' && mi.status !== 'partially_returned') throw new DomainError(`${mi.number} is ${mi.status.replace(/_/g, ' ')}: only an issued slip takes returns`, 409);
    if (!Array.isArray(input.lines) || !input.lines.filter((l) => Number(l?.quantity) > 0).length) throw new DomainError('Enter what came back', 422);
    const returnDate = await this.day(ctx, mi.companyId, input.returnDate, 'The return date');
    if (returnDate < mi.issueDate) throw new DomainError(`The return date ${returnDate} is before the issue (${mi.issueDate})`, 422);
    let no = mi.returns.length;
    // The job whose work in process an issue into it went to; what of it may still go back (paper its steps did not use)
    const { jobDocId } = await this.mrs.get(ctx, mi.mrId);
    const pools = await this.returnableOf(ctx, jobDocId);
    for (const r of input.lines.filter((x) => Number(x?.quantity) > 0)) {
      const line = mi.lines.find((l) => l.id === r.lineId);
      if (!line) throw new DomainError('That line is not on this issue', 422);
      const reason = String(r.reason ?? '').trim();
      if (reason.length < MIN_REASON) throw new DomainError(`"${line.itemName}": give the reason for the return (at least ${MIN_REASON} characters)`, 422);
      const to = r.returnTo === 'quarantine' ? 'quarantine' : 'stock';
      // A place the factory turned off (Master › Reasons › Material return: back to) is refused
      await assertOffered(ctx, 'issue_return_target', to);
      const units = await unitsOf(ctx);
      if (Number.isFinite(Number(r.quantity))) units.assertQuantity(Number(r.quantity), units.of(r.uom || line.stockUom), `"${line.itemName}"`);
      const quantity = q3(units.round(await this.items.toStockUnits(ctx, line.itemId, Number(r.quantity), r.uom || line.stockUom), line.stockUom));
      if (q3(quantity - line.outQty) > 0) throw new DomainError(`"${line.itemName}": only ${line.outQty} ${line.stockUom} ${line.outQty === 1 ? 'is' : 'are'} out on ${mi.number} (${quantity} back)`, 422);
      // Back into the lots it left, the last one first, at the value per unit each gave
      let left = quantity;
      const legs = [];
      const quarantine = to === 'quarantine' ? await this.quarantineOf(ctx, mi.plantId) : null;
      // What of each batch the job still has in work in process: its steps (or a job worker's challan) take the oldest
      // batch first, so a lot issued last may be gone already while an earlier one is still there (the 50-order run
      // 2026-12-25: a film's last Kg sat in another batch than the one tried)
      const inWip = await this.inWipOf(ctx, jobDocId, line);
      for (const lot of [...line.lots].reverse()) {
        if (left <= 0) break;
        const key = `${lot.wipLocationId}|${lot.batch}`;
        const room = lot.wipLocationId ? q3(Math.min(lot.quantity - lot.returned, inWip.get(key) ?? 0)) : q3(lot.quantity - lot.returned);
        if (room <= 0) continue;
        if (lot.wipLocationId) inWip.set(key, q3((inWip.get(key) ?? 0) - Math.min(left, room)));
        const take = Math.min(left, room);
        // Out of the job's work in process (SAP 312; ERPNext: a return of components), its value with it; else back
        // from the floor at the value per unit it left with (SAP 262)
        legs.push(lot.wipLocationId ? {
          movementType: 'return_from_job', itemId: line.itemId, storageLocationId: lot.wipLocationId, batch: lot.batch, specialStock: 'job', specialRef: jobDocId as string,
          quantity: q3(take), uom: line.stockUom, toStorageLocationId: quarantine ?? lot.storageLocationId, toStockType: quarantine ? 'blocked' : 'unrestricted', toSpecialStock: '',
        } : {
          movementType: 'issue_return', itemId: line.itemId, storageLocationId: quarantine ?? lot.storageLocationId, batch: lot.batch, stockType: quarantine ? 'blocked' : 'unrestricted',
          quantity: q3(take), uom: line.stockUom, rate: lot.quantity > 0 ? lot.value / lot.quantity : 0,
        });
        left = q3(left - take);
      }
      // Its lots' batches used up in the job's work in process (its steps take the oldest batch first): said, not an empty posting
      if (left > 0) {
        const can = q3(quantity - left);
        throw new DomainError(`"${line.itemName}": ${can > 0 ? `only ${can} ${line.stockUom} of what ${mi.number} issued is` : `nothing ${mi.number} issued is`} still in the job's work in process (its steps used those batches first): ${quantity} can't go back on it`, 422);
      }
      // Out of the job's work in process: never sheets its steps already took (printed or wasted there)
      const fromWip = q3(legs.filter((l) => l.movementType === 'return_from_job').reduce((t, l) => t + l.quantity, 0));
      const pool = fromWip > 0 ? pools.find((p) => p.itemIds.includes(line.itemId)) : undefined;
      if (pool) {
        if (q3(fromWip - pool.left) > 0) throw new DomainError(`"${line.itemName}": only ${pool.left} ${line.stockUom} ${pool.left === 1 ? 'is' : 'are'} still unused in the job's work in process (${quantity} back): ${pool.why}`, 422);
        pool.left = q3(pool.left - fromWip);
      }
      no += 1;
      await this.postReturn(ctx, mi, { line, legs, quantity, to, reason, returnDate, no }, actor);
    }
    await this.followReturns(ctx, id);
    return this.get(ctx, id);
  }

  /** What of each batch (location|batch) the job still has in its work in process, for a slip line's lots */
  private async inWipOf(ctx: Ctx, jobDocId: string | null | undefined, line: { itemId: string; lots: { wipLocationId?: string | null }[] }) {
    const inWip = new Map<string, number>();
    if (jobDocId && line.lots.some((l) => l.wipLocationId)) {
      const rows = await ctx.tx.select({ locationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
        .where(and(eq(stockBalances.itemId, line.itemId), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, jobDocId), eq(stockBalances.stockType, 'unrestricted')));
      for (const b of rows) inWip.set(`${b.locationId}|${b.batch}`, q3(Number(b.quantity)));
    }
    return inWip;
  }

  /**
   * How much of a slip line can still come back (in its stock unit): what is out on its lots, a lot into the job's work in
   * process only as much as its batch still has there (2026-12-25: an extra issued from a newer batch may be used first)
   */
  async canComeBack(ctx: Ctx, id: string, lineId: string) {
    const mi = await this.get(ctx, id);
    const line = mi.lines.find((l) => l.id === lineId);
    if (!line) return 0;
    const { jobDocId } = await this.mrs.get(ctx, mi.mrId);
    const inWip = await this.inWipOf(ctx, jobDocId, line);
    let total = 0;
    for (const lot of [...line.lots].reverse()) {
      const key = `${lot.wipLocationId}|${lot.batch}`;
      const room = lot.wipLocationId ? q3(Math.min(lot.quantity - lot.returned, inWip.get(key) ?? 0)) : q3(lot.quantity - lot.returned);
      if (room <= 0) continue;
      if (lot.wipLocationId) inWip.set(key, q3((inWip.get(key) ?? 0) - room));
      total = q3(total + room);
    }
    return Math.min(total, line.outQty);
  }

  /** One line's return posted (its legs, one material document) and recorded on the slip; the MR line needs it again */
  private async postReturn(ctx: Ctx, mi: { id: string; number: string | null; mrId: string; companyId: string }, r: { line: { id: string; mrLineId: string }; legs: Record<string, unknown>[]; quantity: number; to: 'stock' | 'quarantine'; reason: string; returnDate: string; no: number }, actor?: Principal) {
    // A lot on a Quality Hold (or rejected on one) comes back into blocked stock, wherever it goes (owner 2026-12-21)
    const records = await this.batches.records(ctx, mi.companyId, r.legs.map((l) => ({ itemId: l.itemId as string, batch: String(l.batch ?? '') })));
    for (const l of r.legs) {
      if (!isHeld(records.get(`${l.itemId as string}|${String(l.batch ?? '')}`)?.state ?? null)) continue;
      if (l.movementType === 'return_from_job') l.toStockType = 'blocked';
      else l.stockType = 'blocked';
    }
    const posted = await this.ledger.post(ctx, {
      postingDate: r.returnDate, reference: { docId: mi.id }, idempotencyKey: `MI:${mi.id}:return-${r.no}`, reason: `${mi.number}: back from the floor (${r.to === 'quarantine' ? 'to quarantine' : 'to stock'}): ${r.reason}`,
      // Taken back on its MR line (the ledger's source line: the line's issued figure is checked against it)
      lines: r.legs.map((l) => ({ ...l, source: { docType: SOURCE_MR_LINE, lineId: r.line.mrLineId } })) as never,
    }, { ...(actor ? { actor } : {}), fromDocument: true });
    await ctx.tx.insert(materialIssueReturns).values({ tenantId: ctx.tenantId, issueId: mi.id, lineId: r.line.id, returnNo: r.no, returnDate: r.returnDate, quantity: String(r.quantity), returnTo: r.to, reason: r.reason, materialDocId: posted.id, returnedBy: ctx.userId });
    await this.mrs.takeReturn(ctx, mi.mrId, r.line.mrLineId, r.quantity);
  }

  /**
   * Everything still in a job's work in process back (manufacturing F8; ERPNext: Return Components): each lot that is
   * there goes back on the issue slip it came on (the newest first, each slip's last lot first), to the place it left
   * (or the plant's quarantine as blocked stock), at its value, as that slip's return with the reason; its MR line needs
   * it again. Returns what went back, per slip
   */
  async returnFromWip(ctx: Ctx, jobDocId: string, mrIds: string[], input: { reason?: string | null; returnTo?: 'stock' | 'quarantine'; returnDate?: string | null }, actor?: Principal) {
    const reason = String(input.reason ?? '').trim();
    if (reason.length < MIN_REASON) throw new DomainError(`Give the reason for the return (at least ${MIN_REASON} characters)`, 422);
    const to = input.returnTo === 'quarantine' ? 'quarantine' : 'stock';
    await assertOffered(ctx, 'issue_return_target', to);
    const wip = await ctx.tx.select({ itemId: stockBalances.itemId, locationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, jobDocId), sql`${stockBalances.quantity} > 0`));
    if (!wip.length) throw new DomainError('Nothing is left in its work in process', 409);
    const left = new Map(wip.map((w) => [`${w.itemId}|${w.locationId}|${w.batch}`, q3(Number(w.quantity))]));
    // Only what its steps did not use goes back (owner 2026-12-12): of its paper, the sheets still blank; the rest was
    // printed or wasted at its steps and stays to be used by its receipt
    let used = 0;
    for (const pool of await this.returnableOf(ctx, jobDocId)) {
      const lots = wip.filter((w) => pool.itemIds.includes(w.itemId));
      let over = q3(lots.reduce((t, w) => t + Number(w.quantity), 0) - pool.most);
      for (const w of lots) {
        if (over <= 0) break;
        const k = `${w.itemId}|${w.locationId}|${w.batch}`;
        const keep = q3(Math.min(over, left.get(k) ?? 0));
        left.set(k, q3((left.get(k) ?? 0) - keep));
        over = q3(over - keep);
        used = q3(used + keep);
      }
    }
    if (![...left.values()].some((q) => q > 0)) throw new DomainError(`Nothing unused is left in its work in process: the ${used} in it ${used === 1 ? 'was' : 'were'} used at its steps`, 409);
    const slips = mrIds.length ? await ctx.tx.select({ id: materialIssues.id }).from(materialIssues).innerJoin(documents, eq(documents.id, materialIssues.id))
      .where(and(inArray(materialIssues.mrId, mrIds), inArray(documents.status, ['issued', 'partially_returned']))).orderBy(desc(documents.createdAt)) : [];
    const done: { number: string | null; lines: { itemName: string; quantity: number; uom: string }[] }[] = [];
    for (const { id } of slips) {
      const mi = await this.locked(ctx, id);
      await this.mrs.lock(ctx, mi.mrId);
      const returnDate = await this.day(ctx, mi.companyId, input.returnDate, 'The return date');
      if (returnDate < mi.issueDate) throw new DomainError(`The return date ${returnDate} is before ${mi.number} (${mi.issueDate})`, 422);
      const quarantine = to === 'quarantine' ? await this.quarantineOf(ctx, mi.plantId) : null;
      let no = mi.returns.length;
      const back: { itemName: string; quantity: number; uom: string }[] = [];
      for (const line of mi.lines) {
        let room = line.outQty;
        const legs: Record<string, unknown>[] = [];
        for (const lot of [...line.lots].reverse()) {
          if (room <= 0 || !lot.wipLocationId) continue;
          const k = `${line.itemId}|${lot.wipLocationId}|${lot.batch}`;
          const take = q3(Math.min(room, q3(lot.quantity - lot.returned), left.get(k) ?? 0));
          if (take <= 0) continue;
          legs.push({
            movementType: 'return_from_job', itemId: line.itemId, storageLocationId: lot.wipLocationId, batch: lot.batch, specialStock: 'job', specialRef: jobDocId,
            quantity: take, uom: line.stockUom, toStorageLocationId: quarantine ?? lot.storageLocationId, toStockType: quarantine ? 'blocked' : 'unrestricted', toSpecialStock: '',
          });
          left.set(k, q3((left.get(k) ?? 0) - take));
          room = q3(room - take);
        }
        const quantity = q3(legs.reduce((t, l) => t + (l.quantity as number), 0));
        if (quantity <= 0) continue;
        no += 1;
        await this.postReturn(ctx, mi, { line, legs, quantity, to, reason, returnDate, no }, actor);
        back.push({ itemName: line.itemName, quantity, uom: line.stockUom });
      }
      if (back.length) {
        await this.followReturns(ctx, id);
        done.push({ number: mi.number, lines: back });
      }
    }
    const untraced = [...left.entries()].filter(([, q]) => q > 0);
    if (untraced.length) throw new DomainError(`${untraced.length} lot${untraced.length === 1 ? '' : 's'} in its work in process came on no issue slip of its MRs: return ${untraced.length === 1 ? 'it' : 'them'} by hand`, 409);
    return done;
  }

  /** The slip's status from what is out on it: issued (nothing back), partly returned, returned (everything back) */
  private async followReturns(ctx: Ctx, id: string) {
    const mi = await this.get(ctx, id);
    const back = mi.lines.reduce((t, l) => t + l.returnedQty, 0);
    const out = mi.lines.reduce((t, l) => t + l.outQty, 0);
    const want = back <= 0 ? 'issued' : out <= 0 ? 'returned' : 'partially_returned';
    if (want === mi.status) return;
    const action = { issued: 'unreturn_all', partially_returned: mi.status === 'issued' ? 'return_part' : 'unreturn_part', returned: 'return_all' }[want] as string;
    await this.docs.transition(ctx, { id, action });
  }

  /** A return cancelled (its posting reversed: refused when that stock was used since); the MR line has it issued again */
  async cancelReturn(ctx: Ctx, id: string, returnNo: number, reason: string, actor?: Principal) {
    const why = String(reason ?? '').trim() || 'Return cancelled';
    const mi = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }, `cancel a return on ${mi.number}`);
    const r = mi.returns.find((x) => x.returnNo === returnNo);
    if (!r) throw new DomainError(`${mi.number} has no return ${returnNo}`, 404);
    if (r.cancelledAt) throw new DomainError(`That return on ${mi.number} is already cancelled`, 409);
    const line = mi.lines.find((l) => l.id === r.lineId) as (typeof mi.lines)[number];
    await this.mrs.assertIssuableAgain(ctx, mi.mrId, line.mrLineId, r.quantity);
    await this.ledger.reverse(ctx, r.materialDocId, `${mi.number}: return cancelled: ${why}`, { ...(actor ? { actor } : {}), forMrLineId: line.mrLineId, fromDocument: true });
    await ctx.tx.update(materialIssueReturns).set({ cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: why }).where(and(eq(materialIssueReturns.issueId, id), eq(materialIssueReturns.returnNo, returnNo)));
    await this.mrs.takeIssueAgain(ctx, mi.mrId, line.mrLineId, r.quantity);
    await this.followReturns(ctx, id);
    return this.get(ctx, id);
  }

  /** A draft cancelled as it is; an issued slip with nothing back by reversing its postings (the MR needs the stock again) */
  async cancel(ctx: Ctx, id: string, reason: string, actor?: Principal) {
    const why = String(reason ?? '').trim();
    const mi = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }, `cancel ${mi.number}`);
    if (mi.status === 'cancelled') throw new DomainError(`${mi.number} is already cancelled`, 409);
    if (mi.status !== 'draft' && mi.status !== 'issued') throw new DomainError(`${mi.number} has stock back from the floor: it can no longer be cancelled`, 409);
    if (mi.status === 'issued' && why.length < MIN_REASON) throw new DomainError(`Give the reason for cancelling (at least ${MIN_REASON} characters)`, 422);
    if (mi.status === 'issued') {
      await this.mrs.lock(ctx, mi.mrId);
      for (const line of mi.lines) {
        for (const lot of line.lots) await this.ledger.reverse(ctx, lot.materialDocId, `${mi.number} cancelled: ${why}`, { ...(actor ? { actor } : {}), fromDocument: true });
        await this.mrs.takeReturn(ctx, mi.mrId, line.mrLineId, line.issuedQty);
      }
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why || 'Draft cancelled' });
    return this.get(ctx, id);
  }

  /** The list's Delete: a draft only, kept cancelled with its deletion flag */
  async remove(ctx: Ctx, id: string, reason: string | null | undefined, actor?: Principal) {
    const mi = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: mi.companyId, plantId: mi.plantId }, `delete ${mi.number}`);
    if (mi.status !== 'draft') throw new DomainError(`${mi.number} is ${mi.status.replace(/_/g, ' ')}; only a draft issue can be deleted (cancel it instead).`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: 'Deleted while a draft' });
    await ctx.tx.update(materialIssues).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(materialIssues.id, id));
    await this.audit.record(ctx, { docType: MI, docId: id, action: 'delete', changes: [], reason: reason?.trim() || 'No reason provided' });
    return this.get(ctx, id);
  }

  /** A cancelled slip amended: a new draft of the same MR lines and quantities (those the MR still needs), linked from it */
  async amend(ctx: Ctx, id: string, actor?: Principal) {
    const mi = await this.get(ctx, id);
    if (mi.status !== 'cancelled') throw new DomainError(`Only a cancelled issue is amended: ${mi.number} is ${mi.status.replace(/_/g, ' ')}`, 409);
    const made = await this.create(ctx, {
      mrId: mi.mrId, issuedTo: mi.issuedTo, operatorId: mi.operatorId, departmentId: mi.departmentId, remarks: mi.remarks,
      lines: mi.lines.map((l) => ({ mrLineId: l.mrLineId, quantity: l.quantity, uom: l.stockUom, storageLocationId: l.storageLocationId, batch: l.batch, remarks: l.remarks })),
    }, actor);
    await this.docs.link(ctx, { fromId: id, toId: made.id, relation: 'amended_as' });
    return made;
  }

  /** What came back of these MR lines and stayed back (a cancelled return doesn't count), by line */
  async returnedOf(ctx: Ctx, mrLineIds: string[]) {
    if (!mrLineIds.length) return new Map<string, number>();
    const rows = await ctx.tx.select({ mrLineId: materialIssueLines.mrLineId, quantity: sql<string>`sum(${materialIssueReturns.quantity})` }).from(materialIssueReturns)
      .innerJoin(materialIssueLines, eq(materialIssueLines.id, materialIssueReturns.lineId))
      .where(and(inArray(materialIssueLines.mrLineId, mrLineIds), isNull(materialIssueReturns.cancelledAt))).groupBy(materialIssueLines.mrLineId);
    return new Map(rows.map((r) => [r.mrLineId, Number(r.quantity)]));
  }

  async get(ctx: Ctx, id: string, options: { plan?: boolean } = {}) {
    const [mi] = await this.getMany(ctx, [id], options);
    if (!mi) throw new DomainError('Material Issue not found', 404);
    return mi;
  }

  /**
   * Several issues as get() gives each (in the order of `ids`; ids of no issue are left out): heads, lines, lots,
   * returns and people read once for a whole list page. A draft's plan (where each line will be taken from) only when
   * asked: a list does not show it
   */
  async getMany(ctx: Ctx, ids: string[], options: { plan?: boolean } = {}) {
    const wanted = [...new Set(ids)];
    if (!wanted.length) return [];
    const heads = await ctx.tx.select().from(materialIssues).where(inArray(materialIssues.id, wanted));
    const docRows = await ctx.tx.select({ id: documents.id, docType: documents.docType, number: documents.number, status: documents.status }).from(documents)
      .where(inArray(documents.id, [...wanted, ...heads.map((h) => h.mrId)]));
    const docOf = new Map(docRows.map((d) => [d.id, { label: this.docs.labelOf(d.docType, d.number), status: d.status }]));
    const people = await ctx.tx.select({ id: users.id, name: users.name }).from(users)
      .where(inArray(users.id, [...new Set(heads.flatMap((h) => [h.issuedTo, h.operatorId, h.issuedBy, h.receivedBy, h.createdBy]).filter((v): v is string => !!v))]));
    const nameOf = (uid: string | null) => people.find((p) => p.id === uid)?.name ?? null;
    const allLines = await ctx.tx.select({ l: materialIssueLines, itemName: items.name, itemCode: items.code, itemType: items.itemType, stockUom: items.stockUom })
      .from(materialIssueLines).innerJoin(items, eq(items.id, materialIssueLines.itemId)).where(inArray(materialIssueLines.issueId, wanted)).orderBy(asc(materialIssueLines.lineNo));
    const lineIds = allLines.map((x) => x.l.id);
    const allLots = lineIds.length ? await ctx.tx.select({ lot: materialIssueLots, locationName: storageLocations.name }).from(materialIssueLots)
      .innerJoin(storageLocations, eq(storageLocations.id, materialIssueLots.storageLocationId)).innerJoin(documents, eq(documents.id, materialIssueLots.materialDocId))
      // In the order they were issued (each line's lots by their line_no, 0205)
      .where(inArray(materialIssueLots.lineId, lineIds)).orderBy(asc(materialIssueLots.lineId), asc(materialIssueLots.lineNo)) : [];
    const allReturns = await ctx.tx.select().from(materialIssueReturns).where(inArray(materialIssueReturns.issueId, wanted)).orderBy(asc(materialIssueReturns.returnNo));
    const out = [];
    for (const id of ids) {
      const h = heads.find((x) => x.id === id);
      const doc = docOf.get(id);
      const mrDoc = h && docOf.get(h.mrId);
      if (!h || !doc || !mrDoc) continue;
      out.push(await this.shapeOf(ctx, h, doc, mrDoc, nameOf, allLines.filter((x) => x.l.issueId === id), allLots, allReturns.filter((r) => r.issueId === id), options));
    }
    return out;
  }

  /** One issue as get() gives it, from what getMany read */
  private async shapeOf(
    ctx: Ctx, h: typeof materialIssues.$inferSelect, doc: { label: string; status: string }, mrDoc: { label: string }, nameOf: (uid: string | null) => string | null,
    lines: { l: typeof materialIssueLines.$inferSelect; itemName: string; itemCode: string | null; itemType: string; stockUom: string }[],
    lots: { lot: typeof materialIssueLots.$inferSelect; locationName: string }[], returns: (typeof materialIssueReturns.$inferSelect)[], options: { plan?: boolean },
  ) {
    const id = h.id;
    const live = returns.filter((r) => !r.cancelledAt);
    // A draft: where each line will be taken from, as stock stands now
    const planned = new Map<string, Awaited<ReturnType<MaterialIssueService['plannedFrom']>>>();
    if (doc.status === 'draft' && options.plan !== false) {
      for (const { l, itemName, itemType } of lines) planned.set(l.id, await this.plannedFrom(ctx, h, { mrLineId: l.mrLineId, itemId: l.itemId, itemName, itemType, storageLocationId: l.storageLocationId, batch: l.batch, quantity: Number(l.quantity) }));
    }
    return {
      id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, mrId: h.mrId, mrNumber: mrDoc.label, issueDate: h.issueDate,
      issuedTo: h.issuedTo, issuedToName: nameOf(h.issuedTo), operatorId: h.operatorId, departmentId: h.departmentId, remarks: h.remarks,
      issuedAt: h.issuedAt, issuedBy: h.issuedBy, deletedAt: h.deletedAt,
      // The floor's confirmation (0293): waiting while issued and not confirmed
      needsReceipt: h.needsReceipt, receivedAt: h.receivedAt, receivedBy: h.receivedBy, receivedByName: nameOf(h.receivedBy), receiveNote: h.receiveNote,
      waitingReceipt: h.needsReceipt && !h.receivedAt && doc.status === 'issued', createdBy: h.createdBy, createdAt: h.createdAt, updatedAt: h.updatedAt,
      lines: lines.map(({ l, itemName, itemCode, itemType, stockUom }) => {
        const mine = lots.filter((x) => x.lot.lineId === l.id);
        const issuedQty = q3(mine.reduce((t, x) => t + Number(x.lot.quantity), 0));
        const returnedQty = q3(live.filter((r) => r.lineId === l.id).reduce((t, r) => t + Number(r.quantity), 0));
        // What came back into each lot (the last one first), for the next return's room
        let back = returnedQty;
        const lotRows = mine.map((x) => ({ storageLocationId: x.lot.storageLocationId, locationName: x.locationName, batch: x.lot.batch, quantity: Number(x.lot.quantity), value: Number(x.lot.value), materialDocId: x.lot.materialDocId, wipLocationId: x.lot.wipLocationId, returned: 0 }));
        for (const lot of [...lotRows].reverse()) { const r = Math.min(back, lot.quantity); lot.returned = q3(r); back = q3(back - r); }
        const value = mine.reduce((t, x) => t + Number(x.lot.value), 0);
        return {
          id: l.id, lineNo: l.lineNo, mrLineId: l.mrLineId, itemId: l.itemId, itemName, itemCode, itemType, stockUom, quantity: Number(l.quantity), storageLocationId: l.storageLocationId,
          batch: l.batch, remarks: l.remarks, issuedQty, receivedQty: l.receivedQty === null ? null : Number(l.receivedQty), returnedQty, outQty: q3(issuedQty - returnedQty), rate: issuedQty > 0 ? roundTo(value / issuedQty, 4) : 0, value: roundTo(value, 2), lots: lotRows,
          plannedFrom: planned.get(l.id)?.from ?? null, plannedShort: planned.get(l.id)?.short ?? null,
        };
      }),
      returns: returns.map((r) => ({
        returnNo: r.returnNo, lineId: r.lineId, returnDate: r.returnDate, quantity: Number(r.quantity), returnTo: r.returnTo as 'stock' | 'quarantine', reason: r.reason, materialDocId: r.materialDocId,
        returnedBy: r.returnedBy, cancelledAt: r.cancelledAt, cancelledBy: r.cancelledBy, cancelReason: r.cancelReason, createdAt: r.createdAt,
      })),
    };
  }

  private where(query: IssueListQuery, scope: DataScope): SQL | undefined {
    const parts: (SQL | undefined)[] = [inScope(scope, materialIssues.companyId, materialIssues.plantId), isNull(materialIssues.deletedAt)];
    const statuses = (query.status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statuses.length) parts.push(inArray(documents.status, statuses));
    if (query.mrId) parts.push(eq(materialIssues.mrId, query.mrId));
    // A job's issues only (manufacturing's Issue Material, owner 2026-11-17): its MR is a job's
    if (query.jobsOnly) parts.push(sql`exists (select 1 from material_requisitions jm where jm.id = ${qualified(materialIssues.mrId)} and jm.job_doc_id is not null)`);
    if (query.q?.trim()) {
      const like = `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      parts.push(or(ilike(documents.number, like), sql`exists (select 1 from material_issue_lines il join items i on i.id = il.item_id where il.issue_id = ${qualified(materialIssues.id)} and i.name ilike ${like})`,
        sql`exists (select 1 from documents md where md.id = ${qualified(materialIssues.mrId)} and md.number ilike ${like})`));
    }
    return and(...parts.filter((p): p is SQL => !!p));
  }

  async list(ctx: Ctx, query: IssueListQuery, scope: DataScope, paging: Paging) {
    const where = this.where(query, scope);
    const rows = await ctx.tx.select({ id: materialIssues.id }).from(materialIssues).innerJoin(documents, eq(documents.id, materialIssues.id)).where(where)
      .orderBy(desc(materialIssues.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(materialIssues).innerJoin(documents, eq(documents.id, materialIssues.id)).where(where);
    // A list row needs no draft's plan (where each line will be taken from): its page works that out
    return paged(await this.getMany(ctx, rows.map((r) => r.id), { plan: false }), n, paging);
  }

  async counts(ctx: Ctx, scope: DataScope) {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(materialIssues).innerJoin(documents, eq(documents.id, materialIssues.id))
      .where(and(inScope(scope, materialIssues.companyId, materialIssues.plantId), isNull(materialIssues.deletedAt))).groupBy(documents.status);
    const byStatus: Record<string, number> = { draft: 0, issued: 0, partially_returned: 0, returned: 0, cancelled: 0 };
    for (const r of rows) byStatus[r.status] = r.n;
    return { total: rows.reduce((t, r) => t + r.n, 0), byStatus };
  }

  /** What the issue list's tiles count (the current app's stats): today's slips in the company's own day */
  async stats(ctx: Ctx, scope: DataScope) {
    const c = await this.counts(ctx, scope);
    const res = await ctx.tx.execute<{ today: number }>(sql`
      select count(*)::int as today from material_issues mi join companies co on co.id = mi.company_id
      where mi.deleted_at is null and mi.issue_date = (now() at time zone co.time_zone)::date ${inScope(scope, sql`mi.company_id`, sql`mi.plant_id`) ? sql`and ${inScope(scope, sql`mi.company_id`, sql`mi.plant_id`)}` : sql``}`);
    return { counts: c, today: res.rows[0]?.today ?? 0 };
  }

  static readonly READ = READ;
  static readonly POST = POST;
}
