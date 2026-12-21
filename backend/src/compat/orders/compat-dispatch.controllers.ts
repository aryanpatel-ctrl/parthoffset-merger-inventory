import type { Type } from '@nestjs/common';
import { CompatDispatchController, CompatShippingLabelController } from './dispatch/compat-dispatch.controller';
import { CompatPackingSlipController } from './dispatch/compat-packing-slip.controller';
import { CompatCoaController } from './dispatch/compat-coa.controller';
import { CompatShipmentController } from './dispatch/compat-shipment.controller';
import { CompatDeliveryTripController, CompatDriverController, CompatVehicleController } from './dispatch/compat-delivery-trip.controller';

/** Phase S3, dispatch: the compat controllers of this area (listed in compat-orders.module.ts) */
export const COMPAT_DISPATCH_CONTROLLERS: Type[] = [CompatDispatchController, CompatShippingLabelController, CompatPackingSlipController, CompatDeliveryTripController, CompatVehicleController, CompatDriverController, CompatShipmentController, CompatCoaController];
