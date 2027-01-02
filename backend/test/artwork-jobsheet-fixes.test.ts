/**
 * The ArtWork / Job Sheet area's audit fixes (2026-11-28): a sheet row's opening pending and the max-over setting sent
 * to the form; the order's GSM against the paper's (a warning, or a stop by the setting); the client's approval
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
import { ARTWORK_LOCK_REQUIRED, ArtworkService } from '../src/modules/artwork/artwork.service';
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
// An ArtWork set approved here is locked too, as the prepress lead would (Rev3 §01 step 05; for the tests where artwork.lock_required is on)
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status])
  .then((r) => (status === 'approved' ? owner.query('update artworks set locked_at = coalesce(locked_at, now()) where id = $1', [id]).then(() => r) : r));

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

});

describe('an ArtWork', () => {
  test('Lock (Rev3 §01 step 05): approved by us it locks only with a link to the evidence; the Job Sheet completes only on a locked one; a revert takes the lock off; the setting off, no lock asked', async () => {
    // Off unless said (owner 2026-12-24: the screens are the old team's): turned on here, off again at the end
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_LOCK_REQUIRED, true));
    const aws = () => app.get(ArtworkService);
    const o = await order();
    await inT((ctx) => aws().update(ctx, o.aw, { nvz: ['Batch No'] }));
    await inT((ctx) => aws().approveInternal(ctx, o.aw, { imageUrl: 'https://files.example/final.png', driveLinks: [DRIVE] }));
    const aw = await inT((ctx) => aws().get(ctx, o.aw));
    expect(aw.lockedAt).toBeNull();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]);
    expect(await refusal(inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF)))).toBe(`${sheet.number} can't be completed: ${aw.number}: not locked yet: lock it on its ArtWork`);
    // Approved by us: the evidence is a link, and it is asked
    expect(await refusal(inT((ctx) => aws().lock(ctx, o.aw)))).toBe(`${aw.number} was approved by us, not through the client's link: give a link to the client's approval (their email or signed copy)`);
    expect(await refusal(inT((ctx) => aws().lock(ctx, o.aw, { evidence: 'said on the phone' })))).toBe('Give the evidence as a link (https://…)');
    // Over HTTP with the right (artWork_lock): the page shows who locked it and the evidence
    const locked = await http().post(`/compat/admin/art-work/${legacyId(o.aw)}/lock`).set(as('admin')).send({ evidence: 'https://mail.example/approval-from-ravi', note: 'client mail checked' });
    expect(locked.status).toBe(200);
    expect(locked.body.data.lock).toMatchObject({ evidence: 'https://mail.example/approval-from-ravi', note: 'client mail checked', atCutover: false, by: { _id: legacyId(t.users.admin.id) } });
    expect(locked.body.data.lockNeedsEvidence).toBe(true);
    expect(await refusal(inT((ctx) => aws().lock(ctx, o.aw, { evidence: 'https://mail.example/x' })))).toBe(`${aw.number} is already locked`);
    expect(await refusal(inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF)))).toBeNull();
    // A revert takes the lock off (an ArtWork on no open sheet)
    const b = await order();
    await inT((ctx) => aws().update(ctx, b.aw, { nvz: ['Batch No'] }));
    await inT((ctx) => aws().approveInternal(ctx, b.aw, { imageUrl: 'https://files.example/b.png' }));
    await inT((ctx) => aws().lock(ctx, b.aw, { evidence: 'https://mail.example/b' }));
    expect((await inT((ctx) => aws().revert(ctx, b.aw, 'client asked for a new shade'))).lockedAt).toBeNull();
    // The setting off: the sheet completes on an approved ArtWork, no lock asked
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_LOCK_REQUIRED, false));
    try {
      const c = await order();
      await setStatus(c.aw, 'approved');
      await owner.query('update artworks set locked_at = null where id = $1', [c.aw]);
      const other = await plan([{ artworkId: c.aw, ups: 4, productionQty: 10000 }]);
      expect(await refusal(inT((ctx) => sheets().complete(ctx, other.id, NO_PDF)))).toBeNull();
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_LOCK_REQUIRED, false));
    }
  });

  test('a repeat order (Rev3 §01): the design approved and locked before under its design number is confirmed: copied, approved and locked; a change the design depends on sends it as a new one; other changes are kept with it', async () => {
    const aws = () => app.get(ArtworkService);
    const first = await order();
    await inT((ctx) => aws().update(ctx, first.aw, { nvz: ['Batch No'] }));
    await inT((ctx) => aws().approveInternal(ctx, first.aw, { imageUrl: 'https://files.example/final.png', driveLinks: [DRIVE] }));
    const before = await inT((ctx) => aws().get(ctx, first.aw));
    expect((await inT((ctx) => aws().repeatOf(ctx, first.aw))).why).toContain('is a new design, not a repeat');
    // Approved but not locked yet: nothing to repeat
    const r = await order({ artworkKind: 'repeat', artworkNumber: before.number as string, quantity: 5000 });
    expect((await inT((ctx) => aws().repeatOf(ctx, r.aw))).why).toBe(`No approved, locked ArtWork of Pantop 40 carton goes by design number ${before.number}: the design is approved as a new one`);
    await inT((ctx) => aws().lock(ctx, first.aw, { evidence: 'https://mail.example/first' }));
    const seen = (await http().get(`/compat/admin/art-work/${legacyId(r.aw)}/repeat`).set(as('planner')).expect(200)).body.data;
    expect(seen).toMatchObject({ repeat: true, designNumber: before.number, previous: { number: before.number, revision: 'R01', evidence: 'https://mail.example/first' }, design: [], other: [], why: null });
    // Confirmed by who may lock: the design copied, approved and locked with the same evidence
    expect((await http().post(`/compat/admin/art-work/${legacyId(r.aw)}/confirm-repeat`).set(as('planner')).send({})).status).toBe(403);
    const done = (await http().post(`/compat/admin/art-work/${legacyId(r.aw)}/confirm-repeat`).set(as('admin')).send({ note: 'client confirmed on call' }).expect(200)).body.data;
    expect(done.artWorkStatus).toBe('approved');
    expect(done.lock).toMatchObject({ evidence: 'https://mail.example/first', note: `Repeat of ${before.number} R01; nothing else changed; client confirmed on call` });
    const copied = (await owner.query('select v.image_url, v.drive_links, v.kind, a.nvz_ids, a.repeat_of_id from artwork_versions v join artworks a on a.id = v.artwork_id where v.artwork_id = $1', [r.aw])).rows;
    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({ image_url: 'https://files.example/final.png', drive_links: [DRIVE], kind: 'internal', repeat_of_id: first.aw });
    expect(copied[0].nvz_ids).toHaveLength(1);
    const repeated = await inT((ctx) => aws().get(ctx, r.aw));
    expect((await inT((ctx) => aws().repeatOf(ctx, r.aw))).why).toBe(`${repeated.number} is already confirmed as the repeat of ${before.number}`);
    // Its Job Sheet completes on it
    const sheet = await plan([{ artworkId: r.aw, ups: 4, productionQty: 5000 }]);
    expect(await refusal(inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF)))).toBeNull();

    // The size changed (what the design depends on) and the GSM: not the same design, sent as a new one
    const changed = await inT(async (ctx) => {
      const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 5000, gsm: 350, gsmChangeReason: 'Client Request', artworkKind: 'repeat', artworkNumber: before.number as string });
      const made = await app.get(OrderFlowService).completeOrder(ctx, o.id);
      await app.get(SobService).update(ctx, made.sob.id, { sizeInMm: '120 x 80 x 40' });
      await app.get(OrderFlowService).completeSob(ctx, made.sob.id);
      return (await app.get(DocumentService).flow(ctx, made.sob.id)).find((f) => f.depth === 1 && f.docType === 'AW')?.id as string;
    });
    const no = await inT((ctx) => aws().repeatOf(ctx, changed));
    expect(no.previous?.number).toBe(repeated.number);
    expect([no.design, no.other]).toEqual([['Size: none → 120 x 80 x 40'], ['GSM: 300 → 350']]);
    expect(no.why).toBe(`What the design depends on changed since ${repeated.number} R01: Size: none → 120 x 80 x 40. Send the design to the client as a new one`);
    expect(await refusal(inT((ctx) => aws().confirmRepeat(ctx, changed)))).toContain('can\'t be confirmed as a repeat: What the design depends on changed');

    // Only the GSM changed: the same design, the change kept with the confirmation
    const gsm = await order({ artworkKind: 'repeat', artworkNumber: before.number as string, quantity: 5000, gsm: 350, gsmChangeReason: 'Client Request' });
    const ok = await inT((ctx) => aws().confirmRepeat(ctx, gsm.aw));
    expect(ok.lockNote).toBe(`Repeat of ${repeated.number} R01; also changed: GSM: 300 → 350`);
  });

  test('a change after the lock (Rev3 §01 step 05, §10): a change request holds the order and stops the job; approved, the design goes back for its new version, verified on it the hold comes off; rejected, the locked version stays', async () => {
    const aws = () => app.get(ArtworkService);
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_LOCK_REQUIRED, true));
    const ordersOf = () => app.get(OrdersService);
    const o = await order();
    await inT((ctx) => aws().update(ctx, o.aw, { nvz: ['Batch No'] }));
    await inT((ctx) => aws().approveInternal(ctx, o.aw, { imageUrl: 'https://files.example/v1.png' }));
    const aw = await inT((ctx) => aws().get(ctx, o.aw));
    // Not locked yet: changed the usual way
    expect(await refusal(inT((ctx) => aws().raiseChange(ctx, o.aw, { cause: 'client', reason: 'new barcode' })))).toBe(`${aw.number} is not locked: change it the usual way (send a new version)`);
    await inT((ctx) => aws().lock(ctx, o.aw, { evidence: 'https://mail.example/v1' }));
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]);
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));

    // Raised by who may (artWork_change): kept with its cause, reason, the new file and what it affects; the order held
    const url = `/compat/admin/art-work/${legacyId(o.aw)}`;
    expect((await http().post(`${url}/change`).set(as('planner')).send({ cause: 'client', reason: 'Client sent a new barcode' })).status).toBe(403);
    expect(await refusal(inT((ctx) => aws().raiseChange(ctx, o.aw, { cause: 'whim', reason: 'new barcode' })))).toBe('The cause is one of: Client change, Our correction, Spec change');
    expect(await refusal(inT((ctx) => aws().raiseChange(ctx, o.aw, { cause: 'client', reason: 'bar' })))).toBe('Say why the design changes (at least 5 characters)');
    const raised = (await http().post(`${url}/change`).set(as('admin')).send({ cause: 'client', reason: 'Client sent a new barcode', newFile: 'https://drive.google.com/file/d/NEW/view' }).expect(200)).body.data;
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ label: `${aw.number} / CR1`, status: 'raised', causeWords: 'Client change', fromRevision: 'R01', heldOrder: true, newFile: 'https://drive.google.com/file/d/NEW/view', raisedBy: 'admin' });
    expect(raised[0].impact).toContainEqual({ docType: 'Job Sheet', label: sheet.number, status: 'complete', open: true });
    const held = await inT((ctx) => ordersOf().get(ctx, o.order.id));
    expect(held.holdReason).toBe(`ArtWork change ${aw.number} / CR1: Client sent a new barcode`);
    expect(await refusal(inT((ctx) => aws().raiseChange(ctx, o.aw, { cause: 'ours', reason: 'another fix' })))).toBe(`${aw.number} / CR1 is already open on ${aw.number}`);
    // The hold is the request's: not resumed by hand; the job waits on the request
    expect(await refusal(inT((ctx) => ordersOf().resume(ctx, o.order.id)))).toBe(`${held.number} is held by ArtWork change ${aw.number} / CR1 (raised): it comes off when the change is rejected, or approved and verified`);

    // Approved (artWork_changeApprove): back for its new version, still held; verified only on a new locked version
    expect((await http().post(`${url}/change/decide`).set(as('planner')).send({ decision: 'approved' })).status).toBe(403);
    const approved = (await http().post(`${url}/change/decide`).set(as('admin')).send({ decision: 'approved', note: 'Client mail checked' }).expect(200)).body.data;
    expect(approved[0]).toMatchObject({ status: 'approved', decidedBy: 'admin', decisionNote: 'Client mail checked' });
    const back = await inT((ctx) => aws().get(ctx, o.aw));
    expect([back.status, back.lockedAt]).toEqual(['correction_required', null]);
    expect(await refusal(inT((ctx) => aws().verifyChange(ctx, o.aw, { disposition: 'scrap the old plates' })))).toBe(`${aw.number} / CR1: approve and lock ${aw.number}'s new version first (it is R01, not locked; the change was from R01)`);
    await inT((ctx) => aws().approveInternal(ctx, o.aw, { imageUrl: 'https://files.example/v2.png' }));
    await inT((ctx) => aws().lock(ctx, o.aw, { evidence: 'https://mail.example/v2' }));
    expect(await refusal(inT((ctx) => aws().verifyChange(ctx, o.aw, {})))).toBe('Say what happens to the old output (sheets, plates, job work) (at least 5 characters)');
    const verified = (await http().post(`${url}/change/verify`).set(as('admin')).send({ disposition: 'No sheets printed yet; R01 plates scrapped' }).expect(200)).body.data;
    expect(verified[0]).toMatchObject({ status: 'verified', toRevision: 'R02', disposition: 'No sheets printed yet; R01 plates scrapped', verifiedBy: 'admin' });
    expect((await inT((ctx) => ordersOf().get(ctx, o.order.id))).heldAt).toBeNull();

    // Rejected: the locked version stays and the request's hold comes off; an order already held keeps its own hold
    const b = await order();
    await inT((ctx) => aws().update(ctx, b.aw, { nvz: ['Batch No'] }));
    await inT((ctx) => aws().approveInternal(ctx, b.aw, { imageUrl: 'https://files.example/b.png' }));
    await inT((ctx) => aws().lock(ctx, b.aw, { evidence: 'https://mail.example/b' }));
    await inT((ctx) => ordersOf().hold(ctx, b.order.id, 'Client asked to wait for the price'));
    const own = await inT((ctx) => aws().raiseChange(ctx, b.aw, { cause: 'ours', reason: 'Spelling on the back panel' }));
    expect(own[0].heldOrder).toBe(false);
    expect(await refusal(inT((ctx) => aws().decideChange(ctx, b.aw, { decision: 'rejected' })))).toBe('Say why the change is rejected (at least 5 characters)');
    await inT((ctx) => aws().decideChange(ctx, b.aw, { decision: 'rejected', note: 'Spelling is right as approved' }));
    const kept = await inT((ctx) => aws().get(ctx, b.aw));
    expect([kept.status, !!kept.lockedAt]).toEqual(['approved', true]);
    expect((await inT((ctx) => ordersOf().get(ctx, b.order.id))).holdReason).toBe('Client asked to wait for the price');
    expect((await http().get(`/compat/admin/art-work/${legacyId(b.aw)}/changes`).set(as('planner')).expect(200)).body.data[0]).toMatchObject({ status: 'rejected', decisionNote: 'Spelling is right as approved' });
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_LOCK_REQUIRED, false));
  });

  test('a change where no lock is asked (owner 2027-01-01): an approved ArtWork is enough; verified once its new version is approved', async () => {
    const aws = () => app.get(ArtworkService);
    await inT((ctx) => app.get(SettingsService).set(ctx, ARTWORK_LOCK_REQUIRED, false));
    const o = await order();
    await inT((ctx) => aws().update(ctx, o.aw, { nvz: ['Batch No'] }));
    const number = (await inT((ctx) => aws().get(ctx, o.aw))).number;
    const raise = () => inT((ctx) => aws().raiseChange(ctx, o.aw, { cause: 'client', reason: 'Client sent a new barcode' }));
    expect(await refusal(raise())).toBe(`${number} is not approved yet: change it the usual way (send a new version)`);
    await inT((ctx) => aws().approveInternal(ctx, o.aw, { imageUrl: 'https://files.example/n1.png' }));
    expect((await raise())[0]).toMatchObject({ status: 'raised', fromRevision: 'R01', heldOrder: true });
    await inT((ctx) => aws().decideChange(ctx, o.aw, { decision: 'approved' }));
    const verify = () => inT((ctx) => aws().verifyChange(ctx, o.aw, { disposition: 'Nothing printed yet' }));
    expect(await refusal(verify())).toBe(`${number} / CR1: approve ${number}'s new version first (it is R01; the change was from R01)`);
    await inT((ctx) => aws().approveInternal(ctx, o.aw, { imageUrl: 'https://files.example/n2.png' }));
    expect((await verify())[0]).toMatchObject({ status: 'verified', toRevision: 'R02' });
    expect((await inT((ctx) => app.get(OrdersService).get(ctx, o.order.id))).heldAt).toBeNull();
  });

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
