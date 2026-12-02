import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, ne, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { can, Principal } from '../../core/authz/authz';
import { holdsAt, isSuperAdminName, Scope, shortList, SUPER_ADMIN_ROLE } from '../../core/authz/grants';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, plants, roles, userRoles, users } from '../../db/schema';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { roleRightsOf } from './domain/user-rules';

export interface RoleInput {
  name?: unknown;
  permissions?: unknown;
  reason?: unknown;
}

const DOC = 'ROLE';
const SUPER_ADMIN_FIXED = 'The Super Admin role holds every right: it keeps its name, its list of rights is not used, and it stays active';

/**
 * Roles: a name and the rights it gives (from the catalogue). Rights are added to a role only by someone who holds
 * them where the role is given (anywhere, for a role given to nobody yet): otherwise a role editor could give
 * themselves any right through their own role. The Super Admin role holds every right and can't be renamed, given a
 * list, or deactivated; only a Super Admin makes a role of that name. No delete: an inactive role gives nothing.
 */
@Injectable()
export class RolesService {
  constructor(private readonly audit: AuditService) {}

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ name: roles.name }).from(roles)
      .where(and(sql`lower(${roles.name}) = lower(${name})`, exceptId ? ne(roles.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Role ${other.name} already exists`, 409);
  }

  private assertMayUseName(actor: Principal, name: string) {
    if (isSuperAdminName(name) && !actor.superAdmin) throw new DomainError(`Only a Super Admin can make a role named ${SUPER_ADMIN_ROLE}`, 403);
  }

  /** The scopes the role is given at (none: given to nobody yet) */
  private async scopesOf(ctx: Ctx, roleId: string): Promise<Scope[]> {
    return ctx.tx.selectDistinct({ companyId: userRoles.companyId, plantId: userRoles.plantId }).from(userRoles).where(eq(userRoles.roleId, roleId));
  }

  /** Rights given through a role must be held by the editor wherever the role is given */
  private async assertMayGive(ctx: Ctx, actor: Principal, roleId: string | null, rights: string[]) {
    if (!rights.length) return;
    const scopes = roleId ? await this.scopesOf(ctx, roleId) : [];
    const missing = rights.filter((p) => (scopes.length ? scopes.some((s) => !holdsAt(actor, p, s)) : !can(actor, p)));
    if (missing.length) {
      throw new DomainError(`You can't give rights you do not have yourself${scopes.length ? ' wherever the role is given' : ''} (${shortList(missing)})`, 403);
    }
  }

  async create(ctx: Ctx, actor: Principal, input: RoleInput) {
    const name = masterName(input.name, 'A role');
    await this.assertNameFree(ctx, name);
    this.assertMayUseName(actor, name);
    // A role made with the Super Admin's name is the company's all-rights role (its flag is what gives every right)
    const allRights = isSuperAdminName(name);
    const permissions = allRights ? [] : roleRightsOf(input.permissions);
    await this.assertMayGive(ctx, actor, null, permissions);
    const [row] = await ctx.tx.insert(roles).values({ tenantId: ctx.tenantId, name: allRights ? SUPER_ADMIN_ROLE : name, permissions, allRights }).returning({ id: roles.id });
    await this.audit.record(ctx, { docType: DOC, docId: row.id, action: 'create', changes: [{ field: 'name', from: null, to: name }, { field: 'permissions', from: null, to: permissions }] });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, actor: Principal, id: string, input: RoleInput) {
    const before = await this.get(ctx, id);
    const name = input.name === undefined ? before.name : masterName(input.name, 'A role');
    const permissions = input.permissions === undefined ? before.permissions : roleRightsOf(input.permissions);
    const changes = diff(before, { ...before, name, permissions }, ['name', 'permissions']);
    if (!changes.length) return before;
    if (before.allRights) throw new DomainError(SUPER_ADMIN_FIXED, 422);
    if (name.toLowerCase() !== before.name.toLowerCase()) {
      await this.assertNameFree(ctx, name, id);
      this.assertMayUseName(actor, name);
    }
    await this.assertMayGive(ctx, actor, id, permissions.filter((p) => !before.permissions.includes(p)));
    await ctx.tx.update(roles).set({ name, permissions, updatedAt: new Date() }).where(eq(roles.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * Active (1) or inactive (0): an inactive role gives nothing to anyone who has it. Made active again, its rights
   * come back to them: so only by someone who holds them there.
   */
  async setStatus(ctx: Ctx, actor: Principal, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (before.allRights) throw new DomainError(SUPER_ADMIN_FIXED, 422);
    if (to === 1) await this.assertMayGive(ctx, actor, id, before.permissions);
    await ctx.tx.update(roles).set({ status: to, updatedAt: new Date() }).where(eq(roles.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(roles).where(eq(roles.id, id)).limit(1);
    if (!row) throw new DomainError('Role not found', 404);
    const holders = await ctx.tx.select({
      assignmentId: userRoles.id, userId: users.id, userName: users.userName, name: users.name, userStatus: users.status,
      companyId: userRoles.companyId, company: companies.name, plantId: userRoles.plantId, plant: plants.name,
    }).from(userRoles)
      .innerJoin(users, eq(users.id, userRoles.userId))
      .leftJoin(companies, eq(companies.id, userRoles.companyId))
      .leftJoin(plants, eq(plants.id, userRoles.plantId))
      .where(eq(userRoles.roleId, id))
      .orderBy(asc(users.name), asc(companies.name), asc(plants.name));
    return {
      id: row.id, name: row.name, permissions: [...row.permissions].sort(), status: row.status, allRights: row.allRights,
      holders, createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(roles.status, query.status === '0' ? 0 : 1),
      q ? ilike(roles.name, likeText(q)) : undefined,
    );
    // Written out: in a select from one table the column would lose its table name, and ur.id would be compared
    const holders = sql<number>`(select count(distinct ur.user_id)::int from user_roles ur where ur.role_id = roles.id)`;
    const rows = await ctx.tx.select({ id: roles.id, name: roles.name, permissions: roles.permissions, status: roles.status, allRights: roles.allRights, holders, createdAt: roles.createdAt, updatedAt: roles.updatedAt })
      .from(roles).where(where).orderBy(asc(roles.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(roles).where(where);
    return paged(rows.map((r) => ({ ...r, permissions: [...r.permissions].sort() })), total, paging);
  }
}
