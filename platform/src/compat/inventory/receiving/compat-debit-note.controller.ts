import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { parsePaging } from '../../../common/paging';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { debitNotes, purchaseOrders, purchaseReturns, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DebitNoteService } from '../../../modules/inventory/debit-note.service';
import { InventoryListsService } from '../../../modules/inventory/inventory-lists.service';
import { PurchaseReturnService } from '../../../modules/inventory/purchase-return.service';
import { scopeOfAny } from '../../../modules/reports/report-scope';
import { CompatController, CompatError, oldOk, OldStatus } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery, oldPage } from '../../compat-shapes';
import { idIn, pageOf, read, refId, run } from '../shared';
import { DN_STATUS_IN, emptyPage, oldDebitNoteCounts, oldDebitNoteRow, platformStatuses } from './old-receiving';
import { ReceivingReader } from './receiving-reader';

const READ = 'debitNote_read';
const SETTLE = 'debitNote_settle';
type Body = Record<string, unknown>;
/** The current app's debit note steps the platform does not have (UNMAPPED_CURRENT_KEYS debitNote_update) */
const notOnPlatform = (what: string) => new CompatError(400, `${what} is not on the platform: a debit note is raised from the supplier's decision on its purchase return (already agreed) and is settled once, for its whole amount`);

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
    private readonly lists: InventoryListsService,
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

  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission(SETTLE)
  send() { throw notOnPlatform('Sending a debit note'); }

  @Post(':id/accept')
  @HttpCode(200)
  @RequirePermission(SETTLE)
  accept() { throw notOnPlatform("Recording the supplier's acceptance"); }

  @Post(':id/dispute')
  @HttpCode(200)
  @RequirePermission(SETTLE)
  dispute() { throw notOnPlatform('A dispute of a debit note'); }

  @Post(':id/resolve-dispute')
  @HttpCode(200)
  @RequirePermission(SETTLE)
  resolveDispute() { throw notOnPlatform('A dispute of a debit note'); }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(SETTLE)
  cancel() { throw notOnPlatform('Cancelling a debit note'); }

  @Put(':id')
  @RequirePermission(SETTLE)
  update() { throw notOnPlatform('Editing a debit note'); }

  @Delete(':id')
  @RequirePermission(SETTLE)
  remove() { throw notOnPlatform('Deleting a debit note'); }
}
