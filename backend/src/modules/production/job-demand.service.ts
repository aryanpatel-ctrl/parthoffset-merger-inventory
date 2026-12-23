import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { items, jobCardRows, jobMaterialDemandLines, jobMaterialDemands, materialCalculationSnapshots, mrLines } from '../../db/schema';
import { OrdersService } from '../sales/orders.service';
import { ItemsService } from '../masters/items.service';
import { MaterialIssueService } from '../stock/material-issue.service';
import { MrService } from '../stock/mr.service';
import { ReservationService } from '../stock/reservation.service';
import { CalcLine } from './domain/job-calculation';
import { deliveryDates } from './delivery-dates';
import { ItemFigures, JMD, JMD_LINK, JOB_DEMAND_BUTTON, JOB_DEMAND_REVIEW, NOT_ASKED, spreadOver } from './domain/job-demand';
import { APPROVED_LESS, ReviewDecision, withAlternatives } from '../stock/domain/mr-rules';

const CLOSED_MR = ['closed', 'fulfilled'];
/** An approved item whose extra was rejected at its review: what was approved stays, the extra waits for the Job Card's correction */
const EXTRA_REJECTED = 'Extra rejected:';

/**
 * Job Material Demand (doc type JMD): one per Job Card, following its latest calculation, so a change of the job is a change
 * of its demand, and the change is in its history. Shared demand is the print run's, once; product demand each product's. It
 * moves with its Job Card. Its lines say what is required; what was reserved, issued and returned is read live. Its
 * materials are kept as approved lines of the stock module too, under the same id, so holds, issues and returns work as on
 * any line. A job that already has an MR keeps it: the demand then says what is needed and asks nothing more.
 */
@Injectable()
export class JobDemandService {
  constructor(
    private readonly settings: SettingsService,
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly itemsService: ItemsService,
    private readonly mrs: MrService,
    private readonly reservations: ReservationService,
    private readonly issues: MaterialIssueService,
    private readonly orders: OrdersService,
  ) {}

  private async headOf(ctx: Ctx, cardId: string) {
    const [h] = await ctx.tx.select().from(jobMaterialDemands).where(eq(jobMaterialDemands.cardId, cardId)).limit(1);
    return h ?? null;
  }

  /** The demand made or brought up to this calculation. Nothing moved: nothing happens */
  async follow(ctx: Ctx, card: { id: string; number: string | null; companyId: string; plantId: string }, snapshot: typeof materialCalculationSnapshots.$inferSelect, requiredBy: string | null) {
    const completeness = snapshot.state === 'approved' ? 'complete' : 'incomplete';
    const before = await this.headOf(ctx, card.id);
    // A job that went the old way asks on its MR: a demand beside it would ask everything twice
    const ofJob = await this.mrs.ofJob(ctx, card.id);
    const asking = !ofJob.some((m) => m.mrType === 'job' && m.status !== 'cancelled' && m.id !== before?.id);
    // Its MR not made yet (the Job Card's Create MR): it follows its Job Card and asks nothing (owner 2026-11-11)
    const waiting = before ? NOT_ASKED.includes((await this.docs.get(ctx, before.id)).status) : false;
    if (before?.snapshotId === snapshot.id) {
      // Nothing moved, but a demand that asks nothing yet (made before demands held stock, or its job's old MR is gone
      // since) starts asking now, from the lines it already has
      if (asking && !waiting && !ofJob.some((m) => m.id === before.id)) await this.ask(ctx, card, before.id, requiredBy);
      return before;
    }
    let demandId = before?.id;
    if (!demandId) {
      demandId = randomUUID();
      // In its Job Card's flow (passive: what is bought for it never holds the card back, production.module.ts)
      await this.docs.register(ctx, { id: demandId, docType: JMD, companyId: card.companyId, plantId: card.plantId, number: `JMD-${(card.number as string).replace(/^JC-/, '')}`, from: { id: card.id, relation: JMD_LINK } });
      await ctx.tx.insert(jobMaterialDemands).values({ id: demandId, tenantId: ctx.tenantId, companyId: card.companyId, plantId: card.plantId, cardId: card.id, snapshotId: snapshot.id, completeness, createdBy: ctx.userId });
      // Made by the Job Card's Create MR, it waits as a draft; else its MR is made with the Job Card
      if (!(await this.buttonOn(ctx, card))) await this.docs.transition(ctx, { id: demandId, action: 'request' });
    } else {
      await ctx.tx.update(jobMaterialDemands).set({ snapshotId: snapshot.id, completeness, updatedAt: new Date() }).where(eq(jobMaterialDemands.id, demandId));
    }
    const was = before ? await this.linesOf(ctx, demandId) : [];
    await ctx.tx.delete(jobMaterialDemandLines).where(eq(jobMaterialDemandLines.demandId, demandId));
    const lines = snapshot.lines as unknown as CalcLine[];
    for (const [i, l] of lines.entries()) {
      await ctx.tx.insert(jobMaterialDemandLines).values({
        tenantId: ctx.tenantId, demandId, lineNo: i + 1, scope: l.scope, rowId: l.rowId, orderNumber: l.orderNumber, itemId: l.itemId, operation: l.operation, requiredQty: String(l.quantity), uom: l.uom,
        requiredStock: String(roundTo(await this.itemsService.toStockUnits(ctx, l.itemId, l.quantity, l.uom), 6)), method: l.method, source: l.source, how: l.how,
      });
    }
    if (asking && !NOT_ASKED.includes((await this.docs.get(ctx, demandId)).status)) await this.ask(ctx, card, demandId, requiredBy, !before);
    if (before) {
      const words = (list: { itemId: string; requiredQty: number; uom: string; orderNumber: string | null }[]) => list.map((l) => ({ itemId: l.itemId, orderNumber: l.orderNumber, requiredQty: l.requiredQty, uom: l.uom }));
      await this.audit.record(ctx, { docType: JMD, docId: demandId, action: 'update', changes: [{ field: 'lines', from: words(was), to: words(lines.map((l) => ({ ...l, requiredQty: l.quantity }))) }, { field: 'calculation', from: null, to: snapshot.revision }] });
    }
    return this.headOf(ctx, card.id);
  }

  /** Whether a Job Card's MR at this plant is made by its Create MR button (owner 2026-11-11) */
  async buttonOn(ctx: Ctx, card: { companyId: string; plantId: string }) {
    return (await this.settings.get<boolean>(ctx, JOB_DEMAND_BUTTON, { companyId: card.companyId, plantId: card.plantId })).value === true;
  }

  /**
   * Its MR made by the Job Card's Create MR (owner 2026-11-11): one MR for one Job Card, asking all its material as the
   * Job Card works it out (SAP: a production order's reservation). With the review on it waits on the Review page and
   * holds nothing until its items are approved; with it off it is approved and holds at once
   */
  async createMr(ctx: Ctx, cardId: string) {
    const card = await this.docs.get(ctx, cardId);
    if (card.status !== 'open') throw new DomainError(`${card.label} is ${card.status.replace(/_/g, ' ')}: only an open Job Card has its MR made`, 409);
    const h = await this.headOf(ctx, cardId);
    if (!h) throw new DomainError(`${card.label} has no material worked out yet`, 409);
    const doc = await this.docs.get(ctx, h.id);
    if (!NOT_ASKED.includes(doc.status)) throw new DomainError(`${card.label}'s MR ${doc.label} is already made`, 409);
    // An order of the job on hold (report 2026-12-01 item 17): its MR waits until it is resumed
    await this.orders.assertNotHeld(ctx, (await ctx.tx.select({ orderId: jobCardRows.orderId }).from(jobCardRows).where(eq(jobCardRows.cardId, cardId))).map((r) => r.orderId), `make ${card.label}'s MR`);
    await this.docs.transition(ctx, { id: h.id, action: 'request' });
    const requiredBy = (await deliveryDates(ctx, [cardId])).get(cardId) ?? null;
    await this.ask(ctx, { id: cardId, companyId: h.companyId, plantId: h.plantId }, h.id, requiredBy, true);
    const after = await this.docs.get(ctx, h.id);
    return { id: h.id, number: after.label as string, status: after.status, cardId, cardNumber: card.label as string };
  }

  /**
   * Its review item by item, as every MR's (owner 2026-11-11): each item approved, held or rejected (with a reason). An
   * approved item holds its stock at once, for all the Job Card asks (its quantity is the Job Card's: less is a change of
   * the Job Card). Every item decided: all approved, the MR is approved; any rejected, it goes back (sent back) for the
   * Job Card to be corrected, its approved items still held. An approved item the Job Card now asks more of is decided
   * again for the extra: approved, or rejected (what was approved stays held)
   */
  async reviewLines(ctx: Ctx, demandId: string, decisions: ReviewDecision[], comment?: string) {
    const { status, label } = await this.docs.get(ctx, demandId);
    // Waiting for its review, or approved with a new item or an extra waiting (owner 2026-11-23: it stays approved)
    if (status !== 'pending_approval' && status !== 'approved') throw new DomainError(`${label} is ${status.replace(/_/g, ' ')}: only an MR waiting for its review is decided`, 409);
    if (!Array.isArray(decisions) || !decisions.length) throw new DomainError('Nothing to decide', 422);
    // The other papers taken for a line follow its decision (owner 2026-11-23)
    decisions = withAlternatives((await ctx.tx.select({ id: mrLines.id, alternativeOf: mrLines.alternativeOf, decision: mrLines.decision, quantity: mrLines.quantity }).from(mrLines).where(eq(mrLines.mrId, demandId))).map((l) => ({ ...l, decision: l.decision as never, quantity: Number(l.quantity) })), decisions);
    await this.mrs.lock(ctx, demandId);
    const lines = (await ctx.tx.select({ l: mrLines, itemName: items.name }).from(mrLines).innerJoin(items, eq(items.id, mrLines.itemId)).where(eq(mrLines.mrId, demandId)).orderBy(asc(mrLines.lineNo)))
      .map(({ l, itemName }) => ({ ...l, itemName, quantity: Number(l.quantity), approvedQty: l.approvedQty === null ? null : Number(l.approvedQty) }));
    const more = (l: { decision: string; quantity: number; approvedQty: number | null; decisionReason: string | null }) => l.decision === 'approved' && l.quantity > (l.approvedQty ?? 0) + 1e-9 && !(l.decisionReason ?? '').startsWith(EXTRA_REJECTED) && !(l.decisionReason ?? '').startsWith(APPROVED_LESS);
    const open = (l: (typeof lines)[number]) => l.decision === 'pending' || l.decision === 'held' || more(l);
    const chosen = new Map<string, ReviewDecision>();
    for (const d of decisions) {
      const line = lines.find((l) => l.id === d?.lineId);
      if (!line) throw new DomainError('A decision is for an item that is not on this MR', 422);
      const at = `Line ${line.lineNo} (${line.itemName})`;
      if (chosen.has(line.id)) throw new DomainError(`${at} has two decisions`, 422);
      // The screen sends every line: one decided before and sent again as it stands is not a change (2026-11-26: a held
      // item could not be released, "Line 1 is already approved")
      const asNow = ({ approve: 'approved', hold: 'held', reject: 'rejected' } as Record<string, string>)[d.decision];
      if (!open(line) && asNow === line.decision && (d.quantity === undefined || d.quantity === null || Math.abs(Number(d.quantity) - (line.approvedQty ?? line.quantity)) < 0.0005)) continue;
      if (!open(line)) throw new DomainError(`${at} is already ${line.decision}`, 409);
      if (!['approve', 'hold', 'reject'].includes(d.decision)) throw new DomainError(`${at}: the decision is approve, hold or reject`, 422);
      if (d.decision === 'reject' && (d.reason?.trim().length ?? 0) < 3) throw new DomainError(`${at}: say why it is rejected (at least 3 characters)`, 422);
      // Approved for less (owner 2026-11-23: 800 of 1000 is enough for the job): more than 0, no more than asked, with why
      if (d.decision === 'approve' && d.quantity !== undefined && d.quantity !== null && Math.abs(Number(d.quantity) - line.quantity) > 0.0005) {
        if (!(Number(d.quantity) > 0 || (Number(d.quantity) === 0 && lines.some((x) => (x as { alternativeOf?: string | null }).alternativeOf === line.id)))) throw new DomainError(`${at}: to approve none of it, reject it`, 422);
        if (Number(d.quantity) > line.quantity + 0.0005) throw new DomainError(`${at}: no more than the ${line.quantity} the Job Card asks can be approved (for more, change the Job Card)`, 422);
        if ((d.reason?.trim().length ?? 0) < 3) throw new DomainError(`${at}: say why less than the Job Card asks is approved (Stock ▸)`, 422);
      }
      if (d.decision === 'hold' && more(line)) throw new DomainError(`${at}: what was approved is held already; approve or reject what it asks more`, 422);
      chosen.set(line.id, d);
    }
    const undecided = lines.filter((l) => l.decision === 'pending' && !chosen.has(l.id));
    if (undecided.length) throw new DomainError(`Every item needs a decision (line ${undecided.map((l) => l.lineNo).join(', ')} has none)`, 422);
    const changes = [];
    const refused: string[] = [];
    const writes: Parameters<MrService['setDemandDecisions']>[2] = [];
    for (const [lineId, d] of chosen) {
      const line = lines.find((l) => l.id === lineId) as (typeof lines)[number];
      const reason = d.reason?.trim() || null;
      if (d.decision === 'reject' && more(line)) {
        // The extra refused: what was approved stays approved and held
        writes.push({ lineId, reason: `${EXTRA_REJECTED} ${reason}` });
        refused.push(`${line.itemName}: the extra rejected (${reason})`);
        changes.push({ field: `line ${line.lineNo}`, from: `approved ${line.approvedQty} of ${line.quantity}`, to: 'extra rejected' });
        continue;
      }
      const decision = d.decision === 'approve' ? 'approved' as const : d.decision === 'hold' ? 'held' as const : 'rejected' as const;
      const less = decision === 'approved' && d.quantity !== undefined && d.quantity !== null && Number(d.quantity) < line.quantity - 0.0005;
      writes.push({ lineId, decision, approvedQty: decision === 'approved' ? (less ? Number(d.quantity) : line.quantity) : null, reason: less ? `${APPROVED_LESS} ${reason}` : reason });
      if (decision === 'rejected') refused.push(`${line.itemName}: ${reason}`);
      changes.push({ field: `line ${line.lineNo}`, from: line.decision, to: decision });
    }
    await this.mrs.setDemandDecisions(ctx, demandId, writes);
    await this.audit.record(ctx, { docType: JMD, docId: demandId, action: 'update', changes, reason: comment?.trim() || null });
    const after = (await ctx.tx.select().from(mrLines).where(eq(mrLines.mrId, demandId))).map((l) => ({ ...l, quantity: Number(l.quantity), approvedQty: l.approvedQty === null ? null : Number(l.approvedQty) }));
    const stillOpen = after.some((l) => l.decision === 'pending' || l.decision === 'held' || more(l));
    // Approved already: it stays approved; a new item rejected is rejected there (its Job Card is corrected to ask again).
    // All the rest issued already, nothing is left to issue: fulfilled
    if (status === 'approved') return { status: (await this.mrs.fulfilIfDone(ctx, demandId)).status };
    // Owner 2026-11-26 (was 2026-11-11: one on hold kept it all in review): every item decided and some on hold, it is
    // approved as every MR is; the held ones wait on Review (step 3) and only the step that uses them waits, so the
    // paper of a job is bought while its film's rate is checked
    const onlyHeld = !after.some((l) => l.decision === 'pending' || more(l)) && after.some((l) => l.decision === 'approved');
    if (stillOpen && !onlyHeld) return { status: 'pending_approval' };
    const rejected = after.some((l) => l.decision === 'rejected' || (l.decisionReason ?? '').startsWith(EXTRA_REJECTED));
    if (rejected) {
      await this.docs.transition(ctx, { id: demandId, action: 'send_back', reason: `Rejected at its review: ${refused.join('; ') || 'items rejected'}`.slice(0, 1000) });
      return { status: 'sent_back' };
    }
    await this.docs.transition(ctx, { id: demandId, action: 'approve', ...(comment?.trim() ? { reason: comment.trim() } : {}) });
    return { status: 'approved' };
  }

  /** Whether a Job Card's MR at this plant waits for its review before stock is held (owner 2026-11-11) */
  async reviewOn(ctx: Ctx, card: { companyId: string; plantId: string }) {
    return (await this.settings.get<boolean>(ctx, JOB_DEMAND_REVIEW, { companyId: card.companyId, plantId: card.plantId })).value === true;
  }

  /**
   * Its lines asked where stock is held, issued and returned: one line per item, in the item's stock unit. With the review
   * on, a new demand waits for it; one sent back waits again once its Job Card changed; an approved one that asks more
   * waits again for the extra (its approved part stays held). With it off, a demand is approved as it is made
   */
  private async ask(ctx: Ctx, card: { id: string; companyId: string; plantId: string }, demandId: string, requiredBy: string | null, made = false) {
    const stock = await this.linesOf(ctx, demandId);
    const ids = [...new Set(stock.map((l) => l.itemId))];
    const review = await this.reviewOn(ctx, card);
    const { status } = await this.docs.get(ctx, demandId);
    const { grew } = await this.mrs.syncDemand(ctx, {
      id: demandId, companyId: card.companyId, plantId: card.plantId, jobDocId: card.id, requiredBy,
      lines: ids.map((itemId) => {
        const mine = stock.filter((l) => l.itemId === itemId);
        const q = mine.reduce((t, l) => t + l.requiredStock, 0);
        return { itemId, quantity: Math.ceil(q * 1000 - 1e-9) / 1000, uom: mine[0].stockUom, specification: mine.map((l) => (l.orderNumber ? `${l.orderNumber}: ${l.how}` : l.how)).join('; ').slice(0, 500) };
      }),
    }, { review });
    // Approved, its Job Card now needing no more than was issued: nothing is left to issue
    if (status === 'approved') await this.mrs.fulfilIfDone(ctx, demandId);
    if (!review) {
      if (status === 'pending_approval') await this.docs.transition(ctx, { id: demandId, action: 'approve' });
      return;
    }
    if (status === 'sent_back' && !made) {
      // Its Job Card corrected: the items rejected are asked again, saying why they were rejected
      await this.mrs.reaskRejected(ctx, demandId, EXTRA_REJECTED);
      await this.docs.transition(ctx, { id: demandId, action: 'resubmit' });
    }
    // An approved MR that asks more (owner 2026-11-23): it stays approved, only the new item or the extra waits for review
    // (its approved lines keep their stock, buying and issuing go on)
    else if (status === 'approved' && grew) return;
  }

  /**
   * The review of a Job Card's MR (owner 2026-11-11): approved, every line is approved for all it asks and its stock is
   * held from then; sent back with a reason, the Job Card is corrected and the MR waits again. Only an MR waiting for it
   */
  async review(ctx: Ctx, demandId: string, decision: 'approve' | 'send_back', reason?: string) {
    const { status, label } = await this.docs.get(ctx, demandId);
    // Approved with an item added or asked more of (owner 2026-11-23): approving it approves what waits; it stays approved
    if (status === 'approved' && decision === 'approve') {
      await this.mrs.lock(ctx, demandId);
      await this.mrs.approveDemandLines(ctx, demandId);
      return;
    }
    if (status !== 'pending_approval') throw new DomainError(`${label} is ${status.replace(/_/g, ' ')}: only an MR waiting for its review is approved or sent back`, 409);
    if (decision === 'send_back') {
      if (!reason || reason.trim().length < 3) throw new DomainError('Say why it is sent back (at least 3 characters)', 422);
      await this.docs.transition(ctx, { id: demandId, action: 'send_back', reason: reason.trim() });
      return;
    }
    await this.mrs.lock(ctx, demandId);
    await this.mrs.approveDemandLines(ctx, demandId);
    await this.docs.transition(ctx, { id: demandId, action: 'approve', ...(reason?.trim() ? { reason: reason.trim() } : {}) });
  }

  private async linesOf(ctx: Ctx, demandId: string) {
    const rows = await ctx.tx.select({ l: jobMaterialDemandLines, itemCode: items.code, itemName: items.name, stockUom: items.stockUom, status: items.status }).from(jobMaterialDemandLines).innerJoin(items, eq(items.id, jobMaterialDemandLines.itemId))
      .where(eq(jobMaterialDemandLines.demandId, demandId)).orderBy(asc(jobMaterialDemandLines.lineNo));
    return rows.map(({ l, ...i }) => ({ ...l, ...i, requiredQty: Number(l.requiredQty), requiredStock: Number(l.requiredStock) }));
  }

  /** It moves with its Job Card: closed or cancelled with it, back with it */
  async move(ctx: Ctx, cardId: string, action: 'complete' | 'cancel' | 'revoke', reason?: string) {
    const h = await this.headOf(ctx, cardId);
    if (!h) return;
    const { status } = await this.docs.get(ctx, h.id);
    if (action === 'complete') {
      if (status === 'approved') await this.docs.transition(ctx, { id: h.id, action: 'close', reason: 'The job is complete' });
      return;
    }
    if (action === 'cancel' && !['draft', 'in_planning', 'approved', 'pending_approval', 'sent_back'].includes(status)) return;
    // Back with its Job Card, it never had its MR: a draft again, for its Create MR
    if (action === 'revoke' && (await this.buttonOn(ctx, h)) && !(await this.mrs.ofJob(ctx, cardId)).some((m) => m.id === h.id)) {
      await this.docs.transition(ctx, { id: h.id, action: 'restore' });
      return;
    }
    await this.docs.transition(ctx, { id: h.id, action, ...(reason ? { reason } : {}) });
    // Back with its Job Card: it waits for its review again, or is approved at once with the review off
    if (action === 'revoke') {
      const [c] = await ctx.tx.select({ companyId: jobMaterialDemands.companyId, plantId: jobMaterialDemands.plantId }).from(jobMaterialDemands).where(eq(jobMaterialDemands.id, h.id)).limit(1);
      if (c && !(await this.reviewOn(ctx, c))) {
        await this.mrs.approveDemandLines(ctx, h.id);
        await this.docs.transition(ctx, { id: h.id, action: 'approve' });
      }
    }
  }

  /** The demand's id, for a page that lists the job's documents */
  async idOf(ctx: Ctx, cardId: string) {
    return (await this.headOf(ctx, cardId))?.id ?? null;
  }

  /** What stops Release: what the job's calculation could not answer */
  async stateOf(ctx: Ctx, cardId: string) {
    const h = await this.headOf(ctx, cardId);
    if (!h) return null;
    const [s] = await ctx.tx.select({ unanswered: materialCalculationSnapshots.unanswered }).from(materialCalculationSnapshots).where(eq(materialCalculationSnapshots.id, h.snapshotId)).limit(1);
    const doc = await this.docs.get(ctx, h.id);
    return { number: doc.label as string, status: doc.status, completeness: h.completeness, unanswered: s.unanswered };
  }

  /** What its lines ask, as they stand: an MR is made from these */
  async required(ctx: Ctx, cardId: string) {
    const h = await this.headOf(ctx, cardId);
    if (!h) return null;
    const lines = await this.linesOf(ctx, h.id);
    const [s] = await ctx.tx.select({ notes: materialCalculationSnapshots.notes }).from(materialCalculationSnapshots).where(eq(materialCalculationSnapshots.id, h.snapshotId)).limit(1);
    return { lines, notes: s.notes };
  }

  /** The demand with each line's reserved, issued, returned and remaining, live from the job's MRs and stock */
  async ofCard(ctx: Ctx, cardId: string) {
    const h = await this.headOf(ctx, cardId);
    if (!h) return null;
    const doc = await this.docs.get(ctx, h.id);
    const lines = await this.linesOf(ctx, h.id);
    const mrs = (await this.mrs.ofJob(ctx, cardId)).filter((m) => m.status !== 'cancelled');
    const mine = mrs.flatMap((m) => m.lines.map((l) => ({ l, closed: CLOSED_MR.includes(m.status) })));
    const returned = await this.issues.returnedOf(ctx, mine.map((x) => x.l.id));
    const figures = new Map<string, ItemFigures>();
    // Every item's holds in one read (gap 8: not one per item)
    const itemIds = [...new Set(lines.map((l) => l.itemId))];
    const all = await this.reservations.allocations(ctx, itemIds, [h.plantId]);
    for (const itemId of itemIds) {
      const held = all.get(`${itemId}|${h.plantId}`) as NonNullable<ReturnType<typeof all.get>>;
      const its = mine.filter((x) => x.l.itemId === itemId);
      const back = its.reduce((t, x) => t + (returned.get(x.l.id) ?? 0), 0);
      figures.set(itemId, { reserved: its.reduce((t, x) => t + (held.reserved.get(x.l.id) ?? 0), 0), issued: its.reduce((t, x) => t + x.l.issuedQty, 0) + back, returned: back });
    }
    const [s] = await ctx.tx.select().from(materialCalculationSnapshots).where(eq(materialCalculationSnapshots.id, h.snapshotId)).limit(1);
    return {
      id: h.id, number: doc.label, status: doc.status, cardId, completeness: h.completeness, snapshotRevision: s.revision, calculatorVersion: s.calculatorVersion, unanswered: s.unanswered, shares: s.shares,
      lines: spreadOver(lines, figures),
    };
  }
}
