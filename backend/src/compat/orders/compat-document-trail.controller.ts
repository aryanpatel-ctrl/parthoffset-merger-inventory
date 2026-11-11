import { Get, Param } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DbService } from '../../db/db.service';
import { documents, users } from '../../db/schema';
import { Auth, RightInService } from '../../modules/auth/auth.guard';
import { Principal } from '../../modules/auth/auth.service';
import { CompatController, oldOk } from '../compat-http';
import { legacyId, platformId } from '../compat-ids';
import { readAs } from './orders-shared';

/**
 * A document's trail for its display page (SAP: the document flow and the change documents, shown from the document's
 * display): where it came from and what was made from it, each by its page id, and who changed what, when and why. Read
 * with the document type's own read rights for its company and plant, or audit_read for the whole tenant, as the
 * platform's /admin/documents/:id/flow and /changes
 */
@CompatController('documents')
export class CompatDocumentTrailController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly audit: AuditService) {}

  @Get(':id/trail')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights), or audit_read for the whole tenant")
  async trail(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Document trail', await readAs(this.db, who, async (ctx) => {
      const docId = await platformId(ctx.tx, documents, id, 'Document not found');
      const document = await this.docs.get(ctx, docId);
      await this.docs.assertFlowRead(ctx, who, document);
      await this.docs.assertHistoryRead(ctx, who, docId, 'see the history of');
      const flow = await this.docs.flow(ctx, docId);
      const changes = await this.audit.history(ctx, docId);
      const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
      const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
      return {
        document: { _id: legacyId(document.id), docType: document.docType, number: document.number, label: document.label, status: document.status, createdAt: document.createdAt },
        flow: flow.map((f) => ({ _id: legacyId(f.id), docType: f.docType, number: f.number, label: f.label, status: f.status, relation: f.relation, depth: f.depth })),
        history: changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at })),
      };
    }));
  }
}
