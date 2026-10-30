import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { documentLinks, documents } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../domain-error';
import { OutboxService } from '../events/outbox.service';
import { NumberingService } from '../numbering/numbering.service';
import { DocumentTypeRegistry } from './document-types';
import { isOpen, nextStatus } from './lifecycle';

export interface FlowEntry {
  id: string;
  docType: string;
  number: string | null;
  /** The number, or "Draft <type>" before a late-numbered document has one */
  label: string;
  status: string;
  relation: string;
  /** -1, -2 …: came before; 1, 2 …: came after */
  depth: number;
}

/**
 * The document registry, lifecycle and flow that every module's documents go through. Each call runs in the
 * caller's transaction (ctx), together with the module's own write.
 */
@Injectable()
export class DocumentService {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * A new document: its number (from the number range; none yet for a type numbered late), its first status, its
   * change document and its event '<type>.create'. `from`: the document it was made from (document flow).
   */
  async register(ctx: Ctx, doc: { id: string; docType: string; companyId: string; plantId?: string | null; at?: Date; from?: { id: string; relation?: string } }) {
    const def = this.types.get(doc.docType);
    const number = def.numberOn ? null : await this.numbering.next(ctx, { docType: doc.docType, companyId: doc.companyId, at: doc.at });
    const status = def.lifecycle.initial;
    await ctx.tx.insert(documents).values({
      id: doc.id, tenantId: ctx.tenantId, docType: doc.docType, number, status, companyId: doc.companyId, plantId: doc.plantId ?? null, createdBy: ctx.userId,
    });
    if (doc.from) await this.link(ctx, { fromId: doc.from.id, toId: doc.id, relation: doc.from.relation || 'created_from' });
    await this.audit.record(ctx, { docType: doc.docType, docId: doc.id, action: 'create', changes: [{ field: 'status', from: null, to: status }, ...(number ? [{ field: 'number', from: null, to: number }] : [])] });
    await this.outbox.publish(ctx, { type: `${doc.docType}.create`, docType: doc.docType, docId: doc.id, payload: { number } });
    return { id: doc.id, number, label: this.labelOf(doc.docType, number), status };
  }

  async get(ctx: Ctx, id: string) {
    const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, id)).limit(1);
    if (!doc) throw new DomainError('Document not found', 404);
    return { ...doc, label: this.labelOf(doc.docType, doc.number) };
  }

  /** A document's name in messages: its number, or "Draft <type>" before a late-numbered one has one */
  labelOf(docType: string, number: string | null) {
    return number ?? `Draft ${this.types.get(docType).label}`;
  }

  /**
   * Move a document by one of its lifecycle's actions: refused when not allowed from its status, when a reason is
   * required and missing, or (for actions like cancel) while a document made from it is still open.
   */
  async transition(ctx: Ctx, { id, action, reason }: { id: string; action: string; reason?: string }) {
    const res = await ctx.tx.execute<{ doc_type: string; number: string | null; status: string; company_id: string }>(sql`select doc_type, number, status, company_id from documents where id = ${id} for update`);
    const doc = res.rows[0];
    if (!doc) throw new DomainError('Document not found', 404);
    const def = this.types.get(doc.doc_type);
    const label = this.labelOf(doc.doc_type, doc.number);
    const to = nextStatus(def.lifecycle, doc.status, action, label, reason);
    if (def.lifecycle.actions[action].requiresNoOpenSuccessors) {
      const open = await this.openSuccessors(ctx, id);
      if (open.length) {
        const what = def.lifecycle.actions[action].label || action;
        throw new DomainError(`Can't ${what} ${label}: ${open.map((o) => `${o.label} (${o.status.replace(/_/g, ' ')})`).join(', ')} ${open.length > 1 ? 'are' : 'is'} still open. Deal with ${open.length > 1 ? 'them' : 'it'} first.`, 409);
      }
    }
    // A late-numbered document gets its number with the action that numbers it (in this transaction: no gap)
    const number = !doc.number && def.numberOn === action ? await this.numbering.next(ctx, { docType: doc.doc_type, companyId: doc.company_id }) : doc.number;
    await ctx.tx.update(documents).set({ status: to, number, updatedAt: new Date() }).where(eq(documents.id, id));
    const changes = [{ field: 'status', from: doc.status, to }, ...(number !== doc.number ? [{ field: 'number', from: null, to: number }] : [])];
    await this.audit.record(ctx, { docType: doc.doc_type, docId: id, action: to === 'cancelled' ? 'cancel' : 'transition', changes, reason: reason ?? null });
    await this.outbox.publish(ctx, { type: `${doc.doc_type}.${action}`, docType: doc.doc_type, docId: id, payload: { number, from: doc.status, to } });
    return { id, number, status: to };
  }

  async link(ctx: Ctx, { fromId, toId, relation }: { fromId: string; toId: string; relation: string }): Promise<void> {
    if (fromId === toId) throw new DomainError('A document can\'t be made from itself', 422);
    await ctx.tx.insert(documentLinks).values({ tenantId: ctx.tenantId, fromId, toId, relation }).onConflictDoNothing();
  }

  /** Everything this document came from (depth -1, -2 …) and everything made from it (1, 2 …), with number and status */
  async flow(ctx: Ctx, id: string): Promise<FlowEntry[]> {
    const res = await ctx.tx.execute<{ id: string; doc_type: string; number: string | null; status: string; relation: string; depth: number }>(sql`
      with recursive
        down(id, relation, depth) as (
          select to_id, relation, 1 from document_links where from_id = ${id}
          union
          select l.to_id, l.relation, d.depth + 1 from document_links l join down d on l.from_id = d.id where d.depth < 50
        ),
        up(id, relation, depth) as (
          select from_id, relation, -1 from document_links where to_id = ${id}
          union
          select l.from_id, l.relation, u.depth - 1 from document_links l join up u on l.to_id = u.id where u.depth > -50
        ),
        steps as (select * from down union all select * from up)
      select d.id, d.doc_type, d.number, d.status, s.relation, s.depth
      from steps s join documents d on d.id = s.id
      order by s.depth, d.created_at, d.number nulls last`);
    return res.rows.map((r) => ({ id: r.id, docType: r.doc_type, number: r.number, label: this.labelOf(r.doc_type, r.number), status: r.status, relation: r.relation, depth: Number(r.depth) }));
  }

  /** Documents made from this one (at any depth) that are still open in their own lifecycle */
  async openSuccessors(ctx: Ctx, id: string): Promise<FlowEntry[]> {
    return (await this.flow(ctx, id)).filter((e) => e.depth > 0 && isOpen(this.types.get(e.docType).lifecycle, e.status));
  }
}
