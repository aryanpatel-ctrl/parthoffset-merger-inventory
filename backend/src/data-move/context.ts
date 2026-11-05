import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { changeLog, documentLinks, documents } from '../db/schema';
import type { OperationKind } from '../modules/masters/domain/operations';
import { Doc, IdRow, movedUuid, OBJECT_ID, Op, Plan, Problems, Source, refId, uuidV5 } from './core';

/** What the owner gives on the command line about the platform side (the current app has no companies or plants) */
export interface MoveConfig {
  /** Departments the owner says to add when MRs name them and the current app does not hold them (rule mr.department) */
  addDepartments?: string[];
  /** Job Card numbers the owner says are still running (rule jobcards.finished_at_move does not close them) */
  keepJobsOpen?: string[];
  tenantCode: string;
  tenantName: string;
  company: { code: string; name: string; legalName?: string | null; gstin?: string | null; stateCode?: string | null };
  plant: { code: string; name: string; address?: string | null };
  /** The moment of the opening stock (go-live): now unless given */
  goLive: Date;
  timeZone: string;
}

/** What the target already has, read before planning */
export interface TargetState {
  tenantId: string | null;
  companyId: string | null;
  plantId: string | null;
}

/** The registry row (documents) and change document a moved business document gets */
export interface MovedDoc {
  id: string;
  docType: string;
  number: string | null;
  status: string;
  plantId?: string | null;
  createdBy: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  /** The current app's record it came from, and its status there (kept in the change document's reason) */
  source: { collection: string; id: string; status: string };
  /** Added to the change document's reason: why it moves in another status than it had */
  note?: string;
  /** Documents it was made from (document flow) */
  from?: { id: string | null; relation: string }[];
}

/**
 * The context of one run: the source, the target tenant, company and plant, the deterministic ids, the problems,
 * and the builder each object type writes its plan with.
 */
export class Move {
  readonly problems = new Problems();
  readonly tenantId: string;
  readonly companyId: string;
  readonly plantId: string;

  /** The platform's own services (set before writing: a review's comparison, number patterns) */
  services: import('./platform').PlatformServices | null = null;

  platform(): import('./platform').PlatformServices {
    if (!this.services) throw new Error('The platform services are not started (run.ts starts them before writing)');
    return this.services;
  }

  constructor(readonly src: Source, readonly cfg: MoveConfig, target: TargetState) {
    this.tenantId = target.tenantId ?? uuidV5(`tenant:${cfg.tenantCode}`);
    this.companyId = target.companyId ?? this.id('company', cfg.company.code);
    this.plantId = target.plantId ?? this.id('plant', cfg.plant.code);
  }

  /**
   * The platform id of the current app's record `oldId` of this kind (a collection, or a sub-document path): a record
   * with a MongoDB _id keeps it (movedUuid: the _id + 00000000); anything else (a line without an _id: its parent's id
   * and position, a code) a UUID v5 of the tenant, the kind and that key, so reruns give the same id
   */
  id(kind: string, oldId: unknown): string {
    const key = String(oldId);
    if (OBJECT_ID.test(key)) return movedUuid(key);
    return uuidV5(`${this.tenantId}|${kind}|${key}`);
  }

  /**
   * Users the current app no longer has but its records still name (deleted from its users): each becomes an inactive
   * former user, written before the people (rule people.who, lead decision 2026-11-03 on the UAT data: the history keeps
   * who did it, as SAP keeps a locked user)
   */
  readonly formerUsers = new Map<string, string[]>();

  /**
   * Documents not moved, with why (lead decision 2026-11-03 on the UAT data, SAP: what can't be migrated is listed,
   * never half-written): an orphan (its parent no longer in the current app), a sheet with no rows left, a record a
   * required figure is missing from; anything made from one is not moved either. collection|id → why
   */
  readonly skipped = new Map<string, string>();

  skip(collection: string, id: unknown, why: string): void {
    const key = `${collection}|${String(id)}`;
    if (this.skipped.has(key)) return;
    this.skipped.set(key, why);
    this.problems.note(`Not moved: ${why}`);
  }

  isSkipped(collection: string, id: unknown): boolean {
    const r = refId(id);
    return !!r && this.skipped.has(`${collection}|${r}`);
  }

  /** A reference to a record the current app does not hold (deleted outright) */
  orphan(collection: string, id: unknown): boolean {
    const r = refId(id);
    return !!r && !this.src.byId(collection, r);
  }

  /** The supplier each vendor became in the suppliers step (vendor id → supplier id: its own, or the one merged into) */
  readonly vendorSuppliers = new Map<string, string>();
  /** The job workers among the vendors with the steps they run (rule suppliers.job_workers), by their supplier */
  readonly jobWorkers = new Map<string, { code: string; name: string; steps: OperationKind[] }>();

  /** Departments the move adds (name key → id): MRs name them by text, the current app does not hold them (people step) */
  readonly addedDepartments = new Map<string, string>();

  /** Process options the move adds (kind|name key → id): names SOBs use that the masters lack (order-masters step) */
  readonly createdOptions = new Map<string, string>();

  /**
   * Paper items the move adds (quality|GSM|size|mill key → the item): papers Job Sheets and Job Cards are printed on
   * that no paper master holds (rule orderflow.paper), written after the items (madePapersPlan)
   */
  readonly madePapers = new Map<string, { id: string; name: string; attributes: Record<string, unknown>; usedBy: string[] }>();

  /** The moved user of a who-did-what field (createdBy, approvedBy …): null when none is named */
  user(old: unknown, what: string): string | null {
    const id = refId(old);
    if (!id) return null;
    if (!this.src.byId('users', id)) {
      const named = this.formerUsers.get(id) ?? [];
      named.push(what);
      this.formerUsers.set(id, named);
    }
    return this.id('users', id);
  }

  /** The platform id of a reference that must exist in the source (stops when it does not) */
  ref(collection: string, old: unknown, what: string, required = true): string | null {
    const id = refId(old);
    if (!id) {
      if (required) this.problems.stop('reference.missing', `${what}: no ${collection} is named`);
      return null;
    }
    if (!this.src.byId(collection, id)) {
      this.problems.stop('reference.dangling', `${what} names ${collection} ${id}, which the current app does not have`);
      return null;
    }
    return this.id(collection, id);
  }

  builder(type: string, label: string): Builder {
    return new Builder(this, type, label);
  }
}

/**
 * Builds one object type's plan. The registry rows (documents) come first, then the type's own rows in the order
 * they are added, then the document flow and the change documents.
 */
export class Builder {
  private readonly docs: Record<string, unknown>[] = [];
  private readonly links: Record<string, unknown>[] = [];
  private readonly changes: Record<string, unknown>[] = [];
  private readonly ops: Op[] = [];
  private readonly ids: IdRow[] = [];
  private readonly summary: string[] = [];
  read = 0;

  constructor(private readonly m: Move, readonly type: string, readonly label: string) {}

  rows(table: PgTable, rows: Record<string, unknown>[], key?: PgColumn[]): void {
    if (!rows.length) return;
    const last = this.ops[this.ops.length - 1];
    if (last && last.kind === 'insert' && last.table === table && last.key === key) last.rows.push(...rows);
    else this.ops.push({ kind: 'insert', table, rows: [...rows], key });
  }

  row(table: PgTable, row: Record<string, unknown>, key?: PgColumn[]): void {
    this.rows(table, [row], key);
  }

  run(label: string, run: (tx: any, tenantId: string) => Promise<void>): void {
    this.ops.push({ kind: 'run', label, run });
  }

  /** The id map: the current app's record → the platform row */
  map(source: string, sourceId: unknown, targetTable: string, targetId: string): void {
    this.ids.push({ source, sourceId: String(sourceId), targetTable, targetId });
  }

  note(line: string): void {
    this.summary.push(line);
  }

  /** A moved business document: its registry row, its flow, and one change document saying where it came from */
  doc(d: MovedDoc): void {
    this.docs.push({
      id: d.id, tenantId: this.m.tenantId, docType: d.docType, number: d.number, status: d.status, companyId: this.m.companyId,
      plantId: d.plantId === undefined ? this.m.plantId : d.plantId, createdBy: d.createdBy,
      createdAt: d.createdAt ?? this.m.cfg.goLive, updatedAt: d.updatedAt ?? d.createdAt ?? this.m.cfg.goLive,
    });
    for (const f of d.from ?? []) if (f.id) this.link(f.id, d.id, f.relation);
    this.change({
      docType: d.docType, docId: d.id, action: 'create', userId: d.createdBy, at: d.createdAt,
      changes: [{ field: 'status', from: null, to: d.status }, ...(d.number ? [{ field: 'number', from: null, to: d.number }] : [])],
      reason: `Moved from the current app (${d.source.collection} ${d.source.id}; status there: ${d.source.status})${d.note ? `; ${d.note}` : ''}`,
    });
    this.map(d.source.collection, d.source.id, 'documents', d.id);
  }

  link(fromId: string, toId: string, relation: string): void {
    this.links.push({ tenantId: this.m.tenantId, fromId, toId, relation, createdAt: this.m.cfg.goLive });
  }

  /** A change document (master records too: their history starts with where they came from) */
  change(c: { docType: string; docId: string; action: string; userId: string | null; at: Date | null; changes?: unknown[]; reason: string | null }): void {
    // Deterministic too, so a second run writes it once
    const id = uuidV5(`${this.m.tenantId}|change|${c.docType}|${c.docId}|${c.action}|${this.changes.length}`);
    this.changes.push({ id, tenantId: this.m.tenantId, docType: c.docType, docId: c.docId, action: c.action, changes: c.changes ?? [], reason: c.reason, userId: c.userId, at: c.at ?? this.m.cfg.goLive });
  }

  /** A master record's first change document: moved, by whom it was made and when */
  movedRecord(docType: string, id: string, source: { collection: string; id: string }, createdBy: string | null, createdAt: Date | null, extra?: string): void {
    this.change({ docType, docId: id, action: 'create', userId: createdBy, at: createdAt, reason: `Moved from the current app (${source.collection} ${source.id})${extra ? `; ${extra}` : ''}` });
  }

  build(): Plan {
    const ops: Op[] = [];
    if (this.docs.length) ops.push({ kind: 'insert', table: documents, rows: this.docs });
    ops.push(...this.ops);
    if (this.links.length) ops.push({ kind: 'insert', table: documentLinks, rows: this.links, key: [documentLinks.fromId, documentLinks.toId, documentLinks.relation] });
    if (this.changes.length) ops.push({ kind: 'insert', table: changeLog, rows: this.changes });
    return { type: this.type, label: this.label, read: this.read, ops, ids: this.ids, summary: this.summary };
  }
}

/** A step of the move: one object type (or a few that are written together), planned from the source */
export interface Step {
  type: string;
  label: string;
  plan: (m: Move) => Plan;
}

/** Status 2 in the current app: deleted (soft) */
export const isDeleted = (d: Doc): boolean => d.status === 2;
