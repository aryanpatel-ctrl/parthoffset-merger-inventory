import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { changeLog, documentLinks, documents } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { can, Principal, scopesFor } from '../authz/authz';
import { DomainError } from '../domain-error';
import { OutboxService } from '../events/outbox.service';
import { NumberingService } from '../numbering/numbering.service';
import { DocumentTypeRegistry, RecordType } from './document-types';
import { isOpen, nextStatus } from './lifecycle';

/** Every record's history, for the whole tenant (the users admin's Audit Logs right) */
const AUDIT_READ = 'audit_read';

/** What a read check needs of a document: its type, company and plant (a documents row, or a module's own view of it) */
export interface ReadableDoc {
  id: string;
  docType: string;
  number: string | null;
  companyId: string;
  plantId: string | null;
}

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
/** A number typed for a document: letters, digits, / _ . or -, up to 30 characters */
const typedNumber = (value: unknown, label: string): string => {
  const number = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,29}$/.test(number)) throw new DomainError(`A ${label} number is letters, digits, / _ . or -, up to 30 characters ("${number}")`, 422);
  return number;
};

/** A document about to change status, as a module's handler sees it (DocumentService.onBeforeTransition) */
export interface StatusChange { id: string; docType: string; label: string; from: string; to: string; action: string; reason: string | null }

@Injectable()
export class DocumentService {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  private readonly beforeStatus: ((ctx: Ctx, change: StatusChange) => Promise<void>)[] = [];

  /**
   * Before any document changes status (a step of its lifecycle, a restore), in its transaction, once the step is
   * allowed: the stock holds see an MR or a job before it closes, stops or opens again (owner 2026-11-17, hold history)
   */
  onBeforeTransition(handler: (ctx: Ctx, change: StatusChange) => Promise<void>): void {
    this.beforeStatus.push(handler);
  }

  /** Is this number already a document's of this type (in this tenant)? */
  private async numberTaken(ctx: Ctx, docType: string, number: string, anyCase = false): Promise<boolean> {
    // A typed number: case does not make another one (JC-12 and jc-12 are one: the current app's rule for a typed Job Card number)
    const same = anyCase ? sql`lower(${documents.number}) = lower(${number})` : eq(documents.number, number);
    return (await ctx.tx.select({ id: documents.id }).from(documents).where(and(eq(documents.docType, docType), same)).limit(1)).length > 0;
  }

  /**
   * The next number of the range that no document of the type has: a number typed for an import (see register)
   * is skipped, never given twice
   */
  private async nextFree(ctx: Ctx, docType: string, companyId: string, at?: Date): Promise<string> {
    for (let i = 0; i < 1000; i += 1) {
      const number = await this.numbering.next(ctx, { docType, companyId, at });
      if (!(await this.numberTaken(ctx, docType, number))) return number;
    }
    throw new DomainError(`No free ${this.types.get(docType).label} number in the range: set a new pattern`, 409);
  }

  /**
   * A new document: its number (from the number range; none yet for a type numbered late), its first status, its
   * change document and its event '<type>.create'. `from`: the document it was made from (document flow).
   * `number`: a number typed for it (an import of documents numbered elsewhere), used instead of the range's when the
   * module allows it; refused when a document of the type already has it. `reason`: why it is made (kept on its
   * create change document, as a transition's reason)
   */
  /**
   * The number of an amendment of a cancelled document (ERPNext's amended name): the first document of its amendment
   * chain's number with -1, or the next free -2, -3 … of that type. The chain is followed through the amended_as
   * links, never guessed from the number's shape (a {FY} pattern such as PO-2026-27-0001 ends in digits too)
   */
  async amendmentNumber(ctx: Ctx, docType: string, cancelled: { id: string; number: string }): Promise<string> {
    const root = (await ctx.tx.execute<{ number: string | null }>(sql`
      with recursive chain(id, depth) as (
        select ${cancelled.id}::uuid, 0
        union all
        select k.from_id, c.depth + 1 from document_links k join chain c on k.to_id = c.id
        where k.relation = 'amended_as' and c.depth < 100)
      select d.number from chain c join documents d on d.id = c.id where d.number is not null order by c.depth desc limit 1`)).rows[0]?.number;
    const base = root ?? cancelled.number;
    for (let n = 1; n <= 500; n += 1) {
      const candidate = `${base}-${n}`;
      if (!(await this.numberTaken(ctx, docType, candidate))) return candidate;
    }
    throw new DomainError(`No free amendment number for ${base}`, 409);
  }

  async register(ctx: Ctx, doc: { id: string; docType: string; companyId: string; plantId?: string | null; at?: Date; from?: { id: string; relation?: string }; number?: string | null; reason?: string | null }) {
    const def = this.types.get(doc.docType);
    let number: string | null;
    if (doc.number !== undefined && doc.number !== null) {
      number = typedNumber(doc.number, def.label);
      // Taken in this transaction with the type's numbers locked: two imports of one number can't both pass
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`docnumber:${ctx.tenantId}:${doc.docType}:${number.toLowerCase()}`}, 0))`);
      if (await this.numberTaken(ctx, doc.docType, number, true)) throw new DomainError(`${def.label} number ${number} is already used`, 409);
    } else {
      number = def.numberOn ? null : await this.nextFree(ctx, doc.docType, doc.companyId, doc.at);
    }
    const status = def.lifecycle.initial;
    await ctx.tx.insert(documents).values({
      id: doc.id, tenantId: ctx.tenantId, docType: doc.docType, number, status, companyId: doc.companyId, plantId: doc.plantId ?? null, createdBy: ctx.userId,
    });
    if (doc.from) await this.link(ctx, { fromId: doc.from.id, toId: doc.id, relation: doc.from.relation || 'created_from' });
    await this.audit.record(ctx, { docType: doc.docType, docId: doc.id, action: 'create', changes: [{ field: 'status', from: null, to: status }, ...(number ? [{ field: 'number', from: null, to: number }] : [])], reason: doc.reason ?? null, meta: doc.from ? { from: { id: doc.from.id, relation: doc.from.relation || 'created_from' } } : {} });
    await this.outbox.publish(ctx, { type: `${doc.docType}.create`, docType: doc.docType, docId: doc.id, payload: { number } });
    return { id: doc.id, number, label: this.labelOf(doc.docType, number), status };
  }

  async get(ctx: Ctx, id: string) {
    const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, id)).limit(1);
    if (!doc) throw new DomainError('Document not found', 404);
    return { ...doc, label: this.labelOf(doc.docType, doc.number) };
  }

  /**
   * The rights that read this document: its type's (readRights), or this document's own when its type says which of
   * them applies (a process step: its kind's)
   */
  async readRightsOf(ctx: Ctx, doc: Pick<ReadableDoc, 'id' | 'docType'>): Promise<string[]> {
    const def = this.types.get(doc.docType);
    return def.readRightsOf ? def.readRightsOf(ctx, doc.id) : def.readRights;
  }

  /** May this user read the document (its history, flow, approvals, messages, files): one of its read rights for its company and plant */
  async canRead(ctx: Ctx, who: Pick<Principal, 'grants'>, doc: ReadableDoc): Promise<boolean> {
    const org = { companyId: doc.companyId, plantId: doc.plantId };
    return (await this.readRightsOf(ctx, doc)).some((r) => can(who, r, org));
  }

  /** The same, refused (403) with the rights that would do; `what`: "see the change history of MR-2026-0001" */
  async assertRead(ctx: Ctx, who: Pick<Principal, 'grants'>, doc: ReadableDoc, what?: string): Promise<void> {
    if (await this.canRead(ctx, who, doc)) return;
    const rights = await this.readRightsOf(ctx, doc);
    throw new DomainError(`You do not have the right to ${what ?? `see ${this.labelOf(doc.docType, doc.number)}`} for this company / plant (${rights.join(' or ')})`, 403);
  }

  /** Is this a business document this user reads (one of its read rights for its company and plant)? false: no such document */
  async readsDocument(ctx: Ctx, who: Pick<Principal, 'grants'>, id: string): Promise<boolean> {
    const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, id)).limit(1);
    return !!doc && this.canRead(ctx, who, doc);
  }

  /**
   * Is this user one of the record's own readers: a business document's (its read rights for its company and plant),
   * a master's (its read right held anywhere) or another registered record's (a batch's, a reorder level's, a shipping
   * label's: its read right for its company or plant)? audit_read aside. false: no such record, or none with readers
   */
  async readsHistory(ctx: Ctx, who: Pick<Principal, 'grants'>, id: string): Promise<boolean> {
    if (await this.readsDocument(ctx, who, id)) return true;
    const record = await this.recordTypeOf(ctx, id);
    return !!record && this.readsRecord(ctx, who, record, id);
  }

  /** May this user read the record's history: audit_read for the whole tenant, or one of its own readers (readsHistory) */
  async mayReadHistory(ctx: Ctx, who: Pick<Principal, 'grants'>, id: string): Promise<boolean> {
    return scopesFor(who, AUDIT_READ) === 'all' || this.readsHistory(ctx, who, id);
  }

  /** One of a registered record's readers: where the record is (canRead), else one of its read rights held anywhere */
  private async readsRecord(ctx: Ctx, who: Pick<Principal, 'grants'>, record: RecordType, id: string): Promise<boolean> {
    if (record.canRead) return record.canRead(ctx, who, id);
    const rights = record.readRightsOf ? await record.readRightsOf(ctx, id) : record.readRights;
    return rights.some((r) => can(who, r));
  }

  /**
   * May this user read a document's flow: its readers, or audit_read for the whole tenant (owner decision 2026-10-31:
   * the auditor follows any document's flow, as its history)
   */
  async assertFlowRead(ctx: Ctx, who: Pick<Principal, 'grants'>, doc: ReadableDoc): Promise<void> {
    if (scopesFor(who, AUDIT_READ) === 'all') return;
    await this.assertRead(ctx, who, doc, `see the document flow of ${this.labelOf(doc.docType, doc.number)}`);
  }

  /**
   * The record type with readers of its own (a master) that a record which is not a business document belongs to:
   * the type its change documents carry (one type; none, or a type without readers of its own: undefined)
   */
  private async recordTypeOf(ctx: Ctx, id: string): Promise<RecordType | undefined> {
    const rows = await ctx.tx.selectDistinct({ docType: changeLog.docType }).from(changeLog).where(eq(changeLog.docId, id)).limit(2);
    return rows.length === 1 ? this.types.recordType(rows[0].docType) : undefined;
  }

  /**
   * May this user read a record's history (its change documents, its approvals): audit_read for the whole tenant
   * reads every record's; otherwise a business document's readers read its own (owner decision 2026-10-30, SAP: the
   * change documents from the document's display), and a master's readers its own (owner decision 2026-10-31: a
   * client's with client_read, held anywhere, as the masters' own screens; DocumentTypeRegistry.registerRecord); a
   * record of a company or plant its readers there (owner decision 2026-10-31: a batch and a reorder level with
   * stock_read, a shipping label with shippingLabel_read, as their own screens). Any other record (a user, a role, a
   * department, a setting) has no readers of its own here: audit_read for the whole tenant only. `what`: "see the
   * change history of"
   */
  async assertHistoryRead(ctx: Ctx, who: Pick<Principal, 'grants'>, id: string, what: string): Promise<void> {
    if (scopesFor(who, AUDIT_READ) === 'all') return;
    const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, id)).limit(1);
    if (doc) {
      await this.assertRead(ctx, who, doc, `${what} ${this.labelOf(doc.docType, doc.number)}`);
      return;
    }
    const record = await this.recordTypeOf(ctx, id);
    if (record) {
      if (await this.readsRecord(ctx, who, record, id)) return;
      const rights = record.readRightsOf ? await record.readRightsOf(ctx, id) : record.readRights;
      const where = record.canRead ? ' for its company / plant' : '';
      throw new DomainError(`You do not have the right to ${what} this ${record.label.toLowerCase()}${where} (${rights.join(' or ')}, or ${AUDIT_READ} for the whole tenant)`, 403);
    }
    if (!can(who, AUDIT_READ)) throw new DomainError(`You do not have the right to do this (${AUDIT_READ})`, 403);
    throw new DomainError(`The change log needs the right ${AUDIT_READ} for the whole tenant`, 403);
  }

  /** A document's name in messages: its number, or "Draft <type>" before a late-numbered one has one */
  labelOf(docType: string, number: string | null) {
    return number ?? `Draft ${this.types.get(docType).label}`;
  }

  /**
   * Move a document by one of its lifecycle's actions: refused when not allowed from its status, when a reason is
   * required and missing, or (for actions like cancel) while a document made from it is still open. `payload`: more
   * for its event '<type>.<action>' (how a PO was sent and to whom it is copied, for the mailer)
   */
  async transition(ctx: Ctx, { id, action, reason, payload, ignoreOpen }: { id: string; action: string; reason?: string; payload?: Record<string, unknown>; ignoreOpen?: string[] }) {
    const res = await ctx.tx.execute<{ doc_type: string; number: string | null; status: string; company_id: string }>(sql`select doc_type, number, status, company_id from documents where id = ${id} for update`);
    const doc = res.rows[0];
    if (!doc) throw new DomainError('Document not found', 404);
    const def = this.types.get(doc.doc_type);
    const label = this.labelOf(doc.doc_type, doc.number);
    const to = nextStatus(def.lifecycle, doc.status, action, label, reason);
    if (def.lifecycle.actions[action].requiresNoOpenSuccessors) {
      // `ignoreOpen`: document types below it that do not hold this action (an MR closes with a Purchase Return open)
      const open = (await this.openSuccessors(ctx, id)).filter((o) => !ignoreOpen?.includes(o.docType));
      if (open.length) {
        const what = def.lifecycle.actions[action].label || action;
        throw new DomainError(`Can't ${what} ${label}: ${open.map((o) => `${o.label} (${o.status.replace(/_/g, ' ')})`).join(', ')} ${open.length > 1 ? 'are' : 'is'} still open. Deal with ${open.length > 1 ? 'them' : 'it'} first.`, 409);
      }
    }
    // A late-numbered document gets its number with the action that numbers it (in this transaction: no gap)
    const number = !doc.number && def.numberOn === action ? await this.nextFree(ctx, doc.doc_type, doc.company_id) : doc.number;
    for (const h of this.beforeStatus) await h(ctx, { id, docType: doc.doc_type, label, from: doc.status, to, action, reason: reason ?? null });
    await ctx.tx.update(documents).set({ status: to, number, updatedAt: new Date() }).where(eq(documents.id, id));
    const changes = [{ field: 'status', from: doc.status, to }, ...(number !== doc.number ? [{ field: 'number', from: null, to: number }] : [])];
    // The action and its label go with the change: the timeline says "submitted this", not a status guessed back
    await this.audit.record(ctx, { docType: doc.doc_type, docId: id, action: to === 'cancelled' ? 'cancel' : 'transition', changes, reason: reason ?? null, meta: { action, actionLabel: def.lifecycle.actions[action].label ?? action } });
    await this.outbox.publish(ctx, { type: `${doc.doc_type}.${action}`, docType: doc.doc_type, docId: id, payload: { ...(payload ?? {}), number, from: doc.status, to, ...(reason ? { reason } : {}) } });
    return { id, number, status: to };
  }

  /**
   * A cancelled document back to the status it had before its cancel (lead decision 2026-11-01, SAP: the rejection
   * reason removed), with its change document and its business event (<type>.restore). `to` may name another status
   * for the one it had (an ArtWork that was waiting for the client comes back pending: its links stay withdrawn). The
   * module checks its own conditions first (its parent active, no other open one); nothing made after the cancel is
   * reopened here.
   */
  async restore(ctx: Ctx, { id, reason, to }: { id: string; reason: string; to?: (before: string) => string }) {
    const res = await ctx.tx.execute<{ doc_type: string; number: string | null; status: string }>(sql`select doc_type, number, status from documents where id = ${id} for update`);
    const doc = res.rows[0];
    if (!doc) throw new DomainError('Document not found', 404);
    const label = this.labelOf(doc.doc_type, doc.number);
    if (doc.status !== 'cancelled') throw new DomainError(`${label} is not cancelled (it is ${doc.status.replace(/_/g, ' ')})`, 409);
    const [last] = await ctx.tx.select({ changes: changeLog.changes }).from(changeLog)
      .where(and(eq(changeLog.docId, id), eq(changeLog.action, 'cancel'))).orderBy(sql`${changeLog.seq} desc`).limit(1);
    const before = ((last?.changes ?? []) as { field: string; from: unknown }[]).find((c) => c.field === 'status')?.from;
    if (typeof before !== 'string' || before === 'cancelled') throw new DomainError(`${label}: its status before the cancel is not known, so it can't be restored`, 409);
    const status = to ? to(before) : before;
    for (const h of this.beforeStatus) await h(ctx, { id, docType: doc.doc_type, label, from: 'cancelled', to: status, action: 'restore', reason });
    await ctx.tx.update(documents).set({ status, updatedAt: new Date() }).where(eq(documents.id, id));
    await this.audit.record(ctx, { docType: doc.doc_type, docId: id, action: 'transition', changes: [{ field: 'status', from: 'cancelled', to: status }], reason, meta: { action: 'restore', actionLabel: 'Restore' } });
    await this.outbox.publish(ctx, { type: `${doc.doc_type}.restore`, docType: doc.doc_type, docId: id, payload: { number: doc.number, from: 'cancelled', to: status, reason } });
    return { id, number: doc.number, status };
  }

  /**
   * A document marked changed without a new status (its registry row's updated_at: the version an edit-conflict check
   * compares, e.g. a Production Job's plan, reprint or product stopped)
   */
  async touch(ctx: Ctx, id: string): Promise<void> {
    await ctx.tx.update(documents).set({ updatedAt: new Date() }).where(eq(documents.id, id));
  }

  async link(ctx: Ctx, { fromId, toId, relation }: { fromId: string; toId: string; relation: string }): Promise<void> {
    if (fromId === toId) throw new DomainError('A document can\'t be made from itself', 422);
    await ctx.tx.insert(documentLinks).values({ tenantId: ctx.tenantId, fromId, toId, relation }).onConflictDoNothing();
  }

  /** A link taken back (a Job Sheet edited so an artwork is no longer on it) */
  async unlink(ctx: Ctx, { fromId, toId, relation }: { fromId: string; toId: string; relation: string }): Promise<void> {
    await ctx.tx.delete(documentLinks).where(and(eq(documentLinks.fromId, fromId), eq(documentLinks.toId, toId), eq(documentLinks.relation, relation)));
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

  /**
   * The documents made directly from these (depth 1) by one relation, each with the one it was made from: the
   * dispatches of orders (order → dispatched_as → dispatch) without reading the whole flow of each
   */
  async successorsOf(ctx: Ctx, fromIds: string[], relation: string): Promise<(FlowEntry & { fromId: string })[]> {
    const ids = [...new Set(fromIds)];
    if (!ids.length) return [];
    const rows = await ctx.tx.select({ fromId: documentLinks.fromId, id: documents.id, docType: documents.docType, number: documents.number, status: documents.status, relation: documentLinks.relation })
      .from(documentLinks).innerJoin(documents, eq(documents.id, documentLinks.toId))
      .where(and(inArray(documentLinks.fromId, ids), eq(documentLinks.relation, relation)))
      .orderBy(documents.createdAt, documents.number);
    return rows.map((r) => ({ ...r, label: this.labelOf(r.docType, r.number), depth: 1 }));
  }

  /**
   * Documents made from this one (at any depth) that are still open in their own lifecycle; each once, at its nearest
   * depth (a Job Card is reached from its SOB directly and through the ArtWork and Job Sheet). A passive link
   * (DocumentTypeRegistry.registerPassiveLink) is not gone down: what hangs below it never holds this one back
   */
  async openSuccessors(ctx: Ctx, id: string): Promise<FlowEntry[]> {
    const passive = this.types.passiveLinks();
    const seen = new Set<string>();
    const below = passive.length ? await this.below(ctx, id, passive) : (await this.flow(ctx, id)).filter((e) => e.depth > 0);
    return below.filter((e) => {
      if (e.depth <= 0 || seen.has(e.id) || !isOpen(this.types.get(e.docType).lifecycle, e.status)) return false;
      seen.add(e.id);
      return true;
    });
  }

  /** The documents made from this one at any depth, not going down through these relations; nearest first */
  private async below(ctx: Ctx, id: string, skip: string[]): Promise<FlowEntry[]> {
    const notSkipped = (col: string) => sql`${sql.raw(col)} not in (${sql.join(skip.map((r) => sql`${r}`), sql`, `)})`;
    const res = await ctx.tx.execute<{ id: string; doc_type: string; number: string | null; status: string; relation: string; depth: number }>(sql`
      with recursive down(id, relation, depth) as (
        select to_id, relation, 1 from document_links where from_id = ${id} and ${notSkipped('relation')}
        union
        select l.to_id, l.relation, d.depth + 1 from document_links l join down d on l.from_id = d.id
        where d.depth < 50 and ${notSkipped('l.relation')}
      )
      select d.id, d.doc_type, d.number, d.status, s.relation, s.depth
      from down s join documents d on d.id = s.id
      order by s.depth, d.created_at, d.number nulls last`);
    return res.rows.map((r) => ({ id: r.id, docType: r.doc_type, number: r.number, label: this.labelOf(r.doc_type, r.number), status: r.status, relation: r.relation, depth: Number(r.depth) }));
  }
}
