import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { changeLog } from '../../db/schema';
import { FieldChange } from './diff';

// impersonate: an administrator began acting as the user (users admin)
export type ChangeAction = 'create' | 'update' | 'transition' | 'cancel' | 'delete' | 'impersonate';

/**
 * Change documents: written in the same transaction as the change itself, so the history is never missing a change
 * and never shows one that was rolled back. Append-only (the app's role can't change or delete them).
 */
@Injectable()
export class AuditService {
  async record(ctx: Ctx, entry: { docType: string; docId: string; action: ChangeAction; changes?: FieldChange[]; reason?: string | null }): Promise<void> {
    await ctx.tx.insert(changeLog).values({
      tenantId: ctx.tenantId,
      docType: entry.docType,
      docId: entry.docId,
      action: entry.action,
      changes: entry.changes ?? [],
      reason: entry.reason ?? null,
      userId: ctx.userId,
    });
  }

  history(ctx: Ctx, docId: string) {
    return ctx.tx.select({ action: changeLog.action, changes: changeLog.changes, reason: changeLog.reason, userId: changeLog.userId, at: changeLog.at })
      .from(changeLog).where(and(eq(changeLog.docId, docId))).orderBy(asc(changeLog.seq));
  }
}
