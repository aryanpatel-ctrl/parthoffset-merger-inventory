import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

export const OR = 'OR';
export const SOB = 'SOB';
/** The Job Card's document type (registered by production): an order is not edited once one is open on it */
export const JOB_CARD = 'JC';

/** An SOB just completed: the ArtWork is made from it */
export interface SobCompleted { sobId: string; sobNumber: string; orderId: string; orderNumber: string }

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

type Handler<T> = (ctx: Ctx, event: T) => Promise<void>;

/**
 * Where the documents made from an order take part in its steps, in the same transaction (SAP: enhancement points;
 * the order flow calls them, each later module registers its own). ArtWork registers on SOB completion; the
 * ArtWork and the Job Sheet register on quantity changes. Business events (outbox) still announce the same steps to
 * anything that reacts later.
 */
@Injectable()
export class OrderFlowHooks {
  private readonly sobCompleted: Handler<SobCompleted>[] = [];
  private readonly quantityChanged: Handler<QuantityChange>[] = [];

  onSobCompleted(handler: Handler<SobCompleted>): void {
    this.sobCompleted.push(handler);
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
