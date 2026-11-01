/**
 * Money and GST attacks on a PO (the current app's break/po/moneyTax, on the platform's direct PO and its edit):
 *   M2 absurd amounts (rate × quantity in the 10^18s) refused, not stored with lost paise
 *   M3 the highest rate on one unit: the figures still add up to the paisa
 *   M4 a GST rate that is not a GST rate (7%) refused on create and on edit; intra-state 9 + 9, inter-state IGST
 *   M5 discount above 100%, negative discount refused (line), on create and on edit
 *   M10 3-decimal quantities × odd rates: each line rounded to paise, the PO = Σ lines, total = taxable + GST
 *   M11 money sent by the client (line amounts, totals, GST amounts) is ignored: the server works it out
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../../src/core/authz/access.service';
import { DbService } from '../../src/db/db.service';
import { buyingSetup, inDays, registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let pooja: string;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'buyer', $2) returning id`,
    [s.t.tenantId, ['purchaseOrder_create', 'purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send']])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'pooja', 'pooja', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
  pooja = (await http().post('/admin/auth/login').send({ userName: 'pooja', password: 'pw' })).body.accessToken;
});

const auth = () => ({ Authorization: `Bearer ${pooja}` });
const make = (body: object) => http().post('/admin/purchase-orders').set(auth()).send(body);
const edit = (id: string, body: object) => http().patch(`/admin/purchase-orders/${id}`).set(auth()).send(body);
const local = () => ({ supplierId: s.t.local, plantId: s.t.ahd, deliveryDate: inDays(3) });
const mumbai = () => ({ supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(3) });
const ink = (more: object = {}) => ({ itemId: s.t.ink, quantity: 5, rate: 400, gstPercent: 18, ...more });
/** Refused at the door: a 4xx and nothing stored */
const refused = async (res: { status: number; body: { message?: unknown } }) => {
  expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
  return res.body.message;
};
const paise = (n: number) => Math.round(n * 100) / 100;
const pos = async () => Number((await owner.query(`select count(*)::int as n from purchase_orders where tenant_id = $1`, [s.t.tenantId])).rows[0].n);

describe('money on a PO', () => {
  test('M2 absurd amounts (rate 1e9 × quantity 1e9) are refused, nothing stored', async () => {
    const before = await pos();
    await refused(await make({ ...local(), lines: [ink({ quantity: 1e9, rate: 1e9 })] }));
    await refused(await make({ ...local(), lines: [ink({ quantity: 1e7, rate: 1e8 + 1 })] }));
    await refused(await make({ ...local(), lines: [ink({ quantity: 1e7 + 1 })] }));
    expect(await pos()).toBe(before);
  });

  test('M3 the highest rate (1e8) on one unit: CGST = SGST = 9%, the figures add up to the paisa', async () => {
    const res = await make({ ...local(), lines: [ink({ quantity: 1, rate: 1e8 })] });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ taxableAmount: 1e8, cgstAmount: 9e6, sgstAmount: 9e6, igstAmount: 0, totalAmount: 1.18e8 });
  });

  test('M4 7% is not a GST rate: refused on create and on edit; 18% intra-state is 9 + 9, inter-state IGST 18', async () => {
    await refused(await make({ ...local(), lines: [ink({ gstPercent: 7 })] }));
    await refused(await make({ ...local(), lines: [ink({ gstPercent: -5 })] }));
    await refused(await make({ ...local(), lines: [ink({ gstPercent: 100 })] }));
    const ok = await make({ ...local(), lines: [ink()] });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ taxableAmount: 2000, cgstAmount: 180, sgstAmount: 180, igstAmount: 0, totalAmount: 2360 });
    const line = ok.body.data.lines[0];
    await refused(await edit(ok.body.data.id, { lines: [{ id: line.id, itemId: s.t.ink, quantity: 5, rate: 400, gstPercent: 7 }] }));
    const inter = await make({ ...mumbai(), lines: [ink()] });
    expect(inter.body.data).toMatchObject({ isInterState: true, cgstAmount: 0, sgstAmount: 0, igstAmount: 360, totalAmount: 2360 });
  });

  test('M5 a line discount above 100% or below 0 is refused, on create and on edit', async () => {
    await refused(await make({ ...local(), lines: [ink({ discountPercent: 100.01 })] }));
    await refused(await make({ ...local(), lines: [ink({ discountPercent: -1 })] }));
    const ok = await make({ ...local(), lines: [ink({ discountPercent: 10 })] });
    expect(ok.body.data).toMatchObject({ taxableAmount: 1800, totalAmount: 2124 });
    await refused(await edit(ok.body.data.id, { lines: [{ id: ok.body.data.lines[0].id, itemId: s.t.ink, quantity: 5, rate: 400, gstPercent: 18, discountPercent: 150 }] }));
  });

  test('M10 3-decimal quantities × odd rates: each line in paise, the PO is the sum of its lines, total = taxable + GST', async () => {
    const lines = [ink({ quantity: 3.333, rate: 33.33, gstPercent: 18 }), ink({ quantity: 7.777, rate: 0.07, gstPercent: 12 }), ink({ quantity: 1.001, rate: 99999.99, gstPercent: 5 })];
    const res = await make({ ...local(), lines });
    expect(res.status).toBe(201);
    const po = res.body.data;
    for (const l of po.lines) {
      expect(Number(l.taxableAmount)).toBe(paise(Number(l.taxableAmount)));
      expect(Number(l.gstAmount)).toBe(paise(Number(l.gstAmount)));
    }
    const sum = (k: string) => paise(po.lines.reduce((n: number, l: Record<string, unknown>) => n + Number(l[k]), 0));
    expect(Number(po.taxableAmount)).toBe(sum('taxableAmount'));
    expect(paise(Number(po.cgstAmount) + Number(po.sgstAmount) + Number(po.igstAmount))).toBe(sum('gstAmount'));
    expect(Number(po.totalAmount)).toBe(paise(Number(po.taxableAmount) + Number(po.cgstAmount) + Number(po.sgstAmount) + Number(po.igstAmount) + Number(po.chargesAmount ?? 0)));
    // The first line: 3.333 × 33.33 = 111.08889 → 111.09
    expect(Number(po.lines[0].taxableAmount)).toBe(111.09);
  });

  test('M11 money sent by the client is ignored: line amounts, totals and GST amounts are worked out by the server', async () => {
    const res = await make({
      ...local(), taxableAmount: 1, totalAmount: 1, cgstAmount: 0, sgstAmount: 0, igstAmount: 0,
      lines: [ink({ taxableAmount: 1, gstAmount: 0, amount: 1 })],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ taxableAmount: 2000, cgstAmount: 180, sgstAmount: 180, totalAmount: 2360 });
    expect(res.body.data.lines[0]).toMatchObject({ taxableAmount: 2000, gstAmount: 360 });
  });
});
