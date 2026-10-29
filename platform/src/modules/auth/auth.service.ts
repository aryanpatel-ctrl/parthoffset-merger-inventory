import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { and, eq } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { ALL, Grant, Principal } from '../../core/authz/authz';
import { DbService, Tx } from '../../db/db.service';
import { roles, tenants, userRoles, users } from '../../db/schema';

export type { Principal } from '../../core/authz/authz';

interface TokenPayload {
  sub: string;
  tid: string;
  tv: number;
  typ: 'access' | 'refresh';
}

const ACTIVE = 1;
const SUPER_ADMIN = 'Super Admin';

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The customer a login is for: the code it names, or the installation's default */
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

  /** The signed-in user behind an access token: active, same token version, with the grants of their role assignments */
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
    const grants: Grant[] = found.assignments.flatMap((a) => (a.roleName === SUPER_ADMIN ? [ALL] : a.permissions)
      .map((permission) => ({ permission, companyId: a.companyId, plantId: a.plantId })));
    return {
      userId: found.user.id,
      tenantId: payload.tid,
      userName: found.user.userName,
      name: found.user.name,
      roles: [...new Set(found.assignments.map((a) => a.roleName))],
      permissions: [...new Set(grants.map((g) => g.permission).filter((p) => p !== ALL))],
      superAdmin: found.assignments.some((a) => a.roleName === SUPER_ADMIN && !a.companyId && !a.plantId),
      grants,
    };
  }

  private async loadUser(tx: Tx, userId: string) {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) return null;
    const assignments = await tx.select({
      roleName: roles.name, permissions: roles.permissions, companyId: userRoles.companyId, plantId: userRoles.plantId,
    }).from(userRoles)
      .innerJoin(roles, and(eq(roles.id, userRoles.roleId), eq(roles.status, ACTIVE)))
      .where(eq(userRoles.userId, userId));
    return { user, assignments };
  }
}
