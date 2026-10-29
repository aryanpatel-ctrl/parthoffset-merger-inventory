import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { companies, plants, roles, userRoles, users } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../domain-error';

/** Who holds which role where: role assignments for the whole tenant, one company or one plant */
@Injectable()
export class AccessService {
  constructor(private readonly audit: AuditService) {}

  async assignRole(ctx: Ctx, input: { userId: string; roleId: string; companyId?: string | null; plantId?: string | null }) {
    const [user] = await ctx.tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).limit(1);
    if (!user) throw new DomainError('User not found', 404);
    const [role] = await ctx.tx.select({ id: roles.id, name: roles.name }).from(roles).where(eq(roles.id, input.roleId)).limit(1);
    if (!role) throw new DomainError('Role not found', 404);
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
}
