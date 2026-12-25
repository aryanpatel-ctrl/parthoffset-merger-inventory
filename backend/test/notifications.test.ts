/**
 * The notification inbox on the database, fed from business events through the outbox: a client's ArtWork decision
 * reaches the designer who sent the version (the current app's words), once per event; a vendor opening and
 * answering a process step reaches its designer; a supplier's quote or decline the RFQ's maker; nobody to name (an
 * inactive user) goes to the Super Admins. Unread count, mark read, mark all read: each user only their own; a holder
 * of notification_read_all (every Super Admin, owner 2026-11-30), as the current app's Super Admin, sees everyone's, or
 * one user's, and marks one of them read, but the unread count and mark all read take only their own and the ones
 * addressed to no one (owner decisions 2026-10-30, 2026-10-31); reading never writes; another company sees none.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { readOnly } from '../src/common/read-only';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { DomainError } from '../src/core/domain-error';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { OutboxService } from '../src/core/events/outbox.service';
import { OrgService } from '../src/core/org/org.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { ArtworkService, SentLink } from '../src/modules/artwork/artwork.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { ProcessStepsService } from '../src/modules/process-steps/process-steps.service';
import { JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { NOTIFICATION_READ_ALL } from '../src/modules/notifications/notifications.service';
import { RIGHTS } from '../src/modules/users/domain/permission-catalogue';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: { tenantId: string; companyId: string; ahd: string; mode: string; client: string; product: string; paper: string; plates: string; users: Record<string, { id: string; token: string }> };

const CLIENT = 'hetnpatel2004+client1@gmail.com';
const DRIVE = 'https://drive.google.com/file/d/1AbCdEf/view';
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const who = (name: string) => app.get(AuthService).principal(t.users[name].token);
/** An RFQ as the supplier-quote events come from (its document is registered first): the buyer sent it. Every handler
 * of the event reads it, the email planner too (it alerts the RFQ's sender) */
const sentRfq = (id: string) => owner.query(`insert into rfqs (id, tenant_id, company_id, plant_id, sent_by, sent_at) values ($1, $2, $3, $4, $5, now())`, [id, t.tenantId, t.companyId, t.ahd, t.users.buyer.id]);
const inbox = () => app.get(NotificationsService);
const drain = () => app.get(EventDispatcher).drain();
/** The link's secret: the 64-hex token at its path's end or in its query (?token=…) */
const tokenOf = (links: SentLink[], kind: string) => (/([0-9a-f]{64})(?:$|&)/.exec((links.find((l) => l.kind === kind) as SentLink).linkPath) as RegExpExecArray)[1];
const list = async (name: string, query = '') => (await http().get(`/admin/notification${query}`).set(as(name))).body;

/** An order made into its SOB and ArtWork (the ArtWork module makes it) */
const artwork = async () => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000 });
  const { sob } = await app.get(OrderFlowService).completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true } } });
  await app.get(OrderFlowService).completeSob(ctx, sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, sob.id)).find((f) => f.depth === 1 && f.docType === 'AW') as { id: string; label: string };
  await app.get(ArtworkService).update(ctx, aw.id, { nvz: ['Batch No'] });
  return aw;
});
/** The client's decision through their link (opened first on their device) */
const decide = async (links: SentLink[], body: Record<string, unknown>) => {
  const token = tokenOf(links, 'client');
  const device = (await http().get(`/api/public/art-work/parth/${token}`)).headers['x-device-id'];
  const res = await http().post(`/api/public/art-work/parth/${token}/decision`).set('X-Device-Id', device).send(body);
  expect(res.status).toBe(200);
};

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: '24AAACP1234A1Z' + gstinCheckChar('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const client = await app.get(ClientsService).create(ctx, { name: 'Acme Pharma Ltd', gstin: '27AAACA1234A1Z' + gstinCheckChar('27AAACA1234A1Z'), email: CLIENT, addresses: [{ kind: 'office', address: '17 B Example Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    await app.get(MachinesService).create(ctx, { name: 'Demo Press 102', machineType: 'Printing', plateType: 'CTP', plateLengthMm: 790, plateWidthMm: 1030, gripperMm: 10 });
    return {
      companyId: c.id, ahd: ahd.id, client: client.id,
      mode: (await app.get(OrderModesService).create(ctx, { name: 'EMail' })).id,
      product: (await app.get(ProductsService).create(ctx, { name: 'Demo 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      paper: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'Demo Mill', widthIn: 20, lengthIn: 30 } })).id,
      plates: (await app.get(SuppliersService).create(ctx, { name: 'Example Plates', gstRegistrationType: 'unregistered', email: 'patelaryan2707+plates@gmail.com', roles: ['tooling'] })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  // The Super Admin role is the all-rights one (its flag)
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions, all_rights) values ($1, $2, $3, $4) returning id`, [tenantId, name, perms, name === 'Super Admin'])).rows[0].id;
  const assignments: [string, string][] = [
    // Every other right: everyone's notifications are a right of their own
    ['admin', await role('Admin', RIGHTS.map((r) => r.key).filter((k) => k !== NOTIFICATION_READ_ALL))],
    ['boss', await role('Super Admin', [])],
    ['office', await role('Office', [NOTIFICATION_READ_ALL])],
    ['designer', await role('Designer', ['artWork_read', 'artWork_update', 'printingPlate_read', 'printingPlate_update'])],
    ['buyer', await role('Buyer', ['rfq_read', 'rfq_create'])],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

describe('fed from business events', () => {
  test('a client\'s ArtWork decision reaches the designer who sent it, in the current app\'s words, once per event; only they read and mark it', async () => {
    const aw = await artwork();
    const first = await inT((ctx) => app.get(ArtworkService).sendLink(ctx, aw.id, { driveLinks: [DRIVE] }), 'designer');
    await decide(first.links, { decision: 'Need Correction', notes: 'logo bigger', clientName: 'Test Contact' });
    await drain();
    await drain();
    const mine = await list('designer');
    expect(mine.data.data).toEqual([{
      id: expect.any(String), type: 'Correction Required', message: 'Artwork requires correction. "logo bigger"', readAt: null, isRead: false, createdBy: `Test Contact (${CLIENT})`,
      recipientUserId: t.users.designer.id, recipientName: 'designer', createdAt: expect.any(String), eventType: 'AW.decision', docType: 'AW', docId: aw.id, number: aw.label,
      productName: 'Demo 40 carton',
    }]);
    expect((await owner.query(`select count(*)::int as n from event_handler_runs where handler = 'notifications.inbox.AW.decision'`)).rows[0].n).toBe(1);
    expect([(await list('admin')).data.pagination.total, (await http().get('/admin/notification/unread-count').set(as('designer'))).body.data]).toEqual([0, { unread: 1 }]);
    // A Super Admin sees everyone's, as the current app; their badge counts only their own (owner decision 2026-10-31)
    expect([(await list('boss')).data.data.map((n: { recipientUserId: string }) => n.recipientUserId), (await http().get('/admin/notification/unread-count').set(as('boss'))).body.data])
      .toEqual([[t.users.designer.id], { unread: 0 }]);

    // Another user can't mark it; its own reader marks it once
    const id = mine.data.data[0].id;
    expect((await http().patch(`/admin/notification/${id}/read`).set(as('admin'))).body).toEqual({ status: false, message: 'Notification not found' });
    const read = (await http().patch(`/admin/notification/${id}/read`).set(as('designer'))).body;
    expect([read.message, read.data.isRead]).toEqual(['Notification marked as read', true]);
    const again = (await http().patch(`/admin/notification/${id}/read`).set(as('designer'))).body.data;
    expect(again.readAt).toBe(read.data.readAt);
    expect((await http().get('/admin/notification/unread-count').set(as('designer'))).body.data.unread).toBe(0);

    // The next version approved: Approved, unread first in the list filter; mark all read takes only theirs
    const second = await inT((ctx) => app.get(ArtworkService).sendLink(ctx, aw.id, { driveLinks: [DRIVE] }), 'designer');
    await decide(second.links, { decision: 'Approve' });
    await drain();
    expect((await list('designer', '?unreadOnly=true')).data.data.map((n: { type: string; message: string }) => [n.type, n.message])).toEqual([['Approved', 'Artwork has been approved by the client.']]);
    expect((await list('designer', '?type=Approved')).data.pagination.total).toBe(1);
    expect((await list('designer', '?type=Maybe')).message).toBe('The type is one of: Approved, Correction Required, Rejected, System Notification');
    expect((await http().patch('/admin/notification/read-all').set(as('admin'))).body.data).toEqual({ marked: 0 });
    expect((await http().patch('/admin/notification/read-all').set(as('designer'))).body).toEqual({ status: true, message: 'All notifications marked as read', data: { marked: 1 } });
  });

  test('a vendor opening and answering a process step reaches its designer', async () => {
    const aw = await artwork();
    await owner.query(`update documents set status = 'approved' where id = $1`, [aw.id]);
    await owner.query('update artworks set locked_at = now() where id = $1', [aw.id]);
    const sheet = await inT((ctx) => app.get(JobSheetService).create(ctx, {
      plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, machineName: 'demo press 102', frontImageUrl: 'https://files.example/front.png', rows: [{ artworkId: aw.id, ups: 4, productionQty: 10000 }],
    }));
    const steps = app.get(ProcessStepsService);
    const plate = (await inT((ctx) => steps.makeFromSheet(ctx, { jobSheetId: sheet.id, kind: 'printing_plate' }))).steps[0];
    const sent = await inT((ctx) => steps.send(ctx, plate.id, { supplierId: t.plates, sendToVendor: true, fileUrl: 'https://files.example/plates/front.pdf' }), 'designer');
    const token = (sent.links.find((l) => l.kind === 'vendor') as { linkPath: string }).linkPath.split('/').at(-1) as string;
    expect((await http().get(`/api/public/process-step/parth/${token}`)).status).toBe(200);
    expect((await http().post(`/api/public/process-step/parth/${token}/response`).send({ answer: 'needs change', message: 'Gripper side unclear' })).status).toBe(200);
    await drain();
    expect((await list('designer')).data.data.map((n: { message: string; createdBy: string | null; number: string }) => [n.message, n.createdBy, n.number])).toEqual([
      [`Vendor has replied to ${plate.number}: needs a change, "Gripper side unclear"`, 'patelaryan2707+plates@gmail.com', plate.number],
      [`The vendor has opened/downloaded the file of ${plate.number}.`, null, plate.number],
    ]);
  });

  test('a supplier\'s quote reaches the RFQ\'s maker; nobody to name goes to the Super Admins; a Super Admin sees everyone\'s and marks one, but the badge and mark all read take only their own and the Super Admins\'', async () => {
    const rfq = randomUUID();
    await inT((ctx) => app.get(DocumentService).register(ctx, { id: rfq, docType: 'RFQ', companyId: t.companyId, plantId: t.ahd }), 'buyer');
    await sentRfq(rfq);
    const publish = (type: string, payload: Record<string, unknown>) => inT((ctx) => app.get(OutboxService).publish(ctx, { type, docType: 'RFQ', docId: rfq, payload }));
    await publish('RFQ.supplier_quoted', { number: 'RFQ-X', supplierName: 'Example Paper Mart', quoteNumber: 'QT-2026-0004', revision: 1, contactName: 'Sales Desk', notifyInternal: true });
    await drain();
    const [quoted] = (await list('buyer')).data.data;
    // The notification carries the document's own number
    expect([quoted.message, quoted.number, quoted.createdBy]).toEqual([expect.stringMatching(/^Example Paper Mart sent quote QT-2026-0004 for /), quoted.number, 'Sales Desk (Example Paper Mart)']);
    expect(quoted.number).toMatch(/^RFQ-/);

    // The buyer has left: their RFQ's next news goes to the Super Admins (as the current app's unaddressed ones)
    await owner.query(`update users set status = 0 where id = $1`, [t.users.buyer.id]);
    await publish('RFQ.supplier_declined', { number: 'RFQ-X', supplierName: 'Example Paper Mart', reason: 'No 300 GSM in stock' });
    await drain();
    // The Super Admin sees everyone's (the unaddressed one and the buyer's), newest first, as the current app
    const boss = await list('boss');
    expect(boss.data.data.map((n: { message: string; recipientUserId: string | null }) => [n.message, n.recipientUserId])).toEqual([
      [expect.stringMatching(/declined to quote for RFQ-.*: No 300 GSM in stock$/), null], [quoted.message, t.users.buyer.id],
    ]);
    expect((await list('admin')).data.pagination.total).toBe(0);
    // One user's (userId, or the current app's userFilter) or everyone's; others may not
    expect((await list('boss', `?userId=${t.users.buyer.id}`)).data.data.map((n: { eventType: string }) => n.eventType)).toEqual(['RFQ.supplier_quoted']);
    expect((await list('boss', `?userFilter=${t.users.buyer.id}`)).data.data.map((n: { eventType: string }) => n.eventType)).toEqual(['RFQ.supplier_quoted']);
    expect((await list('boss', '?all=true')).data.pagination.total).toBe(2);
    // The right on its own, without the Super Admin's flag, sees them too; every other right does not
    expect((await list('office', '?all=true')).data.pagination.total).toBe(2);
    const refused = 'Other users\' notifications need the right to see everyone\'s notifications (notification_read_all)';
    expect(await list('admin', '?all=true')).toEqual({ status: false, message: refused });
    expect((await list('admin', `?userId=${t.users.buyer.id}`)).message).toBe(refused);
    expect((await list('admin', `?userFilter=${t.users.buyer.id}`)).message).toBe(refused);
    expect((await list('admin', '?userId=nobody')).message).toBe('Not a valid user id: nobody');
    // Mark all read and the badge take only the caller's own (owner decisions 2026-10-30, 2026-10-31): a Super Admin's
    // are theirs and the ones addressed to the Super Admins (nobody named), never the buyer's; nor are the Super
    // Admins' anyone else's (an Admin holding every other right does not see them)
    const unread = async () => (await owner.query(`select user_id from notifications where read_at is null order by created_at`)).rows.map((r: { user_id: string | null }) => r.user_id);
    const badge = async (name: string) => (await http().get('/admin/notification/unread-count').set(as(name))).body.data;
    expect([await badge('boss'), await badge('admin')]).toEqual([{ unread: 1 }, { unread: 0 }]);
    expect((await http().patch('/admin/notification/read-all').set(as('admin'))).body.data).toEqual({ marked: 0 });
    expect((await http().patch('/admin/notification/read-all').set(as('boss'))).body).toEqual({ status: true, message: 'All notifications marked as read', data: { marked: 1 } });
    expect([await unread(), await badge('boss')]).toEqual([[t.users.buyer.id], { unread: 0 }]);
    // News of the Super Admin's own RFQ, and more for the Super Admins: the badge counts those two, mark all read takes
    // those two alone; the list still shows everyone's
    const own = randomUUID();
    await inT((ctx) => app.get(DocumentService).register(ctx, { id: own, docType: 'RFQ', companyId: t.companyId, plantId: t.ahd }), 'boss');
    await sentRfq(own);
    await inT((ctx) => app.get(OutboxService).publish(ctx, { type: 'RFQ.supplier_quoted', docType: 'RFQ', docId: own, payload: { supplierName: 'Example Board Co', quoteNumber: 'QT-2026-0005', revision: 1 } }));
    await publish('RFQ.supplier_declined', { number: 'RFQ-X', supplierName: 'Example Board Co', reason: 'Out of 350 GSM' });
    await drain();
    expect((await list('boss', `?userId=${t.users.boss.id}&unreadOnly=true`)).data.data.map((n: { message: string }) => n.message)).toEqual([expect.stringMatching(/^Example Board Co sent quote QT-2026-0005 for /)]);
    expect([await badge('boss'), (await list('boss', '?unreadOnly=true')).data.pagination.total]).toEqual([{ unread: 2 }, 3]);
    expect((await http().patch('/admin/notification/read-all').set(as('boss'))).body.data).toEqual({ marked: 2 });
    expect([await unread(), await badge('boss')]).toEqual([[t.users.buyer.id], { unread: 0 }]);
    // Another user can't mark the buyer's; the Super Admin still marks one they see by itself (the buyer's)
    expect((await http().patch(`/admin/notification/${quoted.id}/read`).set(as('admin'))).status).toBe(404);
    expect((await http().patch(`/admin/notification/${quoted.id}/read`).set(as('boss'))).body.data).toMatchObject({ id: quoted.id, isRead: true });
    expect(await unread()).toEqual([]);
    expect((await http().patch('/admin/notification/read-all').set(as('boss'))).body.data).toEqual({ marked: 0 });
  });
});

describe('reading', () => {
  test('never writes (a read-only transaction); another company sees none of it', async () => {
    const rfq = randomUUID();
    await inT((ctx) => app.get(DocumentService).register(ctx, { id: rfq, docType: 'RFQ', companyId: t.companyId }), 'buyer');
    await sentRfq(rfq);
    await inT((ctx) => app.get(OutboxService).publish(ctx, { type: 'RFQ.supplier_quoted', docType: 'RFQ', docId: rfq, payload: { supplierName: 'Example', quoteNumber: 'QT-1' } }));
    await drain();
    const state = async () => (await owner.query(`select (select count(*) from change_log) as c, (select count(*) from outbox_events) as o, (select string_agg(coalesce(read_at::text, '-'), ',') from notifications) as r`)).rows[0];
    const before = await state();
    await list('buyer');
    await http().get('/admin/notification/unread-count').set(as('buyer'));
    expect(await state()).toEqual(before);
    expect(await refusal(inT(async (ctx) => inbox().markAllRead(await readOnly(ctx), await who('buyer')), 'buyer'))).toMatch(/read-only transaction/);

    const [{ id: bravo }] = (await owner.query(`insert into tenants (code, name) values ('bravo', 'Bravo Packaging') returning id`)).rows;
    await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'buyer', 'Bravo buyer', $2)`, [bravo, await bcrypt.hash('pw', 4)]);
    const token = (await http().post('/admin/auth/login').send({ userName: 'buyer', password: 'pw', company: 'bravo' })).body.accessToken;
    const theirs = await http().get('/admin/notification').set({ Authorization: `Bearer ${token}` });
    expect([theirs.body.data.pagination.total, (await list('buyer')).data.pagination.total]).toEqual([0, 1]);
  });
});
