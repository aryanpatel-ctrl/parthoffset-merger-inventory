import type { Type } from '@nestjs/common';
import { CompatDocumentTrailController } from './compat-document-trail.controller';
import { CompatJobSheetController } from './production/compat-production.controller';
import { CompatJobPlanController } from './manufacturing/compat-job-plan.controller';
import { CompatCapaController, CompatScrapController, CompatWipController, CompatDowntimeController, CompatJobWorkController, CompatMaintenanceController } from './manufacturing/compat-job-work.controller';
import { PublicOperatorController } from './manufacturing/public-operator.controller';
import { CompatShopFloorController } from './manufacturing/compat-shop-floor.controller';
import { CompatFgDecisionController } from './manufacturing/compat-fg-decision.controller';
import { CompatWorkOrderController } from './manufacturing/compat-work-order.controller';

/** Production: the Job Sheet, then manufacturing built again step by step (step 1: the Job Plan); listed in compat-orders.module.ts */
import { CompatScanController } from './manufacturing/compat-scan.controller';
export const COMPAT_PRODUCTION_CONTROLLERS: Type[] = [CompatDocumentTrailController, CompatJobSheetController, CompatJobPlanController, CompatWorkOrderController, CompatShopFloorController, CompatJobWorkController, CompatDowntimeController, CompatMaintenanceController, CompatCapaController, CompatScrapController, CompatWipController, CompatScanController, CompatFgDecisionController, PublicOperatorController];
