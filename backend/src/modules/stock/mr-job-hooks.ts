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

/** What an MR list shows of its job: the job's SOBs and customers, as its module keeps them */
export interface MrJobSummary { sobNumbers: string[]; customers: string[] }

/** An approved MR about to be taken apart (sent back, its decisions changed, closed): its job may refuse */
export interface MrJobChanging { mrNumber: string; mrType: MrType; jobDocId: string; action: string }

/** Stock about to be issued to an MR's job: its job may refuse (material goes to a released job) */
/** An issue to a job's MR; mrLineIds: the lines it issues (a job may let only some of them out yet) */
/** usedAtStep: floor stock a running step used (recorded, it left the store long ago) */
export interface MrJobIssuing { mrNumber: string; jobDocId: string; mrLineIds?: string[]; usedAtStep?: boolean }
/** What the job's module says of an issue to it: into the job's work in process (its own lots), or plainly out of the store */
export interface MrJobIssueWay { intoWip: boolean }

/**
 * What of a job's work in process may go back to the store (owner 2026-12-12: a return took back sheets already
 * printed): a pool of items (a job's paper and the paper taken instead of it) and the most of them together; why says
 * what its steps used
 */
export interface MrJobReturnable { itemIds: string[]; most: number; why: string }

type Handler<T> = (ctx: Ctx, event: T) => Promise<void>;
type Describer = (ctx: Ctx, jobDocIds: string[]) => Promise<Map<string, MrJobSummary>>;

/**
 * Where the module that owns an MR's job document takes part in the MR's steps, in the same transaction, without
 * inventory knowing that module (SAP: enhancement points). Production registers its Job Card: MRs only on an open
 * card, one main MR per card, the card's paper limit, and what an MR list shows of the card (its SOBs and customers).
 * A job document of a type nobody registered is not checked.
 */
@Injectable()
export class MrJobHooks {
  private readonly checks = new Map<string, Handler<MrJobCheck>>();
  private readonly cancels = new Map<string, Handler<MrJobCancelled>>();
  private readonly changes = new Map<string, Handler<MrJobChanging>>();
  private readonly issues = new Map<string, (ctx: Ctx, event: MrJobIssuing) => Promise<MrJobIssueWay | void>>();
  private readonly describers = new Map<string, Describer>();
  private readonly returnables = new Map<string, (ctx: Ctx, jobDocId: string) => Promise<MrJobReturnable[]>>();

  /** What of a job's work in process may go back (one per type); none registered: all of it */
  onReturnable(docType: string, handler: (ctx: Ctx, jobDocId: string) => Promise<MrJobReturnable[]>): void {
    if (this.returnables.has(docType)) throw new Error(`MR job returnable hook for ${docType} is registered twice`);
    this.returnables.set(docType, handler);
  }

  async returnable(ctx: Ctx, docType: string, jobDocId: string): Promise<MrJobReturnable[]> {
    return (await this.returnables.get(docType)?.(ctx, jobDocId)) ?? [];
  }

  /** The check for MRs whose job is a document of this type (one per type) */
  onCheck(docType: string, handler: Handler<MrJobCheck>): void {
    if (this.checks.has(docType)) throw new Error(`MR job check for ${docType} is registered twice`);
    this.checks.set(docType, handler);
  }

  onCancelled(docType: string, handler: Handler<MrJobCancelled>): void {
    if (this.cancels.has(docType)) throw new Error(`MR job cancel hook for ${docType} is registered twice`);
    this.cancels.set(docType, handler);
  }

  onChanging(docType: string, handler: Handler<MrJobChanging>): void {
    if (this.changes.has(docType)) throw new Error(`MR job change hook for ${docType} is registered twice`);
    this.changes.set(docType, handler);
  }

  async changing(ctx: Ctx, docType: string, event: MrJobChanging): Promise<void> {
    await this.changes.get(docType)?.(ctx, event);
  }

  /** May refuse an issue to the job, and says whether it goes into the job's work in process */
  onIssuing(docType: string, handler: (ctx: Ctx, event: MrJobIssuing) => Promise<MrJobIssueWay | void>): void {
    if (this.issues.has(docType)) throw new Error(`MR job issue hook for ${docType} is registered twice`);
    this.issues.set(docType, handler);
  }

  async issuing(ctx: Ctx, docType: string, event: MrJobIssuing): Promise<MrJobIssueWay> {
    return (await this.issues.get(docType)?.(ctx, event)) ?? { intoWip: false };
  }

  /** What MR lists show of jobs of this type (one per type): their SOBs and customers, for many jobs at once */
  onDescribe(docType: string, describer: Describer): void {
    if (this.describers.has(docType)) throw new Error(`MR job description for ${docType} is registered twice`);
    this.describers.set(docType, describer);
  }

  /** The SOBs and customers of these jobs (each with its document type), by job document id; a type nobody describes: none */
  async describe(ctx: Ctx, jobs: { id: string; docType: string }[]): Promise<Map<string, MrJobSummary>> {
    const out = new Map<string, MrJobSummary>();
    const byType = new Map<string, string[]>();
    for (const j of jobs) byType.set(j.docType, [...new Set([...(byType.get(j.docType) ?? []), j.id])]);
    for (const [type, ids] of byType) for (const [id, s] of (await this.describers.get(type)?.(ctx, ids)) ?? new Map<string, MrJobSummary>()) out.set(id, s);
    return out;
  }

  async check(ctx: Ctx, docType: string, event: MrJobCheck): Promise<void> {
    await this.checks.get(docType)?.(ctx, event);
  }

  async cancelled(ctx: Ctx, docType: string, event: MrJobCancelled): Promise<void> {
    await this.cancels.get(docType)?.(ctx, event);
  }
}
