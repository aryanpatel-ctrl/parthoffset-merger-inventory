import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { parsePaging } from '../../../common/paging';
import { assertCan, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { grns, purchaseOrders, purchaseReturns, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { roundTo } from '../../../common/numbers';
import { ReceivingListsService } from '../../../modules/receiving/receiving-lists.service';
import { PurchaseReturnService } from '../../../modules/receiving/purchase-return.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { DomainError } from '../../../core/domain-error';
import { assertOffered } from '../../../modules/masters/reason-views';
import { CompatController, CompatError, oldOk, OldStatus } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery, oldPage } from '../../compat-shapes';
import { dayOf, idIn, pageOf, read, refId, run, supplierRefs } from '../shared';
import { emptyPage, oldReturnCounts, oldReturnRow, platformStatuses, Pr, PR_STATUS_IN, returnFactors } from './old-receiving';
import { ReceivingReader } from './receiving-reader';

const READ = 'purchaseReturn_read';
const UPDATE = 'purchaseReturn_update';
const RESOLVE = 'purchaseReturn_resolve';
type Body = Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
const NOT_ON_PLATFORM = (what: string) => new CompatError(400, `${what} is not on the platform yet`);

/**
 * Purchase returns, as the current app's /admin/inventory/purchase-return routes, on the platform's return service:
 * made by a QC that rejected goods; the manager's review (keep / retest / scrap), the retest result, sent to the
 * supplier (email or by hand), email again, the replacement reminder, the supplier's decision recorded by staff
 * (replacement / debit note), the goods sent back. Quantities in the GRN line's unit (the platform's in stock units).
 * Not on the platform (400): the supplier's return page (its link), the supplier's dispute, switching a decided return
 * to a debit note, cancelling a return, editing it (Cancelled Records' restore)
 */
@CompatController('inventory/purchase-return')
export class CompatPurchaseReturnController {
  constructor(
    private readonly db: DbService,
    private readonly returns: PurchaseReturnService,
    private readonly lists: ReceivingListsService,
    private readonly reader: ReceivingReader,
  ) {}

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Purchase return counts', await read(this.db, who, async (ctx) => oldReturnCounts(await this.lists.returnCounts(ctx, {}, scopeOfAny(who, [READ])))));
  }

  /** The list: the filter's returnStatus ($in / eq), grn, purchaseOrder, supplier (eq), search; latest first */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const q = oldListQuery(query);
    const st = conditionsOn(q.filter, 'returnStatus');
    const statuses = platformStatuses(st.in ?? (st.eq !== undefined ? [st.eq] : undefined), PR_STATUS_IN);
    if (statuses && !statuses.length) return oldOk('Purchase returns retrieved successfully', emptyPage(q.page, q.limit));
    return oldOk('Purchase returns retrieved successfully', await read(this.db, who, async (ctx) => {
      const eqOf = (field: string) => refId(conditionsOn(q.filter, field).eq);
      const [grn, po, supplier] = [eqOf('grn'), eqOf('purchaseOrder'), eqOf('supplier')];
      const platformQuery = {
        q: q.search || undefined, status: statuses?.join(','), grnId: grn ? await idIn(ctx.tx, grns, grn, 'GRN not found') : undefined,
        poId: po ? await idIn(ctx.tx, purchaseOrders, po, 'Purchase Order not found') : undefined, supplierId: supplier ? await idIn(ctx.tx, suppliers, supplier, 'Supplier not found') : undefined,
      };
      const page = await pageOf({ page: q.page, limit: q.limit }, (p, limit) => this.lists.returns(ctx, platformQuery, scopeOfAny(who, [READ]), parsePaging({ page: p, limit })));
      const lines = await this.reader.returnRowItems(ctx, page.data.map((r) => r.id));
      return mongoIds(oldPage(page, (r) => ({ ...oldReturnRow(r as Record<string, unknown>), items: lines.get(r.id) ?? [] })));
    }));
  }

  private async full(ctx: Ctx, who: Principal, id: string) {
    const { pr, old } = await this.reader.pr(ctx, await idIn(ctx.tx, purchaseReturns, id, 'Purchase return not found'));
    assertCan(who, READ, { companyId: pr.companyId, plantId: pr.plantId }, 'see this purchase return');
    return mongoIds(old);
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Purchase return retrieved successfully', await run(this.db, who, (ctx) => this.full(ctx, who, id)));
  }

  @Get(':id/full')
  @RequirePermission(READ)
  async getFull(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Purchase return', await run(this.db, who, (ctx) => this.full(ctx, who, id)));
  }

  /** The return, its id read and its lines' factors (GRN line unit → stock units) */
  private async target(ctx: Ctx, id: string) {
    const prId = await idIn(ctx.tx, purchaseReturns, id, 'Purchase return not found');
    const { pr, grn } = await this.reader.pr(ctx, prId);
    const factors = returnFactors(pr, grn);
    /** A line the screens name by its legacy id (or full id), and a quantity of it in stock units */
    const lineOf = (lineId: unknown) => {
      const ref = String(refId(lineId) ?? '').toLowerCase();
      const l = pr.lines.find((x) => x.id === ref || (ref.length === 24 && x.id.replace(/-/g, '').startsWith(ref)));
      if (!l) throw new CompatError(400, `A line of ${pr.number} was not found`);
      return l;
    };
    const stock = (l: Pr['lines'][number], q: unknown) => {
      const v = num(q);
      return v === undefined || Number.isNaN(v) ? undefined : roundTo(v * (factors.get(l.id)?.factor ?? 1), l.decimals);
    };
    return { prId, pr, lineOf, stock };
  }

  /** The current screens' review: { note, lines: [{ lineId, keep, retest, scrap, discount (rupees off what is kept) }] } in the line's unit, or { note, returnAll: true } */
  @Post(':id/review')
  @HttpCode(200)
  @RequirePermission(RESOLVE)
  @OldStatus({ 409: 400 })
  async review(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const { prId, lineOf, stock } = await this.target(ctx, id);
      const lines = (Array.isArray(body?.lines) ? body.lines as Body[] : []).map((b) => {
        const l = lineOf(b.lineId);
        return { lineId: l.id, keep: stock(l, b.keep), retest: stock(l, b.retest), scrap: stock(l, b.scrap), discount: num(b.discount) };
      });
      const returnAll = body?.returnAll === true;
      const { purchaseReturn, discountNote } = await this.returns.review(ctx, who, prId, { lines, note: text(body?.note), returnAll });
      const old = mongoIds((await this.reader.pr(ctx, prId, purchaseReturn)).old);
      if (returnAll) return oldOk('Reviewed: everything goes back to the supplier', old);
      return oldOk(`${purchaseReturn.status === 'closed' ? 'Reviewed: nothing is left to return, the return is closed' : 'Reviewed'}${discountNote ? `. Discount on ${discountNote.number}` : ''}`, old);
    });
  }

  /** The retest result: { note, lines: [{ lineId, passed, failed }] } in the line's unit */
  @Post(':id/retest-result')
  @HttpCode(200)
  @RequirePermission('grn_qc')
  @OldStatus({ 409: 400 })
  async retest(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const { prId, lineOf, stock } = await this.target(ctx, id);
      const lines = (Array.isArray(body?.lines) ? body.lines as Body[] : []).map((b) => {
        const l = lineOf(b.lineId);
        return { lineId: l.id, passed: stock(l, b.passed), failed: stock(l, b.failed) };
      });
      const { purchaseReturn } = await this.returns.retestResult(ctx, who, prId, { lines, note: text(body?.note) });
      const old = mongoIds((await this.reader.pr(ctx, prId, purchaseReturn)).old);
      return oldOk(purchaseReturn.status === 'closed' ? 'Retest recorded: nothing is left to return, the return is closed' : 'Retest recorded', old);
    });
  }

  /** { sendVia: email | manual, note }: emailed through the platform's mail queue, or recorded as sent by hand */
  @Post(':id/send-to-vendor')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400 })
  async send(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const { prId } = await this.target(ctx, id);
      const via = text(body?.sendVia) ?? 'email';
      const pr = await this.returns.send(ctx, who, prId, { sendVia: via, note: text(body?.note) });
      const email = via === 'email' ? (await supplierRefs(ctx, [pr.supplierId])).get(pr.supplierId)?.email ?? null : null;
      const old = mongoIds((await this.reader.pr(ctx, prId, pr)).old);
      return oldOk(email ? `Return queued to be emailed to ${email}. Record the supplier's choice (replacement or debit note) when it answers.` : "Marked as sent. Record the supplier's choice (replacement or debit note) when it answers.",
        { ...old, emailResult: email ? { success: true, queued: true, email } : null });
    });
  }

  @Post(':id/resend-email')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400 })
  async resend(@Auth() who: Principal, @Param('id') id: string) {
    return run(this.db, who, async (ctx) => {
      const { prId } = await this.target(ctx, id);
      const out = await this.returns.resend(ctx, who, prId);
      return oldOk(`Return queued to be emailed again to ${out.email}`, { ...out, queued: true });
    });
  }

  @Post(':id/remind')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400 })
  async remind(@Auth() who: Principal, @Param('id') id: string) {
    return run(this.db, who, async (ctx) => {
      const { prId } = await this.target(ctx, id);
      const out = await this.returns.remindReplacement(ctx, who, prId);
      return oldOk(`Reminder queued for ${out.email}`, { ...out, queued: true });
    });
  }

  /**
   * The supplier's choice recorded by staff: { type: replacement | debit_note, promisedDate, remarks,
   * recoveredCharges: { freight, unloading } } (byName is not kept on the platform)
   */
  @Post(':id/decision')
  @HttpCode(200)
  @RequirePermission(RESOLVE)
  @OldStatus({ 409: 400 })
  async decision(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const { prId } = await this.target(ctx, id);
      const rc = body?.recoveredCharges as { freight?: unknown; unloading?: unknown } | undefined;
      // The screen's one Remarks box is the reason when its freight is not the PO's share (it has no other)
      const out = await this.returns.decide(ctx, who, prId, {
        decision: text(body?.type) ?? text(body?.decision), promisedDate: dayOf(body?.promisedDate), remarks: text(body?.remarks) ?? null,
        recoveredCharges: rc && typeof rc === 'object' ? { freight: num(rc.freight), unloading: num(rc.unloading) } : undefined,
        chargesReason: text(body?.chargesReason) ?? text(body?.remarks) ?? null,
      }).catch((e) => {
        if (e instanceof DomainError && e.message.includes('(chargesReason, at least')) throw new CompatError(400, e.message.replace('(chargesReason, at least', '(say why in Remarks, at least'));
        throw e;
      });
      const old = mongoIds((await this.reader.pr(ctx, prId, out.purchaseReturn)).old) as Record<string, unknown>;
      const dn = old.debitNote as { debitNoteNumber?: string; totalAmount?: number } | null;
      const mr = out.reorderMrs[0];
      const message = out.debitNote
        ? `Debit note ${out.debitNote.number} raised for ₹${Number(dn?.totalAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}${mr ? `; urgent ${mr.number} created to buy elsewhere` : ''}.`
        : 'Replacement recorded. The quantity stays open on the PO until the replacement goods are received.';
      return oldOk(message, old);
    });
  }

  /** The goods sent back: { dispatchDate, dispatchChallanNo, vehicleNumber, lrNumber } (transporter not kept) */
  @Post(':id/goods-returned')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400 })
  async goodsReturned(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const { prId } = await this.target(ctx, id);
      const { purchaseReturn } = await this.returns.dispatch(ctx, who, prId, {
        dispatchDate: dayOf(body?.dispatchDate) ?? undefined, challanNo: text(body?.dispatchChallanNo), vehicleNo: text(body?.vehicleNumber), lrNo: text(body?.lrNumber),
      });
      return oldOk('Goods sent back recorded', mongoIds((await this.reader.pr(ctx, prId, purchaseReturn)).old));
    });
  }

  @Get(':id/supplier-link')
  @RequirePermission(UPDATE)
  supplierLink() {
    throw new CompatError(400, "The supplier's return page is not on the platform yet: send the return by email or by hand, and record the supplier's choice here");
  }

  @Post(':id/resolve-supplier-dispute')
  @HttpCode(200)
  @RequirePermission(RESOLVE)
  resolveDispute() {
    throw NOT_ON_PLATFORM("A supplier's dispute of a return");
  }

  /** { reason, recoveredCharges }: a late replacement switched to a debit note for what is still owed */
  @Post(':id/switch-to-debit-note')
  @HttpCode(200)
  @RequirePermission(RESOLVE)
  @OldStatus({ 409: 400, 422: 400 })
  async switchToDebitNote(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const { prId } = await this.target(ctx, id);
      const rc = body?.recoveredCharges as { freight?: unknown; unloading?: unknown } | undefined;
      const out = await this.returns.switchToDebitNote(ctx, who, prId, {
        reason: text(body?.reason) ?? '', recoveredCharges: rc && typeof rc === 'object' ? { freight: num(rc.freight), unloading: num(rc.unloading) } : undefined,
      });
      return oldOk(`Switched to debit note ${out.debitNote?.number ?? ''}`.trim(), mongoIds((await this.reader.pr(ctx, prId, out.purchaseReturn)).old));
    });
  }

  /**
   * { reason, disposition: kept | scrapped }: a return not sent yet cancelled, as the current app (its goods taken
   * into stock after all, or thrown away): on the platform the review of every line (keep all / scrap all), after which
   * the return closes (nothing is left to return)
   */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  @OldStatus({ 409: 400, 422: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return run(this.db, who, async (ctx) => {
      const reason = String(body?.reason ?? '').trim();
      if (reason.length < 5) throw new CompatError(400, 'Give the reason for cancelling (at least 5 characters)');
      const { prId } = await this.target(ctx, id);
      const pr = await this.returns.get(ctx, prId);
      if (pr.status !== 'draft') throw new CompatError(400, `${pr.number} was already sent to the supplier; it cannot be cancelled. Settle it by replacement or debit note.`);
      const disposition = body?.disposition;
      if (disposition !== 'kept' && disposition !== 'scrapped') throw new CompatError(400, 'Say what happens to the rejected goods: "kept" (taken into stock after all) or "scrapped" (thrown away).');
      // One the factory turned off (Master › Reasons › Cancelled return: rejected goods) is refused
      await assertOffered(ctx, 'return_disposition', disposition);
      if (pr.lines.some((l) => l.retestOpen > 0)) throw new CompatError(400, `Part of ${pr.number} is being re-tested in Quality Check. Record the retest result first.`);
      const lines = pr.lines.filter((l) => l.inBlocked > 0).map((l) => (disposition === 'kept' ? { lineId: l.id, keep: l.inBlocked } : { lineId: l.id, scrap: l.inBlocked }));
      const note = `Cancelled (${disposition}): ${reason}`;
      await this.returns.review(ctx, who, prId, { lines, note });
      // Closed by that review (nothing is left to return): its reason says it was cancelled, so the screens show "Cancelled"
      await this.returns.noteCancelled(ctx, prId, note);
      return oldOk('Purchase return cancelled', mongoIds((await this.reader.pr(ctx, prId, await this.returns.get(ctx, prId))).old));
    });
  }

  /** The return a GRN's QC made, as a list (the current app's by-grn; no screen calls it) */
  @Get('by-grn/:grnId')
  @RequirePermission(READ)
  async byGrn(@Auth() who: Principal, @Param('grnId') grnId: string) {
    return oldOk('Purchase returns', await run(this.db, who, async (ctx) => {
      const pr = await this.returns.ofGrn(ctx, await idIn(ctx.tx, grns, grnId, 'GRN not found'));
      if (!pr) return [];
      assertCan(who, READ, { companyId: pr.companyId, plantId: pr.plantId }, 'see this purchase return');
      return mongoIds([(await this.reader.pr(ctx, pr.id, pr)).old]);
    }));
  }

  @Put(':id')
  @RequirePermission(UPDATE)
  update() {
    throw NOT_ON_PLATFORM('Editing or restoring a purchase return');
  }
}
