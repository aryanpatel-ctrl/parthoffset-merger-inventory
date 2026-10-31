import type { Type } from '@nestjs/common';
import { CompatOrderReceivedController, CompatSobController } from './sales/compat-sales.controller';

/** Phase S3, sales: Order Received and SOB (listed in compat-orders.module.ts) */
export const COMPAT_SALES_CONTROLLERS: Type[] = [CompatOrderReceivedController, CompatSobController];
