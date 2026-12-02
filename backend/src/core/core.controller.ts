import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ok } from '../common/http';
import { Ctx, DbService } from '../db/db.service';
import { Auth, RequirePermission, RightInService, SignedIn } from '../modules/auth/auth.guard';
import { Principal } from '../modules/auth/auth.service';
import { AuditService } from './audit/audit.service';
import { assertHoldsAt } from './authz/grants';
import { TimelineService } from './audit/timeline.service';
import { DocumentService } from './documents/documents.service';
import { DomainError } from './domain-error';
import { EventMonitorService } from './events/event-monitor.service';
import { OrgService } from './org/org.service';
import { FORM_SETTINGS, isFormSetting } from './settings/form-settings';
import { SettingsService } from './settings/settings.service';

type SettingScope = { companyId?: string; plantId?: string };

/**
 * The core's own endpoints: organisation structure, a document's flow and history, settings. Rights: the structure for
 * anyone signed in (the current app's location dropdown, every form picks a plant from it); a document's flow and
 * history for its readers (its type's read rights, DocumentType.readRights), every record's history with audit_read
 * for the whole tenant; settings read with settings_read (the current app's GET /inventory/settings/:key,
 * inventorySettings_read) and changed with settings_manage for the level changed (all companies: for the whole
 * tenant; the organisation's changes with org_manage where they reach, OrgService.assertManage); the forms' own settings (FORM_SETTINGS) read by anyone
 * signed in (owner decision 2026-10-31, as the current app's GST, approval-rule and option lists).
 */
@Controller('admin')
export class CoreController {
  constructor(
    private readonly db: DbService,
    private readonly org: OrgService,
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly events: EventMonitorService,
    private readonly timelines: TimelineService,
  ) {}

  /** The event monitor: how many events failed, are being retried or wait too long, and the oldest still waiting */
  @Get('events/summary')
  @RequirePermission('event_read')
  async eventSummary(@Auth() who: Principal) {
    return ok('Event queue', await this.run(who, (ctx) => this.events.summary(ctx)));
  }

  /** The events of one view (?view=failed | retrying | stuck | done, ?type=), with their last error */
  @Get('events')
  @RequirePermission('event_read')
  async eventList(@Auth() who: Principal, @Query() query: { view?: string; type?: string; page?: string; limit?: string }) {
    return ok('Events', await this.run(who, (ctx) => this.events.list(ctx, query)));
  }

  /** A failed event sent again */
  @Post('events/:id/retry')
  @RequirePermission('event_retry')
  async eventRetry(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Event queued again', await this.run(who, (ctx) => this.events.retry(ctx, id, body?.reason)));
  }

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('org/structure')
  @SignedIn()
  async structure(@Auth() who: Principal) {
    return ok('Organisation structure', await this.run(who, (ctx) => this.org.structure(ctx)));
  }

  @Post('org/companies')
  @RequirePermission('org_manage')
  async createCompany(@Auth() who: Principal, @Body() body: { code: string; name: string; legalName?: string; gstin?: string; timeZone?: string; fyStartMonth?: number }) {
    return ok('Company created', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who); return this.org.createCompany(ctx, body); }));
  }

  @Post('org/plants')
  @RequirePermission('org_manage')
  async createPlant(@Auth() who: Principal, @Body() body: { companyId: string; code: string; name: string; address?: string }) {
    return ok('Plant created', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who, { companyId: body?.companyId }); return this.org.createPlant(ctx, body); }));
  }

  @Post('org/storage-locations')
  @RequirePermission('org_manage')
  async createStorageLocation(@Auth() who: Principal, @Body() body: { plantId: string; code: string; name: string; kind?: string; parentId?: string | null; isGroup?: boolean }) {
    return ok('Storage location created', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who, { plantId: body?.plantId }); return this.org.createStorageLocation(ctx, body); }));
  }

  @Patch('org/companies/:id')
  @RequirePermission('org_manage')
  async updateCompany(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { name?: string; legalName?: string | null; gstin?: string | null; timeZone?: string }) {
    return ok('Company updated', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who, { companyId: id }); return this.org.updateCompany(ctx, id, body || {}); }));
  }

  @Patch('org/plants/:id')
  @RequirePermission('org_manage')
  async updatePlant(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { name?: string; address?: string | null }) {
    return ok('Plant updated', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who, { plantId: id }); return this.org.updatePlant(ctx, id, body || {}); }));
  }

  @Post('org/plants/:id/status')
  @RequirePermission('org_manage')
  async plantStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status?: unknown; reason?: string }) {
    return ok('Plant status changed', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who, { plantId: id }); return this.org.setPlantStatus(ctx, id, body?.status, body?.reason); }));
  }

  @Patch('org/storage-locations/:id')
  @RequirePermission('org_manage')
  async updateStorageLocation(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { name?: string; parentId?: string | null; isGroup?: boolean }) {
    return ok('Storage location updated', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who, { storageLocationId: id }); return this.org.updateStorageLocation(ctx, id, body || {}); }));
  }

  @Post('org/storage-locations/:id/status')
  @RequirePermission('org_manage')
  async storageLocationStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status?: unknown; reason?: string }) {
    return ok('Storage location status changed', await this.run(who, async (ctx) => { await this.org.assertManage(ctx, who, { storageLocationId: id }); return this.org.setStorageLocationStatus(ctx, id, body?.status, body?.reason); }));
  }

  /**
   * Where a document came from and what was made from it (document flow), for its readers: its type's read rights for
   * its company and plant (as the current app's MR connections, read with the MR's read rights); audit_read for the
   * whole tenant opens any document's (owner decision 2026-10-31)
   */
  @Get('documents/:id/flow')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights), or audit_read for the whole tenant")
  async flow(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => {
      const document = await this.docs.get(ctx, id);
      await this.docs.assertFlowRead(ctx, who, document);
      return { document, flow: await this.docs.flow(ctx, id) };
    }));
  }

  /**
   * Who changed what on a document or record, when and why (SAP: the change documents, from the document's display).
   * A business document's readers read its history (its type's read rights for its company and plant, owner decision
   * 2026-10-30: a reader of an MR sees the MR's history, not one of another plant); a master's readers its own (its
   * screen's read right, held anywhere: a client's with client_read, owner decision 2026-10-31); a batch's and a
   * reorder level's stock_read, a shipping label's shippingLabel_read, for its company or plant (owner decision
   * 2026-10-31); audit_read for the whole tenant reads every record's, a user's or a role's too (they have no readers
   * of their own here). The Audit Logs screen's view of one document: GET /admin/audit/documents/:id (deletelogs_read).
   */
  @Get('documents/:id/changes')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights), a master's or record's read right (registerRecord: a batch's stock_read there …), or audit_read for the whole tenant")
  async changes(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Change history', await this.run(who, async (ctx) => {
      await this.docs.assertHistoryRead(ctx, who, id, 'see the change history of');
      return this.audit.history(ctx, id);
    }));
  }

  /**
   * A document's timeline (Frappe: the form timeline): its changes field by field and line by line, its steps with
   * their reasons, its events, comments, messages sent, files attached and the documents made from it, newest first.
   * Read, and commented on, with its history rights (as /changes)
   */
  @Get('documents/:id/timeline')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights), a master's or record's read right, or audit_read for the whole tenant")
  async timeline(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Timeline', await this.run(who, async (ctx) => {
      await this.docs.assertHistoryRead(ctx, who, id, 'see the timeline of');
      return this.timelines.of(ctx, id);
    }));
  }

  /** A comment on a document or record: { body } */
  @Post('documents/:id/comments')
  @HttpCode(201)
  @RightInService("the document's history read rights (as its timeline)")
  async comment(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { body?: unknown } | undefined) {
    return ok('Comment added', await this.run(who, async (ctx) => {
      await this.docs.assertHistoryRead(ctx, who, id, 'comment on');
      return this.timelines.comment(ctx, id, body?.body);
    }));
  }

  /** Its writer removes a comment */
  @Delete('documents/:id/comments/:commentId')
  @RightInService("the comment's writer, who reads the document's history")
  async removeComment(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('commentId', ParseUUIDPipe) commentId: string) {
    return ok('Comment removed', await this.run(who, async (ctx) => {
      await this.docs.assertHistoryRead(ctx, who, id, 'comment on');
      return this.timelines.removeComment(ctx, id, commentId);
    }));
  }

  /**
   * The forms' own settings, all of them, for a company or plant (?companyId &plantId): { key: { value, from } }. Anyone
   * signed in, as the current app's GET /inventory/settings/gst, /approval-rules and /enums (form-settings.ts)
   */
  @Get('form-settings')
  @SignedIn()
  async formSettings(@Auth() who: Principal, @Query() query: SettingScope) {
    const scope = { companyId: query?.companyId, plantId: query?.plantId };
    return ok('Form settings', await this.run(who, async (ctx) => {
      const out: Record<string, { value: unknown; from: string }> = {};
      // One after the other: the reads share the request's transaction (one connection)
      for (const key of FORM_SETTINGS) out[key] = await this.settings.get(ctx, key, scope);
      return out;
    }));
  }

  /** One of the forms' own settings (the answer of GET /admin/settings/:key); any other setting is not found here */
  @Get('form-settings/:key')
  @SignedIn()
  async formSetting(@Auth() who: Principal, @Param('key') key: string, @Query() query: SettingScope) {
    if (!isFormSetting(key)) throw new DomainError(`${key} is not one of the forms' settings: reading it needs the right settings_read (GET /admin/settings/${key})`, 404);
    return ok('Setting', await this.run(who, (ctx) => this.settings.get(ctx, key, { companyId: query?.companyId, plantId: query?.plantId })));
  }

  /** Any setting, for a company or plant: settings_read (the forms' own: GET /admin/form-settings, anyone signed in) */
  @Get('settings/:key')
  @RequirePermission('settings_read')
  async getSetting(@Auth() who: Principal, @Param('key') key: string, @Query('companyId') companyId?: string, @Query('plantId') plantId?: string) {
    return ok('Setting', await this.run(who, (ctx) => this.settings.get(ctx, key, { companyId, plantId })));
  }

  @Put('settings/:key')
  @RequirePermission('settings_manage')
  async setSetting(@Auth() who: Principal, @Param('key') key: string, @Body() body: { value: unknown; companyId?: string; plantId?: string }) {
    const asked = { companyId: body?.companyId, plantId: body?.plantId };
    return ok('Setting saved', await this.run(who, async (ctx) => {
      // The right for the level changed: a value for all companies needs it for the whole tenant
      assertHoldsAt(who, 'settings_manage', await this.settings.scopeOf(ctx, asked), 'change this setting');
      await this.settings.set(ctx, key, body?.value, asked);
      return this.settings.get(ctx, key, asked);
    }));
  }
}
