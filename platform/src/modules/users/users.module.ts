import { Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditViewsService } from './audit-views.service';
import { DepartmentsService, DesignationsService } from './people-masters.service';
import { PeopleMastersController } from './people-masters.controller';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

/**
 * Users admin: users (with their roles by company / plant, temporary passwords and sessions), roles and the rights
 * the platform checks, departments and designations, and who changed what (the change log, read only)
 */
@Module({
  controllers: [UsersController, RolesController, PeopleMastersController, AuditController],
  providers: [UsersService, RolesService, DepartmentsService, DesignationsService, AuditViewsService],
  exports: [UsersService, RolesService, DepartmentsService, DesignationsService],
})
export class UsersModule {}
