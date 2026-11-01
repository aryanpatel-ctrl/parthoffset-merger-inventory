import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { assignmentsOf, userGrants } from '../../core/authz/access.service';
import { ALL, can, Grant, Principal } from '../../core/authz/authz';
import { roleGrants, SUPER_ADMIN_ROLE, withUserRights } from '../../core/authz/grants';
import { DomainError } from '../../core/domain-error';
import { hashOf, newSecret } from '../../core/links/secrets';
import { DbService, Tx } from '../../db/db.service';
import { tenants, users, userSessions } from '../../db/schema';
import { attemptKey } from './domain/lockout';
import { HASH_ROUNDS } from './domain/passwords';
import { LockoutService } from './lockout.service';

export type { Principal } from '../../core/authz/authz';

interface TokenPayload {
  sub: string;
  tid: string;
  tv: number;
  typ: 'access' | 'refresh' | 'first_login';
  // The session (access and refresh tokens)
  sid?: string;
  // A refresh token's secret: the session keeps its hash, and a new one is given at every refresh
  rs?: string;
}

/** Where a request comes from (kept on the session, for the user's list of sessions) */
export interface ClientMeta {
  ip?: string | null;
  userAgent?: string | null;
}

export interface IssuedSession {
  sessionId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
}

const ACTIVE = 1;
const ACCESS_SECONDS = 12 * 3600;
const SESSION_DAYS = 7;
export const IMPERSONATE = 'user_impersonate';
export const SESSION_ENDED = 'Session expired: sign in again';
const IMPERSONATION_ENDED = 'The impersonation has ended: sign in again';
const BAD_LOGIN = 'Invalid user name or password';
/** The current app's words for an inactive account's sign-in (backend session.service.js MESSAGES.inactive) */
export const INACTIVE_ACCOUNT = 'Your account is inactive. Ask the administrator.';
const MAX_TEXT = 1024;

// Checked when the user name is unknown, so the time taken does not tell an unknown name from a wrong password
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= bcrypt.hash('no-such-user-password', HASH_ROUNDS));

const clip = (text: string | null | undefined, max: number) => (text ? text.slice(0, max) : null);

/**
 * Login, sessions and the signed-in user of each request. A login opens a session (one per device): its access
 * tokens name it, so logging out ends them at once; its refresh token is replaced at every refresh, and an old one
 * used again ends the session (someone else has its tokens). A user's token version, raised by logout everywhere,
 * a password change or a deactivation, ends every token issued before.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    @Inject(ENV) private readonly env: Env,
    private readonly lockout: LockoutService,
  ) {}

  /** The customer a login is for: the code it names, or the installation's default */
  async tenantForLogin(company?: unknown): Promise<{ id: string; code: string }> {
    const code = ((typeof company === 'string' && company.trim()) || this.env.DEFAULT_TENANT_CODE || '').trim();
    if (!code) throw new UnauthorizedException('Company is required');
    const [tenant] = await this.db.db.select({ id: tenants.id, code: tenants.code }).from(tenants)
      .where(and(eq(tenants.code, code), eq(tenants.status, ACTIVE))).limit(1);
    if (!tenant) throw new UnauthorizedException(BAD_LOGIN);
    return tenant;
  }

  /**
   * A login: refused while the IP + user name has too many failures (each failure counted); a user with a
   * temporary password gets a short token for the first-login change instead of a session (the current app's flow)
   */
  async login({ userName, password, company }: { userName?: unknown; password?: unknown; company?: unknown }, meta: ClientMeta = {}) {
    if (!userName || !password) throw new UnauthorizedException('User name and password are required');
    if (typeof userName !== 'string' || typeof password !== 'string' || userName.length > MAX_TEXT || password.length > MAX_TEXT) {
      throw new DomainError('User name and password must be plain text', 400);
    }
    const tenant = await this.tenantForLogin(company);
    const key = attemptKey(meta.ip, userName);
    await this.lockout.assertAllowed(tenant.id, 'login', key);
    const found = await this.db.forTenant(tenant.id, async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.userName, userName)).limit(1);
      return u;
    });
    const user = found?.status === ACTIVE ? found : undefined;
    const matches = await bcrypt.compare(password, user?.passwordHash ?? await dummy());
    // An inactive account is told so, whatever the password (lead decision 2026-10-31, as the current app: refused before
    // its password counts, so the answer says nothing about the password); it gets no tokens
    if (found && !user) throw new DomainError(INACTIVE_ACCOUNT, 403);
    // One message for an unknown user and a wrong password: a login never tells which user names exist
    if (!user || !matches) {
      await this.lockout.record(tenant.id, 'login', key);
      throw new UnauthorizedException(BAD_LOGIN);
    }
    if (user.mustChangePassword) {
      const payload: TokenPayload = { sub: user.id, tid: tenant.id, tv: user.tokenVersion, typ: 'first_login' };
      return { requirePasswordChange: true as const, tempToken: await this.jwt.signAsync(payload, { expiresIn: '15m' }) };
    }
    const session = await this.db.forTenant(tenant.id, (tx) => this.openSession(tx, tenant.id, user, meta));
    return { requirePasswordChange: false as const, accessToken: session.accessToken, refreshToken: session.refreshToken as string };
  }

  /**
   * A new session in the caller's transaction, with its tokens. An impersonation (impersonatorId) lives `minutes`
   * and has no refresh token; a login lives 7 days from its last refresh.
   */
  async openSession(tx: Tx, tenantId: string, user: { id: string; tokenVersion: number }, meta: ClientMeta = {}, options: { impersonatorId?: string; minutes?: number } = {}): Promise<IssuedSession> {
    const secret = options.impersonatorId ? null : newSecret();
    const lifeMs = options.minutes ? options.minutes * 60000 : SESSION_DAYS * 86400000;
    const expiresAt = new Date(Date.now() + lifeMs);
    const [row] = await tx.insert(userSessions).values({
      tenantId, userId: user.id, impersonatorId: options.impersonatorId ?? null, refreshHash: secret?.hash ?? null,
      ip: clip(meta.ip, 100), userAgent: clip(meta.userAgent, 300), expiresAt,
    }).returning({ id: userSessions.id });
    const base = { sub: user.id, tid: tenantId, tv: user.tokenVersion, sid: row.id };
    const accessSeconds = Math.min(ACCESS_SECONDS, Math.floor(lifeMs / 1000));
    return {
      sessionId: row.id,
      accessToken: await this.jwt.signAsync({ ...base, typ: 'access' } satisfies TokenPayload, { expiresIn: accessSeconds }),
      refreshToken: secret ? await this.jwt.signAsync({ ...base, typ: 'refresh', rs: secret.raw } satisfies TokenPayload, { expiresIn: `${SESSION_DAYS}d` }) : null,
      expiresAt,
    };
  }

  /** The first-login token's user (the password change it allows), or a refusal */
  async firstLoginUser(token: unknown): Promise<{ userId: string; tenantId: string; tokenVersion: number }> {
    const payload = typeof token === 'string' && token ? await this.jwt.verifyAsync<TokenPayload>(token).catch(() => null) : null;
    if (!payload || payload.typ !== 'first_login') throw new UnauthorizedException('Session expired. Please log in again.');
    return { userId: payload.sub, tenantId: payload.tid, tokenVersion: payload.tv };
  }

  /**
   * A refresh token for new tokens: the session must be live and the token its latest; the secret is replaced (and
   * the session's 7 days start again). An earlier refresh token of the session ends the session: it was copied.
   */
  async refresh(token: unknown, meta: ClientMeta = {}) {
    const payload = typeof token === 'string' && token ? await this.jwt.verifyAsync<TokenPayload>(token).catch(() => null) : null;
    if (!payload || payload.typ !== 'refresh' || !payload.sid || !payload.rs) throw new UnauthorizedException('Invalid token');
    const { sid, rs } = payload;
    const outcome = await this.db.forTenant(payload.tid, async (tx) => {
      const [row] = await tx.select({
        id: userSessions.id, userId: userSessions.userId, refreshHash: userSessions.refreshHash, revokedAt: userSessions.revokedAt, expiresAt: userSessions.expiresAt,
        status: users.status, tokenVersion: users.tokenVersion,
      }).from(userSessions).innerJoin(users, eq(users.id, userSessions.userId)).where(eq(userSessions.id, sid)).for('update', { of: userSessions });
      if (!row || row.userId !== payload.sub || row.revokedAt || row.expiresAt <= new Date() || row.status !== ACTIVE || row.tokenVersion !== payload.tv || !row.refreshHash) return null;
      if (row.refreshHash !== hashOf(rs)) {
        await tx.update(userSessions).set({ revokedAt: new Date(), revokedReason: 'an earlier refresh token was used again' }).where(eq(userSessions.id, row.id));
        return null;
      }
      const secret = newSecret();
      const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000);
      await tx.update(userSessions).set({ refreshHash: secret.hash, lastUsedAt: new Date(), expiresAt, ip: clip(meta.ip, 100), userAgent: clip(meta.userAgent, 300) })
        .where(eq(userSessions.id, row.id));
      const base = { sub: payload.sub, tid: payload.tid, tv: row.tokenVersion, sid: row.id };
      return {
        accessToken: await this.jwt.signAsync({ ...base, typ: 'access' } satisfies TokenPayload, { expiresIn: ACCESS_SECONDS }),
        refreshToken: await this.jwt.signAsync({ ...base, typ: 'refresh', rs: secret.raw } satisfies TokenPayload, { expiresIn: `${SESSION_DAYS}d` }),
      };
    });
    // Refused after the transaction: the ending of a copied session is kept
    if (!outcome) throw new UnauthorizedException(SESSION_ENDED);
    return outcome;
  }

  /** Ends one session of the user (logout; an impersonation ends the same way) */
  async endSession(tx: Tx, userId: string, sessionId: string, reason: string): Promise<boolean> {
    const ended = await tx.update(userSessions).set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(userSessions.id, sessionId), eq(userSessions.userId, userId), isNull(userSessions.revokedAt)))
      .returning({ id: userSessions.id });
    return ended.length > 0;
  }

  /**
   * Ends every session of a user, and the impersonations they run, in the caller's transaction; the token version
   * goes up so no token issued before works (first-login tokens too)
   */
  async endAllSessions(tx: Tx, userId: string, reason: string): Promise<number> {
    const ended = await tx.update(userSessions).set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(or(eq(userSessions.userId, userId), eq(userSessions.impersonatorId, userId)), isNull(userSessions.revokedAt)))
      .returning({ id: userSessions.id });
    await tx.update(users).set({ tokenVersion: sql`${users.tokenVersion} + 1` }).where(eq(users.id, userId));
    return ended.length;
  }

  /** A user's live sessions (newest first), the current one marked */
  async liveSessions(tx: Tx, userId: string, currentId?: string | null) {
    const impersonator = sql<string | null>`(select u.name from users u where u.id = user_sessions.impersonator_id)`;
    const rows = await tx.select({
      id: userSessions.id, createdAt: userSessions.createdAt, lastUsedAt: userSessions.lastUsedAt, expiresAt: userSessions.expiresAt,
      ip: userSessions.ip, userAgent: userSessions.userAgent, impersonatorId: userSessions.impersonatorId, impersonatedBy: impersonator,
    }).from(userSessions)
      .where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt), gt(userSessions.expiresAt, sql`now()`)))
      .orderBy(desc(userSessions.createdAt));
    return rows.map((r) => ({ ...r, current: r.id === currentId }));
  }

  /**
   * The signed-in user behind an access token: active, same token version, its session live, with the grants of
   * their role assignments. An impersonation lasts while the administrator is active and still holds the right.
   */
  async principal(token: string): Promise<Principal> {
    let payload: TokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TokenPayload>(token);
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
    if (payload.typ !== 'access') throw new UnauthorizedException('Invalid token');
    const { sid } = payload;
    if (!sid) throw new UnauthorizedException(SESSION_ENDED);
    const found = await this.db.forTenant(payload.tid, async (tx) => {
      const [row] = await tx.select({
        id: users.id, userName: users.userName, name: users.name, status: users.status, tokenVersion: users.tokenVersion,
        extraPermissions: users.extraPermissions, revokedPermissions: users.revokedPermissions,
        sessionUserId: userSessions.userId, revokedAt: userSessions.revokedAt, expiresAt: userSessions.expiresAt, impersonatorId: userSessions.impersonatorId,
      }).from(users).leftJoin(userSessions, eq(userSessions.id, sid)).where(eq(users.id, payload.sub)).limit(1);
      if (!row) return null;
      const assignments = await assignmentsOf(tx, row.id);
      let impersonator: { id: string; userName: string; name: string; status: number; grants: Grant[] } | null = null;
      if (row.impersonatorId) {
        const [admin] = await tx.select({ id: users.id, userName: users.userName, name: users.name, status: users.status }).from(users).where(eq(users.id, row.impersonatorId)).limit(1);
        if (admin) impersonator = { ...admin, grants: await userGrants(tx, admin.id) };
      }
      return { row, assignments, impersonator };
    });
    const row = found?.row;
    if (!found || !row || row.status !== ACTIVE || row.tokenVersion !== payload.tv) throw new UnauthorizedException(SESSION_ENDED);
    if (row.sessionUserId !== row.id || row.revokedAt || !row.expiresAt || row.expiresAt <= new Date()) throw new UnauthorizedException(SESSION_ENDED);
    const admin = found.impersonator;
    if (row.impersonatorId && (!admin || admin.status !== ACTIVE || !can(admin, IMPERSONATE))) throw new UnauthorizedException(IMPERSONATION_ENDED);
    // The roles' grants, less the user's revoked rights, plus their extra ones (the current app's per-user rights)
    const grants: Grant[] = withUserRights(found.assignments.flatMap((a) => roleGrants({ name: a.roleName, permissions: a.permissions }, a)), row);
    return {
      userId: row.id,
      tenantId: payload.tid,
      userName: row.userName,
      name: row.name,
      roles: [...new Set(found.assignments.map((a) => a.roleName))],
      permissions: [...new Set(grants.map((g) => g.permission).filter((p) => p !== ALL))],
      superAdmin: found.assignments.some((a) => a.roleName === SUPER_ADMIN_ROLE && !a.companyId && !a.plantId),
      grants,
      sessionId: sid,
      impersonatedBy: admin ? { userId: admin.id, userName: admin.userName, name: admin.name } : null,
    };
  }
}
