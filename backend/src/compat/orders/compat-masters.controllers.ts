import type { Type } from '@nestjs/common';
import { MASTER_CONTROLLERS } from './masters/compat-masters.controller';
import { CompatProcessMasterController } from './masters/compat-process-master.controller';
import { CompatQcInstrumentsController } from './masters/compat-qc-instruments.controller';
import { CompatQcCheckListsController } from './masters/compat-qc-check-lists.controller';
import { CompatMasterCheckController } from './masters/compat-master-check.controller';

/** Phase S3, masters: paper types, categories, order modes, clients, products, production options, machines, tools, the GST lookup */
export const COMPAT_MASTERS_CONTROLLERS: Type[] = [...MASTER_CONTROLLERS, CompatProcessMasterController, CompatMasterCheckController, CompatQcCheckListsController, CompatQcInstrumentsController];
