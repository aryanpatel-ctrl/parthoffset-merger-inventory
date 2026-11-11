import { Module } from '@nestjs/common';
import { ArtworkModule } from '../../modules/artwork/artwork.module';
import { DashboardModule } from '../../modules/dashboard/dashboard.module';
import { ProcessStepsModule } from '../../modules/process-steps/process-steps.module';
import { ProductionModule } from '../../modules/production/production.module';
import { ReportsModule } from '../../modules/reports/reports.module';
import { SalesModule } from '../../modules/sales/sales.module';
import { UsersModule } from '../../modules/users/users.module';
import { CompatAuthModule } from '../auth/compat-auth.module';
import { CompatAuditController } from './compat-audit.controller';
import { CompatDashboardController } from './compat-dashboard.controller';
import { CompatOtherController } from './compat-other.controller';
import { CompatUploadController } from './compat-upload.controller';
import { IntegrationModule } from '../../integration/integration.module';
import { CompatDepartmentsController, CompatDesignationsController, CompatPermissionsController } from './compat-people.controller';
import { CompatCustomerPosController } from './compat-customer-pos.controller';
import { CompatReportsController } from './compat-reports.controller';
import { CompatRolesController, CompatUsersController } from './compat-users.controller';

/** Phase S4: users and roles, the rights list, departments, designations, audit logs, the dashboard, reports and their downloads */
@Module({
  imports: [CompatAuthModule, IntegrationModule, UsersModule, DashboardModule, ReportsModule, SalesModule, ArtworkModule, ProductionModule, ProcessStepsModule],
  controllers: [
    CompatUsersController, CompatRolesController, CompatPermissionsController, CompatDepartmentsController, CompatDesignationsController,
    CompatAuditController, CompatDashboardController, CompatReportsController, CompatCustomerPosController, CompatOtherController, CompatUploadController,
  ],
})
export class CompatAdminModule {}
