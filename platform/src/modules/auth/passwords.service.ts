import { Injectable, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { hashOf, isSecret, newSecret } from '../../core/links/secrets';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx, DbService } from '../../db/db.service';
import { passwordTokens, tenants, users } from '../../db/schema';
import { AuthService, ClientMeta } from './auth.service';
import { attemptKey } from './domain/lockout';
import { checkNewPassword, HASH_ROUNDS } from './domain/passwords';
import { LockoutService } from './lockout.service';

/**
 * The mailer's events for a password link: a new user's welcome, a forgotten password's reset. Payload { userId,
 * linkPath, expiresAt, validMinutes }: the raw link is only in it, and never a password (owner decision 2026-10-30)
 */
export const USER_WELCOME = 'USER.welcome';
export const USER_PASSWORD_RESET = 'USER.password_reset';
export const RESET_SENT = 'If the account exists, a reset email was sent';
const ACTIVE = 1;
const MAX_TEXT = 1024;

export type LinkPurpose = 'reset' | 'welcome';

/**
 * Where the page that sets the password is (the mailer puts the site's address in front): the current screens' route
 * /admin/resetpassword/:token, the token being <company>.<secret> (lead decision 2026-10-31), so the page sends the
 * company back with the secret
 */
export const resetLinkPath = (tenantCode: string, rawToken: string): string => `/admin/resetpassword/${encodeURIComponent(tenantCode)}.${rawToken}`;

/** A token as the link carries it (<company>.<secret>) or the secret alone (the company sent apart): its parts */
export const resetTokenParts = (token: unknown, company: unknown): { token: unknown; company: unknown } => {
  if (typeof token !== 'string') return { token, company };
  const at = token.lastIndexOf('.');
  if (at <= 0) return { token, company };
  return { token: token.slice(at + 1), company: company ?? decodeURIComponent(token.slice(0, at)) };
};

const plain = (value: unknown, what: string): string => {
  if (typeof value !== 'string' || value.length > MAX_TEXT) throw new DomainError(`${what} must be plain text`, 400);
  return value;
};

/**
 * Passwords: the first-login change of a temporary password, changing your own with the old one, the forgotten
 * password (a one-time link, kept only as its hash; the same answer whether or not the account exists) and the
 * welcome link of a new user. A new password ends every session and password link of the user.
 */
@Injectable()
export class PasswordsService {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly lockout: LockoutService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  hash(password: string): Promise<string> {
    return bcrypt.hash(password, HASH_ROUNDS);
  }

  /** A new password, by the tenant's rules */
  async checked(ctx: Ctx, value: unknown, what?: string): Promise<string> {
    const min = await this.settings.get<number>(ctx, 'auth.password_min_length');
    return checkNewPassword(value, min.value, what);
  }

  /**
   * Saves a password hash: every session and unused password link of the user ends, older tokens stop; a temporary
   * one (set by an administrator) must be changed at the next login
   */
  async save(ctx: Ctx, userId: string, passwordHash: string, opts: { temporary: boolean; reason: string }): Promise<void> {
    await ctx.tx.update(users).set({ passwordHash, mustChangePassword: opts.temporary, passwordChangedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, userId));
    await this.auth.endAllSessions(ctx.tx, userId, 'password changed');
    await this.withdrawLinks(ctx, userId);
    await this.audit.record(ctx, { docType: 'USER', docId: userId, action: 'update', changes: [{ field: 'password', from: null, to: opts.temporary ? 'temporary' : 'changed' }], reason: opts.reason });
  }

  /** Unused password links of the user stop (a newer link, a new password, a deactivation) */
  async withdrawLinks(ctx: Ctx, userId: string): Promise<void> {
    await ctx.tx.update(passwordTokens).set({ withdrawnAt: new Date() })
      .where(and(eq(passwordTokens.userId, userId), isNull(passwordTokens.usedAt), isNull(passwordTokens.withdrawnAt)));
  }

  /**
   * A one-time link to set the password, for the mailer (event USER.welcome or USER.password_reset, with the link and
   * never a password); earlier unused links of the user stop
   */
  async issueLink(ctx: Ctx, user: { id: string }, purpose: LinkPurpose): Promise<{ linkPath: string; expiresAt: Date }> {
    const minutes = purpose === 'reset'
      ? (await this.settings.get<number>(ctx, 'auth.reset_link_valid_minutes')).value
      : (await this.settings.get<number>(ctx, 'auth.welcome_link_valid_hours')).value * 60;
    await this.withdrawLinks(ctx, user.id);
    const secret = newSecret();
    const expiresAt = new Date(Date.now() + minutes * 60000);
    await ctx.tx.insert(passwordTokens).values({ tenantId: ctx.tenantId, userId: user.id, purpose, tokenHash: secret.hash, expiresAt, createdBy: ctx.userId });
    const [tenant] = await ctx.tx.select({ code: tenants.code }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    const linkPath = resetLinkPath(tenant.code, secret.raw);
    await this.outbox.publish(ctx, {
      type: purpose === 'welcome' ? USER_WELCOME : USER_PASSWORD_RESET, docType: 'USER', docId: user.id,
      payload: { userId: user.id, linkPath, expiresAt: expiresAt.toISOString(), validMinutes: minutes },
    });
    return { linkPath, expiresAt };
  }

  /**
   * "Forgot password": a reset link to every active account with the email (the same answer whether or not there is
   * one: no address is ever confirmed); requests counted per IP
   */
  async forgot(input: { email?: unknown; company?: unknown }, meta: ClientMeta = {}): Promise<string> {
    if (input.email === undefined || input.email === null || input.email === '') throw new DomainError('Email is required', 400);
    const email = typeof input.email === 'string' && input.email.length <= 254 ? input.email.trim().toLowerCase() : '';
    if (!email.includes('@')) throw new DomainError('Enter a valid email address', 400);
    const tenant = await this.auth.tenantForLogin(input.company).catch(() => null);
    if (!tenant) return RESET_SENT;
    await this.lockout.hit(tenant.id, 'reset', attemptKey(meta.ip));
    await this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const found = await ctx.tx.select({ id: users.id }).from(users).where(and(sql`lower(${users.email}) = ${email}`, eq(users.status, ACTIVE)));
      for (const u of found) await this.issueLink(ctx, u, 'reset');
    });
    return RESET_SENT;
  }

  /** The password set from a link (reset or welcome): once, before it expires, for an active user */
  async reset(input: { token?: unknown; password?: unknown; company?: unknown }, meta: ClientMeta = {}): Promise<void> {
    if (!input.token || !input.password) throw new DomainError('Token and password are required', 400);
    const parts = resetTokenParts(input.token, input.company);
    if (!isSecret(parts.token)) throw new DomainError('Invalid reset token', 400);
    const token = parts.token;
    const tenant = await this.auth.tenantForLogin(parts.company).catch(() => null);
    if (!tenant) throw new DomainError('Invalid reset token', 400);
    await this.lockout.hit(tenant.id, 'reset', attemptKey(meta.ip));
    await this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const [row] = await ctx.tx.select({
        id: passwordTokens.id, userId: passwordTokens.userId, purpose: passwordTokens.purpose, expiresAt: passwordTokens.expiresAt,
        usedAt: passwordTokens.usedAt, withdrawnAt: passwordTokens.withdrawnAt, status: users.status, passwordHash: users.passwordHash,
      }).from(passwordTokens).innerJoin(users, eq(users.id, passwordTokens.userId)).where(eq(passwordTokens.tokenHash, hashOf(token))).for('update', { of: passwordTokens });
      if (!row || row.usedAt || row.withdrawnAt || row.status !== ACTIVE) throw new DomainError('Invalid reset token', 400);
      if (row.expiresAt <= new Date()) throw new DomainError('Reset token has expired', 400);
      const password = await this.checked(ctx, input.password);
      if (await bcrypt.compare(password, row.passwordHash)) throw new DomainError('New password must be different from the current one', 422);
      await ctx.tx.update(passwordTokens).set({ usedAt: new Date() }).where(eq(passwordTokens.id, row.id));
      await this.save({ ...ctx, userId: row.userId }, row.userId, await this.hash(password), {
        temporary: false, reason: row.purpose === 'welcome' ? 'set from the welcome link' : 'reset from the forgotten-password link',
      });
    });
  }

  /**
   * The first login with a temporary password: the temporary one, then a new one (not the same); a session
   * follows at once, as the current app. Wrong temporary passwords count towards the lock-out.
   */
  async firstLogin(input: { tempToken?: unknown; currentPassword?: unknown; newPassword?: unknown }, meta: ClientMeta = {}) {
    if (!input.tempToken || !input.currentPassword || !input.newPassword) throw new DomainError('All fields are required', 400);
    const current = plain(input.currentPassword, 'Passwords');
    plain(input.newPassword, 'Passwords');
    const { userId, tenantId, tokenVersion } = await this.auth.firstLoginUser(input.tempToken);
    const key = attemptKey(null, userId);
    await this.lockout.assertAllowed(tenantId, 'password', key);
    const user = await this.db.forTenant(tenantId, async (tx) => (await tx.select().from(users).where(eq(users.id, userId)).limit(1))[0]);
    if (!user || user.status !== ACTIVE || user.tokenVersion !== tokenVersion || !user.mustChangePassword) throw new UnauthorizedException('Session expired. Please log in again.');
    if (!(await bcrypt.compare(current, user.passwordHash))) {
      await this.lockout.record(tenantId, 'password', key);
      throw new DomainError('Current password is incorrect', 400);
    }
    return this.db.inContext({ tenantId, userId }, async (ctx) => {
      const password = await this.checked(ctx, input.newPassword);
      if (await bcrypt.compare(password, user.passwordHash)) throw new DomainError('New password must be different from your temporary password', 422);
      await this.save(ctx, userId, await this.hash(password), { temporary: false, reason: 'changed at the first login' });
      const [fresh] = await ctx.tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, userId));
      const session = await this.auth.openSession(ctx.tx, tenantId, fresh, meta);
      return { accessToken: session.accessToken, refreshToken: session.refreshToken as string };
    });
  }

  /** Your own password, with the current one (wrong ones count towards the lock-out); every session ends with it */
  async changeOwn(who: Principal, input: { currentPassword?: unknown; newPassword?: unknown }): Promise<void> {
    if (who.impersonatedBy) throw new DomainError(`You are acting as ${who.name}: their password is theirs to change`, 403);
    if (!input.currentPassword) throw new DomainError('Current password is required', 400);
    const current = plain(input.currentPassword, 'Current password');
    const key = attemptKey(null, who.userId);
    await this.lockout.assertAllowed(who.tenantId, 'password', key);
    const [user] = await this.db.forTenant(who.tenantId, (tx) => tx.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, who.userId)).limit(1));
    if (!user) throw new DomainError('User not found', 404);
    if (!(await bcrypt.compare(current, user.passwordHash))) {
      await this.lockout.record(who.tenantId, 'password', key);
      throw new DomainError('Current password is incorrect', 400);
    }
    await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
      const password = await this.checked(ctx, input.newPassword);
      if (await bcrypt.compare(password, user.passwordHash)) throw new DomainError('New password must be different from the current one', 422);
      await this.save(ctx, who.userId, await this.hash(password), { temporary: false, reason: 'changed by the user' });
    });
  }
}
