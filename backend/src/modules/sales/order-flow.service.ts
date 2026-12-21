import { Injectable } from '@nestjs/common';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { and, eq, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { AuditService } from '../../core/audit/audit.service';
import { SettingsService } from '../../core/settings/settings.service';
import { addDays, localToday } from '../../common/local-dates';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { approvalRequests, clients, companies, customerReturnLines, dispatchLines, documents, ordersReceived } from '../../db/schema';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx } from '../../db/db.service';
import { BatchInput, checkBatches, piecesOf } from './domain/order-rules';
import { OR, OrderFlowHooks, QuantityChange } from './order-flow-hooks';

/** Who may let an order over its client's credit limit go into production */
export const CREDIT_RELEASE = 'orderreceivedreport_credit';
/** Who may change an order's days to deliver (ETC) once it is saved */
export const ETC_CHANGE = 'orderreceivedreport_etc';
/** Whether a complete order whose value grows (Update Quantity, an edit) is checked against its client's credit limit again (default: no, as before) */
export const CREDIT_ON_INCREASE = 'orders.credit_check_on_increase';
import { ORDER_LEAD_DAYS, OrderInput, OrdersService } from './orders.service';
import { SobService } from './sob.service';
import { ProductsService } from '../masters/products.service';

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
    private readonly workflow: WorkflowService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly products: ProductsService,
  ) {}

  /** Order completed; its SOB made, pending */
  /**
   * Completed: its SOB is made and the order goes into production. Its client's credit limit is checked first (owner
   * 2026-11-09, as SAP's credit management): its open orders (complete, not yet dispatched) and this one together may not
   * pass the limit; over it, the order is refused (CREDIT_LIMIT) unless someone with orderreceivedreport_credit releases it
   * with a reason, kept in the order's history. A client with no limit is not checked
   */
  async completeOrder(ctx: Ctx, orderId: string, credit: { actor?: Principal; releaseReason?: string | null; soonReason?: string | null } = {}) {
    await this.assertLeadTime(ctx, orderId, credit.soonReason);
    await this.assertCredit(ctx, orderId, credit);
    const order = await this.orders.markComplete(ctx, orderId);
    const sob = await this.sobs.createForOrder(ctx, order);
    return { order: await this.orders.get(ctx, orderId), sob };
  }

  /**
   * A first delivery promise (owner 2026-11-09, as SAP's ATP / Dynamics 365's delivery date control, by lead time until
   * capacity planning comes): with the plant's standard lead time set, an order due sooner than today + that many days
   * is completed only saying why (DUE_TOO_SOON), kept in its history
   */
  private async assertLeadTime(ctx: Ctx, orderId: string, soonReason?: string | null) {
    const order = await this.orders.get(ctx, orderId);
    const { value: lead } = await this.settings.get<number | null>(ctx, ORDER_LEAD_DAYS, { companyId: order.companyId, plantId: order.plantId });
    if (!lead || order.etcDays === null || order.etcDays === undefined) return;
    const [{ timeZone }] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, order.companyId));
    const today = localToday(timeZone);
    const due = addDays(order.orderDate, Number(order.etcDays));
    const earliest = addDays(today, lead);
    if (due >= earliest) return;
    const why = typeof soonReason === 'string' ? soonReason.trim() : '';
    if (!why) throw new DomainError(`${order.number} is due ${due}, sooner than the plant's lead time of ${lead} days allows (${earliest}). Complete it saying why (the client agreed, it is rushed…)`, 409, 'DUE_TOO_SOON');
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is taken sooner than the lead time (at least ${MIN_REASON} characters)`, 422);
    await this.audit.record(ctx, { docType: OR, docId: orderId, action: 'update', changes: [{ field: 'dueSoonerThanLeadTime', from: earliest, to: due }], reason: why });
  }

  private async assertCredit(ctx: Ctx, orderId: string, { actor, releaseReason }: { actor?: Principal; releaseReason?: string | null }) {
    const order = await this.orders.get(ctx, orderId);
    const [client] = await ctx.tx.select({ name: clients.name, limit: clients.creditLimit }).from(clients).where(eq(clients.id, order.clientId)).limit(1);
    if (!client || client.limit === null) return;
    const limit = Number(client.limit);
    // Each order's part not yet dispatched (what went, less what came back): a partly dispatched order counts only the rest
    const went = sql`coalesce((select sum(dl.quantity) from ${dispatchLines} dl join ${documents} dd on dd.id = dl.dispatch_id where dl.order_id = ${qualified(ordersReceived.id)} and dd.status = 'dispatched'), 0)
      - coalesce((select sum(rl.quantity) from ${customerReturnLines} rl join ${documents} rd on rd.id = rl.return_id where rl.order_id = ${qualified(ordersReceived.id)} and rd.status = 'posted'), 0)`;
    const rows = await ctx.tx.select({ id: ordersReceived.id, value: sql<number>`(greatest(${ordersReceived.quantity} - (${went}), 0) * coalesce(${ordersReceived.rate}, 0))::float` }).from(ordersReceived)
      .innerJoin(documents, eq(documents.id, ordersReceived.id)).where(and(eq(ordersReceived.clientId, order.clientId), or(eq(documents.status, 'complete'), eq(ordersReceived.id, orderId))));
    const value = Number(rows.find((r) => r.id === orderId)?.value ?? 0);
    const open = rows.filter((r) => r.id !== orderId).reduce((s, r) => s + Number(r.value), 0);
    const exposure = open + value;
    if (exposure <= limit + 1e-6) return;
    const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    const words = `${client.name} is over its credit limit: its open orders ${rupees(Number(open))} and this one ${rupees(value)} make ${rupees(exposure)}, the limit is ${rupees(limit)}`;
    const why = typeof releaseReason === 'string' ? releaseReason.trim() : '';
    if (!why) throw new DomainError(`${words}. Someone who may release it does so with a reason`, 409, 'CREDIT_LIMIT');
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is released over the credit limit (at least ${MIN_REASON} characters)`, 422);
    if (!actor || !can(actor, CREDIT_RELEASE, { companyId: order.companyId, plantId: order.plantId })) {
      throw new DomainError(`${words}. Releasing it needs the right to (${CREDIT_RELEASE})`, 403);
    }
    await this.audit.record(ctx, { docType: OR, docId: orderId, action: 'update', changes: [{ field: 'creditRelease', from: limit, to: exposure }], reason: why });
  }

  /** SOB completed: sent for approval. Approved at once with no rule, and the documents made from it (the ArtWork) follow */
  /**
   * An order cancelled with a reason (owner 2026-11-09, as SAP's rejection of an order line): its SOB and that SOB's
   * ArtWork go with it in the same step, while no Job Sheet or Job Card made from them is open (then nothing is
   * cancelled and the refusal names what is open)
   */
  async cancelOrder(ctx: Ctx, orderId: string, reason: string) {
    await this.orders.lock(ctx, orderId);
    const sob = await this.sobs.openOfOrder(ctx, orderId);
    if (sob) await this.sobs.cancel(ctx, sob.id, reason);
    return this.orders.cancel(ctx, orderId, reason);
  }

  async completeSob(ctx: Ctx, sobId: string) {
    const sob = await this.sobs.submit(ctx, sobId);
    if (sob.status === 'complete') await this.approved(ctx, sobId);
    return this.sobs.get(ctx, sobId);
  }

  /** An approver's decision on an SOB. The last approval freezes its revision and the ArtWork follows; a rejection sends it back */
  async decideSob(ctx: Ctx, actor: Principal, sobId: string, decision: 'approve' | 'reject', comment?: string) {
    const sob = await this.sobs.get(ctx, sobId);
    const [request] = await ctx.tx.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.docId, sobId), eq(approvalRequests.status, 'pending'))).limit(1);
    if (!request) throw new DomainError(`${sob.number} is ${sob.status.replace(/_/g, ' ')}: it is not waiting for approval`, 409);
    await this.workflow.decide(ctx, actor, { requestId: request.id, decision, comment });
    if ((await this.sobs.get(ctx, sobId)).status === 'complete') await this.approved(ctx, sobId);
    return this.sobs.get(ctx, sobId);
  }

  private async approved(ctx: Ctx, sobId: string) {
    const { order, sob } = await this.sobs.markApproved(ctx, sobId);
    // Its product learns its usual specs from it, those it has not yet (owner 2026-11-17: a repeat order starts from them)
    if (order.productId) await this.products.learnSpecs(ctx, order.productId, { size: sob.sizeInMm, boxStyleId: sob.boxStyleId, boardDirection: sob.boardDirection }, sob.number as string);
    await this.hooks.runSobCompleted(ctx, { sobId, sobNumber: sob.number as string, orderId: order.id, orderNumber: order.number as string });
  }

  private async quantityChanged(ctx: Ctx, change: QuantityChange) {
    const sob = await this.sobs.openOfOrder(ctx, change.orderId);
    const event = { ...change, sobId: sob?.id ?? null };
    await this.hooks.runQuantityChanged(ctx, event);
    await this.outbox.publish(ctx, { type: ORDER_QUANTITY_CHANGE, docType: OR, docId: change.orderId, payload: event as unknown as Record<string, unknown> });
    return event;
  }

  /**
   * An order edited; a quantity changed by it reaches the documents made from the order. `actor`: the user editing, whose
   * rights for the order's own fields are checked here, the same for every route (its days to deliver: ETC_CHANGE).
   * A complete order whose value grows is checked against its client's credit limit again when the factory asks it
   * (CREDIT_ON_INCREASE), released as on completion with `creditReleaseReason`
   */
  async updateOrder(ctx: Ctx, orderId: string, input: OrderInput, options: { quantityOnly?: boolean; actor?: Principal; creditReleaseReason?: string | null } = {}) {
    const before = await this.orders.get(ctx, orderId);
    // Its days to deliver change with their own right (owner 2026-11-22: was the Super Admin's on the form only)
    if (options.actor && input.etcDays !== undefined && input.etcDays !== before.etcDays) {
      assertCan(options.actor, ETC_CHANGE, { companyId: before.companyId, plantId: before.plantId }, `change ${before.number}'s days to deliver`);
    }
    const { order, quantityChange } = await this.orders.update(ctx, orderId, input, { quantityOnly: options.quantityOnly });
    const valueOf = (o: { quantity: number; rate: number | null }) => o.quantity * (o.rate ?? 0);
    if (before.status !== 'pending' && valueOf(order) > valueOf(before) + 1e-6
      && (await this.settings.get<boolean>(ctx, CREDIT_ON_INCREASE, { companyId: before.companyId, plantId: before.plantId })).value) {
      await this.assertCredit(ctx, orderId, { actor: options.actor, releaseReason: options.creditReleaseReason });
    }
    if (quantityChange) await this.quantityChanged(ctx, quantityChange);
    return order;
  }

  /**
   * Update Quantity on an SOB (the current app's admin step): the order's new quantity, and its batches when it has
   * them, which must add up to it (one batch takes the new quantity by itself; several are given). Recorded on the
   * order with the reason; the ArtWork and Job Sheets follow through their hooks. `actor` and `creditReleaseReason`: a
   * larger order over its client's credit limit (when checked) released by who may
   */
  async updateQuantity(ctx: Ctx, sobId: string, input: { quantity?: number; batches?: BatchInput[]; reason?: string; creditReleaseReason?: string | null }, actor?: Principal) {
    const { order, sob } = await this.sobs.locked(ctx, sobId);
    if (sob.status === 'cancelled') throw new DomainError(`${sob.number} is cancelled`, 409);
    const quantity = piecesOf(input.quantity, 'The new quantity');
    const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : null;
    if (!reason) throw new DomainError('Say why the quantity changes (reason)', 422);
    let batches: BatchInput[] | undefined;
    let batchesOn = false;
    if (order.batchRequired) {
      if (input.batches !== undefined) {
        batches = checkBatches(input.batches);
      } else if (order.batches.length === 1) {
        batches = [{ ...order.batches[0], quantity }];
      } else {
        throw new DomainError(`${order.number} has ${order.batches.length} batches: give each one's new quantity (together ${quantity})`, 422);
      }
    } else if (input.batches !== undefined && input.batches.length) {
      // "Batch Required? Yes" on an order without batches (the current app): it is in batches from now on
      batches = checkBatches(input.batches);
      batchesOn = true;
    }
    const after = await this.updateOrder(ctx, order.id, { quantity, ...(batches ? { batches } : {}), ...(batchesOn ? { batchRequired: true } : {}), reason: `Update Quantity on ${sob.number}: ${reason}` }, { quantityOnly: true, actor, creditReleaseReason: input.creditReleaseReason });
    if (after.quantity === order.quantity && JSON.stringify(after.batches) === JSON.stringify(order.batches)) throw new DomainError(`${order.number} already has ${quantity}${order.batchRequired ? ' in these batches' : ''}`, 409);
    return this.sobs.get(ctx, sobId);
  }
}
