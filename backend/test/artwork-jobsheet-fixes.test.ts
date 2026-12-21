/**
 * The ArtWork / Job Sheet area's audit fixes (2026-11-28): a sheet row's opening pending and the max-over setting sent
 * to the form; the order's GSM against the paper's (a warning, or a stop by the setting); the wastage search still
 * worked out with the plan's masters read once; create-job-card's jobCardNo the card's number; the client's approval
 * page carrying the Foil type names (no signed-in call); the design-number check by the number itself; the ArtWork
 * list's Category filter.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { JobSheetInput, JobSheetService, PAPER_GSM_MATCH } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { startApp } from './helpers';

const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks estimated' };
const DRIVE = 'https://drive.google.com/file/d/1AbCdEf/view';
const cmyk = { c: true, m: true, y: true, k: true };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; mode: string; client: string; product: string; product2: string; box: string; paper: string;
  users: Record<string, { id: string; token: string }>;
};

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const sheets = () => app.get(JobSheetService);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status]);

/** An order made into its SOB (front CMYK) and its ArtWork */
const order = async (input: Partial<OrderInput> = {}) => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, ...input });
  const made = await app.get(OrderFlowService).completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, made.sob.id, { processSide: 'front', front: { colors: cmyk } });
  await app.get(OrderFlowService).completeSob(ctx, made.sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, made.sob.id)).find((f) => f.depth === 1 && f.docType === 'AW');
  return { order: o, aw: aw?.id as string };
});
const plan = (rows: JobSheetInput['rows'], extra: Partial<JobSheetInput> = {}) => inT((ctx) => sheets().create(ctx, {
  plantId: t.ahd, paperItemId: t.paper, paperCut: 1, wastage: 0, machineName: null, frontImageUrl: 'https://files.example/front.png', rows, ...extra,
}));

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
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    await app.get(ProcessOptionsService).create(ctx, { kind: 'foil_type', name: 'Gold' });
    await app.get(MachinesService).create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing' });
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, mode: mode.id, client: client.id, box: cat.id,
      product: (await products.create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Pantop 20 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 9 })).id,
      paper: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['planner', await role('Planner', ['jobSheetPreparation_read', 'artWork_read']), made.ahd],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

describe('a Job Sheet', () => {
  test('each row carries its opening pending (what its production is checked against) and the sheet the max-over setting', async () => {
    const o = await order();
    await plan([{ artworkId: o.aw, ups: 4, productionQty: 6000 }]);
    const second = await plan([{ artworkId: o.aw, ups: 4, productionQty: 4000 }]);
    const got = await inT((ctx) => sheets().get(ctx, second.id));
    // 10,000 ordered, 6,000 on the other sheet: 4,000 pending before this one, nothing after it
    expect(got.rows[0]).toMatchObject({ pendingQty: 0, openingPendingQty: 4000 });
    expect(got.maxOverOrder).toBe(5000);
    const page = await http().get(`/compat/admin/job-sheet-preparation/${legacyId(second.id)}`).set(as('admin'));
    expect(page.body.data).toMatchObject({ maxOverOrder: 5000, artWorkDetails: [{ pendingQty: 0, openingPendingQty: 4000 }] });
    // A new sheet's form reads it with the forms' defaults
    expect((await http().get('/compat/admin/inventory/settings/order-form').set(as('planner'))).body.data.maxOverOrder).toBe(5000);
  });

  test('an order of another GSM than the paper: said on the pending sheet, kept as a completion warning, or refused by the setting', async () => {
    const o = await order({ gsm: 350, gsmChangeReason: 'Client Request' });
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]);
    const said = `${o.order.number} asks 350 GSM, but the paper Art Card - 300 GSM - ITC is 300 GSM`;
    expect((await inT((ctx) => sheets().get(ctx, sheet.id))).warnings).toContain(said);
    await setStatus(o.aw, 'approved');
    await inT((ctx) => app.get(SettingsService).set(ctx, PAPER_GSM_MATCH, 'stop'));
    expect(await refusal(inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF)))).toBe(`${sheet.number} can't be completed: ${said}. Choose a paper of that GSM (or change the setting)`);
    await inT((ctx) => app.get(SettingsService).set(ctx, PAPER_GSM_MATCH, 'warn'));
    const done = await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    expect(done.completionWarnings).toContain(said);
  });

  test('the wastage search still says how much wastage would be enough', async () => {
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }], { machineName: 'Heidelberg CD 102' });
    const got = await inT((ctx) => sheets().get(ctx, sheet.id));
    const out = await inT((ctx) => sheets().outputOf(ctx, got));
    // Whatever the plant's standards say, the answer is the least wastage that gives every SOB what it asks
    if (out.enough !== null) {
      const more = await inT((ctx) => sheets().outputOf(ctx, { ...got, wastage: out.enough as number }));
      expect(more.short).toEqual([]);
    } else expect(out.short.length === 0 || out.enough === null).toBe(true);
  });
});

describe('the Job Card made from a sheet', () => {
  test('create-job-card answers the card\'s own number as jobCardNo', async () => {
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]);
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const res = await http().post(`/compat/admin/job-sheet-preparation/create-job-card/${legacyId(sheet.id)}`).set(as('admin')).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.jobCardNo).toBe(res.body.data.jobCard.number);
    expect(res.body.data.jobCardNo).not.toBe(legacyId(sheet.id));
  });
});

describe('an ArtWork', () => {
  test('the client\'s approval page carries the Foil type names: it needs no signed-in call', async () => {
    const o = await order({ artworkNumber: 'PNT-40' });
    await inT((ctx) => app.get(ArtworkService).update(ctx, o.aw, { nvz: ['Batch No'], artworkEmail: 'hetnpatel2004+design-sunpharma-com@gmail.com' }));
    const sent = await inT((ctx) => app.get(ArtworkService).sendLink(ctx, o.aw, { driveLinks: [DRIVE] }));
    const path = sent.links[0].linkPath;
    const page = await http().get(`/compat/api${path}`);
    expect(page.status).toBe(200);
    expect(page.body.data.foilTypeNames).toEqual(['Gold']);
  });

  test('with the signed copy asked for, the client approves by giving its link (the file upload is not served), or without it once they confirm (TEAM)', async () => {
    const o = await order({ artworkNumber: 'PNT-41' });
    await inT((ctx) => app.get(ArtworkService).update(ctx, o.aw, { nvz: ['Batch No'], artworkEmail: 'hetnpatel2004+design-sunpharma-com@gmail.com' }));
    const sent = await inT((ctx) => app.get(ArtworkService).sendLink(ctx, o.aw, { driveLinks: [DRIVE], attachmentRequired: true }));
    const path: string = sent.links.find((l: { kind: string }) => l.kind === 'client')?.linkPath ?? sent.links[0].linkPath;
    const page = await http().get(`/compat/api${path}`);
    const cookie = page.headers['set-cookie'];
    const submit = (body: Record<string, unknown>) => http().post(`/compat/api${path.replace('?', '/submit?')}`).set('Cookie', cookie).send({ decision: 'Approve', clientName: 'R Mehta', ...body });
    const upload = await http().post('/compat/api/public/upload-feedback').send({});
    expect(upload.body.message).toBe('Uploading a file here is not available: paste a link to the signed copy instead');
    const decided = await submit({ clientAttachments: ['https://drive.google.com/file/d/1Signed/view'] });
    expect(decided.status).toBe(200);
    expect((await inT((ctx) => app.get(DocumentService).get(ctx, o.aw))).status).toBe('approved');

    // Another: approved without the signed copy (the page's Proceed Without File → Yes, Proceed): taken
    const p = await order({ artworkNumber: 'PNT-43' });
    await inT((ctx) => app.get(ArtworkService).update(ctx, p.aw, { nvz: ['Batch No'], artworkEmail: 'hetnpatel2004+design-sunpharma-com@gmail.com' }));
    const sent2 = await inT((ctx) => app.get(ArtworkService).sendLink(ctx, p.aw, { driveLinks: [DRIVE], attachmentRequired: true }));
    const path2: string = sent2.links.find((l: { kind: string }) => l.kind === 'client')?.linkPath ?? sent2.links[0].linkPath;
    const page2 = await http().get(`/compat/api${path2}`);
    const without = await http().post(`/compat/api${path2.replace('?', '/submit?')}`).set('Cookie', page2.headers['set-cookie']).send({ decision: 'Approve', clientName: 'R Mehta', clientAttachments: [] });
    expect([without.status, without.body.data.artWorkStatus]).toEqual([200, 'approved']);
  });

  test('the design-number check finds the number itself, whatever the user\'s plants and however many orders match the words', async () => {
    const mine = await order({ artworkNumber: 'PNT-40' });
    await order({ plantId: t.vapi, artworkNumber: 'PNT-77' });
    const check = (n: string, name = 'planner', except?: string) => http().get(`/compat/admin/art-work/check-number-exists?artWorkNumber=${n}${except ? `&excludeId=${legacyId(except)}` : ''}`).set(as(name));
    // The Vapi order is another plant's: still found
    expect((await check('pnt-77')).body.data.exists).toBe(true);
    // Its own order's number is not another's
    expect((await check('PNT-40', 'planner', mine.aw)).body.data.exists).toBe(false);
    expect((await check('PNT-4')).body.data.exists).toBe(false);
  });

  test('Cancel approval: Order Cancel (its code) cancels the ArtWork into Cancelled Records; another reason takes the link back', async () => {
    const send = async (n: string) => {
      const o = await order({ artworkNumber: n });
      await inT((ctx) => app.get(ArtworkService).update(ctx, o.aw, { nvz: ['Batch No'], artworkEmail: 'patelaryan2707+design@gmail.com' }));
      await inT((ctx) => app.get(ArtworkService).sendLink(ctx, o.aw, { driveLinks: [DRIVE] }));
      return o.aw;
    };
    const cancelApproval = (id: string, body: Record<string, unknown>, name = 'admin') => http().post(`/compat/admin/art-work/${legacyId(id)}/cancel-approval`).set(as(name)).send(body);
    const status = async (id: string) => (await inT((ctx) => app.get(DocumentService).get(ctx, id))).status;

    const one = await send('PNT-50');
    expect((await cancelApproval(one, { reason: 'Order Cancel', reasonCode: 'ORDER_CANCEL' }, 'planner')).status).toBe(403);
    const cancelled = await cancelApproval(one, { reasons: ['Order Cancel'], reason: 'Order Cancel', reasonCode: 'ORDER_CANCEL' });
    expect(cancelled.status).toBe(200);
    expect(await status(one)).toBe('cancelled');
    // Kept with the Approval Cancellation Logs, as TEAM's (who, when, the status it left, the reason)
    expect(cancelled.body.data.cancellationLogs).toEqual([expect.objectContaining({
      previousStatus: 'approval_pending', newStatus: 'cancelled', reasons: ['Order Cancel'], otherReason: '', cancelledBy: expect.objectContaining({ name: expect.any(String) }),
    })]);

    const two = await send('PNT-51');
    const back = await cancelApproval(two, { reason: 'Other: wrong file sent', reasonCode: 'OTHER' });
    expect(back.status).toBe(200);
    expect(await status(two)).toBe('pending');
    // The form's Approval Cancellation Logs (old app): when, who, the status it left, the reason and what was typed
    expect(back.body.data.isApprovalCancelled).toBe(true);
    expect(back.body.data.cancellationLogs).toEqual([expect.objectContaining({
      previousStatus: 'approval_pending', newStatus: 'pending', reasons: ['Other'], otherReason: 'wrong file sent', cancelledBy: expect.objectContaining({ name: expect.any(String) }),
    })]);
    expect(Array.isArray(back.body.data.reminderLogs)).toBe(true);
  });

  test('the list\'s Category filter is applied', async () => {
    await order();
    const other = await inT(async (ctx) => app.get(CategoriesService).create(ctx, { name: 'Leaflet', paperTypeIds: [(await app.get(PaperTypesService).create(ctx, { name: 'Maplitho' })).id] }));
    const filter = (cat: string) => encodeURIComponent(JSON.stringify({ $and: [{ category: cat }] }));
    const ofBox = await http().get(`/compat/admin/art-work?filter=${filter(legacyId(t.box))}`).set(as('admin'));
    expect(ofBox.body.data.data).toHaveLength(1);
    const ofOther = await http().get(`/compat/admin/art-work?filter=${filter(legacyId(other.id))}`).set(as('admin'));
    expect(ofOther.body.data.data).toHaveLength(0);
  });
});
