import { MR_OPEN } from '../../../modules/stock/domain/mr-rules';
import { Body, HttpCode, Get, Param, Post } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { jobCardIncreases, salesOrderBookings } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { MrService } from '../../../modules/stock/mr.service';
import { JobCardService } from '../../../modules/production/job-card.service';
import { CompatController, CompatError, oldOk, OldStatus } from '../../compat-http';
import { legacyId, platformId } from '../../compat-ids';
import { read, run } from '../shared';

type Body = Record<string, unknown>;
const fmt = (n: number) => Number(n || 0).toLocaleString('en-IN');
// An increase's MR is taken back while nothing buys it (the current app's UNDOABLE; a rejected one stays rejected here)
const UNDOABLE = MR_OPEN;

interface Card { id: string; number: string; status: string; companyId: string; rows: { sobId: string; orderId: string; orderQuantity: number; ups: number }[]; sheetQuantity: number; paperSheets: number; wastage: number; paperCut: number; paperItemId: string | null; plantId: string }

interface UndoMr { id: string; requisitionNo: string | null; mrStatus: string; from: number; to: number; sheets: number }
/** Where an SOB stands (the current app's statusForSob answer, with the platform ids the actions need) */
interface Status {
  sobNo: string; to: number; applies: boolean; canCreate: boolean; canUndo: boolean; reason?: string;
  mode?: 'increase' | 'missing' | 'undo'; from?: number; extra?: number; ups?: number; extraJobSheets?: number; extraSheets?: number; paperCut?: number;
  jobCard?: { _id: string; jobCardNo: string }; mainMr?: { _id: string; requisitionNo: string | null; mrStatus: string } | null;
  undoMr?: { requisitionNo: string; sheets: number };
  card: Card | null; orderId: string; mainMrId: string | null; undoMrs: UndoMr[];
  /** The job runs on its demand: an increase changes that, with no MR to raise or cancel */
  demand?: boolean;
  undoSteps?: number;
}

/**
 * The SOB page's Order Increase panel (the current app's orderIncrease.service, 2026-10-23), on the platform's own
 * order increase (JobCardService.orderIncrease: the card grows, a supplementary MR asks the extra paper; cancelling
 * that MR takes the card back). Where the SOB stands: increase (the order grew), missing (the card needs more paper
 * than its MRs ask), undo (the order went back down while the increase's MR is not bought), each with the current
 * app's reason when it can't be done here
 */
@CompatController('inventory/material-requisition')
export class CompatOrderIncreaseController {
  constructor(private readonly db: DbService, private readonly mrs: MrService, private readonly cards: JobCardService, private readonly docs: DocumentService) {}

  @Get('order-increase/:sobId')
  @RequirePermission('materialRequisition_read')
  async status(@Auth() who: Principal, @Param('sobId') sobId: string) {
    return oldOk('Order increase', await read(this.db, who, async (ctx) => this.view(await this.statusOf(ctx, sobId))));
  }

  /** "Create supplementary MR": what the page showed (mode, new quantity, sheets) must still be so */
  @Post('order-increase/:sobId')
  @RequirePermission('materialRequisition_create')
  @OldStatus({ 409: 400, 422: 400 })
  async apply(@Auth() who: Principal, @Param('sobId') sobId: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const st = await this.statusOf(ctx, sobId);
      if (!st.canCreate || !st.card) throw new CompatError(400, st.reason || 'Nothing to add on this SOB');
      assertCan(who, 'materialRequisition_create', { companyId: st.card.companyId, plantId: st.card.plantId }, 'raise an MR');
      const seen = (body?.expected ?? body) as Body | undefined;
      if (seen && (seen.mode !== undefined || seen.to !== undefined) && (String(seen.mode) !== st.mode || Number(seen.to) !== st.to || Number(seen.extraSheets) !== st.extraSheets)) {
        throw new CompatError(400, 'The order or the Job Card changed while this page was open: reload it and check the figures again.');
      }
      const jc = st.card.number;
      if (st.mode === 'increase') {
        const grown = await this.cards.orderIncrease(ctx, who, st.card.id, { orderId: st.orderId });
        if (!grown.mr && grown.extraPaper === 0) return { mr: null, message: `${jc} now has ${fmt(st.to)} (was ${fmt(st.from as number)}). ${grown.note}.` };
        if (!grown.mr && st.demand) return { mr: null, message: `${jc} now has ${fmt(st.to)} (was ${fmt(st.from as number)}). ${grown.note}.` };
        if (!grown.mr) throw new CompatError(400, grown.note || 'The extra fits in the paper sheets already asked');
        return { mr: grown.mr, message: `${jc} now has ${fmt(st.to)} (was ${fmt(st.from as number)}); ${grown.mr.number} asks for ${fmt(grown.extraPaper)} more sheets. Check it and submit it for approval.` };
      }
      // missing: a supplementary MR for the sheets the card still needs (the card stays)
      const main = await this.mrs.get(ctx, st.mainMrId as string);
      const mr = await this.mrs.create(ctx, {
        mrType: 'supplementary', purposeCategory: 'order_increase', plantId: st.card.plantId, jobDocId: st.card.id, departmentId: main.departmentId, urgency: 'normal',
        purpose: `Paper ${jc} still needs (main MR ${main.number})`, lines: [{ itemId: st.card.paperItemId as string, quantity: st.extraSheets as number, uom: 'Sheets' }],
      }, who, { departmentId: main.departmentId });
      return { mr, message: `${mr.number} asks for the ${fmt(st.extraSheets as number)} sheets ${jc} still needs. Check it and submit it for approval.` };
    });
    return oldOk(out.message, out.mr ? { _id: legacyId(out.mr.id), requisitionNo: out.mr.number, mrStatus: out.mr.status } : null);
  }

  /** "Undo the increase": the increase MRs cancelled, newest first; cancelling each takes the Job Card back */
  @Post('order-increase/:sobId/undo')
  @HttpCode(200)
  @RequirePermission('materialRequisition_update')
  @OldStatus({ 409: 400, 422: 400 })
  async undo(@Auth() who: Principal, @Param('sobId') sobId: string) {
    const out = await run(this.db, who, async (ctx) => {
      const st = await this.statusOf(ctx, sobId);
      if (!st.canUndo || !st.card) throw new CompatError(400, st.reason || 'Nothing to undo on this SOB');
      if (st.demand) {
        const reason = `The order went back to ${fmt(st.to)}: the increase is undone`;
        for (let i = 0; i < (st.undoSteps as number); i += 1) await this.cards.undoIncrease(ctx, st.card.id, reason);
        return { done: [], message: `${st.card.number} and its demand are back to ${fmt(st.to)} (was ${fmt(st.from as number)}).` };
      }
      const done = [];
      for (const m of st.undoMrs) {
        const mr = await this.mrs.cancel(ctx, m.id, `The order went back to ${fmt(st.to)}: the increase is undone`);
        done.push({ _id: legacyId(mr.id), requisitionNo: mr.number, mrStatus: mr.status });
      }
      return { done, message: `${done.map((m) => `${m.requisitionNo} is cancelled`).join(', ')}; ${st.card.number} is back to ${fmt(st.to)} (was ${fmt(st.from as number)}).` };
    });
    return oldOk(out.message, out.done);
  }

  /** What the panel shows (no ids of the platform inside) */
  private view(st: Status) {
    const { card: _c, orderId: _o, mainMrId: _m, undoMrs, undoSteps: _u, ...rest } = st;
    return { ...rest, ...(undoMrs.length ? { undoMrs: undoMrs.map(({ id, ...m }) => ({ _id: legacyId(id), ...m })) } : {}) };
  }

  /** Where the SOB stands against its Job Card and MRs (the current app's statusForSob) */
  private async statusOf(ctx: Ctx, sobRef: string): Promise<Status> {
    const sobId = await platformId(ctx.tx, salesOrderBookings, sobRef, 'Sales Order Booking not found');
    const sobDoc = await this.docs.get(ctx, sobId);
    const [sob] = await ctx.tx.select({ orderId: salesOrderBookings.orderId }).from(salesOrderBookings).where(eq(salesOrderBookings.id, sobId)).limit(1);
    const [order] = (await ctx.tx.execute<{ quantity: number }>(sql`select quantity from orders_received where id = ${sob.orderId}`)).rows;
    const sobNo = sobDoc.label;
    const to = Number(order?.quantity) || 0;
    const base: Status = { sobNo, to, applies: false, canCreate: false, canUndo: false, card: null, orderId: sob.orderId, mainMrId: null, undoMrs: [] };
    const cards = (await ctx.tx.execute<{ id: string; number: string; status: string; sheet_quantity: number; paper_sheets: number; wastage: number; paper_cut: number; paper_item_id: string | null; plant_id: string; company_id: string }>(sql`
      select jc.id, d.number, d.status, jc.sheet_quantity, jc.paper_sheets, jc.wastage, jc.paper_cut, jc.paper_item_id, jc.plant_id, jc.company_id
      from document_links l join job_cards jc on jc.id = l.to_id join documents d on d.id = jc.id
      where l.from_id = ${sobId} and l.relation = 'produced_as' and d.status <> 'cancelled'`)).rows;
    if (!cards.length) return { ...base, reason: 'No Job Card yet: it will be made with the new quantity.' };
    if (cards.length > 1) return { ...base, reason: `${sobNo} is on ${cards.length} Job Cards: change them on the Job Card page.` };
    const c = cards[0];
    const card: Card = { id: c.id, number: c.number, status: c.status, rows: await this.cards.rowsOfCard(ctx, c.id), sheetQuantity: Number(c.sheet_quantity), paperSheets: Number(c.paper_sheets), wastage: Number(c.wastage), paperCut: Number(c.paper_cut) || 1, paperItemId: c.paper_item_id, plantId: c.plant_id, companyId: c.company_id };
    const row = card.rows.find((r) => r.sobId === sobId) ?? card.rows.find((r) => r.orderId === sob.orderId);
    const from = Number(row?.orderQuantity) || 0;
    const ups = Number(row?.ups) || 0;
    const jobCard = { _id: legacyId(card.id), jobCardNo: card.number };
    const extra = to - from;
    const mrs = (await this.mrs.ofJob(ctx, card.id)).filter((m) => m.status !== 'cancelled');
    const main = mrs.find((m) => m.mrType === 'job');
    const out: Status = { ...base, card, from, extra, ups, jobCard, demand: !!main?.systemDemand };
    const mainMr = main ? { _id: legacyId(main.id), requisitionNo: main.number, mrStatus: main.status } : null;
    const paperLine = main?.lines.find((l) => l.itemId === card.paperItemId);
    const blocker = !main ? `${card.number} has no Job Material Demand yet: save the Job Card once and it is made, with the Job Card's quantity.`
      : main.status === 'draft' ? `${main.number} is still a draft: change its paper quantity there (no supplementary MR is needed).`
        : !paperLine ? `${main.number} has no paper line to add to.` : '';
    if (card.status !== 'open' && extra !== 0) return { ...out, mainMr, reason: `${card.number} is ${card.status}: only an open Job Card grows with its order.` };

    if (extra < 0) {
      // Back down: the increases newest first, while each ends where the card (or the one after it) starts
      const incs = await ctx.tx.select().from(jobCardIncreases).where(and(eq(jobCardIncreases.cardId, card.id), eq(jobCardIncreases.orderId, sob.orderId), isNull(jobCardIncreases.undoneAt)))
        .orderBy(desc(jobCardIncreases.createdAt), desc(jobCardIncreases.id));
      const chain = [];
      let at = from;
      for (const inc of incs) {
        if (at <= to || inc.toQty !== at) break;
        chain.push(inc);
        at = inc.fromQty;
      }
      if (!chain.length || at !== to || (!main?.systemDemand && chain.some((i) => !i.mrId))) return { ...out, mainMr, reason: `The order is smaller than ${card.number} (${fmt(to)} < ${fmt(from)}): change the Job Card on its page.` };
      if (main?.systemDemand) return { ...out, applies: true, mode: 'undo', mainMr, canUndo: true, undoSteps: chain.length };
      const undoMrs: UndoMr[] = [];
      for (const inc of chain) {
        const m = await this.mrs.get(ctx, inc.mrId as string);
        undoMrs.push({ id: m.id, requisitionNo: m.number, mrStatus: m.status, from: inc.fromQty, to: inc.toQty, sheets: m.lines.reduce((t, l) => t + l.quantity, 0) });
      }
      const undo: Status = { ...out, applies: true, mode: 'undo', mainMr, undoMrs, undoMr: { requisitionNo: undoMrs.map((m) => m.requisitionNo).join(', '), sheets: undoMrs.reduce((t, m) => t + m.sheets, 0) } };
      for (const m of undoMrs) {
        const buying = (await this.docs.flow(ctx, m.id)).filter((f) => f.depth > 0 && ['RFQ', 'PO'].includes(f.docType) && f.status !== 'cancelled').map((f) => f.label);
        if (buying.length) return { ...undo, reason: `${m.requisitionNo} is already being bought (${buying.join(', ')}): cancel ${buying.length > 1 ? 'them' : 'it'} first, then undo the increase.` };
        if (!UNDOABLE.includes(m.mrStatus)) return { ...undo, reason: `${m.requisitionNo} is ${m.mrStatus.replace(/_/g, ' ')}: it can no longer be undone here.` };
      }
      return { ...undo, canUndo: true };
    }

    if (extra > 0) {
      if (ups <= 0) return { ...out, applies: true, mode: 'increase', mainMr, reason: `${card.number} has no UPS for ${sobNo}: set it on the Job Card first.` };
      let inc;
      try {
        inc = await this.cards.increasePreview(ctx, card.id, sob.orderId);
      } catch (e) {
        if (e instanceof DomainError) return { ...out, applies: true, mode: 'increase', mainMr, reason: e.message };
        throw e;
      }
      const ready: Status = { ...out, applies: true, mode: 'increase', extraJobSheets: inc.extraSheets, extraSheets: inc.extraPaper, paperCut: card.paperCut, mainMr, mainMrId: main?.id ?? null };
      // No more paper: the card grows alone, whatever its MRs are (the printing sheets' rule, owner decision 2026-10-30)
      return blocker && inc.extraPaper > 0 ? { ...ready, reason: blocker } : { ...ready, canCreate: true };
    }

    // Same quantity: does the card need more paper than its MRs ask (an increase MR cancelled, a card raised by hand)?
    const asked = mrs.filter((m) => m.mrType === 'job' || (m.mrType === 'supplementary' && m.purposeCategory !== 'wastage'))
      .reduce((t, m) => t + m.lines.filter((l) => l.itemId === card.paperItemId).reduce((s, l) => s + (l.decision === 'approved' ? Number(l.approvedQty ?? l.quantity) : l.decision === 'rejected' ? 0 : l.quantity), 0), 0);
    const more = Math.max(0, Math.round(card.paperSheets - asked));
    if (!more || !main) return { ...out, mainMr, reason: 'The Job Card already has this quantity.' };
    const missing: Status = { ...out, applies: true, mode: 'missing', extraSheets: more, mainMr, mainMrId: main.id };
    return blocker ? { ...missing, reason: blocker } : { ...missing, canCreate: true };
  }
}
