/**
 * TEAM compare 2026-12-21, the second pass: what the old team's app did that the reviewers found still different, over
 * the compat routes the screens use. The SOB (Extra Notes and the artwork number kept on its order, pages "8", Update
 * Quantity's batches and remark, a cancelled SOB's order back to pending, a calendar's several bindings), the Job Sheet
 * (Pending by date, the design's Art Work number, its search and Job Card No sort) and the report downloads (the list's
 * search and sort).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { download, readSheet } from './fixtures/list-export';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let token: string;
let tenantId: string;
const ids: Record<string, string> = {};

const as = (t: string) => ({
  get: (p: string) => http().get(`/compat/admin${p}`).set('Authorization', `Bearer ${t}`),
  post: (p: string, body: object = {}) => http().post(`/compat/admin${p}`).set('Authorization', `Bearer ${t}`).send(body),
  put: (p: string, body: object = {}) => http().put(`/compat/admin${p}`).set('Authorization', `Bearer ${t}`).send(body),
  patch: (p: string, body: object = {}) => http().patch(`/compat/admin${p}`).set('Authorization', `Bearer ${t}`).send(body),
});
const api = () => as(token);
const ok = async (p: PromiseLike<{ status: number; body: { status: boolean; message: string; data: any } }>, code = 200) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await p;
  if (res.status !== code) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const front = { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] as string[] };
const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };

/** An order completed (its SOB made): { order, sob } */
const completedOrder = async (tag: string, extra: Record<string, unknown> = {}) => {
  const order = await ok(api().post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
    poNo: `MPPL/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 10000, deliveryAt: 'office',
    deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false', artWorkNumber: `DS-${tag}`, ...extra,
  }), 201);
  await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
  const sob = await ok(api().get(`/sales-order-booking/by-order/${order._id}`));
  return { order, sob };
};

/** An order to its ArtWork approved without the client: { order, sob, artWork } */
const approvedArtwork = async (tag: string) => {
  const { order, sob } = await completedOrder(tag);
  await ok(api().patch(`/sales-order-booking/${sob._id}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: front, printingBackSide: back,
    frontLamination: [], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no', dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes',
    salesOrderBookingStatus: 'complete',
  }));
  const artWork = await ok(api().get(`/art-work/by-sob/${sob._id}`));
  await ok(api().patch(`/art-work/${artWork._id}`, {
    nvz: ['No'], artworkImage: 'https://res.cloudinary.com/demo/image/upload/final.jpg', artWorkStatus: 'complete',
    sendForApproval: { status: 'no', dateAndTime: new Date(Date.now() - 3600e3).toISOString() },
  }));
  return { order, sob, artWork };
};

const sheetFor = async (artWorkId: string, productionQty: number) => ok(api().post('/job-sheet-preparation', {
  artWork: [artWorkId], quality: 'Art Card', mill: 'ITC', gsm: 300, jobPaperSize: '23x36', wastage: 10, frontImage: 'https://res.cloudinary.com/demo/image/upload/js.jpg',
  artWorkDetails: [{ ups: 4, productionQty }],
}), 201);

beforeAll(async () => {
  ({ app, http } = await startApp({ FILE_STORAGE: 'disk', FILE_STORAGE_DIR: mkdtempSync(path.join(tmpdir(), 'platform-team-')) }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  const reset = await http().post('/__test/reset');
  token = reset.body.token;
  tenantId = (await app.get(AuthService).principal(token)).tenantId;
  await app.get(DbService).inContext({ tenantId }, async (ctx) => {
    ids.paper = legacyId((await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } })).id) as string;
  });
  ids.artCard = (await ok(api().post('/paper-type', { name: 'Art Card' }), 201))._id;
  ids.box = (await ok(api().post('/category', { name: 'Box', allowedPaperTypes: [ids.artCard] }), 201))._id;
  ids.email = (await ok(api().get('/order-mode/dropdown'))).find((m: { name: string }) => m.name === 'EMail')._id;
  ids.client = (await ok(api().post('/client', {
    clientName: 'Mehta Pharma Pvt Ltd', email: 'patelaryan2707+mehta@gmail.com', officeAddress: 'Mehta Pharma, Ahmedabad', officeCountry: { name: 'India', iso2: 'IN' },
    officeState: { name: 'Gujarat', iso2: 'GJ' }, officeCity: { name: 'Ahmedabad' }, officeDist: 'Ahmedabad', officePincode: '380001',
  }), 201))._id;
  ids.product = (await ok(api().post('/product', { productName: 'Paracetamol 500 mg Carton', category: ids.box, client: ids.client, gsm: 300, rate: 2.5 }), 201))._id;
});
afterAll(async () => { await app.close(); await owner.end(); });

describe('the SOB, as the old team\'s form saved it', () => {
  test('Extra Notes and the artwork number typed on the SOB are saved on its order (upper-cased); pages "8" are pages', async () => {
    const { order, sob } = await completedOrder('NOTES');
    await ok(api().patch(`/sales-order-booking/${sob._id}`, { extraNotes: 'Pack in tens', artWorkNumber: 'ds-renamed', frontPages: '8' }));
    expect(await ok(api().get(`/order-received/${order._id}`))).toMatchObject({ extraNotes: 'Pack in tens', artWorkNumber: 'DS-RENAMED' });
    expect((await ok(api().get(`/sales-order-booking/${sob._id}`))).frontPages).toBe('8');
    const refused = await api().patch(`/sales-order-booking/${sob._id}`, { frontPages: '8 pages!' });
    expect(refused.body.message).toBe('The front pages are up to 15 letters or digits ("8 pages!")');
  });

  test('Update Quantity: batches given to an order with none make it batched; the reason and the remark come back apart', async () => {
    const { order, sob } = await completedOrder('UQ');
    await ok(api().put(`/sales-order-booking/${sob._id}/update-quantity`, {
      newQuantity: 12000, reason: 'Client asked for more', remark: 'confirmed by phone',
      batches: [{ batchName: 'B1', qty: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { batchName: 'B2', qty: 6000, mfgDate: '10/2026', expDate: '09/2028' }],
    }));
    const now = await ok(api().get(`/order-received/${order._id}`));
    expect(now).toMatchObject({ totalQuantity: 12000, isBatchRequired: 'true' });
    expect(now.batches.map((b: { batchName: string; qty: number }) => [b.batchName, b.qty])).toEqual([['B1', 6000], ['B2', 6000]]);
    const logs = (await ok(api().get(`/sales-order-booking/${sob._id}`))).quantityLogs;
    expect(logs.at(-1)).toMatchObject({ previousQuantity: 10000, newQuantity: 12000, reason: 'Client asked for more', remark: 'confirmed by phone' });
  });

  test('a cancelled SOB sends its order back to pending; restored, the order is complete again', async () => {
    const { order, sob } = await completedOrder('CNL');
    expect((await ok(api().get(`/order-received/${order._id}`))).orderReceivedStatus).toBe('complete');
    await ok(api().put(`/sales-order-booking/${sob._id}`, { status: 3, cancelReason: 'client withdrew the order' }));
    expect((await ok(api().get(`/order-received/${order._id}`))).orderReceivedStatus).toBe('pending');
    await ok(api().put(`/sales-order-booking/${sob._id}`, { status: 1, isRevoked: true }));
    expect((await ok(api().get(`/order-received/${order._id}`))).orderReceivedStatus).toBe('complete');
  });

  test('a calendar\'s bindings are several, read back by name; none clears them', async () => {
    const calendar = await ok(api().post('/category', { name: 'Wall Calendar', allowedPaperTypes: [ids.artCard], processForm: 'calendar' }), 201);
    await ok(api().put(`/paper-type/${ids.artCard}`, { allowsBinding: true }));
    for (const name of ['Spiral Binding', 'Wire-O Binding']) await ok(api().post('/binding', { name }), 201);
    const product = await ok(api().post('/product', { productName: 'Wall Calendar 2027', category: calendar._id, client: ids.client, gsm: 300, rate: 40 }), 201);
    const { sob } = await completedOrder('CAL', { category: calendar._id, products: [product._id] });
    expect((await ok(api().put(`/sales-order-booking/${sob._id}`, { binding: 'Spiral Binding, Wire-O Binding' }))).binding).toBe('Spiral Binding, Wire-O Binding');
    expect((await ok(api().get(`/sales-order-booking/${sob._id}`))).binding).toBe('Spiral Binding, Wire-O Binding');
    const [row] = (await owner.query(`select binding_id, cardinality(binding_ids) as n from sales_order_bookings where replace(id::text, '-', '') like $1 || '%'`, [sob._id])).rows;
    expect(row.n).toBe(2);
    expect(row.binding_id).not.toBeNull();
    expect((await ok(api().put(`/sales-order-booking/${sob._id}`, { binding: '' }))).binding).toBe('');
    await ok(api().put(`/paper-type/${ids.artCard}`, { allowsBinding: false }));
  });
});

describe('the Job Sheet, as the old team\'s showed it', () => {
  test('Pending is by date: a sheet counts only the sheets made before it; the design\'s Art Work number is shown and searched; Job Card No sorts', async () => {
    const { order, artWork } = await approvedArtwork('JS1');
    const first = await sheetFor(artWork._id, 4000);
    const second = await sheetFor(artWork._id, 6000);
    const lineOf = async (id: string) => (await ok(api().get(`/job-sheet-preparation/${id}`))).artWorkDetails[0];
    // The first sheet was made before the second: nothing was pending before it but the order; after it, 6000
    expect(await lineOf(first._id)).toMatchObject({ openingPendingQty: 10000, pendingQty: 6000 });
    expect(await lineOf(second._id)).toMatchObject({ openingPendingQty: 6000, pendingQty: 0 });
    // Its Art Work No is the design's number on the order (the A- document stays artWorkNo)
    const line = await lineOf(first._id);
    expect(line.artWorkNumber).toBe(order.artWorkNumber);
    expect(line.artWorkNo).toMatch(/^A-/);
    // The list finds a sheet by the design's number, and sorts by Job Card No both ways
    const rows = async (q: string) => (await ok(api().get(`/job-sheet-preparation/rows?${q}`))).data.map((r: { number: string }) => r.number);
    expect((await rows(`q=${encodeURIComponent(order.artWorkNumber)}`)).sort()).toEqual([first.jobCardNo, second.jobCardNo].sort());
    const up = await rows('sort=jobCardNo&limit=50');
    const down = await rows('sort=-jobCardNo&limit=50');
    expect(up).toEqual([...up].sort());
    expect(down).toEqual([...up].reverse());
  });

  test('the Job Sheet report\'s download keeps the list\'s search and sort', async () => {
    const { order, artWork } = await approvedArtwork('JS2');
    const sheet = await sheetFor(artWork._id, 10000);
    const headers = { Authorization: `Bearer ${token}` };
    const file = await download(http, `/compat/admin/report-jobsheet/job-sheet?status=all&search=${encodeURIComponent(order.artWorkNumber)}`, headers);
    expect(file.status).toBe(200);
    const got = await readSheet(file.body as Buffer);
    expect(got.rows.map((r) => r[0])).toEqual([sheet.jobCardNo]);
    // Its Art Work No column is the design's number
    expect(got.rows[0][got.header.indexOf('Art Work No')]).toBe(order.artWorkNumber);
    const all = await readSheet((await download(http, '/compat/admin/report-jobsheet/job-sheet?status=all&sort=jobCardNo,-updatedAt', headers)).body as Buffer);
    const numbers = all.rows.map((r) => String(r[0]));
    expect(numbers.length).toBeGreaterThan(1);
    expect(numbers).toEqual([...numbers].sort());
  });

  test('a process step\'s list is searched by its sheet\'s design Art Work number and sorted by Job Card No', async () => {
    const { order, artWork } = await approvedArtwork('PP1');
    const sheet = await sheetFor(artWork._id, 10000);
    await ok(api().post(`/job-sheet-preparation/send-to-process-approval/${sheet._id}`, { processType: 'printing-plate' }));
    const found = await ok(api().get(`/printing-plate?limit=10&search=${encodeURIComponent(order.artWorkNumber)}&searchFields=${encodeURIComponent(JSON.stringify(['jobCardNo.jobCardNo']))}`));
    expect(found.data.map((s: { jobCardNo: { _id: string } }) => s.jobCardNo._id)).toEqual([sheet._id]);
  });
});
