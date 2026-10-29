import { Controller, Get, HttpCode, NotFoundException, Post } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import { roles, tenants, userRoles, users } from '../../db/schema';
import { Public } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';

/**
 * Test mode only (TEST_MODE=true): the control endpoints the parity tests use, the same as the current app's
 * backend/scripts/e2e-server.js:
 *   GET  /__test/session -> { token, approver: { token } }
 *   POST /__test/reset   -> empties the database, seeds one company with two Super Admins, answers like /session
 * Refused on any database whose name does not end in "_test", whatever the setting says.
 */
@Controller('__test')
export class TestModeController {
  private session: unknown = null;

  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
  ) {}

  private async assertTestDatabase(): Promise<void> {
    const name = await this.db.databaseName();
    if (!name.endsWith('_test')) throw new NotFoundException();
  }

  @Public()
  @Get('session')
  async getSession() {
    await this.assertTestDatabase();
    return this.session;
  }

  @Public()
  @Post('reset')
  @HttpCode(200)
  async reset() {
    await this.assertTestDatabase();
    await this.db.db.execute(sql`truncate table user_roles, users, roles, tenants restart identity cascade`);
    const [tenant] = await this.db.db.insert(tenants).values({ code: 'test', name: 'Test Company' }).returning();
    const passwordHash = await bcrypt.hash('x', 4);
    const seeded = await this.db.forTenant(tenant.id, async (tx) => {
      const [role] = await tx.insert(roles).values({ tenantId: tenant.id, name: 'Super Admin' }).returning();
      const made = await tx.insert(users).values([
        { tenantId: tenant.id, userName: 'e2e', name: 'E2E Admin', email: 'e2e@test.local', passwordHash },
        { tenantId: tenant.id, userName: 'approver', name: 'E2E Approver', email: 'approver@test.local', passwordHash },
      ]).returning();
      await tx.insert(userRoles).values(made.map((u) => ({ tenantId: tenant.id, userId: u.id, roleId: role.id })));
      return made;
    });
    const [admin, approver] = seeded;
    this.session = {
      token: await this.auth.sign(admin.id, tenant.id, admin.tokenVersion, 'access'),
      user: { id: admin.id, name: admin.name },
      approver: { id: approver.id, name: approver.name, token: await this.auth.sign(approver.id, tenant.id, approver.tokenVersion, 'access') },
    };
    return this.session;
  }
}
