/**
 * A direct PO (owner rule 2026-10-15, the current app's PO form; lead decision 2026-10-31): a draft PO without an RFQ,
 * the buyer's supplier, lines and rates (POST /admin/purchase-orders, purchaseOrder_create). Against an MR: only its
 * lines, approved and sent for RFQ, up to what the RFQ plan leaves to buy (toRfq: remaining to issue − stock − still
 * on order − open RFQs); without an MR: any item, at a plant. Source direct, rates and terms not locked, numbered when
 * sent; the MR counts it on order.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DbService } from '../src/db/db.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
/** A buyer who makes POs (purchaseOrder_create) at Ahmedabad */
let pooja: string;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'pooja role', $2) returning id`,
    [s.t.tenantId, ['purchaseOrder_create', 'purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send']])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'pooja', 'pooja', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
  pooja = (await http().post('/admin/auth/login').send({ userName: 'pooja', password: 'pw' })).body.accessToken;
});

const make = (body: object, token = pooja) => http().post('/admin/purchase-orders').set({ Authorization: `Bearer ${token}` }).send(body);
const toRfq = async (mrId: string) => (await s.inT((ctx) => app.get(MrService).figures(ctx, mrId))).map((f) => [f.figures.onOrder, f.figures.toRfq]);

describe('direct PO', () => {
  test('without an MR: any item at a plant, the buyer\'s rates and terms (not locked), GST by place of supply; numbered when sent', async () => {
    const res = await make({
      supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), modeOfTransport: 'road', paymentTerms: 'net_15',
      lines: [{ itemId: s.t.paper, quantity: 2, uom: 'Ream', rate: 4500, gstPercent: 12 }, { itemId: s.t.ink, quantity: 5, rate: 400 }],
    });
    expect(res.status).toBe(201);
    const po = res.body.data;
    expect(po).toMatchObject({ source: 'direct', status: 'draft', paymentTerms: 'net_15', termsLocked: false, deliveryDate: inDays(5), modeOfTransport: 'road', isInterState: true });
    expect(po.lines.map((l: { quantity: number; uom: string; quantityStock: number; rate: number; gstPercent: number; mrLineId: string | null; rateLocked: boolean }) => [l.quantity, l.uom, l.quantityStock, l.rate, l.gstPercent, l.mrLineId, l.rateLocked]))
      .toEqual([[2, 'Ream', 1000, 4500, 12, null, false], [5, 'Kg', 5, 400, 18, null, false]]);
    // 9000 + 2000 = 11000 taxable; IGST 1080 + 360
    expect(po).toMatchObject({ taxableAmount: 11000, igstAmount: 1440, totalAmount: 12440 });
    const sent = await s.inT(async (ctx) => app.get(PoService).send(ctx, po.id, 'manual', await s.who('nita')), 'nita');
    expect(sent.number).toMatch(/^PO-\d{4}-\d{4}$/);
  });

  test('a supplier that charges no GST (unregistered, composition, overseas): 0% on every line, never the 18% default (the current app\'s applyTaxProfile)', async () => {
    for (const type of ['unregistered', 'composition', 'overseas']) {
      await owner.query(`update suppliers set gst_registration_type = $1, gstin = null where id = $2`, [type, s.t.local]);
      const res = await make({ supplierId: s.t.local, plantId: s.t.ahd, deliveryDate: inDays(5), lines: [{ itemId: s.t.ink, quantity: 1, rate: 100 }, { itemId: s.t.paper, quantity: 10, rate: 9, gstPercent: 12 }] });
      expect(res.status).toBe(201);
      expect(res.body.data.lines.map((l: { gstPercent: number }) => l.gstPercent)).toEqual([0, 0]);
      expect(res.body.data).toMatchObject({ taxableAmount: 190, totalAmount: 190 });
    }
  });

  test('a line with no GST takes its item\'s GST rate, else the set default (owner 2026-11-17: no silent 18%)', async () => {
    const line = { itemId: s.t.paper, quantity: 10, rate: 9 };
    const po = (await make({ supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), lines: [line] })).body.data;
    expect(po.lines[0].gstPercent).toBe(12);
    // No taxes of its own, in its item group or on its HSN (report 2026-12-01, ERPNext get_item_tax_template): the setting
    await owner.query(`delete from item_taxes where item_id = $1`, [s.t.paper]);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'purchasing.default_gst_percent', 5));
    expect((await make({ supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), lines: [line] })).body.data.lines[0].gstPercent).toBe(5);
  });

  test("the current app's checks, in its words: supplier, lines, quantity, rate, GST, discount, delivery date", async () => {
    const base = { supplierId: s.t.local, plantId: s.t.ahd, deliveryDate: inDays(3) };
    const line = { itemId: s.t.ink, quantity: 5, rate: 400 };
    const refused = async (body: object) => { const r = await make(body); return [r.status, r.body.message]; };
    expect(await refused({ ...base, lines: [] })).toEqual([422, 'At least one item is required']);
    expect(await refused({ ...base, lines: [{ ...line, quantity: 0 }] })).toEqual([422, 'Line 1: Quantity must be a positive number']);
    expect(await refused({ ...base, lines: [{ ...line, quantity: 2e7 }] })).toEqual([422, 'Line 1: Quantity cannot be more than 10,000,000 on one line; check the quantity']);
    expect(await refused({ ...base, lines: [{ ...line, rate: -1 }] })).toEqual([422, 'Line 1: Rate cannot be negative']);
    expect(await refused({ ...base, lines: [{ ...line, rate: 2e8 }] })).toEqual([422, 'Line 1: Rate cannot be more than ₹100,000,000; check the rate']);
    expect(await refused({ ...base, lines: [{ ...line, gstPercent: 101 }] })).toEqual([422, 'Line 1: GST percent cannot exceed 100']);
    expect(await refused({ ...base, lines: [{ ...line, discountPercent: 120 }] })).toEqual([422, 'Line 1: Discount cannot exceed 100%']);
    expect(await refused({ ...base, deliveryDate: undefined, lines: [line] })).toEqual([422, 'Expected delivery date is required']);
    expect(await refused({ ...base, deliveryDate: inDays(-1), lines: [line] })).toEqual([422, 'Expected delivery date cannot be in the past']);
    expect(await refused({ ...base, modeOfTransport: 'bullock cart', lines: [line] })).toEqual([422, 'Mode of transport is one of: road, rail, air, sea, courier, other']);
    // Its right, at the PO's plant: none at Vapi
    expect((await make({ ...base, plantId: s.t.vapi, lines: [line] })).status).toBe(403);
    expect((await make({ ...base, lines: [line] }, s.t.users.ravi.token)).status).toBe(403);
  });

  test('against an MR: only its approved lines sent for RFQ, up to the RFQ plan (toRfq); the MR counts it on order', async () => {
    const mr = await s.approvedMr();
    const [paper, ink] = mr.lines;
    expect(await toRfq(mr.id)).toEqual([[0, 3000], [0, 5]]);
    const base = { supplierId: s.t.local, mrId: mr.id, deliveryDate: inDays(4) };
    const over = await make({ ...base, lines: [{ itemId: s.t.paper, mrLineId: paper.id, quantity: 7, uom: 'Ream', rate: 4400 }] });
    expect([over.status, over.body.message]).toEqual([422, `${paper.itemName}: ${mr.number} still needs only 3000 Sheets to be bought; this PO orders 3500 Sheets.`]);
    // An item that is not on the MR
    const [{ id: other }] = (await owner.query(`insert into items (tenant_id, code, item_type, name, stock_uom, attributes) values ($1, 'OTH00001', 'other', 'Glue', 'Kg', '{}') returning id`, [s.t.tenantId])).rows;
    expect((await make({ ...base, lines: [{ itemId: other, quantity: 1, rate: 10 }] })).body.message).toBe(`"Glue" is not on ${mr.number}; raise an advance purchase MR for it.`);
    // A line of another item named by its id
    expect((await make({ ...base, lines: [{ itemId: s.t.ink, mrLineId: paper.id, quantity: 1, rate: 10 }] })).body.message).toMatch(/is not the item on that line of/);

    const made = await make({ ...base, lines: [{ itemId: s.t.paper, quantity: 4, uom: 'Ream', rate: 4400, gstPercent: 12 }, { itemId: s.t.ink, mrLineId: ink.id, quantity: 5, rate: 400 }] });
    expect(made.status).toBe(201);
    expect(made.body.data.lines.map((l: { mrLineId: string }) => l.mrLineId)).toEqual([paper.id, ink.id]);
    expect(await toRfq(mr.id)).toEqual([[2000, 1000], [5, 0]]);
    // Nothing left of the ink: refused, with what is on order named
    const again = await make({ ...base, lines: [{ itemId: s.t.ink, quantity: 1, rate: 400 }] });
    expect(again.body.message).toBe(`${ink.itemName}: ${mr.number} still needs only 0 Kg to be bought (5 already on order); this PO orders 1 Kg.`);
  });

  test('an MR not approved, or a line not sent for RFQ, is not bought', async () => {
    const mrs = app.get(MrService);
    const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'buffer', plantId: s.t.ahd, lines: [{ itemId: s.t.ink, quantity: 5 }] }), 'ravi');
    const base = { supplierId: s.t.local, mrId: mr.id, deliveryDate: inDays(4), lines: [{ itemId: s.t.ink, quantity: 1, rate: 400 }] };
    expect((await make(base)).body.message).toBe(`${mr.number} is not approved, so nothing can be ordered against it yet`);
    await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
    await s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, [{ lineId: mr.lines[0].id, decision: 'approve' }]), 'meena');
    expect((await make(base)).body.message).toBe(`"${mr.lines[0].itemName}" on ${mr.number} is approved but not sent for RFQ yet (Inventory › Review).`);
  });
});

describe('PO approval (owner 2026-11-17: only when an Approval Rule asks it)', () => {
  test('a PO of ₹10,000 or more waits at Send for the Purchase head; not received, still on order; never approved by its maker; approved, Send sends it; rejected, back to draft; a smaller PO goes at once', async () => {
    await s.inT((ctx) => app.get(WorkflowService).createRule(ctx, { docType: 'PO', name: 'POs from 10,000', minAmount: 10000, steps: [{ label: 'Purchase head', permission: 'purchaseOrder_approve' }] }));
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'purchase head', $2) returning id`, [s.t.tenantId, ['purchaseOrder_read', 'purchaseOrder_approve']])).rows;
    const [{ id: amitId }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'amit', 'amit', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows;
    await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: amitId, roleId, plantId: s.t.ahd }));
    const amit = await app.get(AuthService).principal((await http().post('/admin/auth/login').send({ userName: 'amit', password: 'pw' })).body.accessToken);
    const pos = app.get(PoService);
    const draft = async (rate: number) => (await make({ supplierId: s.t.mumbai, plantId: s.t.ahd, deliveryDate: inDays(5), modeOfTransport: 'road', lines: [{ itemId: s.t.paper, quantity: 2, uom: 'Ream', rate, gstPercent: 12 }] })).body.data;
    const send = async (id: string) => s.inT(async (ctx) => pos.send(ctx, id, 'manual', await s.who('nita')), 'nita');
    const decide = (id: string, decision: 'approve' | 'reject', comment?: string) => app.get(DbService).inContext({ tenantId: s.t.tenantId, userId: amitId }, (ctx) => pos.decide(ctx, amit, id, decision, comment));
    const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);

    // ₹10,080 (9,000 + 12% IGST): Send waits for the approval, no number yet
    const big = await draft(4500);
    expect(big.totalAmount).toBe(10080);
    const waiting = await send(big.id);
    expect([waiting.status, waiting.number]).toEqual(['pending_approval', null]);
    expect(await s.inT((ctx) => pos.approvalOf(ctx, big.id))).toMatchObject({ step: 'Purchase head', permission: 'purchaseOrder_approve', stepNo: 1, steps: 1, amount: 10080 });
    expect(await refusal(send(big.id))).toBe('Draft PO is waiting for its approval: it is sent once approved');
    expect(await refusal(s.inT(async (ctx) => app.get(GrnService).create(ctx, { poId: big.id, storageLocationId: s.t.store, lines: [{ poLineId: big.lines[0].id, quantity: 1 }] }, await s.who('sunil')), 'sunil'))).toBe('Draft PO is not sent yet: goods are received against a sent PO');
    // Nita has no approve right
    expect(await refusal(s.inT(async (ctx) => pos.decide(ctx, await s.who('nita'), big.id, 'approve'), 'nita'))).toMatch(/purchaseOrder_approve/);
    // The Purchase head approves; Send sends it, numbered
    expect((await decide(big.id, 'approve')).status).toBe('approved');
    const sent = await send(big.id);
    expect([sent.status, sent.number]).toEqual(['sent', expect.stringMatching(/^PO-\d{4}-\d{4}$/)]);

    // Another: rejected with a reason, back to draft to be corrected
    const again = await draft(5000);
    await send(again.id);
    expect(await refusal(decide(again.id, 'reject'))).toBe('A reason is required to reject');
    expect((await decide(again.id, 'reject', 'rate above the last purchase')).status).toBe('draft');
    // Below ₹10,000: sent at once, as before
    const small = await draft(400);
    expect((await send(small.id)).status).toBe('sent');
  });
});
