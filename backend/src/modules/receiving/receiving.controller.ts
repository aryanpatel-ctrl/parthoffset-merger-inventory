import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../../core/authz/data-scope';
import { DebitNoteListQuery, GrnListQuery, ReceivingListsService, ReturnListQuery } from './receiving-lists.service';
import { DebitNoteService } from './debit-note.service';
import { ReviewLineInput } from './domain/return-rules';
import { GrnInput, GrnService, OVER_RECEIVE_RIGHT, QcInput } from './grn.service';
import { GateEntryInput, GateEntryService, GateLineInput, GateListQuery } from './gate-entry.service';
import { DecisionInput, PurchaseReturnService } from './purchase-return.service';

const run = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);

/** Goods receipts: create (draft), edit, send to QC, record the QC, cancel before QC */
@Controller('admin/grns')
export class GrnController {
  constructor(
    private readonly db: DbService,
    private readonly grns: GrnService,
    private readonly lists: ReceivingListsService,
  ) {}

  @Post()
  @RequirePermission('grn_create')
  async create(@Auth() who: Principal, @Body() body: GrnInput) {
    return ok('GRN saved as draft', await run(this.db, who, (ctx) => this.grns.create(ctx, body || {}, who, { mayOverReceive: (org) => can(who, OVER_RECEIVE_RIGHT, org) })));
  }

  /**
   * The GRN list (and the Quality Check list: inQc=true): ?q (number, PO, supplier, challan, vehicle, remarks), status
   * (its buttons' words: draft, sent_to_qc / pending, qc_done / posted, retest, cancelled), fromDate / toDate (receipt
   * date), supplierId, poId, itemId, storageLocationId, inQc, plantId, companyId, page, limit
   */
  @Get()
  @RequirePermission('grn_read')
  async list(@Auth() who: Principal, @Query() query: GrnListQuery) {
    return ok('GRNs', await readFor(this.db, who, (ctx) => this.lists.grns(ctx, query, scopeOfAny(who, ['grn_read']), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission('grn_read')
  async export(@Auth() who: Principal, @Query() query: GrnListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.grns(ctx, query, scopeOfAny(who, ['grn_read']), EXPORT_PAGING));
    await sendListExport(res, 'grn', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission('grn_read')
  async counts(@Auth() who: Principal, @Query() query: GrnListQuery) {
    return ok('GRN counts', await readFor(this.db, who, (ctx) => this.lists.grnCounts(ctx, query || {}, scopeOfAny(who, ['grn_read']))));
  }

  @Get(':id')
  @RequirePermission('grn_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('GRN', await run(this.db, who, async (ctx) => {
      const grn = await this.grns.get(ctx, id);
      assertCan(who, 'grn_read', { companyId: grn.companyId, plantId: grn.plantId }, 'see this GRN');
      return grn;
    }));
  }

  @Patch(':id')
  @RequirePermission('grn_create')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: GrnInput) {
    return ok('GRN saved', await run(this.db, who, (ctx) => this.grns.update(ctx, id, body || {}, who, { mayOverReceive: (org) => can(who, OVER_RECEIVE_RIGHT, org) })));
  }

  @Post(':id/send-to-qc')
  @RequirePermission('grn_create')
  async sendToQc(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Sent to QC', await run(this.db, who, (ctx) => this.grns.sendToQc(ctx, id, who)));
  }

  @Post(':id/qc')
  @RequirePermission('grn_qc')
  async qc(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: QcInput) {
    return ok('QC recorded', await run(this.db, who, (ctx) => this.grns.recordQc(ctx, who, id, body || {})));
  }

  /** A cancelled GRN amended: a new draft for the same delivery */
  @Post(':id/amend')
  @RequirePermission('grn_create')
  async amend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('GRN amended', await run(this.db, who, (ctx) => this.grns.amend(ctx, id, who)));
  }

  /** Post to stock a QC recorded and not posted (QC passed / QC failed) */
  @Post(':id/post')
  @RequirePermission('grn_post')
  async post(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Posted to stock', await run(this.db, who, (ctx) => this.grns.post(ctx, who, id)));
  }

  /** A QC recorded and not posted, set aside: the GRN waits for its QC again */
  @Post(':id/reset-qc')
  @RequirePermission('grn_qc')
  async resetQc(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('QC reset', await run(this.db, who, (ctx) => this.grns.resetQc(ctx, who, id, body?.reason)));
  }

  @Post(':id/cancel')
  @RequirePermission('grn_create')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('GRN cancelled', await run(this.db, who, (ctx) => this.grns.cancel(ctx, id, body?.reason || '', who)));
  }
}

/** Gate entries: record the lorry, edit while open, link an unordered delivery to a PO, send back, cancel */
@Controller('admin/gate-entries')
export class GateEntryController {
  constructor(private readonly db: DbService, private readonly gates: GateEntryService) {}

  @Post()
  @RequirePermission('grn_create')
  async create(@Auth() who: Principal, @Body() body: GateEntryInput) {
    return ok('Gate entry recorded', await run(this.db, who, (ctx) => this.gates.create(ctx, body || {}, who)));
  }

  /** ?q (number, vehicle, challan, supplier), status (open, received, returned, cancelled; a list), unordered, poId */
  @Get()
  @RequirePermission('grn_read')
  async list(@Auth() who: Principal, @Query() query: GateListQuery & { page?: string; limit?: string }) {
    return ok('Gate entries', await readFor(this.db, who, (ctx) => this.gates.list(ctx, query || {}, scopeOfAny(who, ['grn_read']), pagingOf(query || {}))));
  }

  @Get('counts')
  @RequirePermission('grn_read')
  async counts(@Auth() who: Principal) {
    return ok('Gate entry counts', await readFor(this.db, who, (ctx) => this.gates.counts(ctx, scopeOfAny(who, ['grn_read']))));
  }

  @Get(':id')
  @RequirePermission('grn_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Gate entry', await run(this.db, who, async (ctx) => {
      const entry = await this.gates.get(ctx, id);
      assertCan(who, 'grn_read', { companyId: entry.companyId, plantId: entry.plantId }, 'see this gate entry');
      return entry;
    }));
  }

  @Patch(':id')
  @RequirePermission('grn_create')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: GateEntryInput) {
    return ok('Gate entry updated', await run(this.db, who, (ctx) => this.gates.update(ctx, id, body || {}, who)));
  }

  @Post(':id/link-po')
  @RequirePermission('grn_create')
  async linkPo(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { poId?: string; lines?: GateLineInput[] }) {
    return ok('Linked to the purchase order', await run(this.db, who, (ctx) => this.gates.linkPo(ctx, id, body || {}, who)));
  }

  @Post(':id/return')
  @RequirePermission('grn_create')
  async returnAtGate(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Delivery sent back at the gate', await run(this.db, who, (ctx) => this.gates.returnAtGate(ctx, id, body?.reason || '', who)));
  }

  @Post(':id/cancel')
  @RequirePermission('grn_create')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Gate entry cancelled', await run(this.db, who, (ctx) => this.gates.cancel(ctx, id, body?.reason || '', who)));
  }
}

/**
 * Purchase returns: material review, retest result, send (by email or by hand), email again, the supplier's decision,
 * replacement reminders, dispatch
 */
@Controller('admin/purchase-returns')
export class PurchaseReturnController {
  constructor(
    private readonly db: DbService,
    private readonly returns: PurchaseReturnService,
    private readonly lists: ReceivingListsService,
  ) {}

  /**
   * The Purchase Return list: ?q (number, GRN, PO, supplier, debit note), status (its buttons' words: not_sent, sent,
   * replacement, debit_note, closed), fromDate / toDate (made on), supplierId, grnId, poId, itemId, decision, plantId,
   * companyId, page, limit
   */
  @Get()
  @RequirePermission('purchaseReturn_read')
  async list(@Auth() who: Principal, @Query() query: ReturnListQuery) {
    return ok('Purchase returns', await readFor(this.db, who, (ctx) => this.lists.returns(ctx, query, scopeOfAny(who, ['purchaseReturn_read']), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission('purchaseReturn_read')
  async export(@Auth() who: Principal, @Query() query: ReturnListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.returns(ctx, query, scopeOfAny(who, ['purchaseReturn_read']), EXPORT_PAGING));
    await sendListExport(res, 'purchaseReturn', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission('purchaseReturn_read')
  async counts(@Auth() who: Principal, @Query() query: ReturnListQuery) {
    return ok('Purchase return counts', await readFor(this.db, who, (ctx) => this.lists.returnCounts(ctx, query || {}, scopeOfAny(who, ['purchaseReturn_read']))));
  }

  @Get(':id')
  @RequirePermission('purchaseReturn_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Purchase return', await run(this.db, who, async (ctx) => {
      const pr = await this.returns.get(ctx, id);
      assertCan(who, 'purchaseReturn_read', { companyId: pr.companyId, plantId: pr.plantId }, 'see this purchase return');
      // What a debit note raised now would carry for the PO's freight and charges (the decision may leave it out)
      return { ...pr, debitNoteCharges: await this.returns.debitNoteCharges(ctx, id) };
    }));
  }

  @Post(':id/review')
  @RequirePermission('purchaseReturn_resolve')
  async review(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lines?: ReviewLineInput[]; note?: string; returnAll?: boolean }) {
    return ok('Review saved', await run(this.db, who, (ctx) => this.returns.review(ctx, who, id, body || {})));
  }

  @Post(':id/retest-result')
  @RequirePermission('grn_qc')
  async retest(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lines?: { lineId: string; passed?: number; failed?: number }[]; note?: string }) {
    return ok('Retest recorded', await run(this.db, who, (ctx) => this.returns.retestResult(ctx, who, id, body || {})));
  }

  /**
   * via (or the current screens' sendVia, the same values; both given, they must agree): email (the default: the
   * return notice to the supplier, with the note) or manual (recorded as sent by hand)
   */
  @Post(':id/send')
  @RequirePermission('purchaseReturn_update')
  async send(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { via?: string; sendVia?: string; note?: string }) {
    return ok('Sent to the supplier', await run(this.db, who, (ctx) => this.returns.send(ctx, who, id, body || {})));
  }

  /** The current app's "Email again": the return notice once more, to the supplier's email */
  @Post(':id/resend')
  @HttpCode(200)
  @RequirePermission('purchaseReturn_update')
  async resend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const out = await run(this.db, who, (ctx) => this.returns.resend(ctx, who, id));
    return ok(`Return queued to be emailed again to ${out.email}`, out);
  }

  /** The supplier reminded of the replacement it agreed to (not again within 10 minutes) */
  @Post(':id/remind')
  @HttpCode(200)
  @RequirePermission('purchaseReturn_update')
  async remind(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const out = await run(this.db, who, (ctx) => this.returns.remindReplacement(ctx, who, id));
    return ok(`Reminder queued for ${out.email}`, out);
  }

  @Post(':id/decision')
  @RequirePermission('purchaseReturn_resolve')
  async decide(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: DecisionInput) {
    return ok('Decision recorded', await run(this.db, who, (ctx) => this.returns.decide(ctx, who, id, body || {})));
  }

  /** A late replacement switched to a debit note for what is still owed (with the reason; the debit note's charges as a decision's) */
  @Post(':id/switch-to-debit-note')
  @RequirePermission('purchaseReturn_resolve')
  async switchToDebitNote(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: DecisionInput & { reason?: string }) {
    return ok('Switched to a debit note', await run(this.db, who, (ctx) => this.returns.switchToDebitNote(ctx, who, id, body || {})));
  }

  @Post(':id/dispatch')
  @RequirePermission('purchaseReturn_update')
  async dispatch(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { dispatchDate?: string; challanNo?: string; vehicleNo?: string; lrNo?: string }) {
    return ok('Goods sent back', await run(this.db, who, (ctx) => this.returns.dispatch(ctx, who, id, body || {})));
  }
}

/** Debit notes (only from a return's decision): see one, record it settled */
@Controller('admin/debit-notes')
export class DebitNoteController {
  constructor(
    private readonly db: DbService,
    private readonly debitNotes: DebitNoteService,
    private readonly returns: PurchaseReturnService,
    private readonly lists: ReceivingListsService,
  ) {}

  /**
   * The Debit Note list: ?q (number, purchase return, PO, supplier, settlement reference), status (its buttons'
   * words: unsettled, settled), fromDate / toDate (raised on), supplierId, returnId, poId, plantId, companyId, page, limit
   */
  @Get()
  @RequirePermission('debitNote_read')
  async list(@Auth() who: Principal, @Query() query: DebitNoteListQuery) {
    return ok('Debit notes', await readFor(this.db, who, (ctx) => this.lists.debitNotes(ctx, query, scopeOfAny(who, ['debitNote_read']), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission('debitNote_read')
  async export(@Auth() who: Principal, @Query() query: DebitNoteListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.debitNotes(ctx, query, scopeOfAny(who, ['debitNote_read']), EXPORT_PAGING));
    await sendListExport(res, 'debitNote', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission('debitNote_read')
  async counts(@Auth() who: Principal, @Query() query: DebitNoteListQuery) {
    return ok('Debit note counts', await readFor(this.db, who, (ctx) => this.lists.debitNoteCounts(ctx, query || {}, scopeOfAny(who, ['debitNote_read']))));
  }

  @Get(':id')
  @RequirePermission('debitNote_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Debit note', await run(this.db, who, async (ctx) => {
      const dn = await this.debitNotes.get(ctx, id);
      assertCan(who, 'debitNote_read', { companyId: dn.companyId, plantId: dn.plantId }, 'see this debit note');
      return dn;
    }));
  }

  /** The supplier disputes it (recorded with its reason) */
  @Post(':id/dispute')
  @RequirePermission('debitNote_update')
  async dispute(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Debit note disputed', await run(this.db, who, async (ctx) => {
      const dn = await this.debitNotes.get(ctx, id);
      assertCan(who, 'debitNote_update', { companyId: dn.companyId, plantId: dn.plantId }, `record a dispute on ${dn.number}`);
      return this.debitNotes.dispute(ctx, id, body?.reason || '');
    }));
  }

  /** The dispute settled: the supplier agreed (agree), or the debit note withdrawn (cancel: its return waits for the supplier's decision again) */
  @Post(':id/resolve-dispute')
  @RequirePermission('debitNote_update')
  async resolveDispute(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { action?: string; reason?: string }) {
    return ok('Dispute resolved', await run(this.db, who, async (ctx) => {
      const dn = await this.debitNotes.get(ctx, id);
      assertCan(who, 'debitNote_update', { companyId: dn.companyId, plantId: dn.plantId }, `resolve the dispute on ${dn.number}`);
      if (body?.action === 'agree' || body?.action === 'accept') return this.debitNotes.agree(ctx, id, body?.reason);
      if (body?.action === 'cancel') return (await this.returns.cancelDebitNote(ctx, who, id, body?.reason || '')).debitNote;
      throw new DomainError('Choose "agree" (the supplier agreed) or "cancel" (withdraw the debit note)', 422);
    }));
  }

  /** A disputed debit note cancelled (its return waits for the supplier's decision again) */
  @Post(':id/cancel')
  @RequirePermission('debitNote_update')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Debit note cancelled', await run(this.db, who, (ctx) => this.returns.cancelDebitNote(ctx, who, id, body?.reason || '')));
  }

  /** Its remarks (kept after it is raised) */
  @Patch(':id')
  @RequirePermission('debitNote_update')
  async remarks(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { remarks?: string }) {
    return ok('Debit note updated', await run(this.db, who, async (ctx) => {
      const dn = await this.debitNotes.get(ctx, id);
      assertCan(who, 'debitNote_update', { companyId: dn.companyId, plantId: dn.plantId }, `edit ${dn.number}`);
      return this.debitNotes.setRemarks(ctx, id, body?.remarks);
    }));
  }

  @Post(':id/settle')
  @RequirePermission('debitNote_settle')
  async settle(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reference?: string; remarks?: string }) {
    return ok('Debit note settled', await run(this.db, who, (ctx) => this.returns.settleDebitNote(ctx, who, id, body || {})));
  }
}
