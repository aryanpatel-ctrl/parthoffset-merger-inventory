import { Injectable } from '@nestjs/common';
import type { Ctx } from '../../db/db.service';
import type { Principal } from '../authz/authz';
import { DomainError } from '../domain-error';
import { validatePattern } from '../numbering/pattern';
import { ApprovalStep, validateSteps } from '../workflow/rules';
import { Lifecycle } from './lifecycle';

/** What the core needs to know about one business document type; each module registers its own */
export interface DocumentType {
  /** Short code, also the start of its events' names: 'MR' → 'MR.submit' */
  type: string;
  label: string;
  /** The default number pattern (a company may set its own in number_ranges) */
  numberPattern: string;
  /**
   * The lifecycle action that gives the number, for a type numbered late (a draft PO is numbered when sent, so a
   * dropped draft never uses one); until then the document is "Draft <label>". Omitted: numbered when created
   */
  numberOn?: string;
  lifecycle: Lifecycle;
  /**
   * The rights that read a document of this type (SAP: its display right): any one of them, for the document's company
   * and plant, opens its change history, document flow, approvals, messages and files (DocumentService.assertRead).
   * The current app's: the rights its page and its activity timeline accept (an MR: its readers, its approvers and the
   * buyers).
   */
  readRights: string[];
  /**
   * For a type whose right depends on the document (a process step: its kind's own right): the rights of this one
   * document, from readRights. Omitted: readRights
   */
  readRightsOf?: (ctx: Ctx, docId: string) => Promise<string[]>;
  /**
   * When the document goes through approval: the lifecycle actions the workflow uses (submit starts it; approve /
   * reject end it), and the steps when no approval rule applies (empty: approved at once on submit)
   */
  approval?: { submit: string; approve: string; reject: string; defaultSteps: ApprovalStep[] };
}

/**
 * A record that is not a business document but has a change history of its own and readers of its own: a master
 * (owner decision 2026-10-31: a master record's readers see its history, a client with client_read). Masters belong to
 * the whole tenant, so their read rights count wherever they are held, as on the masters' own screens. A record that
 * belongs to a company or plant (a batch, a reorder level, a shipping label: owner decision 2026-10-31) says who reads
 * it there (canRead), as its own screen checks.
 */
export interface RecordType {
  /** The doc_type its change documents carry: 'ITEM', 'SUPPLIER' … */
  type: string;
  /** "Item": "see the change history of this item" */
  label: string;
  /** The rights that read a record of this type: its screen's read right (any one of them, held anywhere unless canRead says where) */
  readRights: string[];
  /** For a type whose right depends on the record (a tool: its kind's own right): the rights of this one record */
  readRightsOf?: (ctx: Ctx, id: string) => Promise<string[]>;
  /**
   * For a record of a company or plant: may this user read this one, as its own screen checks (its read right for the
   * record's company or plant). Omitted: one of the read rights held anywhere
   */
  canRead?: (ctx: Ctx, who: Pick<Principal, 'grants'>, id: string) => Promise<boolean>;
}

/**
 * A number series that is not a document's own number (ERPNext: a Naming Series used by a field): a dispatch's GST
 * delivery challan number (DCH). Set on the Number Series screen like a document type's; `isTaken`: whether a number
 * is already used (typed by hand), so the series skips it
 */
export interface NumberSeries {
  type: string;
  label: string;
  numberPattern: string;
  isTaken: (ctx: Ctx, companyId: string, number: string) => Promise<boolean>;
}

@Injectable()
export class DocumentTypeRegistry {
  private readonly types = new Map<string, DocumentType>();
  private readonly records = new Map<string, RecordType>();
  private readonly series = new Map<string, NumberSeries>();

  /** A number series of its own (not a document type's number) */
  registerSeries(def: NumberSeries): void {
    if (this.series.has(def.type) || this.types.has(def.type)) throw new Error(`Number series ${def.type} is registered twice`);
    validatePattern(def.numberPattern);
    this.series.set(def.type, def);
  }

  /** The number series of its own of this code, if any */
  seriesOf(type: string): NumberSeries | undefined {
    return this.series.get(type);
  }

  /** Every number series of its own */
  listSeries(): NumberSeries[] {
    return [...this.series.values()];
  }

  register(def: DocumentType): void {
    if (this.types.has(def.type) || this.records.has(def.type)) throw new Error(`Document type ${def.type} is registered twice`);
    validatePattern(def.numberPattern);
    if (!Array.isArray(def.readRights) || !def.readRights.length || def.readRights.some((r) => typeof r !== 'string' || !r)) {
      throw new Error(`${def.type}: name the rights that read it (readRights)`);
    }
    if (def.numberOn && !def.lifecycle.actions[def.numberOn]) throw new Error(`${def.type}: numberOn '${def.numberOn}' is not in its lifecycle`);
    if (def.approval) {
      const missing = [def.approval.submit, def.approval.approve, def.approval.reject].filter((a) => !def.lifecycle.actions[a]);
      if (missing.length) throw new Error(`${def.type}: approval actions not in its lifecycle: ${missing.join(', ')}`);
      if (def.approval.defaultSteps.length) validateSteps(def.approval.defaultSteps);
    }
    this.types.set(def.type, def);
  }

  /** Every registered type (records are not documents) */
  list(): DocumentType[] {
    return [...this.types.values()];
  }

  get(type: string): DocumentType {
    const def = this.types.get(type);
    if (!def) throw new DomainError(`Unknown document type ${type}`, 400);
    return def;
  }

  has(type: string): boolean {
    return this.types.has(type);
  }

  /** A record type with readers of its own (a master), by the doc_type of its change documents */
  registerRecord(def: RecordType): void {
    if (this.records.has(def.type) || this.types.has(def.type)) throw new Error(`Record type ${def.type} is registered twice`);
    if (!Array.isArray(def.readRights) || !def.readRights.length || def.readRights.some((r) => typeof r !== 'string' || !r)) {
      throw new Error(`${def.type}: name the rights that read it (readRights)`);
    }
    this.records.set(def.type, def);
  }

  /** The record type of these change documents, if it has readers of its own */
  recordType(type: string): RecordType | undefined {
    return this.records.get(type);
  }

  private readonly passive = new Set<string>();

  /**
   * A link that shows in the document flow but never holds back a step of the document above it (Frappe:
   * ignore_linked_doctypes): a Job Card's demand and what is bought for it are named on the job's cancel, not waited for
   * (owner, ten-order scenario finding 1). The open-successor check does not go down through it
   */
  registerPassiveLink(relation: string): void {
    if (!/^[a-z_]+$/.test(relation)) throw new Error(`Not a link relation: ${relation}`);
    this.passive.add(relation);
  }

  /** The relations the open-successor check does not go down through */
  passiveLinks(): string[] {
    return [...this.passive];
  }
}
