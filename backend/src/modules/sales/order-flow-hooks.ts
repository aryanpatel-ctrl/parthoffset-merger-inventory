import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

export const OR = 'OR';
export const CPO = 'CPO';
export const SOB = 'SOB';
/** The Work Order's document type (registered by manufacturing): an order is not edited once one is made for it */
export const WORK_ORDER = 'WO';
/** The Job Sheet's (registered by production): a complete order's paper type and GSM stay while one is open on it */
export const JOB_SHEET = 'JS';

/** An SOB just completed: the ArtWork is made from it */
export interface SobCompleted { sobId: string; sobNumber: string; orderId: string; orderNumber: string }

/** An SOB's process edited: the open Job Cards made from it follow (or refuse while an MR of theirs is open) */
export interface SobChanged { sobId: string; sobNumber: string; orderId: string; orderNumber: string; fields: string[] }

/** An order's quantity changed (Update Quantity, or an order edit): the documents made from it follow */
export interface QuantityChange {
  orderId: string;
  orderNumber: string;
  sobId: string | null;
  from: number;
  to: number;
  /** Every batch after the change (id stays for a batch kept), and what it was before (null: a new batch) */
  batches: { id: string; name: string; from: number | null; to: number }[];
  removedBatches: { id: string; name: string; from: number }[];
  reason: string | null;
}

/** An SOB being cancelled (directly or with its order): what was made from it goes first, or the cancel is refused */
export interface SobCancelling { sobId: string; sobNumber: string; reason: string }

/** An order put on hold, or resumed */
export interface OrderHeld { orderId: string; orderNumber: string; on: boolean; reason: string }

type Handler<T> = (ctx: Ctx, event: T) => Promise<void>;

/**
 * Where the documents made from an order take part in its steps, in the same transaction (SAP: enhancement points;
 * the order flow calls them, each later module registers its own). ArtWork registers on SOB completion; the
 * ArtWork and the Job Sheet register on quantity changes; the Job Card on SOB edits. Business events (outbox) still
 * announce the same steps to anything that reacts later.
 */
@Injectable()
export class OrderFlowHooks {
  private readonly sobCompleted: Handler<SobCompleted>[] = [];
  private readonly quantityChanged: Handler<QuantityChange>[] = [];
  private readonly sobChanged: Handler<SobChanged>[] = [];
  private readonly sobCancelling: Handler<SobCancelling>[] = [];
  private readonly held: Handler<OrderHeld>[] = [];

  onHeld(handler: Handler<OrderHeld>): void {
    this.held.push(handler);
  }

  async runHeld(ctx: Ctx, event: OrderHeld): Promise<void> {
    for (const h of this.held) await h(ctx, event);
  }

  onSobCancelling(handler: Handler<SobCancelling>): void {
    this.sobCancelling.push(handler);
  }

  async runSobCancelling(ctx: Ctx, event: SobCancelling): Promise<void> {
    for (const h of this.sobCancelling) await h(ctx, event);
  }

  onSobCompleted(handler: Handler<SobCompleted>): void {
    this.sobCompleted.push(handler);
  }

  onSobChanged(handler: Handler<SobChanged>): void {
    this.sobChanged.push(handler);
  }

  async runSobChanged(ctx: Ctx, event: SobChanged): Promise<void> {
    for (const h of this.sobChanged) await h(ctx, event);
  }

  onQuantityChanged(handler: Handler<QuantityChange>): void {
    this.quantityChanged.push(handler);
  }

  async runSobCompleted(ctx: Ctx, event: SobCompleted): Promise<void> {
    for (const h of this.sobCompleted) await h(ctx, event);
  }

  async runQuantityChanged(ctx: Ctx, event: QuantityChange): Promise<void> {
    for (const h of this.quantityChanged) await h(ctx, event);
  }
}
