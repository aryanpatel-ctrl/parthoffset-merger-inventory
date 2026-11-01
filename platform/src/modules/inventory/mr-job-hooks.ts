import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';
import type { MrType } from './domain/mr-rules';

/** An MR for a job being saved or submitted: the job's own module checks it may be (its status, its limits) */
export interface MrJobCheck {
  /** create / update (a draft or rejected MR edited) / submit (sent for review) */
  stage: 'create' | 'update' | 'submit';
  /** null while it is being created */
  mrId: string | null;
  mrType: MrType;
  plantId: string;
  jobDocId: string;
  /** The MR's lines as they will be, in stock units */
  lines: { itemId: string; quantity: number }[];
  /** Its purpose category: a supplementary MR's reason (wastage / other / order_increase) */
  purposeCategory?: string | null;
}

/** An MR for a job was cancelled: the job's module may follow (an order increase's MR cancelled shrinks its Job Card back) */
export interface MrJobCancelled { mrId: string; mrNumber: string; mrType: MrType; jobDocId: string; reason: string }

type Handler<T> = (ctx: Ctx, event: T) => Promise<void>;

/**
 * Where the module that owns an MR's job document takes part in the MR's steps, in the same transaction, without
 * inventory knowing that module (SAP: enhancement points). Production registers its Job Card: MRs only on an open
 * card, one main MR per card, the card's paper limit. A job document of a type nobody registered is not checked.
 */
@Injectable()
export class MrJobHooks {
  private readonly checks = new Map<string, Handler<MrJobCheck>>();
  private readonly cancels = new Map<string, Handler<MrJobCancelled>>();

  /** The check for MRs whose job is a document of this type (one per type) */
  onCheck(docType: string, handler: Handler<MrJobCheck>): void {
    if (this.checks.has(docType)) throw new Error(`MR job check for ${docType} is registered twice`);
    this.checks.set(docType, handler);
  }

  onCancelled(docType: string, handler: Handler<MrJobCancelled>): void {
    if (this.cancels.has(docType)) throw new Error(`MR job cancel hook for ${docType} is registered twice`);
    this.cancels.set(docType, handler);
  }

  async check(ctx: Ctx, docType: string, event: MrJobCheck): Promise<void> {
    await this.checks.get(docType)?.(ctx, event);
  }

  async cancelled(ctx: Ctx, docType: string, event: MrJobCancelled): Promise<void> {
    await this.cancels.get(docType)?.(ctx, event);
  }
}
