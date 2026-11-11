import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CompatModule } from './compat/compat.module';
import { Env } from './config/env';
import { CoreModule } from './core/core.module';
import { ArtworkModule } from './modules/artwork/artwork.module';
import { AuthGuard } from './modules/auth/auth.guard';
import { AuthModule } from './modules/auth/auth.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { IntegrationModule } from './integration/integration.module';
import { HealthController } from './modules/health/health.controller';
import { StockModule } from './modules/stock/stock.module';
import { PurchasingModule } from './modules/purchasing/purchasing.module';
import { ReceivingModule } from './modules/receiving/receiving.module';
import { MastersModule } from './modules/masters/masters.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ManufacturingModule } from './modules/manufacturing/manufacturing.module';
import { ProcessStepsModule } from './modules/process-steps/process-steps.module';
import { ProductionModule } from './modules/production/production.module';
import { PlanningModule } from './modules/planning/planning.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SalesModule } from './modules/sales/sales.module';
import { TestModeController } from './modules/test-mode/test-mode.controller';
import { UsersModule } from './modules/users/users.module';

@Module({})
export class AppModule {
  /** The app for these settings (test mode adds the parity control endpoints) */
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        CoreModule.forRoot(env), AuthModule.forRoot(env), UsersModule, MastersModule, SalesModule, ArtworkModule, StockModule, PurchasingModule, ReceivingModule,
        ProductionModule, PlanningModule, ProcessStepsModule, ManufacturingModule, DispatchModule, DashboardModule, NotificationsModule, ReportsModule, IntegrationModule,
        // The current screens' paths and shapes under /compat/admin (src/compat)
        CompatModule,
      ],
      controllers: [HealthController, ...(env.TEST_MODE === 'true' ? [TestModeController] : [])],
      providers: [
        // Every route needs a signed-in user unless it is marked @Public()
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}
