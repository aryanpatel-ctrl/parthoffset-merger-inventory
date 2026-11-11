import type { Type } from '@nestjs/common';
import { CompatDocumentTrailController } from './compat-document-trail.controller';
import { CompatGangJobsController } from './production/compat-gang-jobs.controller';
import { CompatMaterialRulesController } from './production/compat-material-rules.controller';
import { CompatJobCardController, CompatJobFloorController, CompatJobScheduleController, CompatJobSheetController } from './production/compat-production.controller';

/** Phase S3, production: Job Sheet and Job Card (listed in compat-orders.module.ts) */
export const COMPAT_PRODUCTION_CONTROLLERS: Type[] = [CompatDocumentTrailController, CompatGangJobsController, CompatJobSheetController, CompatJobCardController, CompatJobScheduleController, CompatJobFloorController, CompatMaterialRulesController];
