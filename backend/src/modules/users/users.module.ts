import { Module, OnModuleInit } from '@nestjs/common';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { AuditController } from './audit.controller';
import { stepRight } from './domain/step-rights';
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
  // AuditViewsService: the compatibility layer's Audit Logs routes (src/compat/admin) read it too
  exports: [UsersService, RolesService, DepartmentsService, DesignationsService, AuditViewsService],
})
export class UsersModule implements OnModuleInit {
  constructor(private readonly workflow: WorkflowService) {}

  // An approval rule's steps take rights of the catalogue (both rule routes, core's and the screens')
  onModuleInit(): void {
    this.workflow.useStepRights(stepRight);
  }
}
