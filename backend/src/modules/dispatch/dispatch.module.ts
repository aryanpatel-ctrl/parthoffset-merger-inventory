import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { SettingsService } from '../../core/settings/settings.service';
import { sql } from 'drizzle-orm';
import { can } from '../../core/authz/authz';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { ProductionModule } from '../production/production.module';
import { OrderFlowHooks } from '../sales/order-flow-hooks';
import { SalesModule } from '../sales/sales.module';
import { StockModule } from '../stock/stock.module';
import { DispatchController, ShippingLabelController } from './dispatch.controller';
import { DispatchService, DSP, OVER_DELIVERY_PCT } from './dispatch.service';
import { SHIPPING_LABEL, ShippingLabelService } from './shipping-label.service';

/**
 * Dispatch (SAP SD shipping: outbound delivery and goods issue): dispatches against orders (order → dispatch in the
 * document flow), closing an order once fully dispatched (sales closes it), and the shipping labels printed for the
 * shippers. Takes part in the order flow through the sales hook (an order's quantity never below what went). A
 * dispatch takes its pieces out of the finished goods store (manufacturing F7: a delivery on the stock ledger).
 */
@Module({
  imports: [SalesModule, ProductionModule, StockModule],
  controllers: [DispatchController, ShippingLabelController],
  providers: [DispatchService, ShippingLabelService],
  exports: [DispatchService, ShippingLabelService],
})
export class DispatchModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly orderFlow: OrderFlowHooks,
    private readonly dispatches: DispatchService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.settings.define({ key: OVER_DELIVERY_PCT, label: 'Over-delivery allowance: a dispatch may go at most this % above what was ordered (empty: up to what was produced)', schema: z.number().min(0).max(1000).nullable(), default: null, scopes: ['tenant', 'company', 'plant'] });
    // Dispatches: draft (edited) → dispatched (counts against its orders) → cancelled with a reason. A dispatched one
    // stays open in the flow: its order can't be cancelled or reopened while it stands
    this.types.register({
      type: DSP,
      label: 'Dispatch',
      readRights: ['dispatch_read'],
      numberPattern: 'DSP-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'draft',
        closed: ['cancelled'],
        actions: {
          dispatch: { from: ['draft'], to: 'dispatched', label: 'dispatch' },
          cancel: { from: ['draft', 'dispatched'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
    this.orderFlow.onQuantityChanged((ctx, change) => this.dispatches.followQuantity(ctx, change));
    // A shipping label's history for its readers (owner decision 2026-10-31): shippingLabel_read for its company and
    // plant, as its own screen (GET /admin/shipping-label/:id), deleted ones too
    this.types.registerRecord({
      type: SHIPPING_LABEL, label: 'Shipping label', readRights: ['shippingLabel_read'],
      canRead: async (ctx, who, id) => {
        const res = await ctx.tx.execute<{ company_id: string; plant_id: string }>(sql`select company_id, plant_id from shipping_labels where id = ${id}`);
        const label = res.rows[0];
        return !!label && can(who, 'shippingLabel_read', { companyId: label.company_id, plantId: label.plant_id });
      },
    });
  }
}
