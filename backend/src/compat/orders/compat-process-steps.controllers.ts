import type { Type } from '@nestjs/common';
import { STEP_CONTROLLERS } from './process-steps/compat-process-steps.controller';
import { CompatVendorStockController } from './process-steps/compat-vendor-stock.controller';

/** Phase S3, process steps: printing plate, coating plate, die drawing, foils, emboss, and the vendor attachment link */
export const COMPAT_PROCESS_STEPS_CONTROLLERS: Type[] = [...STEP_CONTROLLERS, CompatVendorStockController];
