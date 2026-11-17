import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { changeLog, docComments, documentLinks, documents, outboundMessages, storedFiles, users } from '../../db/schema';
import { DomainError } from '../domain-error';
import { DocumentService } from '../documents/documents.service';
import type { FieldChange } from './diff';

/** A document a timeline entry points at: its type, its label (PO-2026-0004) and its status */
export interface TimelineLink { id: string; docType: string; label: string; status: string }

/**
 * One entry of a document's timeline (Frappe: the form timeline), newest first:
 *   created / update / transition / cancel / event / print   from its change documents (change_log)
 *   comment                                                  a comment left on it
 *   email / whatsapp                                         a message sent about it (outbound_messages)
 *   attachment                                               a file attached to it
 *   made                                                     a document made from it (PO made from this MR)
 *   event (hold)                                             on a job: its MRs' hold history (what their lines hold, as it
 *                                                            changed: owner 2026-11-17), each saying its MR
 */
export interface TimelineEntry {
  id: string;
  at: Date;
  kind: string;
  by: { id: string; name: string } | null;
  /** An administrator acting as `by` */
  impersonatedBy: string | null;
  /** The lifecycle action and its label ("submit", "Submit"), or an event's kind */
  action: string | null;
  actionLabel: string | null;
  changes: FieldChange[];
  reason: string | null;
  /** An event's words, a comment's body, a message's subject, a file's name */
  text: string | null;
  link: TimelineLink | null;
  /** The message's state (sent, failed…), a comment's own (mine: it may be removed) */
  state: string | null;
  mine: boolean;
}

/** The stock ledger's material documents' type (modules/stock MATDOC: core may not import a module) */
const MATERIAL_DOCUMENT = 'MATDOC';

const CHANNEL: Record<string, string> = { email: 'email', whatsapp: 'whatsapp' };

/**
 * A document's timeline (Frappe: the form footer's timeline: versions, comments, communications, attachments, linked
 * documents), merged from what the platform keeps for it. Read with the document's history rights
 * (DocumentService.assertHistoryRead, checked by the caller); comments added with the same
 */
@Injectable()
export class TimelineService {
  constructor(private readonly docs: DocumentService) {}

  async of(ctx: Ctx, docId: string): Promise<TimelineEntry[]> {
    const cols = {
      id: changeLog.id, at: changeLog.at, action: changeLog.action, kind: changeLog.kind, changes: changeLog.changes, reason: changeLog.reason, meta: changeLog.meta, userId: changeLog.userId, impersonatedBy: changeLog.impersonatedBy,
    };
    const own = await ctx.tx.select(cols).from(changeLog).where(eq(changeLog.docId, docId)).orderBy(asc(changeLog.seq));
    // A job's MRs' hold history, on the job too (its MR named): what the job holds, as it changed
    const held = await ctx.tx.select(cols).from(changeLog)
      .where(and(eq(changeLog.kind, 'hold'), sql`${changeLog.meta} -> 'hold' ->> 'jobDocId' = ${docId}`, ne(changeLog.docId, docId))).orderBy(asc(changeLog.seq));
    const onJob = (meta: unknown) => { const h = (meta as { text?: string; hold?: { mr?: string } }) ?? {}; return h.hold?.mr ? `${h.text ?? ''} (${h.hold.mr})` : h.text; };
    const changes = [...own, ...held.map((c) => ({ ...c, meta: { ...(c.meta as object), text: onJob(c.meta) } }))];
    const comments = await ctx.tx.select().from(docComments).where(and(eq(docComments.docId, docId), isNull(docComments.deletedAt))).orderBy(asc(docComments.createdAt));
    const messages = await ctx.tx.select({ id: outboundMessages.id, at: outboundMessages.createdAt, channel: outboundMessages.channel, recipient: outboundMessages.recipient, subject: outboundMessages.subject, status: outboundMessages.status, by: outboundMessages.createdBy })
      .from(outboundMessages).where(eq(outboundMessages.docId, docId)).orderBy(asc(outboundMessages.createdAt));
    const files = await ctx.tx.select({ id: storedFiles.id, at: storedFiles.createdAt, name: storedFiles.fileName, by: storedFiles.uploadedBy })
      .from(storedFiles).where(and(eq(storedFiles.ownerId, docId), eq(storedFiles.ownerType, 'document'), isNull(storedFiles.deletedAt)));
    const made = await ctx.tx.select({ id: documents.id, docType: documents.docType, number: documents.number, status: documents.status, at: documentLinks.createdAt, by: documents.createdBy })
      .from(documentLinks).innerJoin(documents, eq(documents.id, documentLinks.toId))
      // Stock postings (material documents) are the ledger's, not documents people open: left out, as Frappe's
      // timeline leaves out the Stock Ledger Entries
      .where(and(eq(documentLinks.fromId, docId), ne(documents.docType, MATERIAL_DOCUMENT)));

    // The documents an entry was made from, by their labels
    const fromIds = [...new Set(changes.flatMap((c) => { const f = (c.meta as { from?: { id?: string } })?.from?.id; return f ? [f] : []; }))];
    const fromDocs = new Map(fromIds.length
      ? (await ctx.tx.select({ id: documents.id, docType: documents.docType, number: documents.number, status: documents.status }).from(documents).where(inArray(documents.id, fromIds)))
        .map((d) => [d.id, { id: d.id, docType: d.docType, label: this.docs.labelOf(d.docType, d.number), status: d.status }])
      : []);
    const userIds = [...new Set([
      ...changes.flatMap((c) => [c.userId, c.impersonatedBy]), ...comments.map((c) => c.userId), ...messages.map((m) => m.by), ...files.map((f) => f.by), ...made.map((m) => m.by),
    ].filter((x): x is string => !!x))];
    const names = new Map(userIds.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))).map((u) => [u.id, u.name]) : []);
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? 'Someone' } : null);
    const blank = { impersonatedBy: null, action: null, actionLabel: null, changes: [], reason: null, text: null, link: null, state: null, mine: false };

    const out: TimelineEntry[] = [
      ...changes.map((c): TimelineEntry => {
        const meta = (c.meta ?? {}) as { action?: string; actionLabel?: string; from?: { id: string }; text?: string };
        return {
          ...blank, id: c.id, at: c.at, kind: c.action === 'create' ? 'created' : c.action, by: person(c.userId), impersonatedBy: c.impersonatedBy ? names.get(c.impersonatedBy) ?? 'an administrator' : null,
          action: meta.action ?? (c.action === 'event' ? c.kind : null), actionLabel: meta.actionLabel ?? null, changes: (c.changes ?? []) as FieldChange[], reason: c.reason, text: meta.text ?? null,
          link: meta.from?.id ? fromDocs.get(meta.from.id) ?? null : null,
        };
      }),
      ...comments.map((c): TimelineEntry => ({ ...blank, id: c.id, at: c.createdAt, kind: 'comment', by: person(c.userId), text: c.body, mine: !!c.userId && c.userId === ctx.userId })),
      ...messages.map((m): TimelineEntry => ({ ...blank, id: m.id, at: m.at, kind: CHANNEL[m.channel] ?? m.channel, by: person(m.by), text: m.subject, state: m.status, link: null, reason: m.recipient })),
      ...files.map((f): TimelineEntry => ({ ...blank, id: f.id, at: f.at, kind: 'attachment', by: person(f.by), text: f.name })),
      ...made.map((m): TimelineEntry => ({ ...blank, id: `made:${m.id}`, at: m.at, kind: 'made', by: person(m.by), link: { id: m.id, docType: m.docType, label: this.docs.labelOf(m.docType, m.number), status: m.status } })),
    ];
    return out.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }

  /** A comment on a document or record (anyone who reads its history may comment, as Frappe's readers) */
  async comment(ctx: Ctx, docId: string, body: unknown) {
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new DomainError('Write the comment first', 422);
    if (text.length > 4000) throw new DomainError('A comment is at most 4,000 characters', 422);
    const [doc] = await ctx.tx.select({ docType: documents.docType }).from(documents).where(eq(documents.id, docId)).limit(1);
    const [row] = await ctx.tx.insert(docComments).values({ tenantId: ctx.tenantId, docType: doc?.docType ?? 'record', docId, body: text, userId: ctx.userId }).returning();
    return row;
  }

  /** Its writer removes a comment (kept, marked removed: the timeline no longer shows it) */
  async removeComment(ctx: Ctx, docId: string, commentId: string) {
    const [c] = await ctx.tx.select().from(docComments).where(and(eq(docComments.id, commentId), eq(docComments.docId, docId), isNull(docComments.deletedAt))).limit(1);
    if (!c) throw new DomainError('Comment not found', 404);
    if (c.userId !== ctx.userId) throw new DomainError('Only who wrote a comment removes it', 403);
    await ctx.tx.update(docComments).set({ deletedAt: sql`now()`, deletedBy: ctx.userId }).where(eq(docComments.id, commentId));
    return { id: commentId };
  }
}
