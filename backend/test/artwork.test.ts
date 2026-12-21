/**
 * ArtWorks on the database: made when the SOB is completed (A-1, one open per SOB, the SOB and order wait for it);
 * the design sent with one link per recipient, kept only as hashes; the client's decision through the public page
 * (approve, need correction → the next version, reject), once, on the latest entry, never by a viewer, only from the
 * phone and the computer that first opened the link (no header gets past; read-only links bind nothing); wrong,
 * expired and withdrawn links; reminders 1 to 5 in order, the same link again; approved by us without the client (on
 * the date typed); withdraw, revert, cancel; rights per step; a GET writes nothing.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { SettingsService } from '../src/core/settings/settings.service';
import { OrgService } from '../src/core/org/org.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { ARTWORK_LINK_DAYS, ARTWORK_PREPRESS_REQUIRED, ArtworkInput, ArtworkService, ReminderInput, SendInput, SentLink } from '../src/modules/artwork/artwork.service';
import { hashOf, newSecret } from '../src/modules/artwork/domain/tokens';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { startApp } from './helpers';
import { FilesService } from '../src/integration/files/files.service';
import { fingerprintProblems } from '../src/modules/artwork/artwork-fingerprint.service';
import { AuthService } from '../src/modules/auth/auth.service';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: { tenantId: string; companyId: string; plant: string; mode: string; client: string; product: string; users: Record<string, { id: string; token: string }> };

const DRIVE = 'https://drive.google.com/file/d/1AbCdEf/view';
const CLIENT = 'hetnpatel2004+artwork-sunpharma-com@gmail.com';
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'designer') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const aws = () => app.get(ArtworkService);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const count = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0].n as number;

const update = (id: string, input: ArtworkInput) => inT((ctx) => aws().update(ctx, id, input));
const send = (id: string, input: SendInput = {}) => inT((ctx) => aws().sendLink(ctx, id, { driveLinks: [DRIVE], ...input }));
const remind = (id: string, reminderNo?: number, input: Omit<ReminderInput, 'reminderNo'> = {}) => inT((ctx) => aws().sendReminder(ctx, id, { reminderNo, ...input }));
const get = (id: string) => inT((ctx) => aws().get(ctx, id));
/** The link's secret: the 64-hex token in its path's query (?company=…&token=…) */
const secretOf = (linkPath: string) => (/[?&]token=([0-9a-f]{64})/.exec(linkPath) as RegExpExecArray)[1];
const tokenOf = (links: SentLink[], kind: string) => secretOf((links.find((l) => l.kind === kind) as SentLink).linkPath);

/** A phone's browser (the link is held by one phone and one computer); without it, a computer's */
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
/** The public page, as the client's browser calls it (a device id, when the browser has one) */
const view = (token: string, device?: string | null, company = 'parth', agent?: string) => {
  const r = http().get(`/api/public/art-work/${company}/${token}`);
  if (agent) r.set('User-Agent', agent);
  return device ? r.set('X-Device-Id', device) : r;
};
const decide = (token: string, device: string | null, body: Record<string, unknown>, agent?: string) => {
  const r = http().post(`/api/public/art-work/parth/${token}/decision`);
  if (agent) r.set('User-Agent', agent);
  return (device ? r.set('X-Device-Id', device) : r).send(body);
};
/** Opened on a new device: the id the page gave it */
const open = async (token: string, device?: string, agent?: string) => {
  const res = await view(token, device, 'parth', agent);
  expect(res.status).toBe(200);
  return res.headers['x-device-id'] as string;
};

/** An order taken and completed, its SOB said and completed: its ArtWork */
const toArtwork = async (input: Record<string, unknown> = {}) => inT(async (ctx) => {
  const [order] = await app.get(OrdersService).create(ctx, { plantId: t.plant, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, ...input });
  const { sob } = await app.get(OrderFlowService).completeOrder(ctx, order.id);
  await app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true } } });
  await app.get(OrderFlowService).completeSob(ctx, sob.id);
  return { order, sob, aw: (await aws().openOfSob(ctx, sob.id)) as Awaited<ReturnType<ArtworkService['get']>> };
}, 'admin');

/** An ArtWork with its NVZ, ready to go out */
const ready = async (input: ArtworkInput = {}) => {
  const made = await toArtwork();
  await update(made.aw.id, { nvz: ['Batch No'], ...input });
  return made;
};

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  // A stand-in for the Job Sheet a later module makes from an approved ArtWork
  const types = app.get(DocumentTypeRegistry);
  if (!types.has('TJS')) types.register({ type: 'TJS', label: 'Job Sheet', numberPattern: 'TJS-{#}', readRights: ['jobSheetPreparation_read'], lifecycle: defineLifecycle({ initial: 'open', closed: ['cancelled'], actions: { cancel: { from: ['open'], to: 'cancelled' } } }) });
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: '24AAACP1234A1Z' + gstinCheckChar('24AAACP1234A1Z') });
    const plant = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const office = { kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' };
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', email: CLIENT, addresses: [office] });
    const product = await app.get(ProductsService).create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 });
    return { companyId: c.id, plant: plant.id, mode: mode.id, client: client.id, product: product.id };
  });
  const hash = await bcrypt.hash('pw', 4);
  const roles: Record<string, string[]> = {
    designer: ['artWork_read', 'artWork_update', 'artWork_create'],
    reader: ['artWork_read'],
    reverter: ['artWork_read', 'artWork_revert'],
    admin: ['*'],
  };
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, perms] of Object.entries(roles)) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [tenantId, id, roleId]);
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

describe('made from the SOB', () => {
  test('A-1, pending, when its SOB is completed, in the flow; one open per SOB; the SOB and order wait for it; a new one once it is cancelled', async () => {
    const { order, sob, aw } = await toArtwork({ artworkNumber: 'PNT-40' });
    expect([aw.number, aw.status, aw.currentVersion, aw.versions, aw.sob.number, aw.order.number, aw.order.artworkNumber, aw.nextReminder]).toEqual(['A-1', 'pending', 0, [], 'SOB-1', 'OR-1', 'PNT-40', null]);
    expect(aw.flow.map((f) => [f.label, f.relation, f.depth])).toEqual([['OR-1', 'booked_as', -2], ['SOB-1', 'designed_as', -1]]);
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, order.id))).map((f) => [f.label, f.depth])).toEqual([['SOB-1', 1], ['A-1', 2]]);
    expect(await count(`select count(*)::int as n from outbox_events where type = 'AW.create'`)).toBe(1);
    expect(await refusal(inT((ctx) => aws().create(ctx, sob.id)))).toBe('SOB-1 already has A-1');
    // Nothing it was made from goes back while it is open
    // (An SOB cancelled takes its open ArtWork with it: the order flow's tests.) The order alone, outside the flow, still refuses
    expect(await refusal(inT((ctx) => app.get(OrdersService).cancel(ctx, order.id, 'client cancelled')))).toBe("Can't cancel OR-1: SOB-1 (complete), A-1 (pending) are still open. Deal with them first.");

    expect(await refusal(inT((ctx) => aws().cancel(ctx, aw.id, ' ')))).toBe('A reason is required to cancel A-1');
    expect((await inT((ctx) => aws().cancel(ctx, aw.id, 'design to be redone from scratch'))).status).toBe('cancelled');
    // A new one by hand for the completed SOB (its right: artWork_create); not for an SOB still pending
    const again = await http().post('/admin/art-work').set(as('designer')).send({ sobId: sob.id });
    expect([again.status, again.body.message, again.body.data.number, again.body.data.status]).toEqual([201, 'ArtWork made', 'A-2', 'pending']);
    expect((await http().post('/admin/art-work').set(as('reader')).send({ sobId: sob.id })).body.message).toBe('You do not have the right to do this (artWork_create)');
    const pending = await inT(async (ctx) => {
      const [o] = await app.get(OrdersService).create(ctx, { plantId: t.plant, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 500 });
      return (await app.get(OrderFlowService).completeOrder(ctx, o.id)).sob;
    });
    expect(await refusal(inT((ctx) => aws().create(ctx, pending.id)))).toBe('SOB-2 is pending: its ArtWork is made when it is complete');
  });
});

describe('the client\'s approval', () => {
  test('sent: NVZ and the design first; one link per recipient, kept only as hashes; the client opens it (device bound) and approves, once', async () => {
    const { aw } = await toArtwork({ artworkNumber: 'PNT-40' });
    expect(await refusal(send(aw.id))).toBe('A-1 needs its NVZ before the design goes out');
    await update(aw.id, { nvz: ['Batch No'], artworkEmail: 'hetnpatel2004+design-sunpharma-com@gmail.com', viewerEmails: ['hetnpatel2004+qa-sunpharma-com@gmail.com', CLIENT] });
    expect(await refusal(send(aw.id, { driveLinks: [] }))).toBe('Give the design: its Google Drive links or page images');
    const sent = await send(aw.id);
    expect(sent.links.map((l) => [l.email, l.kind])).toEqual([[CLIENT, 'client'], ['hetnpatel2004+design-sunpharma-com@gmail.com', 'artwork'], ['hetnpatel2004+qa-sunpharma-com@gmail.com', 'viewer']]);
    expect(sent.artwork).toMatchObject({ status: 'approval_pending', currentVersion: 1, nextReminder: 1, designerId: t.users.designer.id });
    expect(sent.artwork.versions.map((v) => [v.entryNo, v.versionNumber, v.kind, v.driveLinks, v.links.map((l) => [l.kind, l.opened])]))
      .toEqual([[1, 1, 'sent', [DRIVE], [['client', false], ['artwork', false], ['viewer', false]]]]);
    // Only the hashes are kept: no table holds a token (the links are in the sender's answer and the mailer's event)
    const raws = sent.links.map((l) => secretOf(l.linkPath));
    expect((await owner.query('select token_hash from artwork_tokens order by created_at')).rows.map((r) => r.token_hash).sort()).toEqual(raws.map(hashOf).sort());
    for (const raw of raws) {
      expect(await count(`select count(*)::int as n from artwork_tokens t where t::text like $1`, [`%${raw}%`])).toBe(0);
      expect(await count(`select count(*)::int as n from change_log c where c::text like $1`, [`%${raw}%`])).toBe(0);
    }
    const [event] = (await owner.query(`select payload from outbox_events where type = 'AW.send_link'`)).rows;
    expect(event.payload).toMatchObject({ number: 'A-1', version: 1, entryNo: 1, artworkNumber: 'PNT-40', productName: 'Pantop 40 carton', driveLinks: [DRIVE], notifyInternal: true, attachmentRequired: false });
    expect(event.payload.recipients).toEqual(sent.links);
    // The screens' page (/public/art-work/approval/<the ArtWork's 24-hex id>), the company and the secret in the query
    expect(sent.links[0].linkPath).toBe(`/public/art-work/approval/${sent.artwork.id.replace(/-/g, '').slice(0, 24)}?company=parth&token=${raws[0]}`);

    // The client opens it: the page shows the design and the order's figures (no rate); the device is bound
    const page = await view(raws[0]);
    const device = page.headers['x-device-id'];
    expect([page.status, page.body.data.deviceId === device, page.headers['set-cookie'][0]]).toEqual([200, true, expect.stringMatching(new RegExp(`^aw_device=${device}; .*HttpOnly`))]);
    expect(page.body.data).toMatchObject({ number: 'A-1', status: 'approval_pending', artworkNumber: 'PNT-40', productName: 'Pantop 40 carton', quantity: 10000, gsm: 300, nvz: ['Batch No'],
      link: { kind: 'client', email: CLIENT, version: 1, viewer: false, latest: true, canDecide: true, whyNot: null }, design: { version: 1, driveLinks: [DRIVE] }, decision: null });
    expect(page.body.data.rate).toBeUndefined();
    expect((await get(aw.id)).versions[0].links[0].opened).toBe(true);

    // The client and the artwork email decide at the same moment: one decision only
    const design = await open(raws[1]);
    const both = await Promise.all([
      decide(raws[0], device, { decision: 'Approve', clientName: 'Ravi Shah', notes: 'looks good' }),
      decide(raws[1], design, { decision: 'Reject', notes: 'wrong logo' }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = both.find((r) => r.status === 200) as (typeof both)[number];
    expect(both.find((r) => r.status === 409)?.body.message).toBe('This version has already been decided');
    const after = await get(aw.id);
    expect(after.status).toBe(won.body.data.status);
    expect(await count('select count(*)::int as n from artwork_decisions')).toBe(1);
    expect((await decide(raws[0], device, { decision: 'Approve' })).body).toEqual({ status: false, message: 'This version has already been decided' });

    // Who decided, in the change log and the mailer's event
    const d = after.versions[0].decision as NonNullable<(typeof after.versions)[number]['decision']>;
    const [log] = (await owner.query(`select reason from change_log where doc_id = $1 and action = 'transition' order by seq desc limit 1`, [aw.id])).rows;
    const [decided] = (await owner.query(`select payload from outbox_events where type = 'AW.decision'`)).rows;
    if (d.decision === 'approved') {
      expect([after.status, after.approvedAt !== null, d.email, d.clientName, log.reason]).toEqual(['approved', true, CLIENT, 'Ravi Shah', `By ${CLIENT} (Ravi Shah): looks good`]);
      expect(decided.payload).toMatchObject({ decision: 'approved', email: CLIENT, confirmTo: CLIENT, version: 1, kind: 'client' });
      // Approved: its NVZ is what was approved
      expect(await refusal(update(aw.id, { nvz: ['No'] }))).toBe("A-1 is approved: its NVZ can't change (revert the approval first)");
    } else {
      expect([after.status, d.email, log.reason]).toEqual(['rejected', 'hetnpatel2004+design-sunpharma-com@gmail.com', 'By hetnpatel2004+design-sunpharma-com@gmail.com: wrong logo']);
    }
  });

  test('Need Correction: the next version goes out and is approved; the earlier link only shows its own version', async () => {
    const { aw } = await ready();
    const first = await send(aw.id, { pages: [{ pageNumber: 1, imageUrl: 'https://cdn.example.com/a1-p1.jpg' }] });
    const v1 = tokenOf(first.links, 'client');
    const device = await open(v1);
    const asked = await decide(v1, device, { decision: 'Need Correction', notes: 'logo bigger', annotations: [{ page: 1, path: 'M0 0 L9 9' }], clientAttachments: ['https://cdn.example.com/marked.pdf'] });
    expect([asked.status, asked.body.data.status, asked.body.data.decision]).toEqual([200, 'correction_required', expect.objectContaining({ decision: 'correction_required', notes: 'logo bigger', attachmentUrl: 'https://cdn.example.com/marked.pdf' })]);
    expect((await get(aw.id)).nextReminder).toBeNull();

    const second = await send(aw.id, { driveLinks: ['https://drive.google.com/file/d/2NewOne/view'] });
    expect(second.artwork.versions.map((v) => [v.entryNo, v.versionNumber, v.decision?.decision ?? null])).toEqual([[1, 1, 'correction_required'], [2, 2, null]]);
    expect([second.artwork.currentVersion, second.artwork.status]).toEqual([2, 'approval_pending']);
    // The earlier link: its own version, read only
    const old = await view(v1, device);
    expect([old.status, old.body.data.design.version, old.body.data.link.canDecide, old.body.data.link.whyNot]).toEqual([200, 1, false, 'This link is no longer active: a newer one has been sent for this ArtWork']);
    expect((await decide(v1, device, { decision: 'Approve' })).body.message).toBe('This link is no longer active: a newer one has been sent for this ArtWork');
    // The new link, opened in the same browser: the device it already has is bound
    const v2 = tokenOf(second.links, 'client');
    expect(await open(v2, device)).toBe(device);
    const ok = await decide(v2, device, { decision: 'Approved' });
    expect([ok.body.data.status, ok.body.data.versions.map((v: { version: number; decision: string }) => [v.version, v.decision])]).toEqual(['approved', [[1, 'correction_required'], [2, 'approved']]]);
  });

  test('rejected: sent again as the next version (not approved by us from there)', async () => {
    const { aw } = await ready();
    const first = await send(aw.id, { attachmentRequired: true });
    const token = tokenOf(first.links, 'client');
    const device = await open(token);
    expect((await decide(token, device, { decision: 'Reject', notes: 'wrong product' })).body.data.status).toBe('rejected');
    expect(await refusal(inT((ctx) => aws().approveInternal(ctx, aw.id, { imageUrl: 'https://cdn.example.com/final.jpg' })))).toBe("Can't approve internally A-1: it is rejected");
    const again = await send(aw.id);
    expect([again.artwork.status, again.artwork.currentVersion]).toEqual(['approval_pending', 2]);
  });

  test('viewers see, never decide; wrong, unknown and expired links; the device lock, which no header gets past', async () => {
    const { aw } = await ready({ viewerEmails: ['hetnpatel2004+qa-sunpharma-com@gmail.com'], artworkEmail: 'hetnpatel2004+design-sunpharma-com@gmail.com' });
    const { links } = await send(aw.id);
    const viewer = tokenOf(links, 'viewer');
    // A viewer's link can't decide: it opens read only on any device and binds none
    const viewerDevice = await open(viewer);
    expect(viewerDevice).toBeUndefined();
    const seen = await view(viewer, newSecret().raw);
    expect(seen.body.data.link).toMatchObject({ viewer: true, canDecide: false, whyNot: 'Viewers can see the design but not decide on it' });
    const refused = await decide(viewer, viewerDevice, { decision: 'Approve' });
    expect([refused.status, refused.body]).toEqual([403, { status: false, message: 'Viewers can see the design but not decide on it' }]);

    for (const [token, company] of [[newSecret().raw, 'parth'], ['abc', 'parth'], [tokenOf(links, 'client'), 'bravo']]) {
      const res = await view(token, null, company);
      expect([res.status, res.body.message]).toEqual([404, 'This approval link is not valid']);
    }

    const client = tokenOf(links, 'client');
    expect((await decide(client, null, { decision: 'Approve' })).body.message).toBe('Open the approval link first');
    const device = await open(client);
    const elsewhere = 'This approval link can only be used on the device that first opened it';
    expect([(await view(client)).status, (await view(client)).body.message]).toEqual([403, elsewhere]);
    // A signed-in user's token is no way past it (the current app let any Authorization header through)
    expect((await view(client).set(as('admin'))).body.message).toBe(elsewhere);
    expect((await decide(client, null, { decision: 'Approve' }).set(as('admin'))).body.message).toBe(elsewhere);
    expect((await decide(client, newSecret().raw, { decision: 'Approve' })).body.message).toBe(elsewhere);
    // The device as the browser keeps it (the cookie the page set)
    const viaCookie = await http().post(`/api/public/art-work/parth/${client}/decision`).set('Cookie', `aw_device=${device}`).send({ decision: 'Approve' });
    expect([viaCookie.status, viaCookie.body.data.status]).toEqual([200, 'approved']);

    await owner.query(`update artwork_tokens set expires_at = now() - interval '1 minute' where token_hash = $1`, [hashOf(tokenOf(links, 'artwork'))]);
    expect((await view(tokenOf(links, 'artwork'))).body).toEqual({ status: false, message: 'This approval link has expired: ask for a new one' });
  });

  test('a link that may decide is held by one phone and one computer (TEAM); each decides as its own kind; decided, it opens read only anywhere', async () => {
    const { aw } = await ready();
    const { links } = await send(aw.id);
    const client = tokenOf(links, 'client');
    const computer = await open(client);
    const phone = await open(client, undefined, PHONE);
    expect([typeof computer, typeof phone, computer === phone]).toEqual(['string', 'string', false]);
    const [row] = (await owner.query('select device_hash, mobile_device_hash from artwork_tokens where token_hash = $1', [hashOf(client)])).rows;
    expect(row).toEqual({ device_hash: hashOf(computer), mobile_device_hash: hashOf(phone) });
    // A second computer or a second phone: refused
    const elsewhere = 'This approval link can only be used on the device that first opened it';
    expect((await view(client, newSecret().raw)).body.message).toBe(elsewhere);
    expect((await view(client, newSecret().raw, 'parth', PHONE)).body.message).toBe(elsewhere);
    expect((await view(client, computer)).status).toBe(200);
    expect((await view(client, phone, 'parth', PHONE)).status).toBe(200);
    // The phone's id from a computer is not the computer's
    expect((await decide(client, phone, { decision: 'Approve' })).body.message).toBe(elsewhere);
    const decided = await decide(client, phone, { decision: 'Need Correction', notes: 'bigger logo' }, PHONE);
    expect(decided.body.data.status).toBe('correction_required');
    // Decided: read only on any device, and nothing more is bound
    const later = await view(client, newSecret().raw, 'parth', PHONE);
    expect([later.status, later.body.data.link.canDecide, later.headers['x-device-id']]).toEqual([200, false, undefined]);
    expect((await owner.query('select mobile_device_hash from artwork_tokens where token_hash = $1', [hashOf(client)])).rows[0].mobile_device_hash).toBe(hashOf(phone));
  });

  test('a link never expires by default (artwork.link_valid_days 0, as TEAM\'s); with days set it stops after them', async () => {
    const { aw } = await ready();
    const sent = await send(aw.id);
    expect(sent.links[0].expiresAt).toBeNull();
    expect(await count('select count(*)::int as n from artwork_tokens where artwork_id = $1 and expires_at is null', [aw.id])).toBe(1);
    expect((await view(tokenOf(sent.links, 'client'))).status).toBe(200);
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_LINK_DAYS, 3, {}));
    const again = await send(aw.id);
    expect(new Date(again.links[0].expiresAt as string).getTime()).toBeGreaterThan(Date.now() + 2.9 * 864e5);
  });

  test('the signed copy asked for: the client may still approve without it (TEAM\'s Proceed Without File); the change log says so', async () => {
    const { aw } = await ready();
    const { links } = await send(aw.id, { attachmentRequired: true });
    const token = tokenOf(links, 'client');
    const ok = await decide(token, await open(token), { decision: 'Approve', clientName: 'Ravi Shah' });
    expect([ok.status, ok.body.data.status]).toEqual([200, 'approved']);
    const [log] = (await owner.query(`select reason from change_log where doc_id = $1 and action = 'transition' order by seq desc limit 1`, [aw.id])).rows;
    expect(log.reason).toBe(`By ${CLIENT} (Ravi Shah) without the signed copy asked for`);
  });

  test('the client\'s page shows every version with its design and marks (TEAM); each entry by its own id, as the form\'s View names it', async () => {
    const { aw } = await ready();
    const first = await send(aw.id, { pages: [{ pageNumber: 1, imageUrl: 'https://cdn.example.com/a1-p1.jpg' }] });
    const v1 = tokenOf(first.links, 'client');
    const marks = ['data:image/jpeg;base64,AAAA'];
    await decide(v1, await open(v1), { decision: 'Need Correction', notes: 'logo bigger', annotations: marks });
    const NEXT = 'https://drive.google.com/file/d/2NewOne/view';
    const second = await send(aw.id, { driveLinks: [NEXT] });
    const path = (second.links.find((l) => l.kind === 'client') as SentLink).linkPath;
    const page = await http().get(`/compat/api${path}`);
    expect(page.status).toBe(200);
    const versions = page.body.data.versions as { _id: string; versionNumber: number; googleDriveLinks: string[]; artworkPages: unknown[]; clientAnnotations: unknown[]; clientNotes: string; approvalToken?: string }[];
    expect(versions.map((v) => [v.versionNumber, v.googleDriveLinks, v.artworkPages.length, v.clientAnnotations, v.clientNotes, !!v.approvalToken]))
      .toEqual([[1, [DRIVE], 1, marks, 'logo bigger', false], [2, [NEXT], 0, [], '', true]]);
    const legacy = (id: string) => id.replace(/-/g, '').slice(0, 24);
    expect(versions.map((v) => v._id)).toEqual((await get(aw.id)).versions.map((e) => legacy(e.id)));
    // The form's View of the first entry (entryId: the same id) opens that one
    const preview = await http().get(`/compat/admin/art-work/${legacy(aw.id)}/preview?entryId=${versions[0]._id}`).set(as('designer'));
    expect([preview.status, preview.body.data.previewEntryNo]).toEqual([200, 1]);
  });
});

describe('reminders', () => {
  test('1 to 5 in order while the client has not decided; each sends the same link again (TEAM): it keeps working on its device; a new version starts again', async () => {
    const { aw } = await ready();
    expect(await refusal(remind(aw.id))).toBe("Reminders go only while A-1 waits for the client's decision on the version sent (it is pending)");
    const sent = await send(aw.id);
    const client = tokenOf(sent.links, 'client');
    const device = await open(client);
    expect(await refusal(remind(aw.id, 2))).toBe("Reminder 2 can't be sent before Reminder 1");
    const first = await remind(aw.id);
    expect([first.reminderNo, first.links.length, first.artwork.nextReminder]).toEqual([1, 1, 2]);
    // The same link: nothing replaced, still held by the device that opened it
    expect(first.links[0].linkPath).toBe(sent.links[0].linkPath);
    expect(await count(`select count(*)::int as n from artwork_tokens where artwork_id = $1`, [aw.id])).toBe(1);
    expect((await view(client, device)).status).toBe(200);
    expect((await view(client)).body.message).toBe('This approval link can only be used on the device that first opened it');
    expect(await refusal(remind(aw.id, 1))).toBe('Reminder 1 has already been sent');
    for (const n of [2, 3, 4, 5]) expect(tokenOf((await remind(aw.id, n)).links, 'client')).toBe(client);
    expect(await refusal(remind(aw.id))).toBe('All 5 reminders have been sent for version 1');
    expect((await owner.query(`select payload from outbox_events where type = 'AW.reminder' order by seq`)).rows.map((r) => [r.payload.reminderNo, r.payload.version])).toEqual([[1, 1], [2, 1], [3, 1], [4, 1], [5, 1]]);
    expect(await refusal(db.inContext({ tenantId: t.tenantId }, (ctx) => ctx.tx.execute('update artwork_reminders set reminder_no = 1' as never)))).toMatch(/permission denied/);

    expect((await decide(client, device, { decision: 'Need Correction' })).body.data.status).toBe('correction_required');
    expect(await refusal(remind(aw.id))).toBe("Reminders go only while A-1 waits for the client's decision on the version sent (it is correction required)");
    const v2 = await send(aw.id);
    expect(v2.artwork.nextReminder).toBe(1);
    expect((await remind(aw.id)).reminderNo).toBe(1);
  });

  test('a reminder goes with the form\'s artwork email, viewers (added) and designer: a new recipient gets a link of their own, the others the one they have; each email once in the version\'s links', async () => {
    const { aw } = await ready({ viewerEmails: ['hetnpatel2004+qa-sunpharma-com@gmail.com'] });
    const sent = await send(aw.id);
    expect(sent.links.map((l) => l.kind)).toEqual(['client', 'viewer']);
    const NEW_VIEWER = 'hetnpatel2004+store-sunpharma-com@gmail.com';
    const DESIGN = 'hetnpatel2004+design-sunpharma-com@gmail.com';
    const r1 = await remind(aw.id, 1, { artworkEmail: DESIGN, viewerEmails: [NEW_VIEWER], designerId: t.users.admin.id });
    expect(r1.links.map((l) => [l.email, l.kind])).toEqual([[CLIENT, 'client'], [DESIGN, 'artwork'], ['hetnpatel2004+qa-sunpharma-com@gmail.com', 'viewer'], [NEW_VIEWER, 'viewer']]);
    // The ones it went out to: their own links again
    for (const l of sent.links) expect(r1.links.find((x) => x.email === l.email)?.linkPath).toBe(l.linkPath);
    // The viewers added to the ArtWork's, the artwork email and designer kept
    expect([r1.artwork.viewerEmails, r1.artwork.artworkEmail, r1.artwork.designerId]).toEqual([['hetnpatel2004+qa-sunpharma-com@gmail.com', NEW_VIEWER], DESIGN, t.users.admin.id]);
    // The added artwork email decides with its own link
    const design = tokenOf(r1.links, 'artwork');
    expect((await view(design)).body.data.link).toMatchObject({ kind: 'artwork', canDecide: true });
    // Reminder 2: the same four links, nothing made
    const r2 = await remind(aw.id, 2);
    expect(r2.links.map((l) => l.linkPath)).toEqual(r1.links.map((l) => l.linkPath));
    expect(await count(`select count(*)::int as n from artwork_tokens where artwork_id = $1`, [aw.id])).toBe(4);
    expect((await owner.query(`select recipients from artwork_reminders where artwork_id = $1 order by reminder_no`, [aw.id])).rows.map((r) => r.recipients.length)).toEqual([4, 4]);
    // The version's links as the form reads them (its Info): each email once; the viewer added by a reminder marked so
    const form = await http().get(`/compat/admin/art-work/${aw.id.replace(/-/g, '').slice(0, 24)}`).set(as('designer'));
    const tokens = form.body.data.versions[0].approvalTokens as { recipientEmail: string; recipientType: string; isReminderOnly: boolean }[];
    expect(tokens.map((x) => [x.recipientEmail, x.isReminderOnly]).sort()).toEqual([[CLIENT, false], [DESIGN, true], ['hetnpatel2004+qa-sunpharma-com@gmail.com', false], [NEW_VIEWER, true]].sort());
    expect(form.body.data.versions[0].initialViewerEmails).toEqual(['hetnpatel2004+qa-sunpharma-com@gmail.com']);
  });
});

describe('our own steps', () => {
  test('approved by us without the client: from pending or after a correction, with the NVZ and the final design; never while waiting', async () => {
    const { aw } = await toArtwork();
    const internal = (id: string, input: Record<string, unknown>) => inT((ctx) => aws().approveInternal(ctx, id, input));
    expect(await refusal(internal(aw.id, { imageUrl: 'https://cdn.example.com/final.jpg' }))).toBe('A-1 needs its NVZ before it is approved');
    await update(aw.id, { nvz: ['Other'], otherNvz: 'Top flap' });
    expect(await refusal(internal(aw.id, {}))).toBe('Give the final design: its image, Google Drive links or page images');
    // The Date & Time typed for it is when it was approved (not the moment it is saved); never ahead of now
    expect(await refusal(internal(aw.id, { imageUrl: 'https://cdn.example.com/final.jpg', approvedAt: new Date(Date.now() + 864e5).toISOString() }))).toBe("The approval Date & Time can't be in the future");
    expect(await refusal(internal(aw.id, { imageUrl: 'https://cdn.example.com/final.jpg', approvedAt: 'yesterday' }))).toBe('The approval Date & Time is not a valid date and time');
    const typed = new Date(Date.now() - 3 * 864e5);
    const done = await internal(aw.id, { imageUrl: 'https://cdn.example.com/final.jpg', note: 'approved on the phone by Ravi', approvedAt: typed.toISOString() });
    expect([done.status, done.currentVersion, new Date(done.approvedAt as Date).getTime(), new Date(done.versions[0].decision?.decidedAt as Date).getTime()]).toEqual(['approved', 1, typed.getTime(), typed.getTime()]);
    expect(done.versions.map((v) => [v.kind, v.versionNumber, v.decision?.decision, v.decision?.decidedBy, v.links])).toEqual([['internal', 1, 'approved', t.users.designer.id, []]]);
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'transition'`, [aw.id])).rows.map((r) => r.reason)).toEqual(['approved on the phone by Ravi']);

    const other = await ready();
    const { links } = await send(other.aw.id);
    expect(await refusal(internal(other.aw.id, { imageUrl: 'https://cdn.example.com/final.jpg' }))).toBe("Can't approve internally A-2: it is approval pending");
    const token = tokenOf(links, 'client');
    await decide(token, await open(token), { decision: 'Need Correction' });
    const fixed = await internal(other.aw.id, { driveLinks: [DRIVE] });
    expect(fixed.versions.map((v) => [v.entryNo, v.versionNumber, v.kind, v.decision?.decision])).toEqual([[1, 1, 'sent', 'correction_required'], [2, 2, 'internal', 'approved']]);
  });

  test('the approved design is fingerprinted (owner 2026-11-09, the ERP check): its file kept as approved, not removed, a change caught; a revert clears it', async () => {
    const { aw } = await toArtwork();
    await update(aw.id, { nvz: ['Other'], otherNvz: 'Top flap' });
    // A stored file, as an upload leaves it (this test server keeps no files on disk)
    const sha = 'a'.repeat(64);
    const [file] = (await owner.query(`insert into stored_files (tenant_id, company_id, owner_type, owner_id, file_name, mime_type, size_bytes, sha256, storage, storage_key, uploaded_by)
      values ($1, $2, 'document', $3, 'final.pdf', 'application/pdf', 10, $4, 'disk', 'k/final.pdf', $5) returning id, sha256`, [t.tenantId, t.companyId, aw.id, sha, t.users.designer.id])).rows;
    await inT((ctx) => aws().approveInternal(ctx, aw.id, { imageUrl: `files/${file.id}`, driveLinks: [DRIVE] }));
    const [row] = (await owner.query('select approved_version_id, approved_files, approved_links from artworks where id = $1', [aw.id])).rows;
    expect(row.approved_version_id).not.toBeNull();
    expect(row.approved_files).toEqual([{ ref: `files/${file.id}`, sha256: file.sha256 }]);
    expect(row.approved_links).toEqual([DRIVE]);
    expect(await inT((ctx) => fingerprintProblems(ctx, aw.id))).toEqual([]);
    // It stays while the approval stands
    const designer = await app.get(AuthService).principal(t.users.designer.token);
    expect(await refusal(inT((ctx) => app.get(FilesService).remove(ctx, designer, file.id)))).toBe("This file is part of A-1's approved design: it stays while the approval stands");
    // A file that is not the one approved is caught before production
    await owner.query('update stored_files set sha256 = $2 where id = $1', [file.id, 'f'.repeat(64)]);
    expect(await inT((ctx) => fingerprintProblems(ctx, aw.id))).toEqual([`the approved file files/${file.id} is not the one approved`]);
    // Taken back: no fingerprint, nothing to check
    await inT((ctx) => aws().revert(ctx, aw.id, 'the client wants one more look'));
    expect((await owner.query('select approved_version_id, approved_files from artworks where id = $1', [aw.id])).rows[0]).toEqual({ approved_version_id: null, approved_files: [] });
    expect(await inT((ctx) => fingerprintProblems(ctx, aw.id))).toEqual([]);
  });

  test('withdraw (back to pending, the links stop), sent again under the same version, revert an approval, cancel only once nothing made from it is open', async () => {
    const { aw } = await ready();
    const first = await send(aw.id);
    const device = await open(tokenOf(first.links, 'client'));
    expect(await refusal(inT((ctx) => aws().withdraw(ctx, aw.id, '')))).toBe('A reason is required to withdraw the link of A-1');
    expect((await inT((ctx) => aws().withdraw(ctx, aw.id, 'wrong file sent'))).status).toBe('pending');
    expect((await view(tokenOf(first.links, 'client'), device)).body.message).toBe('This link was withdrawn: a new one will be sent');
    // Not decided: the same version again, as another entry; sent once more while waiting: the earlier link withdrawn first
    const second = await send(aw.id);
    const third = await send(aw.id);
    expect(third.artwork.versions.map((v) => [v.entryNo, v.versionNumber, v.links.map((l) => l.revokedReason)])).toEqual([[1, 1, ['withdrawn']], [2, 1, ['withdrawn']], [3, 1, [null]]]);
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'transition' order by seq`, [aw.id])).rows.map((r) => r.reason))
      .toEqual([null, 'wrong file sent', null, 'Sent again: the earlier link is withdrawn', null]);
    expect((await view(tokenOf(second.links, 'client'), device)).status).toBe(403);
    const token = tokenOf(third.links, 'client');
    expect(await open(token, device)).toBe(device);
    await decide(token, device, { decision: 'Approve' });
    expect(await refusal(inT((ctx) => aws().withdraw(ctx, aw.id, 'x')))).toBe("Can't withdraw the link of A-1: it is approved");

    // Reverted: waiting again, the client's decision kept; the next send is the next version. Not while a Job Sheet
    // made from it is open
    expect(await refusal(inT((ctx) => aws().revert(ctx, aw.id, '')))).toBe('A reason is required to revert the approval of A-1');
    const planned = randomUUID();
    await inT((ctx) => app.get(DocumentService).register(ctx, { id: planned, docType: 'TJS', companyId: t.companyId, plantId: t.plant, from: { id: aw.id, relation: 'prepared_as' } }));
    expect(await refusal(inT((ctx) => aws().revert(ctx, aw.id, 'client changed the text')))).toBe("Can't revert the approval of A-1: TJS-1 (open) is still open. Deal with it first.");
    await inT((ctx) => app.get(DocumentService).transition(ctx, { id: planned, action: 'cancel' }));
    const reverted = await inT((ctx) => aws().revert(ctx, aw.id, 'client changed the text on the phone'));
    expect([reverted.status, reverted.approvedAt, reverted.versions[2].decision?.decision, reverted.nextReminder]).toEqual(['approval_pending', null, 'approved', null]);
    expect(await refusal(remind(aw.id))).toBe("Reminders go only while A-1 waits for the client's decision on the version sent (it is approval pending)");
    const next = await send(aw.id);
    expect([next.artwork.currentVersion, next.artwork.versions.at(-1)?.entryNo]).toEqual([2, 4]);

    // Cancelled only once the Job Sheet made from it is cancelled; every link stops
    const jsId = randomUUID();
    await inT((ctx) => app.get(DocumentService).register(ctx, { id: jsId, docType: 'TJS', companyId: t.companyId, plantId: t.plant, from: { id: aw.id, relation: 'prepared_as' } }));
    expect(await refusal(inT((ctx) => aws().cancel(ctx, aw.id, 'order dropped')))).toBe("Can't cancel A-1: TJS-2 (open) is still open. Deal with it first.");
    await inT((ctx) => app.get(DocumentService).transition(ctx, { id: jsId, action: 'cancel' }));
    const cancelled = await inT((ctx) => aws().cancel(ctx, aw.id, 'order dropped'));
    expect([cancelled.status, cancelled.cancelReason]).toEqual(['cancelled', 'order dropped']);
    expect(await count(`select count(*)::int as n from artwork_tokens where artwork_id = $1 and revoked_at is null`, [aw.id])).toBe(0);
    expect((await view(tokenOf(next.links, 'client'), device)).body.message).toBe('This ArtWork was cancelled');
    expect(await refusal(send(aw.id))).toBe("Can't send A-1: it is cancelled");
    expect(await refusal(update(aw.id, { comment: 'x' }))).toBe('A-1 is cancelled');
  });
});

describe('over HTTP', () => {
  test('the NVZ areas are kept by option (audit 2026-11-23): renamed on the master, the ArtWork shows the new name', async () => {
    const { aw } = await toArtwork({ artworkNumber: 'NVZ-1' });
    const url = `/admin/art-work/${aw.id}`;
    const saved = await http().patch(url).set(as('designer')).send({ nvz: ['batch no', 'Flap Overseal'] });
    expect([saved.status, saved.body.data.nvz]).toEqual([200, ['Batch No', 'Flap Overseal']]);
    const [row] = (await owner.query(`select a.nvz_none, a.nvz_ids = array(select o.id from process_options o where o.tenant_id = a.tenant_id and o.kind = 'nvz' and o.name in ('Batch No', 'Flap Overseal') order by o.name) as by_id from artworks a where a.id = $1`, [aw.id])).rows;
    expect(row).toEqual({ nvz_none: false, by_id: true });
    await owner.query(`update process_options set name = 'Batch Number' where kind = 'nvz' and name = 'Batch No'`);
    try {
      expect((await http().get(url).set(as('designer'))).body.data.nvz).toEqual(['Batch Number', 'Flap Overseal']);
      expect((await http().patch(url).set(as('designer')).send({ nvz: ['No', 'Flap Overseal'] })).body.message).toBe('NVZ "No" can\'t be chosen with others');
      expect((await http().patch(url).set(as('designer')).send({ nvz: ['No'] })).body.data.nvz).toEqual(['No']);
    } finally {
      await owner.query(`update process_options set name = 'Batch No' where kind = 'nvz' and name = 'Batch Number'`);
    }
  });

  test('rights per step (cancel: artWork_delete, revert: its own right), the details checked and logged, the list, and a GET writes nothing', async () => {
    const { aw, sob } = await toArtwork({ artworkNumber: 'PNT-40' });
    const url = `/admin/art-work/${aw.id}`;
    expect((await http().post(`${url}/send-link`).set(as('reader')).send({ driveLinks: [DRIVE] })).body.message).toBe('You do not have the right to do this (artWork_update)');
    expect((await http().patch(url).set(as('designer')).send({ nvz: ['Other'] })).body).toEqual({ status: false, message: 'Say what the other NVZ is (Other NVZ)' });
    const edited = await http().patch(url).set(as('designer')).send({
      nvz: ['Other'], otherNvz: 'Top flap', clientArtworkNumber: 'SUN-77', reason: 'from the client\'s brief',
      correctionRevisions: [{ date: '2026-10-29', revisionNo: 1, designerId: t.users.designer.id, reason: 'barcode moved' }],
    });
    expect([edited.status, edited.body.data.clientArtworkNumber, edited.body.data.correctionRevisions[0].reason]).toEqual([200, 'SUN-77', 'barcode moved']);
    expect((await http().patch(url).set(as('designer')).send({ correctionRevisions: [{ date: '2026-10-29', revisionNo: 1, designerId: randomUUID() }] })).body.message).toMatch(/^The revisions' designer: there is no user/);
    const [log] = (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'update'`, [aw.id])).rows;
    expect([log.changes.map((c: { field: string }) => c.field).sort(), log.reason]).toEqual([['clientArtworkNumber', 'correctionRevisions', 'otherNvz'], 'from the client\'s brief']);
    // "Other" is its words (other_nvz); the screen still reads the NVZ as its list
    expect(edited.body.data.nvz).toEqual(['Other']);

    const sent = await http().post(`${url}/send-link`).set(as('designer')).send({ driveLinks: [DRIVE] });
    expect([sent.status, sent.body.message, sent.body.data.links.map((l: SentLink) => l.kind)]).toEqual([201, 'Link made, but no email was sent: Email is turned off on this server (MAIL_TRANSPORT=disabled). Give the client the link another way', ['client']]);
    const token = tokenOf(sent.body.data.links, 'client');
    await decide(token, await open(token), { decision: 'Approve' });
    expect((await http().post(`${url}/revert`).set(as('designer')).send({ reason: 'x' })).body.message).toBe('You do not have the right to do this (artWork_revert)');
    expect((await http().post(`${url}/cancel`).set(as('designer')).send({ reason: 'x' })).body.message).toBe('You do not have the right to do this (artWork_delete)');
    const reverted = await http().post(`${url}/revert`).set(as('reverter')).send({ reason: 'client asked again' });
    expect([reverted.status, reverted.body.data.status]).toEqual([201, 'approval_pending']);

    // Reading writes nothing (the current app's GET /:id saved the ArtWork)
    const before = await owner.query(`select (select count(*) from change_log)::int as logs, (select count(*) from outbox_events)::int as events, (select updated_at from artworks where id = $1) as at`, [aw.id]);
    const got = await http().get(url).set(as('reader'));
    expect([got.status, got.body.data.number, got.body.data.flow.map((f: { label: string }) => f.label), got.body.data.order.artworkNumber]).toEqual([200, 'A-1', ['OR-1', 'SOB-1'], 'PNT-40']);
    expect(got.body.data.versions[0].links[0]).not.toHaveProperty('tokenHash');
    const list = await http().get('/admin/art-work?q=SUN-77&status=approval_pending').set(as('reader'));
    expect(list.body.data.data.map((r: { number: string; sobNumber: string; orderNumber: string; clientName: string }) => [r.number, r.sobNumber, r.orderNumber, r.clientName])).toEqual([['A-1', 'SOB-1', 'OR-1', 'Sun Pharma Ltd']]);
    expect((await http().get('/admin/art-work?q=PNT-40&status=approved').set(as('reader'))).body.data.data).toEqual([]);
    expect((await http().get(`/admin/art-work/by-sob/${sob.id}`).set(as('reader'))).body.data.id).toBe(aw.id);
    const after = await owner.query(`select (select count(*) from change_log)::int as logs, (select count(*) from outbox_events)::int as events, (select updated_at from artworks where id = $1) as at`, [aw.id]);
    expect(after.rows[0]).toEqual(before.rows[0]);
  });
});

describe('the ArtWork form (compat, TEAM compare 2026-12-21)', () => {
  const legacy = (id: string) => id.replace(/-/g, '').slice(0, 24);
  const orderNumber = async (id: string) => (await owner.query('select artwork_number from orders_received where id = $1', [id])).rows[0].artwork_number;

  test('the Artwork Number typed on the ArtWork form is its order\'s (upper-cased, the order\'s rules); Send to Client takes it too', async () => {
    const { aw, order } = await toArtwork({ artworkNumber: 'PNT-40' });
    const url = `/compat/admin/art-work/${legacy(aw.id)}`;
    const saved = await http().patch(url).set(as('designer')).send({ artWorkNumber: ' pnt-41 ', nvz: ['Batch No'] });
    expect([saved.status, saved.body.data.artWorkNumber]).toEqual([200, 'PNT-41']);
    expect(await orderNumber(order.id)).toBe('PNT-41');
    expect((await http().patch(url).set(as('designer')).send({ artWorkNumber: 'X'.repeat(21) })).body.message).toBe('Artwork number is at most 20 characters');
    expect(await orderNumber(order.id)).toBe('PNT-41');
    const sent = await http().post(`${url}/send-link`).set(as('designer')).send({ googleDriveLinks: [DRIVE], artWorkNumber: 'pnt-42' });
    expect([sent.status, await orderNumber(order.id)]).toEqual([200, 'PNT-42']);
  });

  test('approved by us on the form: the Date & Time typed is the approval\'s, shown back on the form', async () => {
    const { aw } = await ready();
    const typed = new Date(Date.now() - 2 * 864e5);
    const res = await http().patch(`/compat/admin/art-work/${legacy(aw.id)}`).set(as('admin')).send({
      artWorkStatus: 'approved', artworkImage: 'https://cdn.example.com/final.jpg', sendForApproval: { status: 'no', dateAndTime: typed.toISOString() },
    });
    expect([res.status, res.body.data.artWorkStatus]).toEqual([200, 'approved']);
    expect(new Date(res.body.data.sendForApproval.dateAndTime).getTime()).toBe(typed.getTime());
    expect(new Date(res.body.data.correctionInformation.receivedApprovalDate).getTime()).toBe(typed.getTime());
    expect(new Date(res.body.data.versions[0].decisionAt).getTime()).toBe(typed.getTime());
  });

  test('sent back with Need Correction: the form\'s Drive link box starts empty for the next version (TEAM)', async () => {
    const { aw } = await ready();
    const { links } = await send(aw.id);
    const token = tokenOf(links, 'client');
    await decide(token, await open(token), { decision: 'Need Correction', notes: 'bigger logo' });
    const form = await http().get(`/compat/admin/art-work/${legacy(aw.id)}`).set(as('designer'));
    expect([form.body.data.sendForApproval.googleDriveLink, form.body.data.sendForApproval.googleDriveLinks, form.body.data.versions[0].googleDriveLinks]).toEqual(['', [], [DRIVE]]);
  });
});

describe('prepress checks and revisions (final flow, step 4)', () => {
  const prepared = async () => { const { aw } = await toArtwork({ artworkNumber: `PRE-${Date.now() % 100000}${Math.floor(Math.random() * 1000)}` }); await update(aw.id, { nvz: ['Batch No'] }); return aw; };
  const ALL = { dieline: true, dimensions: true, bleed: true, colours: true, resolution: true, fonts_barcode: true, overprint: true };

  test('a check is kept with who and when, can be taken back, and an unknown one is refused', async () => {
    const aw = await prepared();
    const after = await inT((ctx) => aws().setChecks(ctx, aw.id, { checks: { dieline: true, bleed: true } }));
    expect(after.checks.filter((c) => c.done).map((c) => c.label)).toEqual(['Dieline', 'Bleed and safety']);
    expect(after.checks[0].at).toBeTruthy();
    expect((await inT((ctx) => aws().setChecks(ctx, aw.id, { checks: { bleed: false } }))).checks.filter((c) => c.done)).toHaveLength(1);
    expect(await refusal(inT((ctx) => aws().setChecks(ctx, aw.id, { checks: { spelling: true } })))).toMatch(/Not a prepress check/);
  });

  test('off by default a design goes out as before; on, it needs every check, and says which are missing', async () => {
    const aw = await prepared();
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_PREPRESS_REQUIRED, true, {}));
    expect(await refusal(send(aw.id))).toMatch(/needs its prepress checks first: Dieline, Dimensions/);
    expect(await refusal(inT((ctx) => aws().approveInternal(ctx, aw.id, { imageUrl: 'https://example.org/x.png' })))).toMatch(/needs its prepress checks first/);
    await inT((ctx) => aws().setChecks(ctx, aw.id, { checks: ALL }));
    expect((await send(aw.id)).artwork.status).toBe('approval_pending');
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_PREPRESS_REQUIRED, false, {}));
  });

  test('the checks go with the version sent and start fresh for the next; R01 stays as history and the approved revision is the latest', async () => {
    const aw = await prepared();
    await inT((ctx) => aws().setChecks(ctx, aw.id, { checks: ALL }));
    const first = await send(aw.id);
    await expect(inT((ctx) => aws().setChecks(ctx, aw.id, { checks: { dieline: false } }))).rejects.toThrow(/being prepared/);
    let p = await inT((ctx) => aws().prepress(ctx, aw.id));
    expect([p.revision, p.approvedRevision, p.checks.filter((c) => c.done).length]).toEqual(['R01', null, 0]);
    expect(p.revisions[0]).toMatchObject({ revision: 'R01' });
    expect(p.revisions[0].checks).toHaveLength(7);
    const v1 = tokenOf(first.links, 'client');
    await decide(v1, await open(v1), { decision: 'Need Correction', notes: 'Logo bigger' });
    await inT((ctx) => aws().approveInternal(ctx, aw.id, { imageUrl: 'https://example.org/x.png' }));
    p = await inT((ctx) => aws().prepress(ctx, aw.id));
    expect(p.approvedRevision).toBe('R02');
    expect(p.revisions.map((r) => r.revision)).toEqual(['R01', 'R02']);
  });
});
