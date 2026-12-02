import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, NotFoundException, Post, Query } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { DbService } from '../../db/db.service';
import { roles, tenants, userRoles, users } from '../../db/schema';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { DocumentService } from '../../core/documents/documents.service';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { Public } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { ReservationService } from '../stock/reservation.service';
import { OrderModesService } from '../masters/order-modes.service';

/**
 * Test mode only (TEST_MODE=true): the control endpoints the parity tests use, the same as the current app's
 * main:backend/scripts/e2e-server.js:
 *   GET  /__test/session -> { token, approver: { token }, org: { companyId, plantId, storeId } }
 *   POST /__test/reset   -> empties every table, seeds one tenant (company, plant, store, two Super Admins, the
 *                           standard order modes)
 * and two for the inventory parity scenarios (test/parity/scenarios-platform), for what the platform has not built yet:
 *   POST /__test/job-card { sobId? }          -> { id, number }: a Job Card stand-in (a test job document, TJC-n), an
 *                                                open document at the seeded plant, made from the SOB when given;
 *                                                what a job MR points at (jobDocId). No parity set uses it any more:
 *                                                both make real Job Cards through the order flow
 *   GET  /__test/allocation?itemId=&plantId=  -> the reservation service's figures for an item at a plant (usable
 *                                                on hand, free, each approved job MR line's reservation with its MR
 *                                                number): what the current app's MR form reads from
 *                                                /inventory/material-requisition/free-stock, which the platform has no
 *                                                endpoint for yet
 * Refused on any database whose name does not end in "_test", whatever the setting says.
 */
/** The test-mode job document's type (not the real Job Card, 'JC') */
export const TEST_JOB = 'TJC';
/** Its lifecycle, registered on the first test-mode job (its statuses are in doc_type_statuses like every type's) */
export const TEST_JOB_LIFECYCLE = defineLifecycle({ initial: 'open', closed: ['cancelled'], actions: { cancel: { from: ['open'], to: 'cancelled' } } });

@Controller('__test')
export class TestModeController {
  private session: { token: string; org: { companyId: string; plantId: string; storeId: string } } & Record<string, unknown> | null = null;
  private tenantId: string | null = null;

  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly org: OrgService,
    private readonly orderModes: OrderModesService,
    private readonly types: DocumentTypeRegistry,
    private readonly docs: DocumentService,
    private readonly reservations: ReservationService,
  ) {}

  private seeded() {
    if (!this.session || !this.tenantId) throw new DomainError('Reset first (POST /__test/reset)', 409);
    return { session: this.session, tenantId: this.tenantId };
  }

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
      const [role] = await ctx.tx.insert(roles).values({ tenantId: tenant.id, name: 'Super Admin', allRights: true }).returning();
      const made = await ctx.tx.insert(users).values([
        { tenantId: tenant.id, userName: 'e2e', name: 'E2E Admin', email: 'patelaryan2707+e2e-test-local@gmail.com', passwordHash },
        { tenantId: tenant.id, userName: 'approver', name: 'E2E Approver', email: 'patelaryan2707+approver-test-local@gmail.com', passwordHash },
      ]).returning();
      await ctx.tx.insert(userRoles).values(made.map((u) => ({ tenantId: tenant.id, userId: u.id, roleId: role.id })));
      const company = await this.org.createCompany(ctx, { code: 'TEST', name: 'Test Company Pvt Ltd', gstin: '24AAACT1234A1Z7' });
      const plant = await this.org.createPlant(ctx, { companyId: company.id, code: 'MAIN', name: 'Main Plant' });
      const store = await this.org.createStorageLocation(ctx, { plantId: plant.id, code: 'STORE', name: 'Main Store' });
      await this.orderModes.addStandard(ctx);
      return { users: made, org: { companyId: company.id, plantId: plant.id, storeId: store.id } };
    });
    const [admin, approver] = seeded.users;
    const [adminSession, approverSession] = await this.db.forTenant(tenant.id, async (tx) => [
      await this.auth.openSession(tx, tenant.id, admin), await this.auth.openSession(tx, tenant.id, approver),
    ]);
    this.tenantId = tenant.id;
    this.session = {
      token: adminSession.accessToken,
      user: { id: admin.id, name: admin.name },
      approver: { id: approver.id, name: approver.name, token: approverSession.accessToken },
      org: seeded.org,
    };
    return this.session;
  }

  @Public()
  @Post('job-card')
  @HttpCode(200)
  async jobCard(@Body() body: { sobId?: string }) {
    await this.assertTestDatabase();
    const { session, tenantId } = this.seeded();
    // A job document of its own type (the real Job Card needs its Job Sheet, ArtWork and order): what a job MR
    // points at in the inventory scenarios
    if (!this.types.has(TEST_JOB)) {
      this.types.register({ type: TEST_JOB, label: 'Job Card', numberPattern: 'TJC-{#}', readRights: ['jobcardgenerate_read'], lifecycle: TEST_JOB_LIFECYCLE });
    }
    return this.db.inContext({ tenantId }, async (ctx) => {
      const id = randomUUID();
      const made = await this.docs.register(ctx, {
        id, docType: TEST_JOB, companyId: session.org.companyId, plantId: session.org.plantId, from: body?.sobId ? { id: body.sobId, relation: 'produced_by' } : undefined,
      });
      return { id, number: made.label };
    });
  }

  @Public()
  @Get('allocation')
  async allocation(@Query() q: { itemId?: string; plantId?: string }) {
    await this.assertTestDatabase();
    const { session, tenantId } = this.seeded();
    if (!q.itemId) throw new DomainError('Which item? (itemId)', 422);
    const a = await this.db.inContext({ tenantId }, (ctx) => this.reservations.allocation(ctx, q.itemId as string, q.plantId || session.org.plantId));
    return { onHand: a.onHand, free: a.free, reserved: a.demands.map((d) => ({ lineId: d.lineId, number: d.number, quantity: a.reserved.get(d.lineId) ?? 0 })) };
  }
}
