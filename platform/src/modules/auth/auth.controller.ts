import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ok } from '../../common/http';
import { DomainError } from '../../core/domain-error';
import { DbService } from '../../db/db.service';
import { Auth, Public, RequirePermission, SignedIn } from './auth.guard';
import { AuthService, ClientMeta, IMPERSONATE, Principal } from './auth.service';
import { ImpersonationService } from './impersonation.service';
import { PasswordsService } from './passwords.service';

/** Where the request comes from (kept on the session) */
export const metaOf = (req: Request): ClientMeta => ({ ip: req.ip ?? null, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null });

/**
 * Signing in and out. The answers of login, first-login change, refresh and impersonation carry their tokens at the
 * top level, as the current app's (the frontend reads them there); the rest use the usual envelope.
 */
@Controller('admin/auth')
export class AuthController {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly passwords: PasswordsService,
    private readonly impersonation: ImpersonationService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Req() req: Request, @Body() body: { userName?: unknown; password?: unknown; company?: unknown }) {
    const result = await this.auth.login(body || {}, metaOf(req));
    if (result.requirePasswordChange) return { status: true, requirePasswordChange: true, tempToken: result.tempToken, message: 'Password change required before continuing' };
    return { accessToken: result.accessToken, refreshToken: result.refreshToken, message: 'Login successful', status: true };
  }

  /** A temporary password changed at the first login (the token of the login's answer): signed in at once */
  @Public()
  @Post('first-time-change-password')
  @HttpCode(200)
  async firstTimeChange(@Req() req: Request, @Body() body: { tempToken?: unknown; currentPassword?: unknown; newPassword?: unknown }) {
    const tokens = await this.passwords.firstLogin(body || {}, metaOf(req));
    return { status: true, message: 'Password updated successfully', ...tokens };
  }

  /** New tokens for a refresh token (the refresh token is replaced: keep the new one) */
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
    return ok(await this.passwords.forgot(body || {}, metaOf(req)));
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  async reset(@Req() req: Request, @Body() body: { token?: unknown; password?: unknown; company?: unknown }) {
    await this.passwords.reset(body || {}, metaOf(req));
    return ok('Password updated successfully');
  }

  @Get('me')
  @SignedIn()
  me(@Auth() who: Principal) {
    return ok('Current user', {
      id: who.userId, userName: who.userName, name: who.name, roles: who.roles, permissions: who.permissions, superAdmin: who.superAdmin, impersonatedBy: who.impersonatedBy ?? null,
    });
  }

  /** This device's session ends (its access and refresh tokens); an impersonation ends the same way */
  @Post('logout')
  @SignedIn()
  @HttpCode(200)
  async logout(@Auth() who: Principal) {
    if (who.sessionId) await this.db.forTenant(who.tenantId, (tx) => this.auth.endSession(tx, who.userId, who.sessionId as string, who.impersonatedBy ? 'impersonation ended' : 'logout'));
    return ok('Logged out successfully');
  }

  /** Every session of yours ends, on every device */
  @Post('logout-everywhere')
  @SignedIn()
  @HttpCode(200)
  async logoutEverywhere(@Auth() who: Principal) {
    if (who.impersonatedBy) throw new DomainError(`You are acting as ${who.name}: log out to end that, their sessions are theirs`, 403);
    const ended = await this.db.forTenant(who.tenantId, (tx) => this.auth.endAllSessions(tx, who.userId, 'logout everywhere'));
    return ok('Signed out everywhere', { ended });
  }

  @Get('sessions')
  @SignedIn()
  async sessions(@Auth() who: Principal) {
    return ok('Your sessions', await this.db.forTenant(who.tenantId, (tx) => this.auth.liveSessions(tx, who.userId, who.sessionId)));
  }

  @Delete('sessions/:id')
  @SignedIn()
  async endSession(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const ended = await this.db.forTenant(who.tenantId, (tx) => this.auth.endSession(tx, who.userId, id, 'ended by the user'));
    if (!ended) throw new DomainError('Session not found', 404);
    return ok('Session ended');
  }

  @Post('change-password')
  @SignedIn()
  @HttpCode(200)
  async changePassword(@Auth() who: Principal, @Body() body: { currentPassword?: unknown; newPassword?: unknown }) {
    await this.passwords.changeOwn(who, body || {});
    return ok('Password changed successfully: sign in again with the new one');
  }

  /** Act as another user (the current app's impersonation; its answer shape) */
  @Post('impersonate/:userId')
  @RequirePermission(IMPERSONATE)
  @HttpCode(200)
  async impersonate(@Req() req: Request, @Auth() who: Principal, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: { reason?: unknown }) {
    const started = await this.impersonation.start(who, userId, body || {}, metaOf(req));
    return { status: true, message: `Impersonating ${started.user.name}`, ...started };
  }
}
