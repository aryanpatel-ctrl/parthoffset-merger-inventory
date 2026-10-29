import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { and, eq, inArray } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { DbService, Tx } from '../../db/db.service';
import { roles, tenants, userRoles, users } from '../../db/schema';

/** Who is calling: set on every signed-in request by the AuthGuard */
export interface Principal {
  userId: string;
  tenantId: string;
  userName: string;
  name: string;
  roles: string[];
  permissions: string[];
  /** The role named exactly "Super Admin" holds every permission (as in the current app) */
  superAdmin: boolean;
}

interface TokenPayload {
  sub: string;
  tid: string;
  tv: number;
  typ: 'access' | 'refresh';
}

const ACTIVE = 1;

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The company a login is for: the code it names, or the installation's default company */
  async tenantForLogin(company?: string): Promise<{ id: string; code: string }> {
    const code = (company || this.env.DEFAULT_TENANT_CODE || '').trim();
    if (!code) throw new UnauthorizedException('Company is required');
    const [tenant] = await this.db.db.select({ id: tenants.id, code: tenants.code }).from(tenants)
      .where(and(eq(tenants.code, code), eq(tenants.status, ACTIVE))).limit(1);
    if (!tenant) throw new UnauthorizedException('Invalid user name or password');
    return tenant;
  }

  async login({ userName, password, company }: { userName?: string; password?: string; company?: string }) {
    if (!userName || !password) throw new UnauthorizedException('User name and password are required');
    const tenant = await this.tenantForLogin(company);
    const user = await this.db.forTenant(tenant.id, async (tx) => {
      const [u] = await tx.select().from(users).where(and(eq(users.userName, userName), eq(users.status, ACTIVE))).limit(1);
      return u;
    });
    // One message for an unknown user and a wrong password: a login never tells which user names exist
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) throw new UnauthorizedException('Invalid user name or password');
    return {
      accessToken: await this.sign(user.id, tenant.id, user.tokenVersion, 'access'),
      refreshToken: await this.sign(user.id, tenant.id, user.tokenVersion, 'refresh'),
    };
  }

  sign(userId: string, tenantId: string, tokenVersion: number, typ: TokenPayload['typ']): Promise<string> {
    const payload: TokenPayload = { sub: userId, tid: tenantId, tv: tokenVersion, typ };
    return this.jwt.signAsync(payload, { expiresIn: typ === 'access' ? '12h' : '7d' });
  }

  /** The signed-in user behind an access token: active, same token version, with their roles' permissions */
  async principal(token: string): Promise<Principal> {
    let payload: TokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TokenPayload>(token);
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
    if (payload.typ !== 'access') throw new UnauthorizedException('Invalid token');
    const found = await this.db.forTenant(payload.tid, (tx) => this.loadUser(tx, payload.sub));
    if (!found || found.user.status !== ACTIVE || found.user.tokenVersion !== payload.tv) throw new UnauthorizedException('Session expired: sign in again');
    const roleNames = found.roles.map((r) => r.name);
    return {
      userId: found.user.id,
      tenantId: payload.tid,
      userName: found.user.userName,
      name: found.user.name,
      roles: roleNames,
      permissions: [...new Set(found.roles.flatMap((r) => r.permissions))],
      superAdmin: roleNames.includes('Super Admin'),
    };
  }

  private async loadUser(tx: Tx, userId: string) {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) return null;
    const links = await tx.select({ roleId: userRoles.roleId }).from(userRoles).where(eq(userRoles.userId, userId));
    const held = links.length
      ? await tx.select({ name: roles.name, permissions: roles.permissions }).from(roles)
        .where(and(inArray(roles.id, links.map((l) => l.roleId)), eq(roles.status, ACTIVE)))
      : [];
    return { user, roles: held };
  }
}
