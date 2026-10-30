import { Injectable } from '@nestjs/common';
import type { Ctx } from '../../db/db.service';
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

@Injectable()
export class DocumentTypeRegistry {
  private readonly types = new Map<string, DocumentType>();

  register(def: DocumentType): void {
    if (this.types.has(def.type)) throw new Error(`Document type ${def.type} is registered twice`);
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

  get(type: string): DocumentType {
    const def = this.types.get(type);
    if (!def) throw new DomainError(`Unknown document type ${type}`, 400);
    return def;
  }

  has(type: string): boolean {
    return this.types.has(type);
  }
}
