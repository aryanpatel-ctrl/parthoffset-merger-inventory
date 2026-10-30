import { Controller, Get, HttpCode, NotFoundException, Post } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import { roles, tenants, userRoles, users } from '../../db/schema';
import { OrgService } from '../../core/org/org.service';
import { Public } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { OrderModesService } from '../masters/order-modes.service';

/**
 * Test mode only (TEST_MODE=true): the control endpoints the parity tests use, the same as the current app's
 * backend/scripts/e2e-server.js:
 *   GET  /__test/session -> { token, approver: { token }, org: { companyId, plantId, storeId } }
 *   POST /__test/reset   -> empties every table, seeds one tenant (company, plant, store, two Super Admins, the
 *                           standard order modes)
 * Refused on any database whose name does not end in "_test", whatever the setting says.
 */
@Controller('__test')
export class TestModeController {
  private session: unknown = null;

  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly org: OrgService,
    private readonly orderModes: OrderModesService,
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
    // Every table of the app (a new table can't be forgotten here)
    const res = await this.db.pool.query<{ name: string }>(`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`);
    // (Sequences keep counting: restarting them needs the tables' owner, and nothing depends on their start)
    await this.db.pool.query(`truncate table ${res.rows.map((r) => r.name).join(', ')} cascade`);

    const [tenant] = await this.db.db.insert(tenants).values({ code: 'test', name: 'Test Customer' }).returning();
    const passwordHash = await bcrypt.hash('x', 4);
    const seeded = await this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const [role] = await ctx.tx.insert(roles).values({ tenantId: tenant.id, name: 'Super Admin' }).returning();
      const made = await ctx.tx.insert(users).values([
        { tenantId: tenant.id, userName: 'e2e', name: 'E2E Admin', email: 'e2e@test.local', passwordHash },
        { tenantId: tenant.id, userName: 'approver', name: 'E2E Approver', email: 'approver@test.local', passwordHash },
      ]).returning();
      await ctx.tx.insert(userRoles).values(made.map((u) => ({ tenantId: tenant.id, userId: u.id, roleId: role.id })));
      const company = await this.org.createCompany(ctx, { code: 'TEST', name: 'Test Company Pvt Ltd', gstin: '24AAACT1234A1Z7' });
      const plant = await this.org.createPlant(ctx, { companyId: company.id, code: 'MAIN', name: 'Main Plant' });
      const store = await this.org.createStorageLocation(ctx, { plantId: plant.id, code: 'STORE', name: 'Main Store' });
      await this.orderModes.addStandard(ctx);
      return { users: made, org: { companyId: company.id, plantId: plant.id, storeId: store.id } };
    });
    const [admin, approver] = seeded.users;
    this.session = {
      token: await this.auth.sign(admin.id, tenant.id, admin.tokenVersion, 'access'),
      user: { id: admin.id, name: admin.name },
      approver: { id: approver.id, name: approver.name, token: await this.auth.sign(approver.id, tenant.id, approver.tokenVersion, 'access') },
      org: seeded.org,
    };
    return this.session;
  }
}
