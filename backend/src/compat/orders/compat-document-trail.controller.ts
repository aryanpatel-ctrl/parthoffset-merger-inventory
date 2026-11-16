import { Body, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { TimelineEntry, TimelineService } from '../../core/audit/timeline.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DbService } from '../../db/db.service';
import { documents, users } from '../../db/schema';
import { Auth, RightInService } from '../../modules/auth/auth.guard';
import { Principal } from '../../modules/auth/auth.service';
import { CompatController, oldOk } from '../compat-http';
import { legacyId, platformId } from '../compat-ids';
import { readAs, runAs } from './orders-shared';

/**
 * A document's trail for its display page (SAP: the document flow and the change documents, shown from the document's
 * display): where it came from and what was made from it, each by its page id, and who changed what, when and why. Read
 * with the document type's own read rights for its company and plant, or audit_read for the whole tenant, as the
 * platform's /admin/documents/:id/flow and /changes
 */
@CompatController('documents')
export class CompatDocumentTrailController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly audit: AuditService, private readonly timelines: TimelineService) {}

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

  /**
   * A document's timeline (core/audit/timeline.service.ts, Frappe's form timeline), its linked documents by their page
   * ids; read with its history rights
   */
  @Get(':id/timeline')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights), or audit_read for the whole tenant")
  async timeline(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Timeline', await readAs(this.db, who, async (ctx) => {
      const docId = await platformId(ctx.tx, documents, id, 'Document not found');
      await this.docs.assertHistoryRead(ctx, who, docId, 'see the timeline of');
      return (await this.timelines.of(ctx, docId)).map(oldEntry);
    }));
  }

  /** A comment on the document: { body } */
  @Post(':id/comments')
  @HttpCode(201)
  @RightInService("the document's history read rights (as its timeline)")
  async comment(@Auth() who: Principal, @Param('id') id: string, @Body() body: { body?: unknown } | undefined) {
    const made = await runAs(this.db, who, async (ctx) => {
      const docId = await platformId(ctx.tx, documents, id, 'Document not found');
      await this.docs.assertHistoryRead(ctx, who, docId, 'comment on');
      return this.timelines.comment(ctx, docId, body?.body);
    });
    return oldOk('Comment added', { _id: made.id, at: made.createdAt });
  }

  /** Its writer removes a comment */
  @Delete(':id/comments/:commentId')
  @RightInService("the comment's writer, who reads the document's history")
  async removeComment(@Auth() who: Principal, @Param('id') id: string, @Param('commentId') commentId: string) {
    await runAs(this.db, who, async (ctx) => {
      const docId = await platformId(ctx.tx, documents, id, 'Document not found');
      await this.docs.assertHistoryRead(ctx, who, docId, 'comment on');
      return this.timelines.removeComment(ctx, docId, commentId);
    });
    return oldOk('Comment removed', null);
  }
}

/** An entry as the screens read it: its linked document by its page id */
const oldEntry = (e: TimelineEntry) => ({ ...e, _id: e.id, link: e.link ? { ...e.link, _id: legacyId(e.link.id) } : null });
