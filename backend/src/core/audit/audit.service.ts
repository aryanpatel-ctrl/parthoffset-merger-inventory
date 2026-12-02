import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { changeLog } from '../../db/schema';
import { AuditSpec, diffDoc, FieldChange } from './diff';

// impersonate: an administrator began acting as the user (users admin); event: something done on a document that is
// not a change of its fields (an entry on a step, its reversal, an inward, a bill…); print: its PDF made
export const CHANGE_ACTIONS = ['create', 'update', 'transition', 'cancel', 'delete', 'impersonate', 'event', 'print'] as const;
export type ChangeAction = (typeof CHANGE_ACTIONS)[number];

/**
 * Facts an entry carries besides its changes: the lifecycle action and its label ("submit", "Submit"), the document
 * it was made from, an event's words ("entered 4,800 good, 120 waste"), the format printed
 */
export interface ChangeMeta { action?: string; actionLabel?: string; from?: { id: string; relation?: string }; text?: string; format?: string; [k: string]: unknown }

/**
 * Change documents: written in the same transaction as the change itself, so the history is never missing a change
 * and never shows one that was rolled back. Append-only (the app's role can't change or delete them). Shown on each
 * document as its timeline (timeline.service.ts), like Frappe's form timeline
 */
@Injectable()
export class AuditService {
  async record(ctx: Ctx, entry: { docType: string; docId: string; action: ChangeAction; changes?: FieldChange[]; reason?: string | null; kind?: string | null; meta?: ChangeMeta }): Promise<void> {
    await ctx.tx.insert(changeLog).values({
      tenantId: ctx.tenantId,
      docType: entry.docType,
      docId: entry.docId,
      action: entry.action,
      changes: entry.changes ?? [],
      reason: entry.reason ?? null,
      userId: ctx.userId,
      kind: entry.kind ?? entry.action,
      meta: entry.meta ?? {},
    });
  }

  /**
   * A save (Frappe: a Version on every save of a tracked DocType): what the spec follows that differs between the two
   * versions, fields and lines, labelled as the screen names them. Nothing changed: nothing recorded (false)
   */
  async recordSave(ctx: Ctx, entry: { docType: string; docId: string; spec: AuditSpec; before: Record<string, unknown>; after: Record<string, unknown>; reason?: string | null }): Promise<boolean> {
    const changes = diffDoc(entry.spec, entry.before, entry.after);
    if (!changes.length) return false;
    await this.record(ctx, { docType: entry.docType, docId: entry.docId, action: 'update', changes, reason: entry.reason ?? null, kind: 'save' });
    return true;
  }

  /**
   * Something done on a document that is not a save or a step of its lifecycle: an entry on an Operation Card, its
   * reversal, a job worker's inward or bill, a product stopped. `text` says it in the timeline's words, after the name
   */
  async event(ctx: Ctx, entry: { docType: string; docId: string; kind: string; text: string; reason?: string | null; meta?: ChangeMeta }): Promise<void> {
    await this.record(ctx, { docType: entry.docType, docId: entry.docId, action: 'event', reason: entry.reason ?? null, kind: entry.kind, meta: { ...(entry.meta ?? {}), text: entry.text } });
  }

  /** A document's PDF made to print or send (Frappe: Access Log, "printed this") */
  async printed(ctx: Ctx, entry: { docType: string; docId: string; format?: string }): Promise<void> {
    await this.record(ctx, { docType: entry.docType, docId: entry.docId, action: 'print', kind: 'print', meta: { format: entry.format ?? 'pdf' } });
  }

  history(ctx: Ctx, docId: string) {
    return ctx.tx.select({ action: changeLog.action, changes: changeLog.changes, reason: changeLog.reason, userId: changeLog.userId, at: changeLog.at, kind: changeLog.kind, meta: changeLog.meta })
      .from(changeLog).where(and(eq(changeLog.docId, docId))).orderBy(asc(changeLog.seq));
  }
}
