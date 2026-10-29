import { Injectable } from '@nestjs/common';
import { DomainError } from '../domain-error';
import { validatePattern } from '../numbering/pattern';
import { Lifecycle } from './lifecycle';

/** What the core needs to know about one business document type; each module registers its own */
export interface DocumentType {
  /** Short code, also the start of its events' names: 'MR' → 'MR.submit' */
  type: string;
  label: string;
  /** The default number pattern (a company may set its own in number_ranges) */
  numberPattern: string;
  lifecycle: Lifecycle;
}

@Injectable()
export class DocumentTypeRegistry {
  private readonly types = new Map<string, DocumentType>();

  register(def: DocumentType): void {
    if (this.types.has(def.type)) throw new Error(`Document type ${def.type} is registered twice`);
    validatePattern(def.numberPattern);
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
