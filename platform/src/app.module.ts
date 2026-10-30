import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { Env } from './config/env';
import { CoreModule } from './core/core.module';
import { ArtworkModule } from './modules/artwork/artwork.module';
import { AuthController } from './modules/auth/auth.controller';
import { AuthGuard } from './modules/auth/auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { HealthController } from './modules/health/health.controller';
import { InventoryModule } from './modules/inventory/inventory.module';
import { MastersModule } from './modules/masters/masters.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ProcessStepsModule } from './modules/process-steps/process-steps.module';
import { ProductionModule } from './modules/production/production.module';
import { SalesModule } from './modules/sales/sales.module';
import { TestModeController } from './modules/test-mode/test-mode.controller';

@Module({})
export class AppModule {
  /** The app for these settings (test mode adds the parity control endpoints) */
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.forRoot(env), JwtModule.register({ secret: env.JWT_SECRET }), MastersModule, SalesModule, ArtworkModule, InventoryModule, ProductionModule, ProcessStepsModule, DispatchModule, DashboardModule, NotificationsModule],
      controllers: [HealthController, AuthController, ...(env.TEST_MODE === 'true' ? [TestModeController] : [])],
      providers: [
        AuthService,
        // Every route needs a signed-in user unless it is marked @Public()
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}
