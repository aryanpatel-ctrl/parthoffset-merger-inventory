import { Injectable } from '@nestjs/common';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx } from '../../db/db.service';
import { BatchInput, checkBatches, piecesOf } from './domain/order-rules';
import { OR, OrderFlowHooks, QuantityChange } from './order-flow-hooks';
import { OrderInput, OrdersService } from './orders.service';
import { SobService } from './sob.service';

export const ORDER_QUANTITY_CHANGE = 'OR.quantity_change';

/**
 * The order flow's steps that cross documents (orchestration; each document's own rules stay in its service), in
 * one transaction: an order completed makes its SOB; an SOB completed makes its ArtWork (through the hook ArtWork
 * registers); a quantity changed reaches the documents made from the order (hooks) and is announced (event).
 */
@Injectable()
export class OrderFlowService {
  constructor(
    private readonly orders: OrdersService,
    private readonly sobs: SobService,
    private readonly hooks: OrderFlowHooks,
    private readonly outbox: OutboxService,
  ) {}

  /** Order completed; its SOB made, pending */
  async completeOrder(ctx: Ctx, orderId: string) {
    const order = await this.orders.markComplete(ctx, orderId);
    const sob = await this.sobs.createForOrder(ctx, order);
    return { order: await this.orders.get(ctx, orderId), sob };
  }

  /** SOB completed; the documents made from it (the ArtWork) follow */
  async completeSob(ctx: Ctx, sobId: string) {
    const { order, sob } = await this.sobs.markComplete(ctx, sobId);
    await this.hooks.runSobCompleted(ctx, { sobId, sobNumber: sob.number as string, orderId: order.id, orderNumber: order.number as string });
    return this.sobs.get(ctx, sobId);
  }

  private async quantityChanged(ctx: Ctx, change: QuantityChange) {
    const sob = await this.sobs.openOfOrder(ctx, change.orderId);
    const event = { ...change, sobId: sob?.id ?? null };
    await this.hooks.runQuantityChanged(ctx, event);
    await this.outbox.publish(ctx, { type: ORDER_QUANTITY_CHANGE, docType: OR, docId: change.orderId, payload: event as unknown as Record<string, unknown> });
    return event;
  }

  /** An order edited; a quantity changed by it reaches the documents made from the order */
  async updateOrder(ctx: Ctx, orderId: string, input: OrderInput, options: { quantityOnly?: boolean } = {}) {
    const { order, quantityChange } = await this.orders.update(ctx, orderId, input, options);
    if (quantityChange) await this.quantityChanged(ctx, quantityChange);
    return order;
  }

  /**
   * Update Quantity on an SOB (the current app's admin step): the order's new quantity, and its batches when it has
   * them, which must add up to it (one batch takes the new quantity by itself; several are given). Recorded on the
   * order with the reason; the ArtWork and Job Sheets follow through their hooks
   */
  async updateQuantity(ctx: Ctx, sobId: string, input: { quantity?: number; batches?: BatchInput[]; reason?: string }) {
    const { order, sob } = await this.sobs.locked(ctx, sobId);
    if (sob.status === 'cancelled') throw new DomainError(`${sob.number} is cancelled`, 409);
    const quantity = piecesOf(input.quantity, 'The new quantity');
    const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : null;
    if (!reason) throw new DomainError('Say why the quantity changes (reason)', 422);
    let batches: BatchInput[] | undefined;
    if (order.batchRequired) {
      if (input.batches !== undefined) {
        batches = checkBatches(input.batches);
      } else if (order.batches.length === 1) {
        batches = [{ ...order.batches[0], quantity }];
      } else {
        throw new DomainError(`${order.number} has ${order.batches.length} batches: give each one's new quantity (together ${quantity})`, 422);
      }
    } else if (input.batches !== undefined && input.batches.length) {
      throw new DomainError(`${order.number} is not in batches`, 422);
    }
    const after = await this.updateOrder(ctx, order.id, { quantity, ...(batches ? { batches } : {}), reason: `Update Quantity on ${sob.number}: ${reason}` }, { quantityOnly: true });
    if (after.quantity === order.quantity && JSON.stringify(after.batches) === JSON.stringify(order.batches)) throw new DomainError(`${order.number} already has ${quantity}${order.batchRequired ? ' in these batches' : ''}`, 409);
    return this.sobs.get(ctx, sobId);
  }
}
