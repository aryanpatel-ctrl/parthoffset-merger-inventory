import type { Type } from '@nestjs/common';
import { CompatJobCardController, CompatJobFloorController, CompatJobScheduleController, CompatJobSheetController } from './production/compat-production.controller';

/** Phase S3, production: Job Sheet and Job Card (listed in compat-orders.module.ts) */
export const COMPAT_PRODUCTION_CONTROLLERS: Type[] = [CompatJobSheetController, CompatJobCardController, CompatJobScheduleController, CompatJobFloorController];
