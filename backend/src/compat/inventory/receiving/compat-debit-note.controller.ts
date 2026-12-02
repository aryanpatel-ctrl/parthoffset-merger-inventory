import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { parsePaging } from '../../../common/paging';
import { assertCan, Principal } from '../../../core/authz/authz';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { debitNotes, purchaseOrders, purchaseReturns, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DebitNoteService } from '../../../modules/receiving/debit-note.service';
import { ReceivingListsService } from '../../../modules/receiving/receiving-lists.service';
import { PurchaseReturnService } from '../../../modules/receiving/purchase-return.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, oldOk, OldStatus } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery, oldPage } from '../../compat-shapes';
import { idIn, pageOf, read, refId, run } from '../shared';
import { DN_STATUS_IN, emptyPage, oldDebitNoteCounts, oldDebitNoteRow, oldDnStatus, platformStatuses } from './old-receiving';
import { ReceivingReader } from './receiving-reader';

const READ = 'debitNote_read';
const SETTLE = 'debitNote_settle';
const UPDATE = 'debitNote_update';
type Body = Record<string, unknown>;
/** The current app's debit note steps the platform does not have (UNMAPPED_CURRENT_KEYS debitNote_update) */

/**
 * Debit notes, as the current app's /admin/inventory/debit-note routes, on the platform's debit notes: raised only by a
 * purchase return's debit-note decision (shown as accepted), recorded settled once for the whole amount. Send, accept,
 * dispute, resolve a dispute, cancel, edit and delete are not on the platform (400)
 */
@CompatController('inventory/debit-note')
export class CompatDebitNoteController {
  constructor(
    private readonly db: DbService,
    private readonly debitNotes: DebitNoteService,
    private readonly returns: PurchaseReturnService,
    private readonly lists: ReceivingListsService,
    private readonly reader: ReceivingReader,
  ) {}

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Debit note counts', await read(this.db, who, async (ctx) => oldDebitNoteCounts(await this.lists.debitNoteCounts(ctx, {}, scopeOfAny(who, [READ])))));
  }

  /** The list: the filter's debitNoteStatus ($in / eq), purchaseReturn, purchaseOrder, supplier (eq), search; latest first */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const q = oldListQuery(query);
    const st = conditionsOn(q.filter, 'debitNoteStatus');
    const statuses = platformStatuses(st.in ?? (st.eq !== undefined ? [st.eq] : undefined), DN_STATUS_IN);
    if (statuses && !statuses.length) return oldOk('Debit notes retrieved successfully', emptyPage(q.page, q.limit));
    return oldOk('Debit notes retrieved successfully', await read(this.db, who, async (ctx) => {
      const eqOf = (field: string) => refId(conditionsOn(q.filter, field).eq);
      const [pr, po, supplier] = [eqOf('purchaseReturn'), eqOf('purchaseOrder'), eqOf('supplier') ?? eqOf('vendor')];
      const platformQuery = {
        q: q.search || undefined, status: statuses?.join(','), returnId: pr ? await idIn(ctx.tx, purchaseReturns, pr, 'Purchase return not found') : undefined,
        poId: po ? await idIn(ctx.tx, purchaseOrders, po, 'Purchase Order not found') : undefined, supplierId: supplier ? await idIn(ctx.tx, suppliers, supplier, 'Supplier not found') : undefined,
      };
      const page = await pageOf({ page: q.page, limit: q.limit }, (p, limit) => this.lists.debitNotes(ctx, platformQuery, scopeOfAny(who, [READ]), parsePaging({ page: p, limit })));
      return mongoIds(oldPage(page, (r) => oldDebitNoteRow(r as Record<string, unknown>)));
    }));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Debit note retrieved successfully', await run(this.db, who, async (ctx) => {
      const { dn, old } = await this.reader.dn(ctx, await idIn(ctx.tx, debitNotes, id, 'Debit note not found'));
      assertCan(who, READ, { companyId: dn.companyId, plantId: dn.plantId }, 'see this debit note');
      return mongoIds(old);
    }));
  }

  /**
   * { settledAmount, settledAgainst, settlementRemarks }: recorded settled for the whole amount (settledAgainst: the
   * reference, e.g. the supplier's credit note); a part settlement is refused (not on the platform)
   */
  @Post(':id/settle')
  @HttpCode(200)
  @RequirePermission(SETTLE)
  @OldStatus({ 409: 400 })
  async settle(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Settlement recorded', await run(this.db, who, async (ctx) => {
      const dnId = await idIn(ctx.tx, debitNotes, id, 'Debit note not found');
      const dn = await this.debitNotes.get(ctx, dnId);
      const amount = body?.settledAmount === undefined || body.settledAmount === null || body.settledAmount === '' ? null : Number(body.settledAmount);
      if (amount !== null && dn.status === 'raised' && Math.abs(amount - dn.totalAmount) >= 0.005) {
        throw new CompatError(400, `${dn.number} is settled for its whole amount (₹${dn.totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}): part settlements are not on the platform yet`);
      }
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      await this.returns.settleDebitNote(ctx, who, dnId, { reference: str(body?.settledAgainst), remarks: str(body?.settlementRemarks) });
      return mongoIds((await this.reader.dn(ctx, dnId)).old);
    }));
  }

  /** The status the current app had for it ('accepted': raised from the supplier's own decision) */
  private async current(ctx: Ctx, id: string) {
    const dnId = await idIn(ctx.tx, debitNotes, id, 'Debit note not found');
    const dn = await this.debitNotes.get(ctx, dnId);
    return { dnId, dn, status: oldDnStatus(dn.status) };
  }

  /**
   * Send / record acceptance: steps of a manual debit note (draft → sent → accepted). The platform raises a debit
   * note from the supplier's own decision on a purchase return (no manual debit notes: owner rule 2026-10-15), so it is
   * agreed already: refused in the current app's words for a note past those steps
   */
  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async send(@Auth() who: Principal, @Param('id') id: string) {
    return run(this.db, who, async (ctx) => { const { status } = await this.current(ctx, id); throw new CompatError(400, `Cannot send debit note in '${status}' status`); });
  }

  @Post(':id/accept')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async accept(@Auth() who: Principal, @Param('id') id: string) {
    return run(this.db, who, async (ctx) => { const { status } = await this.current(ctx, id); throw new CompatError(400, `Cannot record acceptance for debit note in '${status}' status`); });
  }

  /** { reason }: the supplier disputes it */
  @Post(':id/dispute')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400, 422: 400 })
  async dispute(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Debit note marked as disputed', await run(this.db, who, async (ctx) => {
      const { dnId, dn, status } = await this.current(ctx, id);
      assertCan(who, UPDATE, { companyId: dn.companyId, plantId: dn.plantId }, `record a dispute on ${dn.number}`);
      if (dn.status !== 'raised') throw new CompatError(400, `Cannot mark debit note as disputed in '${status}' status`);
      // The reason as given: the service refuses one shorter than 5 characters (never made-up words)
      await this.debitNotes.dispute(ctx, dnId, String(body?.reason ?? '').trim());
      return mongoIds((await this.reader.dn(ctx, dnId)).old);
    }));
  }

  /** { action: accept (the supplier agreed) | cancel (withdraw it: its return waits for a decision again), reason } */
  @Post(':id/resolve-dispute')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400, 422: 400 })
  async resolveDispute(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Debit note dispute resolved', await run(this.db, who, async (ctx) => {
      const action = body?.action;
      if (action !== 'accept' && action !== 'cancel') throw new CompatError(400, 'Choose "accept" (the supplier agreed) or "cancel" (withdraw the debit note)');
      const { dnId, dn, status } = await this.current(ctx, id);
      assertCan(who, UPDATE, { companyId: dn.companyId, plantId: dn.plantId }, `resolve the dispute on ${dn.number}`);
      if (dn.status !== 'disputed') throw new CompatError(400, `${dn.number} is ${status}; only a disputed debit note can be resolved this way.`);
      const reason = String(body?.reason ?? '').trim();
      if (action === 'accept') await this.debitNotes.agree(ctx, dnId, reason || null);
      else {
        if (reason.length < 5) throw new CompatError(400, 'Give the reason for cancelling the debit note (at least 5 characters)');
        await this.returns.cancelDebitNote(ctx, who, dnId, reason);
      }
      return mongoIds((await this.reader.dn(ctx, dnId)).old);
    }));
  }

  /** { reason }: a disputed debit note cancelled (as resolve-dispute cancel); any other refused in the current app's words */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400, 422: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Debit note cancelled', await run(this.db, who, async (ctx) => {
      const { dnId, dn, status } = await this.current(ctx, id);
      if (dn.status !== 'disputed') throw new CompatError(400, `Cannot cancel debit note in '${status}' status. Only draft or disputed notes can be cancelled.`);
      const reason = String(body?.reason ?? '').trim();
      if (reason.length < 5) throw new CompatError(400, 'Give the reason for cancelling the debit note (at least 5 characters)');
      await this.returns.cancelDebitNote(ctx, who, dnId, reason);
      return mongoIds((await this.reader.dn(ctx, dnId)).old);
    }));
  }

  /**
   * The page's remarks (the only field of a raised debit note that changes, the current app's allow-on-submit); the
   * Cancelled Records' revoke ({ status }) is refused: a cancelled debit note is not brought back
   */
  @Put(':id')
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400, 422: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Debit note updated', await run(this.db, who, async (ctx) => {
      const { dnId, dn } = await this.current(ctx, id);
      assertCan(who, UPDATE, { companyId: dn.companyId, plantId: dn.plantId }, `edit ${dn.number}`);
      if (!Object.prototype.hasOwnProperty.call(body ?? {}, 'remarks')) throw new CompatError(400, `${dn.number} was raised from a purchase return: only its remarks change`);
      await this.debitNotes.setRemarks(ctx, dnId, typeof body.remarks === 'string' ? body.remarks : null);
      return mongoIds((await this.reader.dn(ctx, dnId)).old);
    }));
  }

  /** The list's Delete: every debit note is raised from a purchase return (the current app refuses those) */
  @Delete(':id')
  @RequirePermission(UPDATE)
  async remove(@Auth() who: Principal, @Param('id') id: string) {
    return run(this.db, who, async (ctx) => {
      const { dn } = await this.current(ctx, id);
      throw new CompatError(400, `${dn.number} was raised from a purchase return and cannot be deleted. Cancel it instead.`);
    });
  }
}
