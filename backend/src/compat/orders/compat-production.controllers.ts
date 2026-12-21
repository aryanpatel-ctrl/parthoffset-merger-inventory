import type { Type } from '@nestjs/common';
import { CompatDocumentTrailController } from './compat-document-trail.controller';
import { CompatProductionJobsController } from './production/compat-production-jobs.controller';
import { CompatProductionPlanningController } from './production/compat-production-planning.controller';
import { CompatOperationCardsController } from './production/compat-operation-cards.controller';
import { CompatFgQualityController } from './production/compat-fg-quality.controller';
import { CompatDowntimeController } from './production/compat-downtime.controller';
import { CompatManufacturingReportsController } from './production/compat-manufacturing-reports.controller';
import { CompatMachinePlanningController } from './production/compat-machine-planning.controller';
import { CompatProcessQualityController } from './production/compat-process-quality.controller';
import { CompatQcCheckListsController } from './production/compat-qc-check-lists.controller';
import { CompatWipTransfersController } from './production/compat-wip-transfers.controller';
import { CompatMachineScreenController } from './production/compat-machine-screen.controller';
import { CompatJobWorkController } from './production/compat-job-work.controller';
import { CompatSubcontractingOrderController, CompatSubcontractingReceiptController } from './production/compat-subcontracting.controller';
import { CompatRejectionNotesController } from './production/compat-rejection-notes.controller';
import { CompatLossClaimsController } from './production/compat-loss-claims.controller';
import { CompatFgPacksController } from './production/compat-fg-packs.controller';
import { CompatScrapController } from './production/compat-scrap.controller';
import { CompatFgStockController } from './production/compat-fg-stock.controller';
import { CompatJobCardController, CompatJobSheetController } from './production/compat-production.controller';

/** Phase S3, production: Job Sheet and Job Card (listed in compat-orders.module.ts) */
export const COMPAT_PRODUCTION_CONTROLLERS: Type[] = [CompatDocumentTrailController, CompatJobSheetController, CompatJobCardController, CompatProductionPlanningController, CompatProductionJobsController, CompatOperationCardsController, CompatFgQualityController, CompatDowntimeController, CompatManufacturingReportsController, CompatMachinePlanningController, CompatMachineScreenController, CompatJobWorkController, CompatSubcontractingOrderController, CompatSubcontractingReceiptController, CompatRejectionNotesController, CompatLossClaimsController, CompatFgPacksController, CompatScrapController, CompatFgStockController, CompatQcCheckListsController, CompatProcessQualityController, CompatWipTransfersController];
