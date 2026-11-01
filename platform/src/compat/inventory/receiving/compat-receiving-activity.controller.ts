import { Get, Param } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { debitNotes, gateEntries, grns, purchaseReturns } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PurchaseReturnService } from '../../../modules/inventory/purchase-return.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { idIn, people, run } from '../shared';
import { oldActivity } from './old-receiving';
import { ReceivingReader } from './receiving-reader';

const DONE = 'Activity retrieved successfully';

/**
 * The receiving documents' activity timelines (the current app's GET /inventory/activity/:docType/:docId for grn,
 * gateEntry, pr / purchaseReturn, debitNote), from the platform's change history of the document (who, what, when,
 * why), worded as the current app's timeline; read with the document type's read right for its company and plant.
 * The other document types' timelines are their areas' (same prefix, their own docType paths)
 */
@CompatController('inventory/activity')
export class CompatReceivingActivityController {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly returns: PurchaseReturnService,
    private readonly reader: ReceivingReader,
  ) {}

  /** The document's history, once its reader is allowed (its type's read right for its company and plant) */
  private async timeline(ctx: Ctx, who: Principal, docId: string, docType: 'grn' | 'pr' | 'purchaseReturn' | 'debitNote' | 'gateEntry', doc: Parameters<typeof oldActivity>[4] = {}) {
    await this.docs.assertHistoryRead(ctx, who, docId, 'see the activity of');
    const history = await this.reader.history(ctx, docId);
    return mongoIds(oldActivity(docType, docId, history, await people(ctx, history.map((h) => h.userId)), doc));
  }

  @Get('grn/:docId')
  @RequirePermission('grn_read')
  async grn(@Auth() who: Principal, @Param('docId') docId: string) {
    return oldOk(DONE, await run(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, grns, docId, 'GRN not found');
      return this.timeline(ctx, who, id, 'grn', { grn: (await this.reader.grn(ctx, id)).old });
    }));
  }

  @Get('gateEntry/:docId')
  @RequirePermission('grn_read')
  async gateEntry(@Auth() who: Principal, @Param('docId') docId: string) {
    return oldOk(DONE, await run(this.db, who, async (ctx) => this.timeline(ctx, who, await idIn(ctx.tx, gateEntries, docId, 'Gate entry not found'), 'gateEntry')));
  }

  private async returnTimeline(who: Principal, docId: string, docType: 'pr' | 'purchaseReturn') {
    return oldOk(DONE, await run(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, purchaseReturns, docId, 'Purchase return not found');
      return this.timeline(ctx, who, id, docType, { pr: await this.returns.get(ctx, id) });
    }));
  }

  @Get('pr/:docId')
  @RequirePermission('purchaseReturn_read')
  pr(@Auth() who: Principal, @Param('docId') docId: string) {
    return this.returnTimeline(who, docId, 'pr');
  }

  @Get('purchaseReturn/:docId')
  @RequirePermission('purchaseReturn_read')
  purchaseReturn(@Auth() who: Principal, @Param('docId') docId: string) {
    return this.returnTimeline(who, docId, 'purchaseReturn');
  }

  @Get('debitNote/:docId')
  @RequirePermission('debitNote_read')
  async debitNote(@Auth() who: Principal, @Param('docId') docId: string) {
    return oldOk(DONE, await run(this.db, who, async (ctx) => this.timeline(ctx, who, await idIn(ctx.tx, debitNotes, docId, 'Debit note not found'), 'debitNote')));
  }
}
