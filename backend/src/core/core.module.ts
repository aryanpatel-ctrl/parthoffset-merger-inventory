import { DynamicModule, Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ENV, Env } from '../config/env';
import { DbService } from '../db/db.service';
import { AuditService } from './audit/audit.service';
import { TimelineService } from './audit/timeline.service';
import { AccessService } from './authz/access.service';
import { CoreController } from './core.controller';
import { DocumentTypeRegistry } from './documents/document-types';
import { DocumentService } from './documents/documents.service';
import { EventDispatcher } from './events/event-dispatcher';
import { EventMonitorService } from './events/event-monitor.service';
import { OutboxService } from './events/outbox.service';
import { NumberingService } from './numbering/numbering.service';
import { OrgService } from './org/org.service';
import { ProgressQueue } from './progress/progress-queue.service';
import { ScanRecordsService } from './records/scan-records.service';
import { ScannersService } from './records/scanners.service';
import { RequestKeys } from './request/request-keys';
import { SettingsService } from './settings/settings.service';
import { WorkflowController } from './workflow/workflow.controller';
import { WorkflowService } from './workflow/workflow.service';

const SERVICES = [ScannersService, DbService, DocumentTypeRegistry, NumberingService, AuditService, OutboxService, EventDispatcher, EventMonitorService, DocumentService, SettingsService, OrgService, AccessService, WorkflowService, TimelineService, ProgressQueue, ScanRecordsService];

/**
 * The core every business module builds on: database access, organisation levels, number ranges, the document
 * registry / lifecycle / flow, change documents, business events, settings, role assignments by organisation level
 * and approvals. Global: modules inject its services.
 */
@Global()
@Module({})
export class CoreModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: CoreModule,
      controllers: [CoreController, WorkflowController],
      providers: [{ provide: ENV, useValue: env }, ...SERVICES, { provide: APP_INTERCEPTOR, useClass: RequestKeys }],
      exports: [ENV, ...SERVICES],
    };
  }
}
