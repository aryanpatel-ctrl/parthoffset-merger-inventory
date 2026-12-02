import { ProgressQueue } from '../../core/progress/progress-queue.service';
import { OrderProgressService } from './order-progress.service';
import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { CustomerPosService } from './customer-pos.service';
import { SettingsService } from '../../core/settings/settings.service';
import { and, eq, inArray } from 'drizzle-orm';
import { documents, ordersReceived } from '../../db/schema';
import { AddressUsageHooks } from '../masters/address-usage-hooks';
import { MastersModule } from '../masters/masters.module';
import { CPO, OrderFlowHooks, OR, SOB } from './order-flow-hooks';
import { CREDIT_ON_INCREASE, OrderFlowService } from './order-flow.service';
import { BATCH_MFG_MONTHS_BACK, BATCH_VALIDITY_MONTHS, ORDER_DEFAULT_DAYS, ORDER_LEAD_DAYS, ORDER_MAX_DAYS_BACK, ORDER_PO_MONTHS_BACK, OrdersService } from './orders.service';
import { OrdersController, SobController } from './sales.controller';
import { SobService } from './sob.service';

/** Sales (SAP SD): orders received and their sales order bookings, the start of the order flow */
@Module({
  imports: [MastersModule],
  controllers: [OrdersController, SobController],
  providers: [OrdersService, CustomerPosService, SobService, OrderFlowService, OrderFlowHooks, OrderProgressService],
  exports: [OrdersService, CustomerPosService, SobService, OrderFlowService, OrderFlowHooks, OrderProgressService],
})
export class SalesModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry, private readonly settings: SettingsService, private readonly addressUsage: AddressUsageHooks,
    private readonly progress: ProgressQueue, private readonly orderProgress: OrderProgressService,
  ) {}

  onModuleInit(): void {
    // The Orders' and Customer POs' stored dispatch progress (report 2026-12-01 items 17, 19), kept by the progress queue
    this.progress.provide('order', this.orderProgress.orders);
    this.progress.provide('cpo', this.orderProgress.cpos);
    // The client addresses orders deliver to (the client master keeps them on the client)
    this.addressUsage.provide(async (ctx, addressIds) => {
      const rows = await ctx.tx.select({ addressId: ordersReceived.deliveryAddressId, number: documents.number }).from(ordersReceived)
        .innerJoin(documents, eq(documents.id, ordersReceived.id)).where(and(inArray(ordersReceived.deliveryAddressId, addressIds)));
      const out = new Map<string, string[]>();
      for (const r of rows) if (r.addressId) out.set(r.addressId, [...(out.get(r.addressId) ?? []), r.number ?? 'an order']);
      return out;
    });
    this.settings.define({ key: ORDER_MAX_DAYS_BACK, label: 'A new order may be dated this many days back', schema: z.number().int().min(0).max(366), default: 6, scopes: ['tenant', 'company'] });
    // A first delivery promise (as SAP's ATP and Dynamics 365's delivery date control): an order due sooner than this many
    // days from today is completed only with a reason. Empty: no check
    this.settings.define({ key: BATCH_VALIDITY_MONTHS, label: 'Batch validity choices on the order and SOB forms, in months (Custom is always offered too)', schema: z.array(z.number().int().min(1).max(99)).max(12), default: [12, 18, 24, 30, 36], scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: BATCH_MFG_MONTHS_BACK, label: 'How many months back a batch\'s manufacturing month may be on the order and SOB forms', schema: z.number().int().min(0).max(60), default: 3, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: ORDER_DEFAULT_DAYS, label: 'A new order\'s days to deliver when none is given', schema: z.number().int().min(1).max(365), default: 15, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: ORDER_PO_MONTHS_BACK, label: 'A new order\'s PO may be dated this many months back', schema: z.number().int().min(1).max(60), default: 3, scopes: ['tenant', 'company'] });
    this.settings.define({ key: ORDER_LEAD_DAYS, label: 'Standard lead time in days: an order due sooner is completed only with a reason', schema: z.number().int().min(1).max(365).nullable(), default: null, scopes: ['tenant', 'company', 'plant'] });
    // The credit limit is checked when an order is completed; also when a complete order grows, if the factory asks (off: as before)
    this.settings.define({ key: CREDIT_ON_INCREASE, label: 'A complete order whose value grows (Update Quantity, a new rate) is checked against its client\'s credit limit again', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    // Orders received: pending → complete (its SOB made) ⇄ back to pending while its SOB is cancelled; cancelled
    // while nothing made from it is open (a dispatch of it included). Fully dispatched it is closed (dispatch asks),
    // back to complete when a dispatch of it is cancelled or its quantity grows, or by hand with a reason ("Reopen for
    // dispatch", owner decision 2026-10-31). Numbered as the current app (OR-1201)
    this.types.register({
      type: CPO,
      label: 'Customer PO',
      readRights: ['orderreceivedreport_read'],
      numberPattern: 'CPO-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'received',
        closed: ['cancelled'],
        actions: {
          accept: { from: ['received'], to: 'accepted', label: 'accept' },
          cancel: { from: ['received', 'accepted'], to: 'cancelled', label: 'cancel', requiresReason: true },
          // Its Orders move it (report 2026-12-01 item 17; ERPNext Sales Order: To Deliver ⇄ Completed), the system's own;
          // how far it got is per_delivered, not a status
          follow_none: { from: ['completed'], to: 'accepted', label: 'follow its deliveries' },
          follow_all: { from: ['accepted'], to: 'completed', label: 'follow its deliveries' },
          // Closed by hand (ERPNext: Close; its open Orders closed short with it); Re-open opens them and works it out again
          close: { from: ['accepted'], to: 'closed', label: 'close', requiresReason: true },
          reopen: { from: ['closed'], to: 'accepted', label: 're-open', requiresReason: true },
        },
      }),
    });
    this.types.register({
      type: OR,
      label: 'Order',
      readRights: ['orderreceivedreport_read'],
      numberPattern: 'OR-{#}',
      lifecycle: defineLifecycle({
        initial: 'pending',
        closed: ['cancelled', 'closed'],
        actions: {
          complete: { from: ['pending'], to: 'complete', label: 'complete' },
          reopen: { from: ['complete'], to: 'pending', label: 'reopen', requiresNoOpenSuccessors: true },
          cancel: { from: ['pending', 'complete'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
          close: { from: ['complete'], to: 'closed', label: 'close' },
          reopen_dispatch: { from: ['closed'], to: 'complete', label: 'reopen for dispatch', requiresReason: true },
        },
      }),
    });
    // SOBs: pending → complete (its ArtWork made) ⇄ back to pending while nothing made from it is open; cancelled likewise
    this.types.register({
      type: SOB,
      label: 'SOB',
      readRights: ['salesOrderBooking_read'],
      numberPattern: 'SOB-{#}',
      lifecycle: defineLifecycle({
        initial: 'pending',
        closed: ['cancelled'],
        actions: {
          submit: { from: ['pending'], to: 'pending_approval', label: 'submit' },
          approve: { from: ['pending_approval'], to: 'complete', label: 'approve' },
          reject: { from: ['pending_approval'], to: 'pending', label: 'reject', requiresReason: true },
          recall: { from: ['pending_approval'], to: 'pending', label: 'take back' },
          reopen: { from: ['complete'], to: 'pending', label: 'reopen', requiresNoOpenSuccessors: true },
          cancel: { from: ['pending', 'pending_approval', 'complete'], to: 'cancelled', label: 'cancel', requiresReason: true, requiresNoOpenSuccessors: true },
        },
      }),
      // No rule: approved as it is completed, as always. An approval rule of type SOB names who approves
      approval: { submit: 'submit', approve: 'approve', reject: 'reject', defaultSteps: [] },
    });
  }
}
