import type { Type } from '@nestjs/common';
import { CompatDispatchController, CompatShippingLabelController } from './dispatch/compat-dispatch.controller';

/** Phase S3, dispatch: the compat controllers of this area (listed in compat-orders.module.ts) */
export const COMPAT_DISPATCH_CONTROLLERS: Type[] = [CompatDispatchController, CompatShippingLabelController];
