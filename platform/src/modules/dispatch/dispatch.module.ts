import { Module, OnModuleInit } from '@nestjs/common';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { ProductionModule } from '../production/production.module';
import { OrderFlowHooks } from '../sales/order-flow-hooks';
import { SalesModule } from '../sales/sales.module';
import { DispatchController, ShippingLabelController } from './dispatch.controller';
import { DispatchService, DSP } from './dispatch.service';
import { ShippingLabelService } from './shipping-label.service';

/**
 * Dispatch (SAP SD shipping: outbound delivery and goods issue): dispatches against orders (order → dispatch in the
 * document flow), closing an order once fully dispatched (sales closes it), and the shipping labels printed for the
 * shippers. Takes part in the order flow through the sales hook (an order's quantity never below what went). No
 * finished goods stock: the current app keeps none, so nothing is posted to the stock ledger.
 */
@Module({
  imports: [SalesModule, ProductionModule],
  controllers: [DispatchController, ShippingLabelController],
  providers: [DispatchService, ShippingLabelService],
  exports: [DispatchService, ShippingLabelService],
})
export class DispatchModule implements OnModuleInit {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly orderFlow: OrderFlowHooks,
    private readonly dispatches: DispatchService,
  ) {}

  onModuleInit(): void {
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
  }
}
