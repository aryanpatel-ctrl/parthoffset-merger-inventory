import { Module } from '@nestjs/common';
import { IntegrationModule } from '../../integration/integration.module';
import { ArtworkModule } from '../../modules/artwork/artwork.module';
import { DispatchModule } from '../../modules/dispatch/dispatch.module';
import { StockModule } from '../../modules/stock/stock.module';
import { ManufacturingModule } from '../../modules/manufacturing/manufacturing.module';
import { MastersModule } from '../../modules/masters/masters.module';
import { ProcessStepsModule } from '../../modules/process-steps/process-steps.module';
import { ProductionModule } from '../../modules/production/production.module';
import { ReportsModule } from '../../modules/reports/reports.module';
import { SalesModule } from '../../modules/sales/sales.module';
import { UsersModule } from '../../modules/users/users.module';
import { COMPAT_ARTWORK_CONTROLLERS } from './compat-artwork.controllers';
import { COMPAT_DISPATCH_CONTROLLERS } from './compat-dispatch.controllers';
import { COMPAT_MASTERS_CONTROLLERS } from './compat-masters.controllers';
import { COMPAT_PROCESS_STEPS_CONTROLLERS } from './compat-process-steps.controllers';
import { COMPAT_PRODUCTION_CONTROLLERS } from './compat-production.controllers';
import { COMPAT_SALES_CONTROLLERS } from './compat-sales.controllers';

/**
 * Phase S3, orders and production: the current screens' masters (paper types, categories, order modes, clients,
 * products, production options, machines, tools, the GST lookup), Order Received, SOB (Update Quantity), ArtWork (its
 * links and the client's public approval page), Job Sheet, Job Card, the five process steps (and the vendor's
 * attachment link), dispatch and shipping labels, on the platform's services. Rules: compat.module.ts; routes:
 * docs/compat-routes.md; shared access helpers: orders-shared.ts.
 */
@Module({
  imports: [IntegrationModule, UsersModule, MastersModule, SalesModule, ArtworkModule, StockModule, ProductionModule, ProcessStepsModule, ManufacturingModule, DispatchModule, ReportsModule],
  controllers: [
    ...COMPAT_MASTERS_CONTROLLERS, ...COMPAT_SALES_CONTROLLERS, ...COMPAT_ARTWORK_CONTROLLERS, ...COMPAT_PRODUCTION_CONTROLLERS,
    ...COMPAT_PROCESS_STEPS_CONTROLLERS, ...COMPAT_DISPATCH_CONTROLLERS,
  ],
})
export class CompatOrdersModule {}
