import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { Ctx, Tx } from '../../db/db.service';
import { companies, plants, roles, userRoles, users } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../domain-error';
import { Grant, Principal } from './authz';
import { roleGrants, shortList, SUPER_ADMIN_ROLE, uncoveredGrants, withUserRights } from './grants';

const ACTIVE = 1;

type Actor = Pick<Principal, 'grants'>;

/** A user's role assignments (active roles only) with each role's rights */
export const assignmentsOf = (tx: Tx, userId: string) => tx.select({
  roleName: roles.name, permissions: roles.permissions, companyId: userRoles.companyId, plantId: userRoles.plantId,
}).from(userRoles)
  .innerJoin(roles, and(eq(roles.id, userRoles.roleId), eq(roles.status, ACTIVE)))
  .where(eq(userRoles.userId, userId));

/**
 * A user's grants: each role assignment's rights at its scope (the Super Admin role: every right), less the user's
 * revoked rights, plus their extra rights for the whole tenant
 */
export const userGrants = async (tx: Tx, userId: string): Promise<Grant[]> => {
  const [own] = await tx.select({ extraPermissions: users.extraPermissions, revokedPermissions: users.revokedPermissions }).from(users).where(eq(users.id, userId)).limit(1);
  const fromRoles = (await assignmentsOf(tx, userId)).flatMap((a) => roleGrants({ name: a.roleName, permissions: a.permissions }, a));
  return own ? withUserRights(fromRoles, own) : fromRoles;
};

const whereLabel = (companyId: string | null, plantId: string | null) => (plantId ? 'for that plant' : companyId ? 'for that company' : 'for the whole tenant');

/**
 * Who holds which role where: role assignments for the whole tenant, one company or one plant. Given through an
 * administrator (actor), a role is given only by someone who holds all its rights there themselves (the Super Admin
 * role only by a Super Admin as wide), and the tenant's last Super Admin keeps the role.
 */
@Injectable()
export class AccessService {
  constructor(private readonly audit: AuditService) {}

  grantsOf(ctx: Ctx, userId: string): Promise<Grant[]> {
    return userGrants(ctx.tx, userId);
  }

  async assignRole(ctx: Ctx, input: { userId: string; roleId: string; companyId?: string | null; plantId?: string | null }, actor?: Actor) {
    const [user] = await ctx.tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).limit(1);
    if (!user) throw new DomainError('User not found', 404);
    const [role] = await ctx.tx.select({ id: roles.id, name: roles.name, permissions: roles.permissions, status: roles.status }).from(roles).where(eq(roles.id, input.roleId)).limit(1);
    if (!role) throw new DomainError('Role not found', 404);
    if (role.status !== ACTIVE) throw new DomainError(`The role ${role.name} is inactive: make it active before giving it`, 422);
    let companyId = input.companyId ?? null;
    const plantId = input.plantId ?? null;
    if (plantId) {
      // A plant scope always carries its company (so company checks see it)
      const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1);
      if (!plant) throw new DomainError('Plant not found', 404);
      if (companyId && companyId !== plant.companyId) throw new DomainError('That plant belongs to another company', 422);
      companyId = plant.companyId;
    } else if (companyId) {
      const [company] = await ctx.tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).limit(1);
      if (!company) throw new DomainError('Company not found', 404);
    }
    if (actor) {
      const missing = uncoveredGrants(actor, roleGrants(role, { companyId, plantId }));
      if (missing.length) {
        throw new DomainError(`You can't give the role ${role.name} ${whereLabel(companyId, plantId)}: it has rights you do not have yourself there (${shortList(missing.map((m) => m.permission))})`, 403);
      }
    }
    let row;
    try {
      [row] = await ctx.tx.insert(userRoles).values({ tenantId: ctx.tenantId, userId: input.userId, roleId: input.roleId, companyId, plantId }).returning();
    } catch (e) {
      if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw new DomainError(`The user already has ${role.name} there`, 409);
      throw e;
    }
    await this.audit.record(ctx, { docType: 'USER', docId: input.userId, action: 'update', changes: [{ field: 'role', from: null, to: { role: role.name, companyId, plantId } }] });
    return row;
  }

  /**
   * Takes a role assignment away. Taking the Super Admin role needs a Super Admin as wide; the tenant's last Super
   * Admin keeps it. Other roles are taken away by anyone who manages access (taking rights away gives nothing).
   */
  async removeAssignment(ctx: Ctx, input: { userId: string; assignmentId: string; reason?: string | null }, actor?: Actor) {
    const [a] = await ctx.tx.select({
      id: userRoles.id, userId: userRoles.userId, companyId: userRoles.companyId, plantId: userRoles.plantId, name: roles.name, permissions: roles.permissions,
    }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(eq(userRoles.id, input.assignmentId)).limit(1);
    if (!a || a.userId !== input.userId) throw new DomainError('Role assignment not found', 404);
    if (a.name === SUPER_ADMIN_ROLE) {
      if (actor && uncoveredGrants(actor, roleGrants(a, a)).length) throw new DomainError(`Only a Super Admin ${whereLabel(a.companyId, a.plantId)} can take away the role ${SUPER_ADMIN_ROLE}`, 403);
      if (!a.companyId && !a.plantId) await this.assertNotLastSuperAdmin(ctx, a.userId);
    }
    await ctx.tx.delete(userRoles).where(eq(userRoles.id, a.id));
    await this.audit.record(ctx, {
      docType: 'USER', docId: a.userId, action: 'update', reason: input.reason ?? null,
      changes: [{ field: 'role', from: { role: a.name, companyId: a.companyId, plantId: a.plantId }, to: null }],
    });
  }

  /** A user's role assignments, for their page */
  assignments(ctx: Ctx, userId: string) {
    return ctx.tx.select({
      id: userRoles.id, roleId: userRoles.roleId, role: roles.name, roleStatus: roles.status, companyId: userRoles.companyId, plantId: userRoles.plantId,
      company: companies.name, plant: plants.name, createdAt: userRoles.createdAt,
    }).from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .leftJoin(companies, eq(companies.id, userRoles.companyId))
      .leftJoin(plants, eq(plants.id, userRoles.plantId))
      .where(eq(userRoles.userId, userId))
      .orderBy(asc(roles.name), asc(companies.name), asc(plants.name));
  }

  /** Is this user an active Super Admin for the whole tenant? */
  async isTenantSuperAdmin(ctx: Ctx, userId: string): Promise<boolean> {
    const [row] = await ctx.tx.select({ id: userRoles.id }).from(userRoles)
      .innerJoin(roles, and(eq(roles.id, userRoles.roleId), eq(roles.name, SUPER_ADMIN_ROLE), eq(roles.status, ACTIVE)))
      .where(and(eq(userRoles.userId, userId), isNull(userRoles.companyId), isNull(userRoles.plantId))).limit(1);
    return !!row;
  }

  /**
   * The tenant always keeps one active Super Admin for the whole tenant: refused when this user is the last one. Two
   * administrators taking the role from each other at the same moment go one after the other (the role's row is
   * locked), so the second sees the first's change.
   */
  async assertNotLastSuperAdmin(ctx: Ctx, userId: string): Promise<void> {
    const [role] = await ctx.tx.select({ id: roles.id }).from(roles).where(eq(roles.name, SUPER_ADMIN_ROLE)).for('update');
    if (!role) return;
    const [{ others }] = await ctx.tx.select({ others: sql<number>`count(distinct ${userRoles.userId})::int` }).from(userRoles)
      .innerJoin(users, and(eq(users.id, userRoles.userId), eq(users.status, ACTIVE)))
      .where(and(eq(userRoles.roleId, role.id), isNull(userRoles.companyId), isNull(userRoles.plantId), ne(userRoles.userId, userId)));
    if (others === 0) {
      const [user] = await ctx.tx.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
      throw new DomainError(`${user?.name ?? 'This user'} is the last Super Admin of the tenant: give the role to someone else first`, 409);
    }
  }
}
