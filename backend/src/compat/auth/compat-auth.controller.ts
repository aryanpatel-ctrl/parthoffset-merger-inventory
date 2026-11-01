import { Body, HttpCode, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DbService } from '../../db/db.service';
import { metaOf } from '../../modules/auth/auth.controller';
import { Auth, Public, RequirePermission, SignedIn } from '../../modules/auth/auth.guard';
import { AuthService, IMPERSONATE, Principal } from '../../modules/auth/auth.service';
import { ImpersonationService } from '../../modules/auth/impersonation.service';
import { PasswordsService } from '../../modules/auth/passwords.service';
import { users } from '../../db/schema';
import { CompatController, CompatError, oldOk } from '../compat-http';
import { legacyId, platformId } from '../compat-ids';
import { OldUserService } from './old-user.service';

const MAX_USER_NAME = 254;
const MAX_PASSWORD = 1024;
/**
 * Signing in, as the current app's /admin/auth routes (main:backend/modules/auth/routes/auth.routes.js and
 * controllers/auth.controller.js), on the platform's AuthService / PasswordsService / ImpersonationService:
 *   POST login, first-time-change-password, logout, forgot-password, reset-password, impersonate/:userId,
 *   GET currentUser; and POST refresh (the platform's: the screens never call it, the current app has none).
 * The tokens are the platform's (its sessions per device); the screens keep them in localStorage as before.
 */
@CompatController('auth')
export class CompatAuthController {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly passwords: PasswordsService,
    private readonly impersonation: ImpersonationService,
    private readonly oldUser: OldUserService,
  ) {}

  /** The current app's checks first (its 400 words), then the platform's login */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Req() req: Request, @Body() body: { userName?: unknown; password?: unknown; company?: unknown }) {
    const { userName, password } = body || {};
    if (userName === undefined || userName === null || userName === '') throw new CompatError(400, 'Username is required');
    if (password === undefined || password === null || password === '') throw new CompatError(400, 'Password is required');
    if (typeof userName !== 'string' || !userName.trim() || userName.trim().length > MAX_USER_NAME || typeof password !== 'string' || password.length > MAX_PASSWORD) {
      throw new CompatError(400, 'User name and password must be plain text');
    }
    const result = await this.auth.login({ userName: userName.trim(), password, company: body.company }, metaOf(req));
    if (result.requirePasswordChange) return { status: true, requirePasswordChange: true, tempToken: result.tempToken, message: 'Password change required before continuing' };
    return { accessToken: result.accessToken, refreshToken: result.refreshToken, message: 'Login successful', status: true };
  }

  /** The temporary password changed at the first login: real tokens at once, as the current app */
  @Public()
  @Post('first-time-change-password')
  @HttpCode(200)
  async firstTimeChange(@Req() req: Request, @Body() body: { tempToken?: unknown; currentPassword?: unknown; newPassword?: unknown }) {
    const tokens = await this.passwords.firstLogin(body || {}, metaOf(req));
    return { status: true, message: 'Password updated successfully', ...tokens };
  }

  /** New tokens for a refresh token (the platform's; the refresh token is replaced) */
  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Body() body: { refreshToken?: unknown }) {
    const tokens = await this.auth.refresh(body?.refreshToken, metaOf(req));
    return { ...tokens, message: 'Token refreshed', status: true };
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(200)
  async forgot(@Req() req: Request, @Body() body: { email?: unknown; company?: unknown }) {
    return oldOk(await this.passwords.forgot(body || {}, metaOf(req)));
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  async reset(@Req() req: Request, @Body() body: { token?: unknown; password?: unknown; company?: unknown }) {
    if (body?.password !== undefined && (typeof body.password !== 'string' || body.password.length > MAX_PASSWORD)) throw new CompatError(400, 'Password must be plain text');
    await this.passwords.reset(body || {}, metaOf(req));
    return oldOk('Password updated successfully');
  }

  /** The signed-in user, in the current app's shape (its permission keys) */
  @Get('currentUser')
  @SignedIn()
  async currentUser(@Auth() who: Principal) {
    const user = await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, (ctx) => this.oldUser.build(ctx, who.userId, who));
    return { data: { ...user, impersonatedBy: who.impersonatedBy ? { _id: legacyId(who.impersonatedBy.userId), name: who.impersonatedBy.name } : undefined }, message: 'User found', status: true };
  }

  /**
   * This device's session ends (the current app only cleared its cookies and the browser forgot the tokens; the
   * platform ends the tokens too). Needs a live token: the screens clear their storage whatever the answer.
   */
  @Post('logout')
  @SignedIn()
  @HttpCode(200)
  async logout(@Auth() who: Principal) {
    if (who.sessionId) await this.db.forTenant(who.tenantId, (tx) => this.auth.endSession(tx, who.userId, who.sessionId as string, who.impersonatedBy ? 'impersonation ended' : 'logout'));
    return oldOk('Logged out successfully');
  }

  /** Act as another user: the current app's answer ({ token, user, impersonatedBy }) */
  @Post('impersonate/:userId')
  @RequirePermission(IMPERSONATE)
  @HttpCode(200)
  async impersonate(@Req() req: Request, @Auth() who: Principal, @Param('userId') userId: string, @Body() body: { reason?: unknown }) {
    const target = await this.db.forTenant(who.tenantId, (tx) => platformId(tx, users, userId, 'Target user not found'));
    const started = await this.impersonation.start(who, target, body || {}, metaOf(req));
    const user = await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, (ctx) => this.oldUser.build(ctx, target));
    return {
      status: true,
      message: `Impersonating ${started.user.name}`,
      token: started.token,
      user,
      impersonatedBy: { _id: legacyId(started.impersonatedBy.id), name: started.impersonatedBy.name },
    };
  }
}
