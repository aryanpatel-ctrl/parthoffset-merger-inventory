import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ok } from '../../common/http';
import { ENV, Env } from '../../config/env';
import { EXPORT_PAGING, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, Public, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../../core/authz/data-scope';
import { idOf } from '../../common/fields';
import { ArtworkApprovalService, FeedbackInput } from './artwork-approval.service';
import { ArtworkInput, ArtworkListQuery, ArtworkService, InternalApprovalInput, SendInput } from './artwork.service';
import { mailWords } from './domain/artwork-rules';

/** The current app's rights: artWork_create / _read / _update; cancel is the _delete right; revert its own right */
const RIGHT = 'artWork';
const REVERT = 'artWork_revert';

/** ArtWorks: list, see (versions, links, decisions, reminders, flow), edit the details, send, remind, approve ourselves, withdraw, revert, cancel */
@Controller('admin/art-work')
export class ArtworkController {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly artworks: ArtworkService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Why no email goes from this server (as the outbound service says it), or null */
  private emailOff(): string | null {
    return this.env.MAIL_TRANSPORT === 'disabled' ? 'Email is turned off on this server (MAIL_TRANSPORT=disabled)' : null;
  }

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The document's company / plant must be one the caller may do `permission` for */
  private async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const doc = await this.docs.get(ctx, id);
    assertCan(who, permission, { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
  }

  /** A new ArtWork for a completed SOB whose earlier one was cancelled (an SOB completed makes its first by itself) */
  @Post()
  @RequirePermission(`${RIGHT}_create`)
  async create(@Auth() who: Principal, @Body() body: { sobId?: string }) {
    return ok('ArtWork made', await this.run(who, async (ctx) => {
      const sobId = idOf(body?.sobId, 'SOB');
      await this.owned(ctx, who, sobId, `${RIGHT}_create`);
      return this.artworks.create(ctx, sobId);
    }));
  }

  /**
   * ?q, status (cancelled: the current app's Cancelled Records), fromDate / toDate (made on), clientId, productId,
   * sobId, orderId, plantId; the plants where the caller may read ArtWorks
   */
  @Get()
  @RequirePermission(`${RIGHT}_read`)
  async list(@Auth() who: Principal, @Query() query: ArtworkListQuery) {
    return ok('ArtWorks', await readFor(this.db, who, (ctx) => this.artworks.list(ctx, query, scopeOfAny(who, [`${RIGHT}_read`]), pagingOf(query))));
  }

  /** The list as the current app's ArtWork download (ArtWorkReport.xlsx): the same query, every row */
  @Get('export')
  @RequirePermission(`${RIGHT}_read`)
  async export(@Auth() who: Principal, @Query() query: ArtworkListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.artworks.list(ctx, query, scopeOfAny(who, [`${RIGHT}_read`]), EXPORT_PAGING));
    await sendListExport(res, 'artWork', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission(`${RIGHT}_read`)
  async counts(@Auth() who: Principal, @Query() query: ArtworkListQuery) {
    return ok('ArtWork counts', await readFor(this.db, who, (ctx) => this.artworks.counts(ctx, query || {}, scopeOfAny(who, [`${RIGHT}_read`]))));
  }

  /** The SOB's open ArtWork (null: none) */
  @Get('by-sob/:sobId')
  @RequirePermission(`${RIGHT}_read`)
  async bySob(@Auth() who: Principal, @Param('sobId', ParseUUIDPipe) sobId: string) {
    return ok('ArtWork', await this.run(who, async (ctx) => { await this.owned(ctx, who, sobId, `${RIGHT}_read`); return this.artworks.openOfSob(ctx, sobId); }));
  }

  @Get(':id')
  @RequirePermission(`${RIGHT}_read`)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('ArtWork', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_read`); return this.artworks.get(ctx, id); }));
  }

  @Patch(':id')
  @RequirePermission(`${RIGHT}_update`)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ArtworkInput) {
    return ok('ArtWork updated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_update`); return this.artworks.update(ctx, id, body || {}); }));
  }

  @Post(':id/send-link')
  @RequirePermission(`${RIGHT}_update`)
  async sendLink(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: SendInput) {
    const out = await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_update`); return this.artworks.sendLink(ctx, id, body || {}); });
    return ok(mailWords('Link', out.links, this.emailOff()), out);
  }

  @Post(':id/send-reminder')
  @RequirePermission(`${RIGHT}_update`)
  async sendReminder(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reminderNo?: number }) {
    const out = await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_update`); return this.artworks.sendReminder(ctx, id, body || {}); });
    return ok(mailWords(`Reminder ${out.reminderNo}`, out.links, this.emailOff()), out);
  }

  @Post(':id/approve-internal')
  @RequirePermission(`${RIGHT}_update`)
  async approveInternal(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: InternalApprovalInput) {
    return ok('ArtWork approved', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_update`); return this.artworks.approveInternal(ctx, id, body || {}); }));
  }

  @Post(':id/withdraw')
  @RequirePermission(`${RIGHT}_update`)
  async withdraw(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Link withdrawn', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_update`); return this.artworks.withdraw(ctx, id, body?.reason || ''); }));
  }

  @Post(':id/revert')
  @RequirePermission(REVERT)
  async revert(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Approval reverted', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, REVERT); return this.artworks.revert(ctx, id, body?.reason || ''); }));
  }

  /** A cancelled ArtWork restored (Cancelled Records): its SOB not cancelled, no other open ArtWork of it */
  @Post(':id/restore')
  @RequirePermission(`${RIGHT}_delete`)
  async restore(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('ArtWork restored', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_delete`); return this.artworks.restore(ctx, id, body?.reason); }));
  }

  @Post(':id/cancel')
  @RequirePermission(`${RIGHT}_delete`)
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('ArtWork cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${RIGHT}_delete`); return this.artworks.cancel(ctx, id, body?.reason || ''); }));
  }
}

/** The browser's device id for approval links: one cookie for every link (a reminder's new link keeps the device) */
const DEVICE_COOKIE = 'aw_device';
const DEVICE_HEADER = 'x-device-id';

const presentedDevice = (req: Request): string | null => {
  const header = req.headers[DEVICE_HEADER];
  if (typeof header === 'string' && header) return header.trim();
  const cookie = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${DEVICE_COOKIE}=`));
  if (!cookie) return null;
  try {
    return decodeURIComponent(cookie.slice(DEVICE_COOKIE.length + 1));
  } catch {
    return null;
  }
};

/** The client's approval page (no sign-in: the link is the key) */
/** The page without the ids the screens' layer reads (the tenant, the SOB, the designer): never sent to the client */
const publicOf = <T extends { tenantId?: unknown; sobId?: unknown; designerId?: unknown }>(page: T) => {
  const { tenantId: _t, sobId: _s, designerId: _d, ...rest } = page;
  void _t; void _s; void _d;
  return rest;
};

@Controller('api/public/art-work')
export class PublicArtworkController {
  constructor(private readonly approvals: ArtworkApprovalService) {}

  @Public()
  @Get(':company/:token')
  async view(@Param('company') company: string, @Param('token') token: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { data, deviceId } = await this.approvals.view(company, token, presentedDevice(req), req.headers['user-agent'] ?? null);
    if (deviceId) {
      // Sent with the page's calls from another site too (the approval page is on the website's own address)
      const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.cookie(DEVICE_COOKIE, deviceId, { httpOnly: true, secure, sameSite: secure ? 'none' : 'lax', path: '/api/public/art-work', maxAge: 365 * 864e5 });
      res.setHeader('X-Device-Id', deviceId);
    }
    return ok('ArtWork for approval', { ...publicOf(data), deviceId });
  }

  @Public()
  @Post(':company/:token/decision')
  @HttpCode(200)
  async decide(@Param('company') company: string, @Param('token') token: string, @Req() req: Request, @Body() body: FeedbackInput) {
    return ok('Feedback submitted', publicOf(await this.approvals.decide(company, token, presentedDevice(req), body || {}, req.headers['user-agent'] ?? null)));
  }
}
