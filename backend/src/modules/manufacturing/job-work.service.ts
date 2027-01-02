import { qualified } from '../../db/sql-helpers';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { paged } from '../../common/paging';
import { localToday } from '../../common/local-dates';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import {
  companies, documents, holdStops, items, stockMovements, jobWorkOrderChoices, jobWorkOrderItems, jobWorkOrderMaterials, jobWorkOrders, jobWorkOrderTools, machineDowntimes, machines, operationTypes, scheduleSlots, stockBalances, storageLocations, suppliers, tools, workOrderOutputMaterials,
  workOrderOutputs, workOrderRuns, workOrders, jobWorkChallans, jobWorkReceipts } from '../../db/schema';
import { MachinesService } from '../masters/machines.service';
import { activeReasonsOf, reasonByCode } from '../masters/reason-views';
import { ToolsService } from '../masters/tools.service';
import { MaterialIssueService } from '../stock/material-issue.service';
import { MrService } from '../stock/mr.service';
import { SOURCE_MR_LINE, StockLedgerService } from '../stock/stock-ledger.service';
import { qcFinishWhy } from './domain/in-process-qc-rules';
import { orderHeld } from './order-holds';
import { holdNow, stopSince } from './hold-stops';
import { atWorkersAfter, dryingBefore } from './between-steps';
import { JobDetailsService } from './job-details.service';
import {
  closeWhy, JWO_WORDS, JwoStatus, materialChoiceWhy, materialSendWhy, otherLineWhy, otherStillOut, outsideOf, qcFirstWhy, receiveWhy, sendWhy, toolChoiceWhy, WASTE_BY,
} from './domain/job-work-rules';
import { OPERATION_TOOLS } from './domain/schedule-rules';
import { defaultUse, inputFor } from './domain/shop-floor-rules';
import { InProcessQcService } from './in-process-qc.service';
import { JOB_WORK, NEXT_STEP_STARTS, WORK_ORDER, JOB_WORK_CHALLAN, JOB_WORK_RECEIPT } from './manufacturing-types';
import { ReusableWasteService } from './reusable-waste.service';
import { runKey } from './shop-floor-reads';
import { ShopFloorService, plannedOf } from './shop-floor.service';

export interface JobWorkInput {
  woId?: string; seq?: unknown; downtimeId?: string | null; machineId?: string | null; changeReason?: unknown; quantity?: unknown; expectedReturn?: unknown;
  wasteBy?: unknown; vehicle?: unknown; transporter?: unknown; ewayBill?: unknown; note?: unknown;
  /** Its goods go from the job worker of this order (owner 2027-01-01); null: from us; not given: from there when nothing is here */
  fromJwoId?: string | null;
}
/** What goes with a draft, as chosen on it (owner 2026-12-25); each part given replaces that part */
export interface GoesWithInput {
  materials?: { mrLineId?: string; send?: unknown; quantity?: unknown; reason?: unknown }[];
  tools?: { toolId?: string; send?: unknown; reason?: unknown }[];
  others?: { description?: unknown; quantity?: unknown; unit?: unknown; mustReturn?: unknown; note?: unknown }[];
  /** Reusable waste for the job worker's setting: of which work order and process, how many sheets */
  reusable?: { woId?: string; seq?: unknown; quantity?: unknown }[];
}
/** A receipt: the good, and the sheets back (`back`, in the in unit: the waste is worked out) or the waste typed */
export interface ReceiveInput { /** It stays at the job worker and goes straight to the next one (owner 2027-01-01) */ stays?: unknown; /** Of the reusable waste sent for its setting, how many sheets came back unused */ reusableBack?: unknown; /** The job worker's own challan: its number and date, and the vehicle it came by (on the receipt, 0367) */ vendorChallanNo?: unknown; vendorChallanDate?: unknown; vehicle?: unknown; good?: unknown; sorting?: unknown; back?: unknown; waste?: unknown; wasteReason?: unknown; note?: unknown; materials?: { mrLineId?: string; quantity?: unknown }[] }

const backWords = (b: { good: number; sorting: number; waste: number }) => `${b.good} good, ${b.sorting ? `${b.sorting} sorting, ` : ''}${b.waste} waste`;

const textOf = (v: unknown, what: string, max: number): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};
const countOf = (v: unknown, what: string): number => {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0) throw new DomainError(`${what} is a whole number, 0 or more`, 422);
  return n;
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
type Ready = Awaited<ReturnType<ShopFloorService['readyFor']>>;
/** The job work list's tabs */
const TABS = ['draft', 'challan', 'inward', 'closed', 'cancelled'] as const;
/**
 * Its tab (owner 2026-12-25: Draft, Challan, Inward Receipt): a draft until Send for challan; on the challan while
 * nothing has come back; in Inward Receipt once something is back (the rest, QC and Close there); then closed or cancelled
 */
const tabOf = (status: string, receipts: number) => (status === 'sent' ? (receipts > 0 ? 'inward' : 'challan') : status);

/**
 * Job work (manufacturing step 10; the 40-page PDF pages 13-14, tests 30, 34, 35). A job work order (JWO-YYYY-####)
 * sends part or all of an operation's input to a job worker: an outside machine of the Machines master (its supplier).
 * From the plan: the card placed outside on the Shop Floor, released; from a breakdown: the machine's downtime entry
 * while it is open or under repair, for what is still to run (never what waits for QC). At most what is still to run:
 * the input ready less what is outside already. Sent (the challan): the operation's store material for that share moves
 * from work in process to the job worker's place, its tools are issued to the job worker, and an operation placed
 * outside starts there (no operator). Each receipt is an output entry of the operation naming the order: good and the
 * job worker's waste (with its reason), the material it used out of the job worker's place; QC checks every receipt
 * before it goes on. Closed once nothing is outside and QC has taken every receipt: unused material comes back into
 * work in process. In-house entries can't use what is outside. No rate here (no cost for now): the service bill is
 * the accounts software's
 */
@Injectable()
export class JobWorkService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly floor: ShopFloorService,
    private readonly ledger: StockLedgerService,
    private readonly tools: ToolsService,
    private readonly qc: InProcessQcService,
    private readonly settings: SettingsService,
    private readonly mrs: MrService,
    private readonly issues: MaterialIssueService,
    private readonly details: JobDetailsService,
    private readonly machineMaster: MachinesService,
    private readonly reusable: ReusableWasteService,
  ) {}

  /**
   * The store lots a line straight to the job worker is taken from (as Issue takes them), with the job's company and the
   * challan's day
   */
  private async storeLots(ctx: Ctx, j: { woId: string; plantId: string }, m: { mrLineId: string; itemId: string; itemName: string }) {
    const [it] = await ctx.tx.select({ itemType: items.itemType }).from(items).where(eq(items.id, m.itemId)).limit(1);
    return this.issues.storeLotsOf(ctx, { companyId: await this.companyOf(ctx, j.woId), plantId: j.plantId, onDate: await this.today(ctx, j.woId) }, { ...m, itemType: it?.itemType ?? 'other' });
  }

  private async lock(ctx: Ctx, woId: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
  }

  private async row(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(jobWorkOrders).where(eq(jobWorkOrders.id, id)).limit(1);
    if (!r) throw new DomainError('Job work order not found', 404);
    return r;
  }

  private async today(ctx: Ctx, woId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(workOrders).innerJoin(companies, eq(companies.id, workOrders.companyId)).where(eq(workOrders.id, woId)).limit(1);
    return localToday(c?.timeZone ?? 'Asia/Kolkata');
  }

  /** The job worker chosen, with its supplier: any of the plant's, whatever the process (owner 2026-12-27) */
  private async jobWorkerOf(ctx: Ctx, id: string | null | undefined, plantId: string, label: string) {
    if (!id) throw new DomainError(`Which job worker does ${label}? Choose one`, 422);
    return this.machineMaster.jobWorkerAt(ctx, id, plantId);
  }

  private async slotOf(ctx: Ctx, woId: string, seq: number) {
    const [s] = await ctx.tx.select().from(scheduleSlots).where(and(eq(scheduleSlots.woId, woId), eq(scheduleSlots.seq, seq), eq(scheduleSlots.status, 'assigned'))).limit(1);
    return s ?? null;
  }

  // ------------------------------------------------------------------ make, change, cancel

  /**
   * A draft job work order for an operation: from its card placed outside (the plan), or from its machine's breakdown
   * entry (downtimeId). The job worker: the card's by default (another says why); the quantity: what is still to run by
   * default; the expected return: the card's return day by default
   */
  async create(ctx: Ctx, input: JobWorkInput) {
    if (!input.woId) throw new DomainError('Which work order?', 422);
    const seq = Number(input.seq);
    if (!Number.isInteger(seq) || seq <= 0) throw new DomainError('Which operation?', 422);
    await this.lock(ctx, input.woId);
    const f = await this.floor.readyFor(ctx, input.woId, seq);
    const { view, op } = f;
    if (!['released', 'running'].includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: job work is made once it is released`, 409);
    if (!op.released) throw new DomainError(`${op.label} is not released yet: release it on its card on the Shop Floor`, 409);
    const run = f.runs.get(runKey(view.id, seq)) ?? null;
    if (run?.status === 'done') throw new DomainError(`${op.label} is finished`, 409);
    const slot = await this.slotOf(ctx, view.id, seq);
    let source: 'plan' | 'downtime' = 'plan';
    let downtimeId: string | null = null;
    if (input.downtimeId) {
      const [d] = await ctx.tx.select({ id: machineDowntimes.id, woId: machineDowntimes.woId, seq: machineDowntimes.seq, status: documents.status, number: documents.number })
        .from(machineDowntimes).innerJoin(documents, eq(documents.id, machineDowntimes.id)).where(eq(machineDowntimes.id, input.downtimeId)).limit(1);
      if (!d) throw new DomainError('Breakdown entry not found', 404);
      if (d.woId !== view.id || d.seq !== seq) throw new DomainError(`${d.number} is for another operation`, 422);
      if (!['open', 'under_repair'].includes(d.status)) throw new DomainError(`${d.number} is ${d.status.replace(/_/g, ' ')}: job work is made while the machine is open or under repair`, 409);
      const qcWhy = qcFirstWhy({ label: op.label, pending: f.qc.get(seq)?.pending ?? 0, outUnit: op.outUnit });
      if (qcWhy) throw new DomainError(qcWhy, 409);
      source = 'downtime';
      downtimeId = d.id;
    } else if (slot?.mode !== 'outside' && run?.way !== 'job_work') {
      throw new DomainError(`${op.label} runs in house: job work is made from its machine's breakdown entry (Machine down), or by placing its card at a job worker on the Shop Floor`, 409);
    }
    // Placed at a job worker, its first order: once the operations before it are finished (the floor's next-start rule)
    if (source === 'plan' && !run && view.nextStarts === 'finished') {
      const open = op.after.filter((b) => f.runs.get(runKey(view.id, b))?.status !== 'done');
      if (open.length) throw new DomainError(`Waiting for ${open.map((b) => `${b} ${view.operations.find((o) => o.seq === b)?.label ?? ''}`.trim()).join(', ')}: ${op.label}'s job work is made once ${open.length === 1 ? 'it is' : 'they are'} finished`, 409);
    }
    const planned = slot?.mode === 'outside' ? slot.machineId : null;
    const { machine, supplier } = await this.jobWorkerOf(ctx, input.machineId ?? planned, view.plantId, op.label);
    const changeReason = textOf(input.changeReason, 'The reason', 500);
    if (planned && machine.id !== planned && (changeReason?.length ?? 0) < MIN_REASON) throw new DomainError(`Say why another job worker than the card's (at least ${MIN_REASON} characters)`, 422);
    // Goods that stayed at the job worker before go on from there (owner 2027-01-01): theirs by default when nothing of it is here
    const away = await atWorkersAfter(ctx, view.id, op.after);
    const awayAll = away.reduce((t, a) => t + a.left, 0);
    const fromJwoId = input.fromJwoId === undefined ? (away.length && f.ready - awayAll <= 0 ? away[0].jwoId : null) : input.fromJwoId || null;
    const from = fromJwoId ? away.find((a) => a.jwoId === fromJwoId) : null;
    if (fromJwoId && !from) throw new DomainError('Nothing is left at that job worker to send on', 422);
    // A challan not sent yet speaks for its sheets already (2026-12-26: the button pressed twice made two for all of them)
    const drafts = (await ctx.tx.execute<{ number: string; quantity: string }>(sql`select d.number, j.quantity from job_work_orders j join documents d on d.id = j.id
      where j.wo_id = ${view.id} and j.seq = ${seq} and d.status = 'draft' order by d.number`)).rows;
    const drafted = drafts.reduce((n, d) => n + Number(d.quantity), 0);
    const free = Math.floor(f.ready) - drafted;
    const asked = input.quantity === undefined || input.quantity === null || input.quantity === '' ? null : Number(input.quantity);
    if (drafted && f.ready > 0 && (free <= 0 || (asked !== null && asked > free)) && !(asked !== null && asked > f.ready)) {
      throw new DomainError(`${drafts.map((d) => d.number).join(', ')} ${drafts.length === 1 ? 'is' : 'are'} not sent yet with ${drafted} ${op.inUnit}${free > 0 ? `: only ${free} more can go` : ''}. Send ${drafts.length === 1 ? 'it, or cancel it' : 'them, or cancel one'}`, 409);
    }
    const quantity = asked ?? (from ? Math.min(free, Math.floor(from.left)) : awayAll && free > awayAll ? free - awayAll : free);
    if (!Number.isInteger(quantity) || quantity <= 0) throw new DomainError(f.ready > 0 ? `How many ${op.inUnit} go? A whole number above 0 (${f.ready} still to run)` : `Nothing of ${op.label} is still to run (${f.outside} ${op.inUnit} at job workers)`, 422);
    if (quantity > f.ready) throw new DomainError(`Only ${f.ready} ${op.inUnit} of ${op.label} ${f.ready === 1 ? 'is' : 'are'} still to run${f.outside ? ` (${f.outside} at job workers)` : ''}: this sends ${quantity}`, 422);
    const today = await this.today(ctx, view.id);
    const expectedReturn = typeof input.expectedReturn === 'string' && input.expectedReturn ? input.expectedReturn : slot?.mode === 'outside' && slot.returnDate ? slot.returnDate : null;
    if (!expectedReturn || !DAY.test(expectedReturn)) throw new DomainError('When does it come back? Give the expected return day', 422);
    if (expectedReturn < today) throw new DomainError(`The expected return ${expectedReturn} is before today (${today})`, 422);
    const wasteBy = input.wasteBy === undefined || input.wasteBy === null || input.wasteBy === '' ? 'job_worker' : WASTE_BY.find((w) => w === input.wasteBy);
    if (!wasteBy) throw new DomainError('Who accounts for the waste: the job worker or us?', 422);
    const id = randomUUID();
    const doc = await this.docs.register(ctx, { id, docType: JOB_WORK, companyId: (await this.companyOf(ctx, view.id)), plantId: view.plantId, from: { id: view.id, relation: 'job_work' } });
    await ctx.tx.insert(jobWorkOrders).values({
      id, tenantId: ctx.tenantId, plantId: view.plantId, woId: view.id, seq, source, downtimeId, machineId: machine.id, supplierId: supplier.id,
      changeReason: planned && machine.id !== planned ? changeReason : null, quantity: String(quantity), expectedReturn, wasteBy, fromJwoId,
      vehicle: textOf(input.vehicle, 'The vehicle', 60), transporter: textOf(input.transporter, 'The transporter', 120), ewayBill: textOf(input.ewayBill, 'The e-way bill number', 30), note: textOf(input.note, 'The note', 500),
      createdBy: ctx.userId,
    });
    // What goes with the process's job work (owner 2026-12-26: samples, proofs from the Process Master): on its challan, changed there
    const [kind] = await ctx.tx.select({ sends: operationTypes.jobWorkSends }).from(operationTypes).where(eq(operationTypes.code, op.operation)).limit(1);
    const sends = (kind?.sends ?? []).slice(0, 30);
    if (sends.length) {
      await ctx.tx.insert(jobWorkOrderItems).values(sends.map((x, i) => ({
        tenantId: ctx.tenantId, jwoId: id, lineNo: i + 1, description: x.description, quantity: String(x.quantity), unit: x.unit, mustReturn: x.mustReturn, note: 'Process Master',
      })));
    }
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: view.id, action: 'update', changes: [{ field: `operation ${seq} job work`, from: null, to: `${doc.label}: ${quantity} ${op.inUnit} to ${supplier.name}` }], reason: source === 'downtime' ? 'From the machine\'s breakdown entry' : 'Placed at a job worker' });
    return this.get(ctx, id);
  }

  private async companyOf(ctx: Ctx, woId: string) {
    const [w] = await ctx.tx.select({ companyId: workOrders.companyId }).from(workOrders).where(eq(workOrders.id, woId)).limit(1);
    return w.companyId;
  }

  /** A draft changed: its quantity, return day, job worker (another than the card's says why), challan details */
  async update(ctx: Ctx, id: string, input: JobWorkInput) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'draft') throw new DomainError(`${doc.label} is ${JWO_WORDS[doc.status as JwoStatus].toLowerCase()}: only a draft changes`, 409);
    const f = await this.floor.readyFor(ctx, j.woId, j.seq);
    const set: Partial<typeof jobWorkOrders.$inferInsert> = {};
    if (input.machineId !== undefined && input.machineId !== j.machineId) {
      const slot = await this.slotOf(ctx, j.woId, j.seq);
      const { machine, supplier } = await this.jobWorkerOf(ctx, input.machineId, j.plantId, f.op.label);
      const planned = slot?.mode === 'outside' ? slot.machineId : null;
      const why = textOf(input.changeReason, 'The reason', 500);
      if (planned && machine.id !== planned && (why?.length ?? 0) < MIN_REASON) throw new DomainError(`Say why another job worker than the card's (at least ${MIN_REASON} characters)`, 422);
      Object.assign(set, { machineId: machine.id, supplierId: supplier.id, changeReason: planned && machine.id !== planned ? why : null });
    }
    if (input.quantity !== undefined) {
      const q = Number(input.quantity);
      if (!Number.isInteger(q) || q <= 0) throw new DomainError(`How many ${f.op.inUnit} go? A whole number above 0`, 422);
      if (q > f.ready) throw new DomainError(`Only ${f.ready} ${f.op.inUnit} of ${f.op.label} ${f.ready === 1 ? 'is' : 'are'} still to run: this sends ${q}`, 422);
      set.quantity = String(q);
      // What goes follows the new quantity (each line's share again); ticks and reasons stay
      if (q !== Number(j.quantity)) await ctx.tx.update(jobWorkOrderChoices).set({ quantity: null }).where(and(eq(jobWorkOrderChoices.jwoId, id), eq(jobWorkOrderChoices.kind, 'material')));
    }
    if (input.fromJwoId !== undefined) {
      if (input.fromJwoId && !(await atWorkersAfter(ctx, j.woId, f.op.after)).some((a) => a.jwoId === input.fromJwoId)) throw new DomainError('Nothing is left at that job worker to send on', 422);
      set.fromJwoId = input.fromJwoId || null;
    }
    if (input.expectedReturn !== undefined) {
      const d = String(input.expectedReturn ?? '');
      if (!DAY.test(d)) throw new DomainError('Give the expected return day', 422);
      if (d < await this.today(ctx, j.woId)) throw new DomainError(`The expected return ${d} is before today`, 422);
      set.expectedReturn = d;
    }
    if (input.wasteBy !== undefined) {
      const w = WASTE_BY.find((x) => x === input.wasteBy);
      if (!w) throw new DomainError('Who accounts for the waste: the job worker or us?', 422);
      set.wasteBy = w;
    }
    if (input.vehicle !== undefined) set.vehicle = textOf(input.vehicle, 'The vehicle', 60);
    if (input.transporter !== undefined) set.transporter = textOf(input.transporter, 'The transporter', 120);
    if (input.ewayBill !== undefined) set.ewayBill = textOf(input.ewayBill, 'The e-way bill number', 30);
    if (input.note !== undefined) set.note = textOf(input.note, 'The note', 500);
    if (Object.keys(set).length) {
      await ctx.tx.update(jobWorkOrders).set(set).where(eq(jobWorkOrders.id, id));
      await this.docs.touch(ctx, id);
      await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: Object.entries(set).map(([field, to]) => ({ field, from: (j as Record<string, unknown>)[field] ?? null, to })) });
    }
    return this.get(ctx, id);
  }

  /** A draft cancelled with why */
  async cancel(ctx: Ctx, id: string, reason: unknown) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'draft') throw new DomainError(doc.status === 'sent' ? `${doc.label} is at the job worker: receive what comes back and close it` : `${doc.label} is ${doc.status}`, 409);
    await this.reusable.cancelWith(ctx, id, why);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ what goes with it (owner 2026-12-25)

  /**
   * What goes with a draft, as chosen on it: each of the operation's material lines (store material: its share by
   * default; a floor item such as the lamination adhesive: only ticked), each of its tools (ticked by default; one at
   * this job worker on an earlier order of the operation stays there for this one; one issued to the operation's run on
   * the floor goes from there) and the other things typed on it (a sample, a proof). Each line's problem, if any
   */
  private async chosen(ctx: Ctx, j: typeof jobWorkOrders.$inferSelect, f: Ready) {
    const quantity = Number(j.quantity);
    const run = f.runs.get(runKey(j.woId, j.seq)) ?? null;
    const choices = await ctx.tx.select().from(jobWorkOrderChoices).where(eq(jobWorkOrderChoices.jwoId, j.id));
    const materials = [];
    for (const m of f.materials) {
      const line = f.view.mr?.lines.find((l) => l.id === m.mrLineId);
      // Store material with none of it in the job's work in process (the operation not run here): straight from the store
      // on the challan, no issue slip (owner 2026-12-25; ERPNext: Send to Subcontractor from the source warehouse). One
      // issued to the job already (a run started in house, a breakdown) goes from work in process; a second order of an
      // operation run only at job workers (Send more to the job worker) goes from the store too
      const fromStore = m.source === 'wip' && (!run || run.way === 'job_work') && !(m.there > 0);
      const source = fromStore ? 'store' as const : m.source;
      const issued = m.source === 'floor' || fromStore || !!run || (line?.issuedQty ?? 0) > 0;
      const full = defaultUse(m.planned, f.op.inQty, quantity, m.decimals, Number.POSITIVE_INFINITY);
      const share = source === 'wip' && issued ? roundTo(Math.min(full, m.there), m.decimals) : full;
      const there = fromStore ? roundTo((await this.storeLots(ctx, j, m)).reduce((t, l) => t + l.quantity, 0), m.decimals) : m.there;
      const room = fromStore ? ('issueRoom' in m ? m.issueRoom : undefined) : m.source === 'floor' ? m.room : undefined;
      const c = choices.find((x) => x.kind === 'material' && x.mrLineId === m.mrLineId);
      const send = c ? c.send : source !== 'floor';
      const q = send ? (c?.quantity != null ? Number(c.quantity) : share) : 0;
      const facts = { itemName: m.itemName, uom: m.uom, source, share, there, send, quantity: q, reason: c?.reason ?? null };
      const why = materialChoiceWhy(facts, MIN_REASON) ?? materialSendWhy({ ...facts, issued, room });
      materials.push({ ...facts, mrLineId: m.mrLineId, itemId: m.itemId, decimals: m.decimals, place: fromStore ? 'Store' : m.place, placeId: fromStore ? null : m.placeId, room: room ?? m.room, issued, why });
    }
    const kinds = OPERATION_TOOLS[f.op.operation] ?? [];
    const mine = f.view.tools.filter((t) => kinds.includes(t.kind));
    const ids = mine.map((t) => t.toolId).filter((x): x is string => !!x);
    // Each of its tools still at a job worker on another order of this work order (not back, not handed over)
    const away = ids.length ? await ctx.tx.select({ toolId: jobWorkOrderTools.toolId, jwoId: jobWorkOrderTools.jwoId, seq: jobWorkOrders.seq, supplierId: jobWorkOrders.supplierId, supplierName: suppliers.name, number: documents.number })
      .from(jobWorkOrderTools).innerJoin(jobWorkOrders, eq(jobWorkOrders.id, jobWorkOrderTools.jwoId)).innerJoin(documents, eq(documents.id, jobWorkOrderTools.jwoId)).innerJoin(suppliers, eq(suppliers.id, jobWorkOrders.supplierId))
      .where(and(inArray(jobWorkOrderTools.toolId, ids), isNull(jobWorkOrderTools.backAt), isNull(jobWorkOrderTools.handedToJwoId), ne(jobWorkOrderTools.jwoId, j.id), eq(jobWorkOrders.woId, j.woId))) : [];
    const toolLines = mine.map((t) => {
      const c = t.toolId ? choices.find((x) => x.kind === 'tool' && x.toolId === t.toolId) : undefined;
      const send = c ? c.send : true;
      const at = away.find((a) => a.toolId === t.toolId);
      const label = this.docs.labelOf(JOB_WORK, at?.number ?? null);
      // At this job worker for this operation already: it stays there for this order (handed over)
      const takeOver = at && at.supplierId === j.supplierId && at.seq === j.seq ? at : null;
      // Issued to the operation's run on the floor (a breakdown): it goes from there, and comes back to it
      const withRun = !at && !!run && t.condition === 'issued';
      const says = takeOver ? `At ${takeOver.supplierName} on ${label} already: it stays there for this one`
        : at ? `At ${at.supplierName} on ${label}: mark it back there (Tool back) first`
          : withRun ? 'Issued to the operation on the floor: it goes from there' : t.says;
      const ready = !!t.toolId && (!!takeOver || withRun || (!at && t.ready && t.condition === 'ready'));
      const why = toolChoiceWhy({ label: t.label, send, reason: c?.reason ?? null }, MIN_REASON) ?? (send && !ready ? `${t.label}: ${says}` : null);
      return { toolId: t.toolId, toolCode: t.toolCode, kind: t.kind, label: t.label, condition: t.condition, says, ready, send, reason: c?.reason ?? null, takeOver: takeOver ? { jwoId: takeOver.jwoId, label } : null, withRun, why };
    });
    return { materials, tools: toolLines, others: await this.othersOf(ctx, j.id), reusable: await this.reusableFor(ctx, j, f) };
  }

  /**
   * The reusable waste a draft may send for the job worker's setting (owner 2027-01-01): what a Make Ready of this
   * operation would be offered, of its own job first, with what this order holds of it. Nothing unless its process is
   * ticked for it (Master › Processes). Held from the day it is chosen, so no machine takes it meanwhile
   */
  private async reusableFor(ctx: Ctx, j: typeof jobWorkOrders.$inferSelect, f: Ready) {
    const held = await this.reusable.withJobWork(ctx, j.id);
    const offered = (await this.reusable.mayUse(ctx, f.op.operation)) && f.op.inUnit !== 'pcs' ? await this.floor.scrapBefore(ctx, f.view, f.op, f.qc) : [];
    const holds = (woId: string, seq: number) => held.find((h) => h.woId === woId && h.seq === seq)?.out ?? 0;
    const lines = offered.map((x) => ({ woId: x.woId ?? j.woId, seq: x.seq, own: !x.woId, label: x.label, there: x.there + holds(x.woId ?? j.woId, x.seq), quantity: holds(x.woId ?? j.woId, x.seq) }));
    const names = await this.reusable.namesOf(ctx, held);
    for (const h of held) if (!lines.some((l) => l.woId === h.woId && l.seq === h.seq)) lines.push({ woId: h.woId, seq: h.seq, own: h.woId === j.woId, label: names.get(`${h.woId}:${h.seq}`) ?? h.woNumber, there: h.out, quantity: h.out });
    return lines.filter((l) => l.there > 0);
  }

  /** Once sent: what of each went, came back unused, and is at the job worker (used there, once it closes) */
  private async reusableSent(ctx: Ctx, id: string, woId: string) {
    const lots = await this.reusable.withJobWork(ctx, id);
    const names = await this.reusable.namesOf(ctx, lots);
    return lots.map((l) => ({ woId: l.woId, seq: l.seq, own: l.woId === woId, label: (names.get(`${l.woId}:${l.seq}`) ?? l.woNumber).replace(l.woId === woId ? `${l.woNumber} ` : '', ''), quantity: l.out, back: l.back, left: l.out - l.back }));
  }

  /** The other things on its challan, each with what of it must still come back */
  private async othersOf(ctx: Ctx, id: string) {
    const rows = await ctx.tx.select().from(jobWorkOrderItems).where(eq(jobWorkOrderItems.jwoId, id)).orderBy(asc(jobWorkOrderItems.lineNo));
    return rows.map((r) => {
      const o = { mustReturn: r.mustReturn, quantity: Number(r.quantity), backQty: Number(r.backQty), keptReason: r.keptReason };
      return { id: r.id, lineNo: r.lineNo, description: r.description, quantity: o.quantity, unit: r.unit, mustReturn: r.mustReturn, backQty: o.backQty, backAt: r.backAt, keptReason: r.keptReason, keptAt: r.keptAt, note: r.note, stillOut: otherStillOut(o) };
    });
  }

  /** The tools that went with it: each back (OK or damaged), handed over to the next order, or still at the job worker */
  private async sentTools(ctx: Ctx, id: string, f: Ready) {
    const rows = await ctx.tx.select({ r: jobWorkOrderTools, code: tools.code, kind: tools.kind, handedNumber: documents.number }).from(jobWorkOrderTools).innerJoin(tools, eq(tools.id, jobWorkOrderTools.toolId))
      .leftJoin(documents, eq(documents.id, jobWorkOrderTools.handedToJwoId)).where(eq(jobWorkOrderTools.jwoId, id)).orderBy(asc(tools.code));
    const from = rows.some((x) => x.r.fromJwoId) ? await ctx.tx.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, rows.map((x) => x.r.fromJwoId).filter((x): x is string => !!x))) : [];
    return rows.map(({ r, code, kind, handedNumber }) => ({
      toolId: r.toolId, toolCode: code, kind, label: f.view.tools.find((t) => t.toolId === r.toolId)?.label ?? code, sentAt: r.sentAt, fromRun: r.fromRun,
      from: r.fromJwoId ? { jwoId: r.fromJwoId, label: this.docs.labelOf(JOB_WORK, from.find((x) => x.id === r.fromJwoId)?.number ?? null) } : null,
      handedTo: r.handedToJwoId ? { jwoId: r.handedToJwoId, label: this.docs.labelOf(JOB_WORK, handedNumber) } : null,
      backAt: r.backAt, damaged: r.damaged, backNote: r.backNote, out: !r.backAt && !r.handedToJwoId,
    }));
  }

  /** What still blocks its close: its tools at the job worker, its things that must come back */
  private async stillOut(ctx: Ctx, id: string, f: Ready) {
    return {
      toolsOut: (await this.sentTools(ctx, id, f)).filter((t) => t.out).map((t) => t.label),
      itemsOut: (await this.othersOf(ctx, id)).filter((o) => o.stillOut > 0).map((o) => `${o.description} (${o.stillOut} ${o.unit})`),
    };
  }

  /**
   * What goes with a draft, chosen (owner 2026-12-25): each material line ticked or not (store material not sent, or
   * less than its share, says why: the job worker uses its own), how much; each tool ticked or not (not: why); the other
   * things on the challan (what, how many, unit, must it come back). Each part given replaces that part
   */
  async setGoesWith(ctx: Ctx, id: string, input: GoesWithInput) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'draft') throw new DomainError(`${doc.label} is ${JWO_WORDS[doc.status as JwoStatus].toLowerCase()}: what goes with it is chosen on the draft`, 409);
    const f = await this.floor.readyFor(ctx, j.woId, j.seq);
    const now = await this.chosen(ctx, j, f);
    const problems: string[] = [];
    const changes: { field: string; from: unknown; to: unknown }[] = [];
    const flag = (v: unknown, dflt: boolean) => (v === undefined || v === null ? dflt : v === true || v === 'true' || v === 1);
    if (Array.isArray(input.materials)) {
      const rows: (typeof jobWorkOrderChoices.$inferInsert)[] = [];
      for (const g of input.materials) {
        const m = now.materials.find((x) => x.mrLineId === g?.mrLineId);
        if (!m) throw new DomainError('A material given is not one of this operation\'s', 422);
        const send = flag(g.send, m.source !== 'floor');
        const given = g.quantity === undefined || g.quantity === null || g.quantity === '' ? null : Number(g.quantity);
        if (given !== null && (!Number.isFinite(given) || given < 0)) throw new DomainError(`"${m.itemName}": the quantity is a number, 0 or more`, 422);
        if (given !== null && roundTo(given, m.decimals) !== given) throw new DomainError(`"${m.itemName}": at most ${m.decimals} decimals in ${m.uom}`, 422);
        const reason = textOf(g.reason, 'The reason', 500);
        const quantity = send ? (given ?? m.share) : 0;
        const why = materialChoiceWhy({ ...m, send, quantity, reason }, MIN_REASON);
        if (why) problems.push(why);
        // Its share stays the default (it follows the quantity sent) unless another is given
        rows.push({ tenantId: ctx.tenantId, jwoId: id, kind: 'material', mrLineId: m.mrLineId, send, quantity: send && given !== null && given !== m.share ? String(given) : null, reason });
        if (send !== m.send || quantity !== m.quantity) changes.push({ field: `goes with: ${m.itemName}`, from: m.send ? `${m.quantity} ${m.uom}` : 'not sent', to: send ? `${quantity} ${m.uom}` : `not sent${reason ? ` (${reason})` : ''}` });
      }
      if (!problems.length) {
        await ctx.tx.delete(jobWorkOrderChoices).where(and(eq(jobWorkOrderChoices.jwoId, id), eq(jobWorkOrderChoices.kind, 'material')));
        if (rows.length) await ctx.tx.insert(jobWorkOrderChoices).values(rows);
      }
    }
    if (Array.isArray(input.tools)) {
      const rows: (typeof jobWorkOrderChoices.$inferInsert)[] = [];
      for (const g of input.tools) {
        const t = now.tools.find((x) => x.toolId && x.toolId === g?.toolId);
        if (!t) throw new DomainError('A tool given is not one of this operation\'s', 422);
        const send = flag(g.send, true);
        const reason = textOf(g.reason, 'The reason', 500);
        const why = toolChoiceWhy({ label: t.label, send, reason }, MIN_REASON);
        if (why) problems.push(why);
        rows.push({ tenantId: ctx.tenantId, jwoId: id, kind: 'tool', toolId: t.toolId, send, reason: send ? null : reason });
        if (send !== t.send) changes.push({ field: `goes with: ${t.label}`, from: t.send ? 'goes' : 'not sent', to: send ? 'goes' : `not sent (${reason})` });
      }
      if (!problems.length) {
        await ctx.tx.delete(jobWorkOrderChoices).where(and(eq(jobWorkOrderChoices.jwoId, id), eq(jobWorkOrderChoices.kind, 'tool')));
        if (rows.length) await ctx.tx.insert(jobWorkOrderChoices).values(rows);
      }
    }
    if (Array.isArray(input.others)) {
      if (input.others.length > 30) throw new DomainError('At most 30 other things on one challan', 422);
      const rows = input.others.map((g, i) => {
        const o = { description: typeof g?.description === 'string' ? g.description.trim() : '', quantity: g?.quantity === undefined || g?.quantity === null || g?.quantity === '' ? NaN : Number(g.quantity), unit: typeof g?.unit === 'string' ? g.unit.trim() : '' };
        const why = otherLineWhy(o, i + 1);
        if (why) problems.push(why);
        if (o.unit.length > 20) problems.push(`Line ${i + 1}: its unit in at most 20 characters`);
        if (Number.isFinite(o.quantity) && roundTo(o.quantity, 3) !== o.quantity) problems.push(`Line ${i + 1}: at most 3 decimals`);
        return { tenantId: ctx.tenantId, jwoId: id, lineNo: i + 1, description: o.description, quantity: String(o.quantity), unit: o.unit, mustReturn: flag(g?.mustReturn, true), note: textOf(g?.note, 'The note', 200) };
      });
      if (!problems.length) {
        const before = now.others.map((o) => `${o.description} ${o.quantity} ${o.unit}${o.mustReturn ? ' (comes back)' : ''}`).join(', ');
        const after = rows.map((o) => `${o.description} ${o.quantity} ${o.unit}${o.mustReturn ? ' (comes back)' : ''}`).join(', ');
        await ctx.tx.delete(jobWorkOrderItems).where(eq(jobWorkOrderItems.jwoId, id));
        if (rows.length) await ctx.tx.insert(jobWorkOrderItems).values(rows);
        if (before !== after) changes.push({ field: 'goes with: other things', from: before || null, to: after || null });
      }
    }
    if (Array.isArray(input.reusable) && !problems.length) {
      await this.reusable.lock(ctx);
      const lines = await this.reusableFor(ctx, j, f);
      const wanted = input.reusable.map((g) => {
        const l = lines.find((x) => (x.woId === g?.woId || x.woId.replace(/-/g, '').slice(0, 24) === g?.woId) && x.seq === Number(g?.seq));
        const q = countOf(g?.quantity, 'The reusable waste that goes');
        if (!l) throw new DomainError('That reusable waste is not there for this operation', 422);
        if (q > l.there) throw new DomainError(`Only ${l.there} ${f.op.inUnit} of ${l.label} reusable waste ${l.there === 1 ? 'is' : 'are'} there (${q} given)`, 422);
        return { ...l, want: q };
      });
      if (lines.some((l) => (wanted.find((w) => w.woId === l.woId && w.seq === l.seq)?.want ?? 0) !== l.quantity)) {
        await this.reusable.cancelWith(ctx, id, 'Chosen again');
        for (const w of wanted) if (w.want > 0) await this.reusable.sendWith(ctx, id, { woId: w.woId, seq: w.seq }, w.want, w.label);
        const words = (of: { label: string; n: number }[]) => of.filter((x) => x.n > 0).map((x) => `${x.label} ${x.n}`).join(', ') || null;
        changes.push({ field: 'goes with: reusable waste', from: words(lines.map((l) => ({ label: l.label, n: l.quantity }))), to: words(wanted.map((w) => ({ label: w.label, n: w.want }))) });
      }
    }
    if (problems.length) throw new DomainError(problems.join('; '), 422);
    if (changes.length) {
      await this.docs.touch(ctx, id);
      await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes, reason: 'What goes with it' });
    }
    return this.get(ctx, id);
  }

  /**
   * A tool back from the job worker (owner 2026-12-25): OK (to inspection, with the input it ran as its uses, as from the
   * floor) or damaged (to inspection, then damaged with what happened). One that went from the operation's run on the
   * floor is with the run again (damaged: back from the run too)
   */
  async toolBack(ctx: Ctx, id: string, toolId: string, input: { damaged?: unknown; note?: unknown }) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'sent') throw new DomainError(`${doc.label} is ${JWO_WORDS[doc.status as JwoStatus].toLowerCase()}: tools come back on a sent order`, 409);
    const [r] = await ctx.tx.select({ r: jobWorkOrderTools, code: tools.code }).from(jobWorkOrderTools).innerJoin(tools, eq(tools.id, jobWorkOrderTools.toolId))
      .where(and(eq(jobWorkOrderTools.jwoId, id), eq(jobWorkOrderTools.toolId, toolId))).for('update').limit(1);
    if (!r) throw new DomainError(`That tool did not go with ${doc.label}`, 404);
    if (r.r.backAt) throw new DomainError(`${r.code} is back already`, 409);
    if (r.r.handedToJwoId) throw new DomainError(`${r.code} stayed at the job worker for ${this.docs.labelOf(JOB_WORK, (await this.docs.get(ctx, r.r.handedToJwoId)).number)}: mark it back there`, 409);
    const damaged = input.damaged === true || input.damaged === 'true';
    const note = textOf(input.note, 'The note', 500);
    if (damaged && (note?.length ?? 0) < MIN_REASON) throw new DomainError(`What happened to ${r.code}? Say it (at least ${MIN_REASON} characters)`, 422);
    const received = await this.receivedOf(ctx, id);
    const uses = Math.max(1, Math.round(received.input || Number(j.quantity)));
    await this.tools.markBack(ctx, { orderId: id, toolIds: [toolId] });
    const [t] = await ctx.tx.select({ condition: tools.condition }).from(tools).where(eq(tools.id, toolId)).limit(1);
    // Back (its uses counted): Ready, or to inspection when the setting says; not while it goes on with the run on the floor
    if (t?.condition === 'issued' && (!r.r.fromRun || damaged)) await this.tools.move(ctx, toolId, 'return', { uses, note: `Back from ${doc.label}` });
    if (damaged) await this.tools.move(ctx, toolId, 'inspect_damaged', { note });
    await ctx.tx.update(jobWorkOrderTools).set({ backAt: new Date(), backBy: ctx.userId, damaged, backNote: note }).where(eq(jobWorkOrderTools.id, r.r.id));
    await this.docs.touch(ctx, id);
    await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: [{ field: `tool ${r.code}`, from: 'at the job worker', to: damaged ? 'back, damaged' : 'back' }], reason: note ?? `${r.code} back from the job worker` });
    return this.get(ctx, id);
  }

  /** An other thing back from the job worker: all of what is still out by default, or part of it */
  async itemBack(ctx: Ctx, id: string, lineId: string, input: { quantity?: unknown; note?: unknown }) {
    const { doc, line, left } = await this.otherLine(ctx, id, lineId);
    const q = input.quantity === undefined || input.quantity === null || input.quantity === '' ? left : Number(input.quantity);
    if (!Number.isFinite(q) || q <= 0) throw new DomainError(`How many of "${line.description}" came back? More than 0`, 422);
    if (roundTo(q - left, 3) > 0) throw new DomainError(`Only ${left} ${line.unit} of "${line.description}" ${left === 1 ? 'is' : 'are'} still out (${q} back)`, 422);
    const back = roundTo(Number(line.backQty) + q, 3);
    await ctx.tx.update(jobWorkOrderItems).set({ backQty: String(back), backAt: back >= Number(line.quantity) ? new Date() : null }).where(eq(jobWorkOrderItems.id, line.id));
    await this.docs.touch(ctx, id);
    await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: [{ field: `back: ${line.description}`, from: line.backQty, to: String(back) }], reason: `${q} ${line.unit} of "${line.description}" back from the job worker on ${doc.label}${textOf(input.note, 'The note', 500) ? `: ${textOf(input.note, 'The note', 500)}` : ''}` });
    return this.get(ctx, id);
  }

  /** An other thing kept by the job worker (it does not come back), with why */
  async itemKept(ctx: Ctx, id: string, lineId: string, input: { reason?: unknown }) {
    const { doc, line, left } = await this.otherLine(ctx, id, lineId);
    const why = textOf(input.reason, 'The reason', 500);
    if ((why?.length ?? 0) < MIN_REASON) throw new DomainError(`Why does the job worker keep "${line.description}"? Say it (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.update(jobWorkOrderItems).set({ keptReason: why, keptAt: new Date() }).where(eq(jobWorkOrderItems.id, line.id));
    await this.docs.touch(ctx, id);
    await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: [{ field: `kept: ${line.description}`, from: `${left} ${line.unit} out`, to: 'kept by the job worker' }], reason: why as string });
    return this.get(ctx, id);
  }

  private async otherLine(ctx: Ctx, id: string, lineId: string) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'sent') throw new DomainError(`${doc.label} is ${JWO_WORDS[doc.status as JwoStatus].toLowerCase()}: things come back on a sent order`, 409);
    const [line] = await ctx.tx.select().from(jobWorkOrderItems).where(and(eq(jobWorkOrderItems.jwoId, id), eq(jobWorkOrderItems.id, lineId))).for('update').limit(1);
    if (!line) throw new DomainError(`That line is not on ${doc.label}`, 404);
    if (line.keptReason) throw new DomainError(`"${line.description}" is kept by the job worker`, 409);
    const left = roundTo(Number(line.quantity) - Number(line.backQty), 3);
    if (!(left > 0)) throw new DomainError(`"${line.description}" is back already`, 409);
    return { doc, line, left };
  }

  // ------------------------------------------------------------------ send

  /** The facts its Send is checked on (its button's hover) */
  private async sendFacts(ctx: Ctx, j: typeof jobWorkOrders.$inferSelect, status: string) {
    const f = await this.floor.readyFor(ctx, j.woId, j.seq);
    const run = f.runs.get(runKey(j.woId, j.seq)) ?? null;
    const nextStarts = (await this.settings.get<string>(ctx, NEXT_STEP_STARTS, { plantId: j.plantId })).value === 'output' ? 'output' as const : 'finished' as const;
    const [d] = j.downtimeId ? await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, j.downtimeId)).limit(1) : [];
    const template = await this.qc.templateFor(ctx, j.woId, f.op.operation, f.view.operations.map((o) => o.operation));
    const goes = await this.chosen(ctx, j, f);
    const before = f.op.after.map((b) => ({ seq: b, label: f.view.operations.find((o) => o.seq === b)?.label ?? String(b) }));
    return {
      f, goes,
      why: sendWhy({
        status, woNumber: f.view.number, woStatus: f.view.status, label: f.op.label, quantity: Number(j.quantity), stillToRun: f.ready, inUnit: f.op.inUnit, source: j.source as 'plan' | 'downtime',
        run: run ? { way: run.way, status: run.status } : null, downtimeStatus: d?.status ?? null, awaitingQc: f.qc.get(j.seq)?.pending ?? 0,
        // Each tool ticked to go is ready (or at this job worker already, or with the run on the floor): on goesWith
        tools: [],
        before: run ? [] : f.op.after.map((b) => ({ seq: b, label: f.view.operations.find((o) => o.seq === b)?.label ?? String(b), done: f.runs.get(runKey(j.woId, b))?.status === 'done', forward: f.qc.get(b)?.forward ?? 0 })),
        nextStarts, hasTemplate: !!template,
        // Its store material ticked to go is issued to the job first, what goes is there: on goesWith
        // and its order is not on hold (owner 2027-01-01: no sheets go out either)
        goesWith: [...(status === 'draft' ? [this.fromWhy(j, f, await atWorkersAfter(ctx, j.woId, f.op.after)), ...(run ? [] : await dryingBefore(ctx, j.woId, before, nextStarts))] : []), status === 'draft' ? (await orderHeld(ctx, j.woId, 'send it', f.op.orderId))?.message ?? null : null, ...[...goes.materials, ...goes.tools].map((x) => x.why)].filter((x): x is string => !!x),
      }),
    };
  }

  /** Whether its goods are where it says they go from: at the job worker before, or here; null: they are */
  private fromWhy(j: typeof jobWorkOrders.$inferSelect, f: Ready, away: Awaited<ReturnType<typeof atWorkersAfter>>): string | null {
    const quantity = Number(j.quantity);
    if (j.fromJwoId) {
      const from = away.find((a) => a.jwoId === j.fromJwoId);
      return !from ? 'Nothing is left any more at the job worker its goods go from: choose where they go from' : quantity > from.left ? `Only ${from.left} ${f.op.inUnit} are at ${from.supplierName} (${from.number}): this sends ${quantity}` : null;
    }
    const left = roundTo(away.reduce((t, a) => t + a.left, 0), 3);
    const here = roundTo(Math.max(0, f.ready - left), 3);
    return left > 0 && quantity > here ? `${left} ${f.op.inUnit} are still at ${away.map((a) => `${a.supplierName} (${a.number})`).join(', ')}, ${here} are here: send those from there (Goods go from), or press Came here on that order` : null;
  }

  /** Its order on hold while sheets are at the job worker (owner 2027-01-02): since when, why, and who there stopped */
  private async holdOf(ctx: Ctx, j: typeof jobWorkOrders.$inferSelect, orderId: string | null, outside: number) {
    const hold = outside > 0 ? await holdNow(ctx, j.woId, orderId) : null;
    if (!hold) return null;
    const stopped = await stopSince(ctx, j.woId, j.seq, hold.since, j.id);
    return { ...hold, stopped, needsStop: !stopped };
  }

  /** The job worker was told of the hold and has stopped { toldTo: who there, note? }; what is made may still come back */
  async holdStopped(ctx: Ctx, id: string, input: { toldTo?: unknown; note?: unknown }) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const { hold, label } = await this.get(ctx, id);
    if (!hold) throw new DomainError(`Nothing of an order on hold is at the job worker on ${label}`, 409);
    const toldTo = textOf(input.toldTo, 'The name', 120);
    if (!toldTo || toldTo.length < 2) throw new DomainError('Who at the job worker said it is stopped? Give their name', 422);
    await ctx.tx.insert(holdStops).values({ tenantId: ctx.tenantId, woId: j.woId, seq: j.seq, jobWorkId: id, toldTo, note: textOf(input.note, 'The note', 500), stoppedAt: new Date(), createdBy: ctx.userId });
    await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: [{ field: 'stopped', from: null, to: toldTo }], reason: `${hold.orders.join(', ')} on hold: ${toldTo} stopped the work`.slice(0, 500) });
    return this.get(ctx, id);
  }

  /**
   * What stayed at the job worker was brought here instead (owner 2027-01-01): all of what is left there, or so many. The
   * next process may start on it here
   */
  async cameHere(ctx: Ctx, id: string, input: { quantity?: unknown }) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    const there = (await atWorkersAfter(ctx, j.woId, [j.seq])).find((a) => a.jwoId === id);
    if (!there) throw new DomainError(`Nothing of ${doc.label} is left at the job worker`, 409);
    const q = input.quantity === undefined || input.quantity === null || input.quantity === '' ? there.left : Number(input.quantity);
    if (!Number.isInteger(q) || q <= 0) throw new DomainError('How many came here? A whole number above 0', 422);
    if (q > there.left) throw new DomainError(`Only ${there.left} are still at ${there.supplierName} (${q} given)`, 422);
    await ctx.tx.update(jobWorkOrders).set({ cameHereQty: j.cameHereQty + q }).where(eq(jobWorkOrders.id, id));
    await this.docs.touch(ctx, id);
    await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: [{ field: 'brought here', from: null, to: q }], reason: `${q} that stayed at ${there.supplierName} came here` });
    return this.get(ctx, id);
  }

  /**
   * Sent on its challan (PDF page 13 step 02): the operation's store material for this share from work in process to the
   * job worker's place (Sent to a job worker, SAP 541), its tools issued to the job worker; an operation placed outside
   * starts there (its run, no operator; every receipt asks QC). The work order is Running from then
   */
  async send(ctx: Ctx, id: string) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    const { f, goes, why } = await this.sendFacts(ctx, j, doc.status);
    if (why.length) throw new DomainError(`${doc.label} can't go: ${why.join('; ')}`, 409);
    const { view, op } = f;
    const [sup] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, j.supplierId)).limit(1);
    const place = await this.org.vendorPlaceOf(ctx, j.plantId, sup);
    let run = f.runs.get(runKey(j.woId, j.seq)) ?? null;
    let runId = run?.id ?? null;
    if (!run) {
      const gate = await this.qc.gateOf(ctx, op.operation);
      const [r] = await ctx.tx.insert(workOrderRuns).values({
        tenantId: ctx.tenantId, woId: j.woId, seq: j.seq, way: 'job_work', machineId: j.machineId, operatorId: null, startedBy: ctx.userId,
        // At a job worker no first sheet is seen here; every receipt is checked (PDF page 13 step 04)
        qcFirstSheet: false, qcLots: true, qcRework: gate.reworkAllowed,
      }).returning({ id: workOrderRuns.id });
      runId = r.id;
      if (view.status === 'released') await this.docs.transition(ctx, { id: j.woId, action: 'start' });
    }
    const quantity = Number(j.quantity);
    const reason = `${doc.label}: ${view.number} operation ${j.seq} ${op.label} to ${sup.name}`;
    // What goes with it, as chosen on the draft (its share of the store material by default): store material out of work
    // in process (Sent to a job worker, SAP 541), oldest lots first; a floor item ticked off the floor, earliest expiry first
    for (const m of goes.materials) {
      if (!m.send || !(m.quantity > 0)) continue;
      const lots = m.source === 'store' ? await this.storeLots(ctx, j, m)
        : m.source === 'wip' ? (await ctx.tx.select({ storageLocationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
          .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
          .where(and(eq(stockBalances.itemId, m.itemId), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, j.woId), eq(stockBalances.stockType, 'unrestricted'), eq(storageLocations.kind, 'wip'), sql`${stockBalances.quantity} > 0`))
          .orderBy(asc(stockBalances.batch))).map((l) => ({ ...l, quantity: Number(l.quantity) }))
        : m.placeId ? (await this.floor.floorLotsOf(ctx, m.itemId, m.placeId)).map((l) => ({ ...l, storageLocationId: m.placeId as string })) : [];
      let rest = m.quantity;
      const legs = [];
      for (const lot of lots) {
        if (rest <= 0) break;
        const take = roundTo(Math.min(rest, lot.quantity), 3);
        if (take <= 0) continue;
        legs.push(m.source === 'store'
          // Out of the store as the job's, at the job worker (Supplied to a job worker), counted issued on its MR line
          ? { movementType: 'supply_to_job_worker', itemId: m.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: 'unrestricted', specialStock: '', quantity: take, toStorageLocationId: place.id, toSpecialStock: 'job', toSpecialRef: j.woId, source: { docType: SOURCE_MR_LINE, lineId: m.mrLineId } }
          : m.source === 'wip'
          ? { movementType: 'to_job_worker', itemId: m.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: 'unrestricted', specialStock: 'job', specialRef: j.woId, quantity: take, toStorageLocationId: place.id, toSpecialStock: 'job', toSpecialRef: j.woId, source: { docType: JOB_WORK, lineId: m.mrLineId } }
          // Off the floor on its MR line (issued on it as it is supplied, as at the step)
          : { movementType: 'supply_to_job_worker', itemId: m.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: 'unrestricted', specialStock: '', quantity: take, toStorageLocationId: place.id, toSpecialStock: 'job', toSpecialRef: j.woId, source: { docType: SOURCE_MR_LINE, lineId: m.mrLineId } });
        rest = roundTo(rest - take, 3);
      }
      if (rest > 0) throw new DomainError(`"${m.itemName}": ${m.source === 'store' ? 'the store' : m.source === 'wip' ? 'the job\'s work in process' : m.place ?? 'the floor'} has ${roundTo(m.quantity - rest, 3)} ${m.uom} of it (${m.quantity} to send)`, 409);
      const posted = await this.ledger.post(ctx, { reference: { docId: id }, idempotencyKey: `JWO:${id}:send:${m.mrLineId}`, reason, lines: legs as never }, { fromDocument: true, ...(m.source !== 'wip' ? { forMrLineId: m.mrLineId } : {}) });
      if (m.source !== 'wip' && view.mr) await this.mrs.countSupplied(ctx, view.mr.id, m.mrLineId, m.quantity, reason);
      await ctx.tx.insert(jobWorkOrderMaterials).values({ tenantId: ctx.tenantId, jwoId: id, mrLineId: m.mrLineId, itemId: m.itemId, source: m.source, quantity: String(m.quantity), uom: m.uom, sendDocId: posted.id });
    }
    // Its tools ticked to go: issued to the job worker (on the tool master: at that job worker since now); one at this job
    // worker on an earlier order stays there (handed over); one with the operation's run on the floor goes from there
    for (const t of goes.tools) {
      if (!t.send || !t.toolId) continue;
      if (t.takeOver) {
        await ctx.tx.update(jobWorkOrderTools).set({ handedToJwoId: id }).where(and(eq(jobWorkOrderTools.jwoId, t.takeOver.jwoId), eq(jobWorkOrderTools.toolId, t.toolId)));
        await this.tools.markBack(ctx, { orderId: t.takeOver.jwoId, toolIds: [t.toolId] });
      } else if (!t.withRun) {
        await this.tools.move(ctx, t.toolId, 'issue', { docId: j.woId, issuedTo: `${doc.label}, ${sup.name} (job work)` });
      }
      await this.tools.markOut(ctx, [t.toolId], { supplierId: sup.id, orderId: id });
      await ctx.tx.insert(jobWorkOrderTools).values({ tenantId: ctx.tenantId, jwoId: id, toolId: t.toolId, fromJwoId: t.takeOver?.jwoId ?? null, fromRun: t.withRun });
    }
    await ctx.tx.update(jobWorkOrders).set({ sentAt: new Date(), sentBy: ctx.userId, locationId: place.id, runId }).where(eq(jobWorkOrders.id, id));
    await this.docs.transition(ctx, { id, action: 'send', reason });
    // Its challan, a document of its own (0367): what travels with the goods, numbered and printed
    const challanId = randomUUID();
    const challan = await this.docs.register(ctx, { id: challanId, docType: JOB_WORK_CHALLAN, companyId: await this.companyOf(ctx, j.woId), plantId: j.plantId, from: { id, relation: 'challan' }, reason });
    await ctx.tx.insert(jobWorkChallans).values({ id: challanId, tenantId: ctx.tenantId, jwoId: id, challanDate: await this.today(ctx, j.woId), quantity: String(quantity), unit: op.inUnit, vehicle: j.vehicle, transporter: j.transporter, ewayBill: j.ewayBill, createdBy: ctx.userId });
    await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: [{ field: 'challan', from: null, to: challan.label }], reason });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: j.woId, action: 'update', changes: [{ field: `operation ${j.seq}`, from: run?.word ?? op.state, to: `${quantity} ${op.inUnit} at ${sup.name}` }], reason });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ receive

  /** Its material lines as they stand: sent, used by its receipts, back, and left at the job worker */
  private async materialLines(ctx: Ctx, id: string) {
    const lines = await ctx.tx.select({ id: jobWorkOrderMaterials.id, mrLineId: jobWorkOrderMaterials.mrLineId, itemId: jobWorkOrderMaterials.itemId, itemName: items.name, source: jobWorkOrderMaterials.source, quantity: jobWorkOrderMaterials.quantity, uom: jobWorkOrderMaterials.uom, backQty: jobWorkOrderMaterials.backQty, sendDocId: jobWorkOrderMaterials.sendDocId })
      .from(jobWorkOrderMaterials).innerJoin(items, eq(items.id, jobWorkOrderMaterials.itemId)).where(eq(jobWorkOrderMaterials.jwoId, id)).orderBy(asc(items.name));
    const used = lines.length ? await ctx.tx.select({ mrLineId: workOrderOutputMaterials.mrLineId, q: sql<string>`sum(${workOrderOutputMaterials.quantity})` }).from(workOrderOutputMaterials)
      .innerJoin(workOrderOutputs, eq(workOrderOutputs.id, workOrderOutputMaterials.outputId))
      .where(and(eq(workOrderOutputs.jobWorkId, id), isNull(workOrderOutputs.cancelledAt), eq(workOrderOutputMaterials.source, 'vendor'))).groupBy(workOrderOutputMaterials.mrLineId) : [];
    return lines.map((l) => {
      const u = roundTo(Number(used.find((x) => x.mrLineId === l.mrLineId)?.q ?? 0), 3);
      const sent = Number(l.quantity);
      const back = Number(l.backQty);
      return { ...l, quantity: sent, backQty: back, used: u, left: roundTo(Math.max(0, sent - u - back), 3) };
    });
  }

  /** What came back on it: the input its live receipts used */
  private async receivedOf(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ input: sql<string>`coalesce(sum(${workOrderOutputs.inputQty}), 0)`, good: sql<number>`coalesce(sum(${workOrderOutputs.goodQty}), 0)::int`, sorting: sql<number>`coalesce(sum(${workOrderOutputs.sortingQty}), 0)::int`, waste: sql<number>`coalesce(sum(${workOrderOutputs.wasteQty}), 0)::int` })
      .from(workOrderOutputs).where(and(eq(workOrderOutputs.jobWorkId, id), isNull(workOrderOutputs.cancelledAt)));
    return { input: roundTo(Number(r?.input ?? 0), 3), good: r?.good ?? 0, sorting: r?.sorting ?? 0, waste: r?.waste ?? 0 };
  }

  /**
   * A receipt from the job worker (PDF page 13 step 04): good and the job worker's waste (with its reason) in the
   * operation's out unit, at most what is outside on it; recorded as the operation's output entry naming it, the
   * material it used out of the job worker's place (Consumption at a job worker, SAP 543), by default its share. QC
   * checks it before it goes on
   */
  async receive(ctx: Ctx, id: string, input: ReceiveInput) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    const f = await this.floor.readyFor(ctx, j.woId, j.seq);
    const { view, op } = f;
    const good = countOf(input.good, `Good ${op.outUnit}`);
    const today = await this.today(ctx, j.woId);
    const vendorChallanNo = textOf(input.vendorChallanNo, "The job worker's challan number", 60);
    const vendorChallanDate = typeof input.vendorChallanDate === 'string' && input.vendorChallanDate.trim() ? input.vendorChallanDate.trim() : null;
    if (vendorChallanDate && (!/^\d{4}-\d{2}-\d{2}$/.test(vendorChallanDate) || Number.isNaN(Date.parse(vendorChallanDate)))) throw new DomainError("The job worker's challan date is not a date", 422);
    if (vendorChallanDate && vendorChallanDate > today) throw new DomainError("The job worker's challan date is after today", 422);
    if (vendorChallanDate && j.sentAt && vendorChallanDate < (await this.challanOf(ctx, id))?.challanDate!) throw new DomainError("The job worker's challan date is before our challan went", 422);
    const vehicle = textOf(input.vehicle, 'The vehicle', 60);
    // Kept apart from the good, for the next step (owner 2026-12-30)
    const sorting = input.sorting === undefined || input.sorting === null || input.sorting === '' ? 0 : countOf(input.sorting, `Sorting ${op.outUnit}`);
    if (sorting > 0 && !f.sorting) throw new DomainError(`${op.label} gives no Sorting: only good and waste`, 422);
    // It stays there and goes straight to the next job worker (owner 2027-01-01)
    const stays = input.stays === true || input.stays === 'true';
    const staysWhy = stays ? this.staysWhy(f) : null;
    if (staysWhy) throw new DomainError(staysWhy, 422);
    const received = await this.receivedOf(ctx, id);
    const outside = outsideOf(Number(j.quantity), received.input);
    const statusWhy = receiveWhy({ status: doc.status, outside, inUnit: op.inUnit, uses: 0 });
    if (statusWhy) throw new DomainError(statusWhy, 409);
    // The good and the sorting typed; the waste worked out from what came back (owner 2026-12-25), its reason Process waste unless chosen
    const worked = await this.floor.wasteOf(ctx, op, good, input.back, input, sorting);
    const { waste, used: uses } = worked;
    const why = receiveWhy({ status: doc.status, outside, inUnit: op.inUnit, uses });
    if (why) throw new DomainError(why, 409);
    const wasteReasonId = worked.reason?.id ?? null;
    const [run] = await ctx.tx.select().from(workOrderRuns).where(and(eq(workOrderRuns.woId, j.woId), eq(workOrderRuns.seq, j.seq))).for('update').limit(1);
    if (!run || run.status === 'done') throw new DomainError(`${op.label} is finished`, 409);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`coalesce(max(${workOrderOutputs.entryNo}), 0)::int` }).from(workOrderOutputs).where(eq(workOrderOutputs.runId, run.id));
    const entryNo = n + 1;
    const [out] = await ctx.tx.insert(workOrderOutputs).values({
      tenantId: ctx.tenantId, runId: run.id, woId: j.woId, seq: j.seq, entryNo, goodQty: good, sortingQty: sorting, wasteQty: waste, wasteReasonId, inputQty: String(uses), operatorId: null, shiftId: null,
      jobWorkId: id, note: textOf(input.note, 'The note', 500), createdBy: ctx.userId,
    }).returning({ id: workOrderOutputs.id });
    // Of the reusable waste sent for its setting, what came back unused: it is there for the next Make Ready again
    const unused = countOf(input.reusableBack, 'The reusable waste back unused');
    if (unused > 0) await this.reusable.backFrom(ctx, id, unused, out.id);
    // The material it used, out of the job worker's place (its share by default, or as given)
    const given = new Map((Array.isArray(input.materials) ? input.materials : []).filter((m) => m?.mrLineId).map((m) => [String(m.mrLineId), m.quantity]));
    const lines = await this.materialLines(ctx, id);
    for (const k of given.keys()) if (!lines.some((l) => l.mrLineId === k)) throw new DomainError('A material given did not go with this job work order', 422);
    const reason = `${doc.label} receipt (${view.number} operation ${j.seq} ${op.label}, entry ${entryNo})`;
    for (const l of lines) {
      const mrLine = view.mr?.lines.find((x) => x.id === l.mrLineId);
      const planned = mrLine ? (mrLine.stepSeqs.length > 1 ? plannedOf(view, mrLine, op.seq) : roundTo(mrLine.planned + mrLine.extra, 3)) : 0;
      const raw = given.has(l.mrLineId) ? Number(given.get(l.mrLineId)) : defaultUse(planned, op.inQty, uses, 3, l.left);
      if (!Number.isFinite(raw) || raw < 0) throw new DomainError(`"${l.itemName}": the quantity used is 0 or more`, 422);
      const q = roundTo(raw, 3);
      if (q <= 0) continue;
      if (roundTo(q - l.left, 3) > 0) throw new DomainError(`"${l.itemName}": only ${l.left} ${l.uom} of it ${l.left === 1 ? 'is' : 'are'} left at the job worker on ${doc.label} (${q} used)`, 422);
      const lots = await ctx.tx.select({ batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
        .where(and(eq(stockBalances.itemId, l.itemId), eq(stockBalances.storageLocationId, j.locationId as string), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, j.woId), eq(stockBalances.stockType, 'unrestricted'), sql`${stockBalances.quantity} > 0`))
        .orderBy(asc(stockBalances.batch));
      let rest = q;
      const legs = [];
      for (const lot of lots) {
        if (rest <= 0) break;
        const take = roundTo(Math.min(rest, Number(lot.quantity)), 3);
        legs.push({ movementType: 'used_at_job_worker', itemId: l.itemId, storageLocationId: j.locationId as string, batch: lot.batch, stockType: 'unrestricted', specialStock: 'job', specialRef: j.woId, quantity: take, source: { docType: JOB_WORK, lineId: l.mrLineId } });
        rest = roundTo(rest - take, 3);
      }
      if (rest > 0) throw new DomainError(`"${l.itemName}": the job worker's place has ${roundTo(q - rest, 3)} ${l.uom} of it (${q} used)`, 409);
      const posted = await this.ledger.post(ctx, { reference: { docId: id }, idempotencyKey: `JWO:${id}:${entryNo}:${l.mrLineId}`, reason, lines: legs }, { fromDocument: true });
      await ctx.tx.insert(workOrderOutputMaterials).values({ tenantId: ctx.tenantId, outputId: out.id, mrLineId: l.mrLineId, itemId: l.itemId, source: 'vendor', quantity: String(q), uom: l.uom, materialDocId: posted.id });
    }
    // The receipt, a document of its own (0367) on the entry it recorded
    const receiptId = randomUUID();
    const receipt = await this.docs.register(ctx, { id: receiptId, docType: JOB_WORK_RECEIPT, companyId: await this.companyOf(ctx, j.woId), plantId: j.plantId, from: { id, relation: 'receipt' }, reason });
    await ctx.tx.insert(jobWorkReceipts).values({ id: receiptId, tenantId: ctx.tenantId, jwoId: id, outputId: out.id, receiptDate: today, vendorChallanNo, vendorChallanDate, vehicle, stays: stays && good + sorting > 0, createdBy: ctx.userId });
    await this.docs.touch(ctx, id);
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: j.woId, action: 'update', changes: [{ field: `operation ${j.seq} entry ${entryNo}`, from: null, to: `${backWords({ good, sorting, waste })} ${op.outUnit} back from the job worker` }], reason });
    await this.audit.record(ctx, { docType: JOB_WORK, docId: id, action: 'update', changes: [{ field: `receipt ${entryNo}`, from: null, to: `${receipt.label}: ${backWords({ good, sorting, waste })} ${op.outUnit}` }], reason });
    return this.get(ctx, id);
  }

  /** Why what comes back can't stay at the job worker for the next one; null: it may */
  private staysWhy(f: Ready): string | null {
    const next = f.view.operations.filter((o) => o.after.includes(f.op.seq));
    if (!next.length) return `${f.op.label} is the last process: what it made comes here`;
    if (next.length > 1) return `${next.length} processes come after ${f.op.label}: what it made comes here first`;
    const run = f.runs.get(runKey(f.view.id, next[0].seq));
    return run && run.way !== 'job_work' ? `${next[0].label} runs in house: what it takes comes here` : null;
  }

  // ------------------------------------------------------------------ close

  /** Its receipts' QC: what still waits, is held or in rework; null: all taken */
  private async qcOpenOf(ctx: Ctx, j: typeof jobWorkOrders.$inferSelect, f: Awaited<ReturnType<ShopFloorService['readyFor']>>) {
    const lots = (f.qc.get(j.seq)?.lots ?? []).filter((l) => l.jobWorkId === j.id);
    return qcFinishWhy(lots);
  }

  /**
   * Closed (PDF page 13 step 05): nothing outside on it (each sheet came back good or as the job worker's waste), QC has
   * taken every receipt; its material not used comes back into work in process (Back from a job worker, SAP 542)
   */
  async close(ctx: Ctx, id: string, input: { note?: unknown }) {
    const j = await this.row(ctx, id);
    await this.lock(ctx, j.woId);
    const doc = await this.docs.get(ctx, id);
    const f = await this.floor.readyFor(ctx, j.woId, j.seq);
    const received = await this.receivedOf(ctx, id);
    const why = closeWhy({ status: doc.status, outside: outsideOf(Number(j.quantity), received.input), inUnit: f.op.inUnit, qcOpen: await this.qcOpenOf(ctx, j, f), ...(await this.stillOut(ctx, id, f)) });
    if (why) throw new DomainError(`${doc.label} can't close: ${why}`, 409);
    const wip = await this.org.wipOf(ctx, j.plantId);
    const reason = `${doc.label} closed: unused material back from the job worker`;
    for (const l of await this.materialLines(ctx, id)) {
      if (!(l.left > 0)) continue;
      const lots = await ctx.tx.select({ batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
        .where(and(eq(stockBalances.itemId, l.itemId), eq(stockBalances.storageLocationId, j.locationId as string), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, j.woId), eq(stockBalances.stockType, 'unrestricted'), sql`${stockBalances.quantity} > 0`))
        .orderBy(asc(stockBalances.batch));
      let rest = l.left;
      const legs = [];
      // A floor item goes back onto the floor it came from, one sent from the store back to the store place it left
      // (Supplied material back), one from work in process back into it
      const backTo = l.source === 'floor' ? f.materials.find((m) => m.mrLineId === l.mrLineId)?.placeId ?? null
        : l.source === 'store' ? (await ctx.tx.select({ at: stockMovements.storageLocationId }).from(stockMovements)
          .where(and(eq(stockMovements.materialDocId, l.sendDocId), eq(stockMovements.itemId, l.itemId), sql`${stockMovements.quantity} < 0`)).orderBy(asc(stockMovements.id)).limit(1))[0]?.at ?? null
          : null;
      if (l.source === 'floor' && !backTo) throw new DomainError(`"${l.itemName}" has no floor place at this plant to come back to (Master › Storage Policy)`, 422);
      if (l.source === 'store' && !backTo) throw new DomainError(`"${l.itemName}": the store place it left is not found`, 422);
      for (const lot of lots) {
        if (rest <= 0) break;
        const take = roundTo(Math.min(rest, Number(lot.quantity)), 3);
        legs.push(l.source !== 'wip'
          ? { movementType: 'supplied_back_to_store', itemId: l.itemId, storageLocationId: j.locationId as string, batch: lot.batch, stockType: 'unrestricted', specialStock: 'job', specialRef: j.woId, quantity: take, toStorageLocationId: backTo as string, toSpecialStock: '', source: { docType: SOURCE_MR_LINE, lineId: l.mrLineId } }
          : { movementType: 'back_from_job_worker', itemId: l.itemId, storageLocationId: j.locationId as string, batch: lot.batch, stockType: 'unrestricted', specialStock: 'job', specialRef: j.woId, quantity: take, toStorageLocationId: wip.id, toSpecialStock: 'job', toSpecialRef: j.woId, source: { docType: JOB_WORK, lineId: l.mrLineId } });
        rest = roundTo(rest - take, 3);
      }
      if (!legs.length) continue;
      const posted = await this.ledger.post(ctx, { reference: { docId: id }, idempotencyKey: `JWO:${id}:back:${l.mrLineId}`, reason, lines: legs as never }, { fromDocument: true });
      // A floor or store item back unused is taken back on its MR line (it was issued on it when it went)
      if (l.source !== 'wip' && f.view.mr) await this.mrs.takeReturn(ctx, f.view.mr.id, l.mrLineId, roundTo(l.left - rest, 3));
      await ctx.tx.update(jobWorkOrderMaterials).set({ backQty: String(roundTo(l.backQty + l.left - rest, 3)), backDocId: posted.id }).where(eq(jobWorkOrderMaterials.id, l.id));
    }
    await ctx.tx.update(jobWorkOrders).set({ closedAt: new Date(), closedBy: ctx.userId, closeNote: textOf(input.note, 'The note', 500) }).where(eq(jobWorkOrders.id, id));
    await this.docs.transition(ctx, { id, action: 'close', reason: `${backWords(received)} back` });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: j.woId, action: 'update', changes: [{ field: `operation ${j.seq} job work`, from: doc.label, to: 'closed' }], reason: `${backWords(received)} back` });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ read

  /** One job work order: the challan, what went and came back, what is outside, its receipts with QC, and each button's why */
  /** Its challan (once sent) */
  private async challanOf(ctx: Ctx, id: string) {
    const [c] = await ctx.tx.select({ id: jobWorkChallans.id, number: documents.number, status: documents.status, challanDate: jobWorkChallans.challanDate, quantity: jobWorkChallans.quantity, unit: jobWorkChallans.unit, vehicle: jobWorkChallans.vehicle, transporter: jobWorkChallans.transporter, ewayBill: jobWorkChallans.ewayBill })
      .from(jobWorkChallans).innerJoin(documents, eq(documents.id, jobWorkChallans.id)).where(eq(jobWorkChallans.jwoId, id)).limit(1);
    return c ? { ...c, quantity: Number(c.quantity) } : null;
  }

  /** The Job Work Order of an id that is the order's, its challan's or one of its receipts' (a link or a scan of any of the three opens the order) */
  async orderIdOf(ctx: Ctx, id: string): Promise<string> {
    const [c] = await ctx.tx.select({ jwoId: jobWorkChallans.jwoId }).from(jobWorkChallans).where(eq(jobWorkChallans.id, id)).limit(1);
    if (c) return c.jwoId;
    const [r] = await ctx.tx.select({ jwoId: jobWorkReceipts.jwoId }).from(jobWorkReceipts).where(eq(jobWorkReceipts.id, id)).limit(1);
    return r?.jwoId ?? id;
  }

  async get(ctx: Ctx, given: string) {
    const id = await this.orderIdOf(ctx, given);
    const j = await this.row(ctx, id);
    const doc = await this.docs.get(ctx, id);
    const f = await this.floor.readyFor(ctx, j.woId, j.seq);
    const [m] = await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, j.machineId)).limit(1);
    const [sup] = await ctx.tx.select({ code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, j.supplierId)).limit(1);
    const [loc] = j.locationId ? await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, j.locationId)).limit(1) : [];
    const [dt] = j.downtimeId ? await ctx.tx.select({ number: documents.number, status: documents.status }).from(documents).where(eq(documents.id, j.downtimeId)).limit(1) : [];
    const received = await this.receivedOf(ctx, id);
    const quantity = Number(j.quantity);
    const outside = doc.status === 'sent' ? outsideOf(quantity, received.input) : 0;
    const lots = (f.qc.get(j.seq)?.lots ?? []).filter((l) => l.jobWorkId === id);
    const receipts = await ctx.tx.select({
      id: workOrderOutputs.id, entryNo: workOrderOutputs.entryNo, good: workOrderOutputs.goodQty, sorting: workOrderOutputs.sortingQty, waste: workOrderOutputs.wasteQty, input: workOrderOutputs.inputQty, note: workOrderOutputs.note, createdAt: workOrderOutputs.createdAt,
      wasteReason: sql<string | null>`(select r.label from reasons r where r.id = ${qualified(workOrderOutputs.wasteReasonId)})`, cancelledAt: workOrderOutputs.cancelledAt, cancelReason: workOrderOutputs.cancelReason,
    }).from(workOrderOutputs).where(eq(workOrderOutputs.jobWorkId, id)).orderBy(asc(workOrderOutputs.entryNo));
    const papers = receipts.length ? await ctx.tx.select({ id: jobWorkReceipts.id, outputId: jobWorkReceipts.outputId, number: documents.number, receiptDate: jobWorkReceipts.receiptDate, stays: jobWorkReceipts.stays, vendorChallanNo: jobWorkReceipts.vendorChallanNo, vendorChallanDate: jobWorkReceipts.vendorChallanDate, vehicle: jobWorkReceipts.vehicle })
      .from(jobWorkReceipts).innerJoin(documents, eq(documents.id, jobWorkReceipts.id)).where(eq(jobWorkReceipts.jwoId, id)) : [];
    const qcOpen = await this.qcOpenOf(ctx, j, f);
    const today = await this.today(ctx, j.woId);
    const facts = doc.status === 'draft' ? await this.sendFacts(ctx, j, doc.status) : null;
    const send = facts?.why ?? [];
    const out = doc.status === 'sent' ? await this.stillOut(ctx, id, f) : {};
    const materials = await this.materialLines(ctx, id);
    const away = doc.status === 'draft' ? await atWorkersAfter(ctx, j.woId, f.op.after) : [];
    const [fromJwo] = j.fromJwoId ? (await ctx.tx.execute<{ id: string; number: string; supplier_name: string; address: string | null }>(sql`
      select j.id, d.number, s.name as supplier_name, nullif(trim(s.address), '') as address from job_work_orders j join documents d on d.id = j.id join suppliers s on s.id = j.supplier_id where j.id = ${j.fromJwoId}`)).rows : [];
    return {
      // Its goods go from the job worker before (none: from us), those it may be chosen from, and what of its own stayed there
      goodsFrom: fromJwo ? { id: fromJwo.id, number: fromJwo.number, supplierName: fromJwo.supplier_name, address: fromJwo.address } : null,
      away, staysWhy: this.staysWhy(f), stillThere: (await atWorkersAfter(ctx, j.woId, [j.seq])).find((a) => a.jwoId === id)?.left ?? 0,
      id, number: doc.number, label: doc.label, status: doc.status, statusWord: JWO_WORDS[doc.status as JwoStatus] ?? doc.status,
      wo: { id: f.view.id, number: f.view.number, status: f.view.status, productName: f.view.productName, clientName: f.view.clientName, dueDate: f.view.dueDate, priority: f.view.priority },
      op: { seq: j.seq, operation: f.op.operation, label: f.op.label, inQty: f.op.inQty, inUnit: f.op.inUnit, outQty: f.op.outQty, outUnit: f.op.outUnit, state: f.op.state },
      // What the job worker is to do: this operation's own details (owner 2026-12-26)
      job: await this.details.forOperation(ctx, f.view, f.op.operation, f.op.orderId),
      source: j.source, downtime: j.downtimeId ? { id: j.downtimeId, number: dt?.number ?? null, status: dt?.status ?? null } : null,
      machineId: j.machineId, jobWorker: m?.name ?? null, supplierCode: sup?.code ?? null, supplierName: sup?.name ?? null, place: loc?.name ?? null, changeReason: j.changeReason,
      quantity, expectedReturn: j.expectedReturn, overdue: doc.status === 'sent' && j.expectedReturn < today, wasteBy: j.wasteBy,
      vehicle: j.vehicle, transporter: j.transporter, ewayBill: j.ewayBill, note: j.note, sentAt: j.sentAt, closedAt: j.closedAt, closeNote: j.closeNote, createdAt: j.createdAt,
      received, takesSorting: f.sorting, outside, stillToRun: f.ready, tab: tabOf(doc.status, receipts.filter((r) => !r.cancelledAt).length),
      // What the operations before it gave (owner 2026-12-25: the 900 good of coating is what lamination's job work sends)
      before: f.op.after.map((b) => {
        const o = f.view.operations.find((x) => x.seq === b);
        const r = f.runs.get(runKey(j.woId, b));
        return { seq: b, label: o?.label ?? String(b), inUnit: o?.inUnit ?? null, outUnit: o?.outUnit ?? null, input: r?.input ?? 0, good: r?.good ?? 0, sorting: r?.sorting ?? 0, scrap: r?.scrap ?? 0, waste: r?.waste ?? 0, forward: f.qc.get(b)?.forward ?? r?.good ?? 0, done: r?.status === 'done' };
      }),
      materials,
      // The sheets themselves, the challan's first line (owner 2026-12-26): what the operations before it gave on
      sheets: { quantity, unit: f.op.inUnit, from: f.op.after.map((b) => `${b} ${f.view.operations.find((x) => x.seq === b)?.label ?? ''}`.trim()), received: received.input, outside },
      // What goes with it (owner 2026-12-25): on a draft as chosen, each line's problem; once sent what went and came back
      goesWith: facts
        ? { chosen: true, materials: facts.goes.materials.map(({ itemId: _i, placeId: _p, ...m }) => m), tools: facts.goes.tools, others: facts.goes.others, reusable: facts.goes.reusable }
        : { chosen: false, materials, tools: await this.sentTools(ctx, id, f), others: await this.othersOf(ctx, id), reusable: await this.reusableSent(ctx, id, j.woId) },
      // Its challan (0367), and each receipt with its own number and the job worker's challan
      challan: await this.challanOf(ctx, id),
      receipts: receipts.map((r) => {
        const p = papers.find((x) => x.outputId === r.id);
        return { ...r, input: Number(r.input), qc: lots.find((l) => l.outputId === r.id)?.standing ?? null, receiptId: p?.id ?? null, number: p?.number ?? null, receiptDate: p?.receiptDate ?? null, stays: p?.stays ?? false, vendorChallanNo: p?.vendorChallanNo ?? null, vendorChallanDate: p?.vendorChallanDate ?? null, vehicle: p?.vehicle ?? null };
      }),
      qcOpen,
      // Each button's why (its hover); null: it may
      hold: await this.holdOf(ctx, j, f.op.orderId, outside),
      sendWhy: doc.status === 'draft' ? (send.length ? send.join('; ') : null) : 'It is sent already',
      receiveWhy: receiveWhy({ status: doc.status, outside, inUnit: f.op.inUnit, uses: 0 }),
      closeWhy: closeWhy({ status: doc.status, outside, inUnit: f.op.inUnit, qcOpen, ...out }),
      cancelWhy: doc.status === 'draft' ? null : doc.status === 'sent' ? 'It is at the job worker: receive what comes back and close it' : `It is ${doc.status}`,
      reasons: { waste: await activeReasonsOf(ctx, 'waste') },
    };
  }

  /**
   * The job work orders: ?tab= draft / sent (at job workers) / closed / cancelled; ?q= a word of the order, work order,
   * product, job worker; ?woId= one work order's. Newest first, those overdue at the top of sent
   */
  async list(ctx: Ctx, query: { tab?: string | null; q?: string | null; woId?: string | null; page?: number; limit?: number }) {
    const rows = (await ctx.tx.execute<{ id: string; number: string | null; status: string; wo_id: string; wo_number: string | null; seq: number; operation: string; product_name: string | null; job_worker: string | null; supplier_name: string | null; quantity: string; expected_return: string; source: string; created_at: Date; received: string; good: number; sorting: number; waste: number; receipts: number; challan_number: string | null; receipt_numbers: string | null; in_unit: string; out_unit: string }>(sql`
      select j.id, d.number, d.status, j.wo_id, wd.number as wo_number, j.seq, op.operation, (select case when op.order_id is null and count(distinct jr.order_id) > 1 then count(distinct jr.order_id) || ' products' else max(p.name) end
          from job_sheet_rows jr join orders_received o on o.id = jr.order_id left join products p on p.id = o.product_id where jr.sheet_id = w.job_sheet_id and (op.order_id is null or jr.order_id = op.order_id)) as product_name, m.name as job_worker, s.name as supplier_name, j.quantity, j.expected_return::text, j.source, j.created_at,
        coalesce((select sum(o.input_qty) from work_order_outputs o where o.job_work_id = j.id and o.cancelled_at is null), 0) as received,
        coalesce((select sum(o.good_qty) from work_order_outputs o where o.job_work_id = j.id and o.cancelled_at is null), 0)::int as good,
        coalesce((select sum(o.sorting_qty) from work_order_outputs o where o.job_work_id = j.id and o.cancelled_at is null), 0)::int as sorting,
        coalesce((select sum(o.waste_qty) from work_order_outputs o where o.job_work_id = j.id and o.cancelled_at is null), 0)::int as waste,
        (select count(*) from work_order_outputs o where o.job_work_id = j.id and o.cancelled_at is null)::int as receipts,
        op.in_unit, op.out_unit,
        (select cd.number from job_work_challans c join documents cd on cd.id = c.id where c.jwo_id = j.id limit 1) as challan_number,
        (select string_agg(rd.number, ' ') from job_work_receipts r join documents rd on rd.id = r.id where r.jwo_id = j.id) as receipt_numbers
      from job_work_orders j join documents d on d.id = j.id join documents wd on wd.id = j.wo_id join work_orders w on w.id = j.wo_id
      join work_order_operations op on op.wo_id = j.wo_id and op.seq = j.seq
      left join machines m on m.id = j.machine_id left join suppliers s on s.id = j.supplier_id
      where ${inPlants(ctx, sql`j.plant_id`)} ${query.woId ? sql`and j.wo_id = ${query.woId}` : sql``}
      order by j.created_at desc`)).rows;
    const today = localToday('Asia/Kolkata');
    const all = rows.map((r) => {
      const outside = r.status === 'sent' ? outsideOf(Number(r.quantity), Number(r.received)) : 0;
      return {
        id: r.id, number: r.number, status: r.status, statusWord: JWO_WORDS[r.status as JwoStatus] ?? r.status, woId: r.wo_id, woNumber: this.docs.labelOf(WORK_ORDER, r.wo_number), seq: r.seq, operation: r.operation,
        productName: r.product_name, jobWorker: r.job_worker, supplierName: r.supplier_name, quantity: Number(r.quantity), inUnit: r.in_unit, outUnit: r.out_unit, good: r.good, sorting: r.sorting, waste: r.waste,
        outside, expectedReturn: r.expected_return, overdue: r.status === 'sent' && r.expected_return < today, source: r.source, createdAt: r.created_at,
        tab: tabOf(r.status, r.receipts), challanNumber: r.challan_number, receiptNumbers: r.receipt_numbers,
      };
    });
    const word = query.q?.trim().toLowerCase();
    // ?tab=sent: both Challan and Inward Receipt (what is at the job workers)
    const tab = query.tab === 'sent' ? 'sent' : TABS.find((t) => t === query.tab);
    const filtered = all.filter((r) => (!tab || (tab === 'sent' ? r.status === 'sent' : r.tab === tab)) && (!word || [r.number, r.woNumber, r.productName, r.jobWorker, r.supplierName, r.challanNumber, r.receiptNumbers].some((x) => String(x ?? '').toLowerCase().includes(word))))
      .sort((a, b) => Number(b.overdue) - Number(a.overdue));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const counts: Record<string, number> = { all: all.length };
    for (const t of TABS) counts[t] = all.filter((r) => r.tab === t).length;
    counts.sent = all.filter((r) => r.status === 'sent').length;
    return { ...paged(filtered.slice((page - 1) * limit, page * limit), filtered.length, { page, limit }), counts };
  }
}
