/**
 * The compatibility layer's orders and production (src/compat/orders, phase S3), over HTTP under /compat/admin, in the
 * current app's paths, bodies, shapes and words, with the screens' 24-hex ids: the masters an order needs, Order
 * Received → SOB → ArtWork → Job Sheet → Job Card as the browser test order-increase.spec.js drives them, Update
 * Quantity, a process step from the sheet, the client's public approval page, the rights and the ids.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { NO_PERMISSION } from '../src/compat/compat-http';
import { legacyId } from '../src/compat/compat-ids';
import { EVERY_ROLE_RIGHTS } from '../src/compat/rights-map';
import { DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let token: string;
let tenantId: string;
const HEX24 = /^[0-9a-f]{24}$/;
const ids: Record<string, string> = {};

const as = (t: string) => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`).send(body),
  patch: (path: string, body: object = {}) => http().patch(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`).send(body),
});
const api = () => as(token);
const ok = async (p: PromiseLike<{ status: number; body: { status: boolean; message: string; data: any } }>, code = 200) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await p;
  if (res.status !== code) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [] as string[] };
const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };

/** An order of the client's product, completed, its SOB's process saved and completed: { order, sob, artWork } */
const orderToArtwork = async (tag: string, quantity = 10000) => {
  const order = await ok(api().post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
    poNo: `MPPL/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: quantity, deliveryAt: 'office',
    deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false', artWorkNumber: `AW-${tag}`, extraNotes: 'Paracetamol carton',
  }), 201);
  await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
  const sob = await ok(api().get(`/sales-order-booking/by-order/${order._id}`));
  await ok(api().patch(`/sales-order-booking/${sob._id}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: { ...front, pantoneInkCodes: [ids.p186] }, printingBackSide: back,
    frontLamination: ['Gloss Thermal'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no', dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes',
    salesOrderBookingStatus: 'complete',
  }));
  const artWork = await ok(api().get(`/art-work/by-sob/${sob._id}`));
  return { order, sob, artWork };
};

beforeAll(async () => {
  ({ app, http } = await startApp({ FILE_STORAGE: 'disk', FILE_STORAGE_DIR: mkdtempSync(path.join(tmpdir(), 'platform-orders-')) }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  const reset = await http().post('/__test/reset');
  token = reset.body.token;
  tenantId = (await app.get(AuthService).principal(token)).tenantId;
  // Items are S2's screens: the paper and the inks made through the platform's own service
  await app.get(DbService).inContext({ tenantId }, async (ctx) => {
    const items = app.get(ItemsService);
    ids.paper = legacyId((await items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } })).id) as string;
    ids.p186 = legacyId((await items.create(ctx, { itemType: 'ink', name: 'Pantone 186 C' })).id) as string;
  });
});
afterAll(async () => { await app.close(); await owner.end(); });

describe('masters, as the current screens keep them', () => {
  test('paper type, category, order mode, client, product: codes with their prefixes, legacy ids, the dropdowns and the big lists', async () => {
    const pt = await ok(api().post('/paper-type', { name: 'Art Card' }), 201);
    expect(pt).toMatchObject({ name: 'Art Card', code: 'PARPT-AC', status: 1 });
    expect(pt._id).toMatch(HEX24);
    ids.artCard = pt._id;
    const box = await ok(api().post('/category', { name: 'Box', allowedPaperTypes: [pt._id] }), 201);
    expect(box).toMatchObject({ name: 'Box', code: 'PARC-BO', allowedPaperTypes: [{ _id: pt._id, name: 'Art Card' }] });
    ids.box = box._id;
    const modes = await ok(api().get('/order-mode/dropdown'));
    expect(Array.isArray(modes)).toBe(true);
    ids.email = modes.find((m: { name: string }) => m.name === 'EMail')._id;
    expect(ids.email).toMatch(HEX24);
    expect((await ok(api().get('/client/next-code'))).clientCode).toEqual(expect.any(String));
    const client = await ok(api().post('/client', {
      clientName: 'Mehta Pharma Pvt Ltd', email: 'patelaryan2707+mehta@gmail.com', officeAddress: 'Mehta Pharma, Ahmedabad', officeCountry: { name: 'India', iso2: 'IN' },
      officeState: { name: 'Gujarat', iso2: 'GJ' }, officeCity: { name: 'Ahmedabad' }, officeDist: 'Ahmedabad', officePincode: '380001',
    }), 201);
    expect(client).toMatchObject({ clientName: 'Mehta Pharma Pvt Ltd', officeAddress: 'Mehta Pharma, Ahmedabad', status: 1 });
    ids.client = client._id;
    const product = await ok(api().post('/product', { productName: 'Paracetamol 500 mg Carton', category: box._id, client: client._id, gsm: 300, rate: 2.5 }), 201);
    expect(product).toMatchObject({ productName: 'Paracetamol 500 mg Carton', gsm: 300, rate: 2.5, category: { _id: box._id, name: 'Box' }, client: { _id: client._id } });
    ids.product = product._id;
    // Saved with no size: Master Data Check lists it, to open its form
    const sizes = (await ok(api().get('/master-data-check'))).find((g: { key: string }) => g.key === 'product_size');
    expect(sizes.rows.map((r: { _id: string; name: string }) => [r._id, r.name])).toEqual([[product._id, 'Paracetamol 500 mg Carton']]);
    // The tenant's own code pattern (the test tenant keeps the default PRD{#####})
    expect(product.productCode).toMatch(/^PRD\d{5}$/);
    // The screens' preload asks 15000 rows: read page by page, one answer
    const page = await ok(api().get('/product?status=1&limit=15000'));
    expect(page.pagination).toMatchObject({ total: 1, limit: 15000 });
    expect(page.data[0]._id).toBe(product._id);
    // A production option the SOB names (laminations by name)
    expect(await ok(api().post('/lamination', { name: 'Gloss Thermal' }), 201)).toMatchObject({ name: 'Gloss Thermal', status: 1 });
    expect((await ok(api().get('/lamination/dropdown'))).map((l: { name: string }) => l.name)).toEqual(['Gloss Thermal']);
  });

  test('the Machine master keeps the speed, times, cost per hour and sheet sizes (owner 2026-11-02); a figure kept as typed shows as it was', async () => {
    const made = await ok(api().post('/machine', {
      machineIdentifier: 'HD-102', machineName: 'Heidelberg CD 102', machineType: 'Printing', plateType: 'CTP', plateSizeLength: '31.10', plateSizeWidth: '40.55', gripper: '0.39',
      machineSpeed: '8000', makeReadyTime: '30', jobChangeOverTime: '15', costPerHour: '1500', maximumSheetSizeLength: '40', maximumSheetSizeWidth: '28',
      minimumSheetSizeLength: '14', minimumSheetSizeWidth: '10', machineOperator: 'Ramesh', assistantOperator: 'Suresh', userList: 'Ramesh',
    }), 201);
    expect(made).toMatchObject({
      machineIdentifier: 'HD-102', machineSpeed: '8000', makeReadyTime: '30', jobChangeOverTime: '15', costPerHour: '1500', maximumSheetSizeLength: '40', maximumSheetSizeWidth: '28',
      minimumSheetSizeLength: '14', minimumSheetSizeWidth: '10',
    });
    // The operator and assistant it picks (users) come back as given: the form needs them again on every save
    expect(made).toMatchObject({ machineOperator: 'Ramesh', assistantOperator: 'Suresh', userList: 'Ramesh' });
    expect(await ok(api().put(`/machine/${made._id}`, { machineSpeed: '9,000 sheets/hr' }))).toMatchObject({ machineSpeed: '9000', assistantOperator: 'Suresh' });
    expect(await ok(api().put(`/machine/${made._id}`, { assistantOperator: 'Mahesh' }))).toMatchObject({ assistantOperator: 'Mahesh', userList: 'Ramesh' });
    const refused = await api().post('/machine', { machineIdentifier: 'X-1', machineName: 'X', machineSpeed: 'fast' });
    expect(refused.body.message).toBe('The speed is a whole number of sheets (or pieces) an hour, more than 0');
    // Moved from the current app with a figure that was not a number: shown as it was kept
    await owner.query(`update machines set speed_per_hour = null, extra_details = '{"speed": "8000 approx", "operator": "Ramesh"}' where code = 'HD-102'`);
    expect(await ok(api().get(`/machine/${made._id}`))).toMatchObject({ machineSpeed: '8000 approx', machineOperator: 'Ramesh' });
  });

  test('the Machine master keeps the hours it runs a day (owner 2026-11-05): the Job Schedule measures its load against them', async () => {
    const made = await ok(api().post('/machine', { machineIdentifier: 'KM-640', machineName: 'Komori 640', machineType: 'Printing Machine', capacityHoursPerDay: '16' }), 201);
    expect(made).toMatchObject({ capacityHoursPerDay: '16' });
    expect(await ok(api().get(`/machine/${made._id}`))).toMatchObject({ capacityHoursPerDay: '16' });
    expect(await ok(api().put(`/machine/${made._id}`, { capacityHoursPerDay: '8.5' }))).toMatchObject({ capacityHoursPerDay: '8.5' });
    expect((await owner.query(`select capacity_hours_per_day::float as h from machines where code = 'KM-640'`)).rows[0].h).toBe(8.5);
    // Saving something else leaves them; cleared, the machine has none (the schedule says so)
    expect(await ok(api().put(`/machine/${made._id}`, { machineSpeed: '9000' }))).toMatchObject({ capacityHoursPerDay: '8.5' });
    expect(await ok(api().put(`/machine/${made._id}`, { capacityHoursPerDay: '' }))).toMatchObject({ capacityHoursPerDay: '' });
    for (const bad of ['25', '0', 'all day']) expect((await api().put(`/machine/${made._id}`, { capacityHoursPerDay: bad })).body.message).toBe('The capacity is a number of hours a day, more than 0 and at most 24');
  });

  test('the list Cancel deactivates, with its reason or the screens\' default one; the GST portal is refused in words', async () => {
    const mode = await ok(api().post('/order-mode', { name: 'Courier Service' }), 201);
    // No reason sent (the current screens send none): deactivated, the change document saying where
    expect(await ok(api().put(`/order-mode/${mode._id}`, { status: 3 }))).toMatchObject({ status: 0 });
    const [change] = (await owner.query(`select reason from change_log where doc_id = (select id from order_modes where name = 'Courier Service') order by seq desc limit 1`)).rows;
    expect(change.reason).toBe('Deactivated on the screens');
    expect(await ok(api().put(`/order-mode/${mode._id}`, { status: 1 }))).toMatchObject({ status: 1 });
    expect(await ok(api().put(`/order-mode/${mode._id}`, { status: 3, cancelReason: 'not used' }))).toMatchObject({ status: 0 });
    expect((await ok(api().get('/order-mode/dropdown'))).some((m: { _id: string }) => m._id === mode._id)).toBe(false);
    // The list's Active tab (no status, or all) shows active rows only: a Cancel takes the row off it; its Deleted tab shows it
    const has = async (q: string) => (await ok(api().get(`/order-mode${q}`))).data.some((m: { _id: string }) => m._id === mode._id);
    expect([await has(''), await has('?status=all'), await has('?status=1'), await has('?status=deleted'), await has('?status=3')]).toEqual([false, false, false, true, true]);
    expect((await ok(api().get('/order-mode?status=2'))).data).toEqual([]);
    expect((await ok(api().get('/category/all'))).every((c: { status: number }) => c.status === 1)).toBe(true);
    const gst = await api().get('/gst/getCaptcha');
    expect([gst.status, gst.body.message]).toEqual([400, 'GST verification through the GST portal is not available: type the GST details']);
  });
});

describe('Order Received → SOB → ArtWork → Job Sheet → Job Card, with the current bodies', () => {
  test('the order-increase spec\'s steps answer as the current app; the ArtWork approved without the client needs its NVZ and design', async () => {
    const { order, sob, artWork } = await orderToArtwork('T1');
    expect(order).toMatchObject({ orderNo: 'OR-1', totalQuantity: 10000, orderReceivedStatus: 'pending', client: { _id: ids.client, clientName: 'Mehta Pharma Pvt Ltd' } });
    expect(sob).toMatchObject({ sobNo: 'SOB-1', totalQuantity: 10000, orderReceivedId: { _id: order._id } });
    expect(artWork).toMatchObject({ artWorkNo: 'A-1', artWorkStatus: 'pending', artWorkNumber: 'AW-T1', product: { _id: ids.product } });
    // The platform approves an ArtWork without the client only with its NVZ and the final design (the current app does not ask)
    const refused = await api().patch(`/art-work/${artWork._id}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
    expect([refused.status, refused.body.message]).toEqual([400, 'A-1 needs its NVZ before it is approved']);
    const approved = await ok(api().patch(`/art-work/${artWork._id}`, { nvz: ['No'], artworkImage: 'https://res.cloudinary.com/demo/image/upload/final.jpg', artWorkStatus: 'complete', sendForApproval: { status: 'no' } }));
    expect(approved).toMatchObject({ artWorkStatus: 'approved', nvz: ['No'], correctionInformation: { markAsFinalRevision: true } });

    const sheet = await ok(api().post('/job-sheet-preparation', {
      category: ids.box, paperType: ids.artCard, artWork: [artWork._id], jobPaperSize: '23x36', jobSheetQuantity: '1667', quality: 'Art Card', mill: 'ITC', totalSheet: 1750, wastage: 83,
      printingFrontSide: front, printingBackSide: back, frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg',
      artWorkDetails: [{ productId: ids.product, sobNo: sob.sobNo, artWorkNo: 'AW-T1', gsm: 300, ups: 6, orderQuantity: 10000, productionQty: 10000 }],
    }), 201);
    expect(sheet).toMatchObject({ jobSheetStatus: 'pending', jobSheetQuantity: '1667', totalSheet: 1750, quality: 'Art Card', mill: 'ITC', jobPaperSize: '23x36' });
    expect(sheet.artWorkDetails[0]).toMatchObject({ sobNo: 'SOB-1', ups: 6, productionQty: 10000 });
    await ok(api().patch(`/job-sheet-preparation/${sheet._id}`, { jobSheetStatus: 'complete', withoutPdfReason: 'No PDF in this test' }));
    const made = await ok(api().post(`/job-sheet-preparation/create-job-card/${sheet._id}`, {}));
    expect(made.jobCard._id).toMatch(HEX24);
    expect(made.jobSheetId).toBe(sheet._id);
    const card = await ok(api().get(`/job-card-generate/${made.jobCard._id}`));
    expect(card).toMatchObject({ jobCardStatus: 'open', totalSheet: 1750, jobCardNo: { _id: sheet._id } });
    // The form's Sheet Size: the Job Sheet's paper size, sent with the card (empty on the form before 2026-11-11)
    expect(card.sheetSize).toMatch(/^\d+(\.\d+)?x\d+(\.\d+)?$/);
    expect(card.jobCardNo.jobPaperSize).toBe(card.sheetSize);
    expect(card.artWorkDetails.find((a: { sobNo: string }) => a.sobNo === 'SOB-1')).toMatchObject({ orderQuantity: 10000, ups: 6 });
    ids.sheet = sheet._id;
    ids.card = made.jobCard._id;
    ids.sob = sob._id;
    ids.order = order._id;

    // Update Quantity on the SOB: the order follows (16,000); its edits are locked while the Job Card is open
    const grown = await ok(api().put(`/sales-order-booking/${sob._id}/update-quantity`, { newQuantity: 16000, batches: [], reason: 'Client Change Request', remark: 'e2e' }));
    expect(grown.totalQuantity).toBe(16000);
    expect((await ok(api().get(`/order-received/${order._id}`))).totalQuantity).toBe(16000);
    // As TEAM's: a Job Card made locks the order's edit for good (the list's Edit and the form read jobCardGenerated)
    expect(await ok(api().get(`/order-received/${order._id}`))).toMatchObject({ jobCardGenerated: true, jobCards: [expect.stringMatching(/^JC-/)] });
    expect((await api().put(`/order-received/${order._id}`, { extraNotes: 'after the card' })).body.message).toMatch(/^Order Received cannot be edited after Job Card is generated \(OR-1: Job Card JC-/);
  });

  test('the lists: the screens\' tabs and filters, cancelled ones only on the Cancelled Records\' status', async () => {
    const orders = await ok(api().get(`/order-received?status=1&limit=10&filter=${encodeURIComponent(JSON.stringify({ $and: [{ orderReceivedStatus: 'complete' }] }))}`));
    expect(orders.data.map((o: { orderNo: string }) => o.orderNo)).toEqual(['OR-1']);
    expect((await ok(api().get(`/order-received?filter=${encodeURIComponent(JSON.stringify({ orderReceivedStatus: 'pending' }))}`))).data).toEqual([]);
    expect((await ok(api().get('/sales-order-booking?limit=10'))).data[0]).toMatchObject({ sobNo: 'SOB-1', salesOrderBookingStatus: 'complete' });
    expect((await ok(api().get('/art-work?limit=10'))).data[0]).toMatchObject({ artWorkNo: 'A-1', artWorkStatus: 'approved' });
    expect((await ok(api().get('/job-sheet-preparation?limit=10'))).data[0]).toMatchObject({ _id: ids.sheet, jobCardFlag: 'done' });
    // The Job Sheet list's slim rows carry what its columns show, as the whole sheet gives it (audit ARTWORK-JOBSHEET-17)
    const sheet = await ok(api().get(`/job-sheet-preparation/${ids.sheet}`));
    const sheetRow = (await ok(api().get('/job-sheet-preparation/rows?status=complete&limit=10'))).data.find((r: { _id: string }) => r._id === ids.sheet);
    expect(sheetRow).toMatchObject({
      number: sheet.jobCardNo, jobCardFlag: 'Done', categoryNames: [sheet.category.name], paperTypeNames: sheet.paperTypes.map((p: { name: string }) => p.name),
      gsms: [...new Set(sheet.artWorkDetails.map((d: { gsm: number }) => d.gsm))], repeatJob: sheet.artWorkDetails.some((d: { artWork: string }) => d.artWork === 'repeat'),
    });
    const cardRow = (await ok(api().get('/job-card-generate?limit=10'))).data[0];
    expect(cardRow).toMatchObject({ _id: ids.card });
    // A list row is the card's page but its SOBs' process (audit JOBCARD-PLANNING-11: read for the whole page at once)
    const cardPage = await ok(api().get(`/job-card-generate/${ids.card}`));
    for (const k of ['jobCardNumber', 'jobSheetNo', 'date', 'category', 'paperType', 'paperTypes', 'paperName', 'totalSheet', 'jobCardStatus', 'mrCreated', 'materialRequisitionId', 'demandStatus', 'status', '__v']) {
      expect([k, cardRow[k]]).toEqual([k, cardPage[k]]);
    }
    expect(cardRow.artWorkDetails.map((d: { sobNo: string; artWork: string; paper: string }) => [d.sobNo, d.artWork, d.paper]))
      .toEqual(cardPage.artWorkDetails.map((d: { sobNo: string; artWork: string; paper: string }) => [d.sobNo, d.artWork, d.paper]));
    expect(cardRow.printingFrontSide).toBeUndefined();
    expect((await ok(api().get('/order-received?status=deleted'))).data).toEqual([]);
  });

  test('the Orders list\'s slim rows and counts (owner 2026-11-09): key columns, due date, status tab, search; counts per status', async () => {
    const pending = await ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo: 'MPPL/PO/ROWS', poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 700, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad',
      isBatchRequired: 'false', artWorkNumber: 'AW-ROWS', etc: 10,
    }), 201);
    const rows = await ok(api().get('/order-received/rows?status=pending&q=ROWS'));
    expect(rows.data).toEqual([expect.objectContaining({ _id: pending._id, number: pending.orderNo, poNo: 'MPPL/PO/ROWS', quantity: 700, status: 'pending', artworkKind: 'new', etcDays: 10 })]);
    const r = rows.data[0];
    expect(r.dueDate).toBe(new Date(Date.parse(`${r.orderDate}T00:00:00Z`) + 10 * 864e5).toISOString().slice(0, 10));
    // Not in another tab; every status counted
    expect((await ok(api().get('/order-received/rows?status=complete&q=ROWS'))).data).toEqual([]);
    const counts = await ok(api().get('/order-received/counts'));
    expect(counts.byStatus).toMatchObject({ pending: 1, complete: 1 });
    expect(counts.total).toBe(Object.values(counts.byStatus as Record<string, number>).reduce((t, n) => t + n, 0));
  });

  test('one list look (owner 2026-11-09): each list sorts by its columns in the database, filters by category and paper type, its counts follow', async () => {
    const make = (poNo: string, totalQuantity: number) => ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo, poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false', artWorkNumber: `AW-${poNo}`,
    }), 201);
    await make('MPPL/PO/SORT-A', 900);
    await make('MPPL/PO/SORT-B', 300);
    const quantities = async (sort: string) => (await ok(api().get(`/order-received/rows?q=SORT-&sort=${sort}`))).data.map((r: { quantity: number }) => r.quantity);
    expect(await quantities('quantity')).toEqual([300, 900]);
    expect(await quantities('-quantity')).toEqual([900, 300]);
    // A column the list does not sort by is its usual order, never an error
    expect(await quantities('nonsense')).toHaveLength(2);
    // By category and paper type, the counts with them; one that is not found is refused
    const box = (await ok(api().get(`/order-received/rows?q=SORT-&categoryId=${ids.box}&paperTypeId=${ids.artCard}`))).data;
    expect(box).toHaveLength(2);
    expect((await ok(api().get(`/order-received/counts?q=SORT-&categoryId=${ids.box}`))).byStatus).toMatchObject({ pending: 2 });
    await api().get('/order-received/rows?categoryId=ffffffffffffffffffffffff').expect(404);
    // Every list of the flow takes a sort
    for (const path of ['/sales-order-booking/rows?sort=-number', '/art-work/rows?sort=client', `/art-work/rows?categoryId=${ids.box}`, '/job-sheet-preparation/rows?sort=sheets', '/customer-pos?sort=client']) {
      await api().get(path).expect(200);
    }
  });

  test('a save made on an older copy is refused (owner 2026-11-09, the ERP check): Order, SOB, Job Sheet and Job Card carry their version; none sent is not checked', async () => {
    for (const [path, edit] of [
      [`/order-received/${ids.order}`, { remark: 'checked' }],
      [`/sales-order-booking/${ids.sob}`, { comment: 'checked', reason: 'checking the version' }],
      [`/job-sheet-preparation/${ids.sheet}`, { extraNotes: 'checked' }],
      [`/job-card-generate/${ids.card}`, { extraNotes: 'checked' }],
    ] as const) {
      const read = await ok(api().get(path));
      expect(typeof read.__v).toBe('number');
      const stale = await api().patch(path).send({ ...edit, __v: read.__v - 1 });
      const staleAgain = stale.status === 404 ? await api().put(path).send({ ...edit, __v: read.__v - 1 }) : stale;
      expect([staleAgain.status, staleAgain.body.errorCode]).toEqual([409, 'ERR_3004']);
    }
    // The current version passes and the answer gives the next one; with no version the save is not checked
    const read = await ok(api().get(`/job-card-generate/${ids.card}`));
    const saved = await ok(api().put(`/job-card-generate/${ids.card}`).send({ extraNotes: 'first', __v: read.__v }));
    expect(saved.__v).toBeGreaterThanOrEqual(read.__v);
    expect((await api().put(`/job-card-generate/${ids.card}`).send({ extraNotes: 'second' })).status).toBe(200);
  });

  test('the Job Sheet form\'s artwork picker: what is still to plan of each ArtWork, by category and search, the chosen ones first', async () => {
    // OR-1 grew to 16,000 after 10,000 were planned on its sheet: 6,000 still to plan
    const page = await ok(api().get(`/art-work/batches-for-job-sheet?categoryIds=${ids.box}&page=1&limit=10`));
    expect(page.data.map((a: { artWorkNo: string; calculatedPendingQty: number }) => [a.artWorkNo, a.calculatedPendingQty])).toEqual([['A-1', 6000]]);
    expect(page.pagination).toMatchObject({ total: 1, page: 1, limit: 10 });
    // Another category: none; a search that finds nothing: none
    const other = await ok(api().post('/category', { name: 'Label', allowedPaperTypes: [ids.artCard] }), 201);
    expect((await ok(api().get(`/art-work/batches-for-job-sheet?categoryIds=${other._id}`))).data).toEqual([]);
    expect((await ok(api().get('/art-work/batches-for-job-sheet?search=NOTHING-LIKE-IT'))).data).toEqual([]);
    // By paper type; another type hides it, and an order with none is never hidden: it would have no way onto a sheet
    const label = `/art-work/batches-for-job-sheet?categoryIds=${ids.box}&paperTypeIds=`;
    expect((await ok(api().get(`${label}${ids.artCard}`))).data).toHaveLength(1);
    const otherType = await ok(api().post('/paper-type', { name: 'Maplitho Test' }), 201);
    expect((await ok(api().get(`${label}${otherType._id}`))).data).toEqual([]);
    const { rows } = await owner.query('select paper_type_id from orders_received where paper_type_id is not null limit 1');
    await owner.query('update orders_received set paper_type_id = null');
    expect((await ok(api().get(`${label}${otherType._id}`))).data).toHaveLength(1);
    await owner.query('update orders_received set paper_type_id = $1', [rows[0].paper_type_id]);
  });

  test('an order made with no artwork number: the SOB that asks for it gives it to the order; changed on the SOB, the order\'s changes too (TEAM)', async () => {
    const order = await ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo: 'MPPL/PO/NONUM', poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false',
    }), 201);
    await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
    const sob = await ok(api().get(`/sales-order-booking/by-order/${order._id}`));
    const saved = await ok(api().put(`/sales-order-booking/${sob._id}`, {
      sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', processSide: 'front', printingFrontSide: { ...front, pantoneInkCodes: [ids.p186] }, printingBackSide: back,
      frontLamination: [], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no', dieCut: 'yes', emboss: 'no', artWorkNumber: 'AW-NONUM', salesOrderBookingStatus: 'complete',
    }));
    expect(saved).toMatchObject({ artWorkNumber: 'AW-NONUM', salesOrderBookingStatus: 'complete' });
    expect((await ok(api().get(`/order-received/${order._id}`))).artWorkNumber).toBe('AW-NONUM');
    expect((await ok(api().get(`/art-work/by-sob/${sob._id}`))).artWorkNumber).toBe('AW-NONUM');
    // As the old team's SOB form: a number changed on the SOB is saved on its order (upper-cased), which the ArtWork reads
    await ok(api().put(`/sales-order-booking/${sob._id}`, { artWorkNumber: 'aw-other' }));
    expect((await ok(api().get(`/order-received/${order._id}`))).artWorkNumber).toBe('AW-OTHER');
  });

  test('the order form\'s choices come from the masters (owner 2026-11-21): emboss types saved and read back by name; a lamination not in the master names where to add it; the masters carry a category\'s process form, a paper type\'s binding, a lamination\'s role and an option\'s categories', async () => {
    // The masters' new fields, over the API the screens use
    const brand = await ok(api().post('/emboss-type', { name: 'Brand Name' }), 201);
    await ok(api().post('/emboss-type', { name: 'Brail' }), 201);
    const silver = await ok(api().post('/lamination', { name: 'Silver E2E', role: 'base', categoryIds: [ids.box] }), 201);
    expect([silver.role, silver.categoryIds]).toEqual(['base', [ids.box]]);
    expect((await api().post('/coating').send({ name: 'Odd', role: 'base' })).body.message).toBe('Only a lamination is a base or a finish');
    expect((await ok(api().put(`/category/${ids.box}`, { processForm: 'box' }))).processForm).toBe('box');
    expect((await api().put(`/category/${ids.box}`).send({ processForm: 'carton' })).body.message).toMatch(/^The process form is one of: General, Box/);
    expect((await ok(api().put(`/paper-type/${ids.artCard}`, { allowsBinding: true }))).allowsBinding).toBe(true);
    // An SOB's emboss types: saved by name, read back by name; none: no emboss
    const order = await ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo: 'MPPL/PO/EMB', poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false',
    }), 201);
    await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
    const sob = await ok(api().get(`/sales-order-booking/by-order/${order._id}`));
    expect((await ok(api().put(`/sales-order-booking/${sob._id}`, { emboss: 'Brand Name, Brail' }))).emboss).toBe('Brand Name, Brail');
    expect((await ok(api().get(`/sales-order-booking/${sob._id}`))).emboss).toBe('Brand Name, Brail');
    expect((await ok(api().put(`/sales-order-booking/${sob._id}`, { emboss: 'no' }))).emboss).toBe('no');
    // A label's Type (owner 2026-11-22: was typed Normal / Sticker in the form, and not kept): Process Options › Label type
    const labelTypes = await ok(api().get('/label-type?status=all&limit=50'));
    expect((Array.isArray(labelTypes) ? labelTypes : labelTypes.data).map((o: { name: string }) => o.name)).toEqual(['Normal', 'Sticker']);
    expect((await ok(api().put(`/sales-order-booking/${sob._id}`, { type: 'sticker' }))).type).toBe('Sticker');
    expect((await ok(api().get(`/sales-order-booking/${sob._id}`))).type).toBe('Sticker');
    expect((await api().put(`/sales-order-booking/${sob._id}`).send({ type: 'Foil label' })).body.message).toMatch(/^Label type Foil label is not in Master › Process Options › Label type/);
    // A choice not in its master: where to add it
    expect((await api().put(`/sales-order-booking/${sob._id}`).send({ frontLamination: ['Pearl'] })).body.message).toBe('Lamination Pearl is not in Master › Process Options › Lamination: add it there first');
    expect((await api().put(`/sales-order-booking/${sob._id}`).send({ emboss: 'Picture' })).body.message).toBe('Emboss type Picture is not in Master › Process Options › Emboss type: add it there first');
    expect(brand.name).toBe('Brand Name');
    await ok(api().put(`/category/${ids.box}`, { processForm: 'general' }));
    await ok(api().put(`/paper-type/${ids.artCard}`, { allowsBinding: false }));
  });

  test('the server keeps an order\'s new choices to the masters (owner 2026-11-21): an option for another category, a foil not in the Foil type master, two laminations that do not combine are refused; a base with a finish is taken', async () => {
    const cat = await ok(api().post('/category', { name: `Leaflet only ${Date.now() % 100000}`, allowedPaperTypes: [ids.artCard], processForm: 'leaflet' }), 201);
    const elsewhere = await ok(api().post('/lamination', { name: 'Holo E2E', categoryIds: [cat._id] }), 201);
    await ok(api().post('/lamination', { name: 'Silver base', role: 'base' }), 201);
    await ok(api().post('/lamination', { name: 'Matte finish', role: 'finish' }), 201);
    await ok(api().post('/lamination', { name: 'Plain gloss' }), 201);
    await ok(api().post('/foil-type', { name: 'golden' }), 201);
    const order = await ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo: 'MPPL/PO/MST', poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false',
    }), 201);
    await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
    const sob = await ok(api().get(`/sales-order-booking/by-order/${order._id}`));
    const put = (body: Record<string, unknown>) => api().put(`/sales-order-booking/${sob._id}`).send(body);
    expect((await put({ frontLamination: [elsewhere.name] })).body.message).toBe('The front laminations: Holo E2E is not offered for this order\'s category (Master › Process Options › Lamination)');
    expect((await put({ frontLamination: ['Plain gloss', 'Matte finish'] })).body.message).toMatch(/^The front laminations: one lamination, or one base/);
    expect((await ok(put({ frontLamination: ['Silver base', 'Matte finish'] }))).frontLamination).toEqual(['Silver base', 'Matte finish']);
    expect((await put({ foilsFrontSide: 'yes', foilsFrontSideDetails: ['pink'] })).body.message).toBe('Foil pink is not in Master › Process Options › Foil type: add it there first');
    expect((await ok(put({ foilsFrontSide: 'yes', foilsFrontSideDetails: ['golden'] }))).foilsFrontSideDetails).toEqual(['golden']);
  });

  test('what a role\'s name used to allow is a right the server checks (owner 2026-11-21): a completed SOB without completedOrder_edit, another designer without designer_chooseAny, are refused', async () => {
    const { sob } = await orderToArtwork('RGT');
    const rights = ['salesOrderBooking_read', 'salesOrderBooking_update', 'printingPlate_read', 'printingPlate_update', 'jobSheetPreparation_read'];
    const [role] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Desk only', $2) returning id`, [tenantId, rights])).rows;
    const [user] = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'desk', 'Desk', 'patelaryan2707+desk@gmail.com', 'x') returning id, token_version`, [tenantId])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [tenantId, user.id, role.id]);
    const desk = as((await app.get(DbService).forTenant(tenantId, (tx) => app.get(AuthService).openSession(tx, tenantId, { id: user.id, tokenVersion: user.token_version }))).accessToken);
    const changed = await desk.put(`/sales-order-booking/${sob._id}`).send({ comment: 'packed in fives', editReason: 'as the client asked' });
    expect([changed.status, changed.body.message]).toEqual([403, expect.stringMatching(/is complete: it is changed by who may change completed SOBs and ArtWorks \(completedOrder_edit\)/)]);
    await owner.query(`update roles set permissions = permissions || '{completedOrder_edit}' where id = $1`, [role.id]);
    const desk2 = as((await app.get(DbService).forTenant(tenantId, (tx) => app.get(AuthService).openSession(tx, tenantId, { id: user.id, tokenVersion: user.token_version }))).accessToken);
    expect((await desk2.put(`/sales-order-booking/${sob._id}`).send({ comment: 'packed in fives', editReason: 'as the client asked' })).status).toBe(200);
  });

  test('the rate typed on the SOB is saved on its order (2026-11-18): an order with none takes it; a changed one needs its reason', async () => {
    const sobBody = { sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', processSide: 'front', printingFrontSide: { ...front, pantoneInkCodes: [ids.p186] }, printingBackSide: back, frontLamination: [], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no', dieCut: 'yes', emboss: 'no' };
    const orderOf = async (product: string, poNo: string) => {
      const made = await ok(api().post('/order-received', {
        date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [product], category: ids.box, paperType: ids.artCard,
        poNo, poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false',
      }), 201);
      const order = Array.isArray(made) ? made[0] : made;
      await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
      return { order, sob: await ok(api().get(`/sales-order-booking/by-order/${order._id}`)) };
    };
    // An order with no rate (as one whose product has none): the SOB's rate is saved on the order (it used to be dropped while the SOB said saved)
    const a = await orderOf(ids.product, 'MPPL/PO/RATE1');
    await owner.query('update orders_received set rate = null where id = (select id from documents where number = $1)', [a.order.orderNo]);
    expect((await ok(api().get(`/order-received/${a.order._id}`))).rate ?? null).toBeNull();
    await ok(api().put(`/sales-order-booking/${a.sob._id}`, { ...sobBody, rate: 2.5 }));
    expect((await ok(api().get(`/order-received/${a.order._id}`))).rate).toBe(2.5);
    expect((await ok(api().get(`/sales-order-booking/${a.sob._id}`))).rate).toBe(2.5);
    // An order with the product's rate (2.5): another rate needs its reason, then it is the order's; four decimals kept
    const b = await orderOf(ids.product, 'MPPL/PO/RATE2');
    const refused = await api().put(`/sales-order-booking/${b.sob._id}`, { ...sobBody, rate: 2.8 });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Give the reason for the rate change/);
    expect((await ok(api().get(`/order-received/${b.order._id}`))).rate).toBe(2.5);
    await ok(api().put(`/sales-order-booking/${b.sob._id}`, { ...sobBody, rate: 2.8125, rateChangeReason: 'Price Hike' }));
    expect((await ok(api().get(`/order-received/${b.order._id}`))).rate).toBe(2.8125);
    // The same rate sent again changes nothing
    await ok(api().put(`/sales-order-booking/${b.sob._id}`, { ...sobBody, rate: 2.8125 }));
  });

  test('an ArtWork approved with an image uploaded here: the upload is kept on it and comes back to its reader', async () => {
    const { artWork } = await orderToArtwork('UPLOADED');
    const uploaded = await http().post('/compat/admin/upload?folderName=artWork').set('Authorization', `Bearer ${token}`).attach('files', Buffer.from('\xff\xd8\xff', 'latin1'), { filename: 'final.jpg', contentType: 'image/jpeg' });
    const path = uploaded.body.files[0] as string;
    expect(path).toMatch(/^files\//);
    const refused = await api().patch(`/art-work/${artWork._id}`, { nvz: ['No'], artworkImage: 'not a link', artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: true } });
    expect(refused.body.message).toBe('The design image is not a web address: not a link');
    await ok(api().patch(`/art-work/${artWork._id}`, { nvz: ['No'], artworkImage: path, artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: true } }));
    expect(await ok(api().get(`/art-work/${artWork._id}`))).toMatchObject({ artworkImage: path, artWorkStatus: 'approved' });
    const file = await http().get(`/admin/${path}`).set('Authorization', `Bearer ${token}`);
    expect([file.status, file.headers['content-type']]).toEqual([200, 'image/jpeg']);
    // Approved here: never sent, so the record says so, with its date and who made it
    const saved = await ok(api().get(`/art-work/${artWork._id}`));
    expect(saved.versions.map((v: { kind: string }) => v.kind)).toEqual(['internal']);
    expect(saved.sendForApproval).toMatchObject({ status: 'no', dateAndTime: expect.any(String) });
    expect(saved.createdBy).toMatchObject({ name: expect.any(String) });
  });

  test('a Job Card\'s status is the flow\'s: no route sets it by hand', async () => {
    expect((await ok(api().get(`/job-card-generate/${ids.card}`))).jobCardStatus).toBe('open');
    // The list's filter: each status with its count, and each status finds its cards
    const counts = await ok(api().get('/job-card-generate/status-counts'));
    expect(counts.byStatus).toMatchObject({ open: 1, completed: 0 });
    const rows = async (status: string) => (await ok(api().get(`/job-card-generate?filter=${encodeURIComponent(JSON.stringify({ jobCardStatus: status, status: 1 }))}`)));
    expect(JSON.stringify(await rows('open'))).toContain(ids.card);
    expect(JSON.stringify(await rows('complete'))).not.toContain(ids.card);
    for (const path of ['verify-stock', 'auto-verify-stock', 'complete']) expect((await api().put(`/job-card-generate/${ids.card}/${path}`, {})).status).toBe(404);
  });

  test('a process step from the sheet ("Send to process approval"), its list, its Pending tab cancel and the revoke', async () => {
    const made = await ok(api().post(`/job-sheet-preparation/send-to-process-approval/${ids.sheet}`, { processType: 'printing-plate' }));
    expect(made.steps).toHaveLength(1);
    const list = await ok(api().get('/printing-plate?limit=10'));
    expect(list.data).toHaveLength(1);
    const step = list.data[0];
    expect(step).toMatchObject({ jobCardNo: { _id: ids.sheet }, plateStatus: 'Not Sent', status: 1 });
    expect(step._id).toMatch(HEX24);
    expect(await ok(api().get(`/printing-plate/${step._id}`))).toMatchObject({ _id: step._id });
    // Another kind's path does not show it
    expect((await api().get(`/die-drawing/${step._id}`)).status).toBe(404);
    // Its machine by id, kept on a save (owner 2026-11-21: the form sent the name where the id is read, and lost it)
    const press = await ok(api().post('/machine', { machineName: 'Plate Press', machineType: 'Offset press', operationKinds: ['printing'], maxColours: 4 }), 201);
    const set = await ok(api().put(`/printing-plate/${step._id}`, { printingPlateMachine: press._id }));
    expect([set.printingPlateMachine, set.printingPlateMachineId]).toEqual(['Plate Press', press._id]);
    expect((await ok(api().put(`/printing-plate/${step._id}`, { printingPlateMachine: 'plate press' }))).printingPlateMachineId).toBe(press._id);
    expect((await api().put(`/printing-plate/${step._id}`).send({ printingPlateMachine: 'No Such Press' })).body.message).toBe('Machine No Such Press not found: choose one from the list');
    expect((await ok(api().get(`/printing-plate/${step._id}`))).printingPlateMachineId).toBe(press._id);
    const cancelled = await ok(api().put(`/printing-plate/cancel-pending/${step._id}`, { cancelReason: 'not needed' }));
    expect(cancelled.status).toBe(3);
    expect(await ok(api().put(`/printing-plate/${step._id}`, { status: 1, isRevoked: true }))).toMatchObject({ status: 1 });
  });
  test('the ArtWork list\'s slim rows and counts (owner 2026-11-09): several statuses for one tab, since when it is with the client', async () => {
    const { artWork } = await orderToArtwork('AWROWS', 1200);
    const rows = await ok(api().get('/art-work/rows?status=pending&q=AWROWS'));
    expect(rows.data).toEqual([expect.objectContaining({ _id: artWork._id, number: artWork.artWorkNo, status: 'pending', quantity: 1200, artworkKind: 'new', sentAt: null })]);
    // What the ArtWork list shows from its rows alone (audit ARTWORK-JOBSHEET-17): its order's date, its last entry's
    // kind and its correction revisions, as the whole ArtWork gives them
    const whole = await ok(api().get(`/art-work/${artWork._id}`));
    expect(rows.data[0]).toMatchObject({ orderDate: whole.date.slice(0, 10), latestKind: whole.versions.at(-1)?.kind ?? null, corrections: whole.correctionInformation.information.length, clientName: whole.client.clientName });
    // "Changes asked" asks two statuses at once
    expect((await ok(api().get('/art-work/rows?status=correction_required,rejected&q=AWROWS'))).data).toEqual([]);
    const counts = await ok(api().get('/art-work/counts?q=AWROWS'));
    expect(counts.byStatus).toMatchObject({ pending: 1, approval_pending: 0, correction_required: 0, rejected: 0 });
  });

});

describe('the product\'s rate history with its orders (owner decision 2026-12-21: the rate is kept on the order)', () => {
  test('an order made at another rate, and an order edited to another rate or quantity, are lines of the history', async () => {
    const make = async (tag: string, rate: number, totalQuantity: number) => ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo: `MPPL/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, rate, rateChangeReason: 'Price Hike', totalQuantity, deliveryAt: 'office',
      deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false', artWorkNumber: `AW-${tag}`,
    }), 201);
    const history = async (more = '') => (await ok(api().get(`/product/rate-gsm-history?productId=${ids.product}&limit=all${more}`))).data as Record<string, unknown>[];
    const linesOf = async (orderNo: string, more = '') => (await history(more)).filter((h) => h.rateRef === orderNo);
    const a = await make('RH1', 4.25, 1000);
    const b = await make('RH2', 4.75, 1000);
    // One line for the order's new rate (the product's own line names the order: not listed twice)
    expect(await linesOf(b.orderNo)).toEqual([expect.objectContaining({ rateSource: 'Order Received', oldRate: 4.25, newRate: 4.75, rateChanged: true, gsmChanged: false })]);
    // The first order changed the product's own rate: that line only, never a second one for the same order
    expect((await linesOf(a.orderNo)).map((h) => h.newRate)).toEqual([4.25]);
    await ok(api().put(`/order-received/${b._id}`, { totalQuantity: 1500 }));
    // A quantity edit is a line only when the orders are asked for (the Order Received popup)
    expect((await linesOf(b.orderNo)).filter((h) => h.qtyChanged)).toEqual([]);
    expect((await linesOf(b.orderNo, '&includeOrders=true')).filter((h) => h.qtyChanged)).toEqual([expect.objectContaining({ oldQuantity: 1000, quantity: 1500 })]);
  });
});

describe('the client\'s public approval page', () => {
  test('the link the platform sends opens the screens\' page; the client approves there once, on the device that opened it', async () => {
    const { artWork } = await orderToArtwork('T2', 5000);
    await ok(api().put(`/art-work/${artWork._id}`, { nvz: ['No'] }));
    const reply = await api().post(`/art-work/${artWork._id}/send-link`, { googleDriveLinks: ['https://drive.google.com/file/d/abc123/view'], email: 'patelaryan2707+artwork@gmail.com' });
    // Email is off on this server: the reply says no email went, never "sent"
    expect(reply.body.message).toBe('Link made, but no email was sent: Email is turned off on this server (MAIL_TRANSPORT=disabled). Give the client the link another way');
    const sent = reply.body.data;
    expect(sent.artWork.artWorkStatus).toBe('approval_pending');
    const link = sent.links.find((l: { kind: string }) => l.kind === 'client') ?? sent.links[0];
    // The screens' route with the ArtWork's 24-hex id; the company and the secret in the query
    expect(link.linkPath).toMatch(new RegExp(`^/public/art-work/approval/${artWork._id}\\?company=test&token=[0-9a-f]{64}$`));
    const search = link.linkPath.slice(link.linkPath.indexOf('?'));
    const page = await http().get(`/compat/api/public/art-work/approval/${artWork._id}${search}`);
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({ _id: artWork._id, artWorkNo: artWork.artWorkNo, isReadOnlyLink: false, currentVersion: 1 });
    // The job's details the page prints (owner's old app): the SOB's processes, the category's own Process form, the
    // paper; never its rate or the ids that open the company
    const job = page.body.data.salesOrderBookingId;
    expect(job).toMatchObject({ totalQuantity: 5000 });
    expect(job.sobNo).toBeTruthy();
    expect(page.body.data.category).toMatchObject({ processForm: expect.any(String), sizeDimensions: expect.any(Number) });
    for (const hidden of ['rate', 'extraNotes', 'consigneeAddress', 'deliveryAtAddress', 'client']) expect(job).not.toHaveProperty(hidden);
    for (const hidden of ['tenantId', 'sobId', 'designerId']) expect(page.body.data).not.toHaveProperty(hidden);
    // The form's View of that entry: signed in, read only, no link token; the same job details
    const preview = await ok(api().get(`/art-work/${artWork._id}/preview?entryId=${sent.artWork.versions.at(-1)._id}&version=1`));
    expect(preview).toMatchObject({ _id: artWork._id, isReadOnlyLink: true, previewEntryNo: 1, sobNo: job.sobNo });
    expect(preview.versions.find((v: { entryNo: number }) => v.entryNo === 1).googleDriveLinks).toEqual(['https://drive.google.com/file/d/abc123/view']);
    expect((await http().get(`/compat/admin/art-work/${artWork._id}/preview`)).status).toBe(401);
    const token = new URLSearchParams(search).get('token');
    expect(page.body.data.versions.find((v: { approvalToken?: string }) => v.approvalToken === token)).toMatchObject({ versionNumber: 1, clientDecision: 'Pending' });
    const cookie = page.headers['set-cookie'];
    expect(String(cookie)).toContain('Path=/compat/api/public/art-work');
    // Another ArtWork's id with this link: not this link's page
    expect((await http().get(`/compat/api/public/art-work/approval/${ids.card}${search}`).set('Cookie', cookie)).status).toBe(404);
    // Another device: refused
    expect((await http().post(`/compat/api/public/art-work/approval/${artWork._id}/submit${search}`).send({ decision: 'Approve', clientName: 'R Mehta' })).status).toBe(403);
    const decided = await http().post(`/compat/api/public/art-work/approval/${artWork._id}/submit${search}`).set('Cookie', cookie).send({ decision: 'Approve', notes: 'Fine', clientName: 'R Mehta' });
    expect(decided.status).toBe(200);
    expect(decided.body.data.isReadOnlyLink).toBe(true);
    expect((await ok(api().get(`/art-work/${artWork._id}`))).artWorkStatus).toBe('approved');
  });
});

describe('TEAM compare 2026-12-21: the client\'s marked pages are kept', () => {
  test('Need Correction with marks keeps each marked page as a file of the ArtWork, named as the old team\'s; a fake image is refused', async () => {
    const { artWork } = await orderToArtwork('T2M', 4000);
    await ok(api().put(`/art-work/${artWork._id}`, { nvz: ['No'] }));
    const sent = (await api().post(`/art-work/${artWork._id}/send-link`, { googleDriveLinks: ['https://drive.google.com/file/d/mk1/view'], email: 'patelaryan2707+marks@gmail.com' })).body.data;
    const link = sent.links.find((l: { kind: string }) => l.kind === 'client') ?? sent.links[0];
    const search = link.linkPath.slice(link.linkPath.indexOf('?'));
    const page = await http().get(`/compat/api/public/art-work/approval/${artWork._id}${search}`);
    const cookie = page.headers['set-cookie'];
    const submit = (body: object) => http().post(`/compat/api/public/art-work/approval/${artWork._id}/submit${search}`).set('Cookie', cookie).send(body);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('page one marks')]);
    const marks = ['data:image/jpeg;base64,' + jpeg.toString('base64'), null];
    // Not an image by its bytes: refused, nothing decided
    const fake = await submit({ decision: 'Need Correction', notes: 'Change the logo', clientName: 'R Mehta', annotations: marks, annotatedImages: ['data:image/jpeg;base64,' + Buffer.from('<svg/>').toString('base64')] });
    expect(fake.status).toBe(400);
    expect(fake.body.message).toBe('Marked page 1 is not a JPEG or PNG image');
    const decided = await submit({ decision: 'Need Correction', notes: 'Change the logo', clientName: 'R Mehta', annotations: marks, annotatedImages: [marks[0]] });
    expect(decided.status).toBe(200);
    const form = await ok(api().get(`/art-work/${artWork._id}`));
    const entry = form.versions.find((v: { clientDecision: string }) => v.clientDecision === 'Need Correction');
    expect(entry.clientMarkedPages).toHaveLength(1);
    expect(entry.clientMarkedPages[0]).toMatch(/^files\/[0-9a-f-]{36}$/);
    // Read with the sign-in, as the screens open it: the very bytes the client sent
    const got = await http().get(`/admin/${entry.clientMarkedPages[0]}`).set('Authorization', `Bearer ${token}`).buffer(true)
      .parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(got.status).toBe(200);
    expect(Buffer.compare(got.body as Buffer, jpeg)).toBe(0);
    expect(String(got.headers['content-disposition'])).toMatch(/ArtworkNO-.+_V1_changed\.jpg/);
  });
});

describe('Cancelled Records: cancel and restore (lead decision: the rejection reason removed)', () => {
  test('a child is restored only while its parent is active; nothing made after the cancel comes back by itself', async () => {
    const { order, sob, artWork } = await orderToArtwork('T3', 3000);
    const sheet = await ok(api().post('/job-sheet-preparation', {
      artWork: [artWork._id], quality: 'Art Card', mill: 'ITC', gsm: 300, jobPaperSize: '23x36', wastage: 10, frontImage: 'https://res.cloudinary.com/demo/image/upload/t3.jpg',
      artWorkDetails: [{ ups: 4, productionQty: 3000 }],
    }), 201);
    const cancel = (path: string) => ok(api().put(path, { status: 3, cancelReason: 'client withdrew the order' }));
    const restore = (path: string) => api().put(path, { status: 1, isRevoked: true });
    expect((await cancel(`/job-sheet-preparation/${sheet._id}`)).status).toBe(3);
    expect((await cancel(`/art-work/${artWork._id}`)).status).toBe(3);
    expect((await cancel(`/sales-order-booking/${sob._id}`)).status).toBe(3);
    expect((await cancel(`/order-received/${order._id}`)).status).toBe(3);
    // The SOB waits for its order
    const early = await restore(`/sales-order-booking/${sob._id}`);
    expect([early.status, early.body.message]).toEqual([409, `Restore ${order.orderNo} first: ${sob.sobNo} is made from it`]);
    const o = await ok(restore(`/order-received/${order._id}`));
    // Its SOB's cancel had sent it back to pending (TEAM's): restored as it was then; the SOB restored completes it again
    expect(o).toMatchObject({ status: 1, orderReceivedStatus: 'pending' });
    expect((await ok(api().get(`/sales-order-booking/${sob._id}`))).status).toBe(3);
    expect(await ok(restore(`/sales-order-booking/${sob._id}`))).toMatchObject({ status: 1, salesOrderBookingStatus: 'complete' });
    expect((await ok(api().get(`/order-received/${order._id}`))).orderReceivedStatus).toBe('complete');
    // The sheet waits for its ArtWork
    const sheetEarly = await restore(`/job-sheet-preparation/${sheet._id}`);
    expect([sheetEarly.status, sheetEarly.body.message]).toEqual([409, `Restore ${artWork.artWorkNo} first: it is on ${sheet.jobSheetNo}`]);
    expect(await ok(restore(`/art-work/${artWork._id}`))).toMatchObject({ status: 1, artWorkStatus: 'pending' });
    expect(await ok(restore(`/job-sheet-preparation/${sheet._id}`))).toMatchObject({ status: 1, jobSheetStatus: 'pending' });
    // Not cancelled any more: a second restore is refused; each restore is a change document with its reason
    expect((await restore(`/order-received/${order._id}`)).status).toBe(409);
    const reasons = (await owner.query(`select reason from change_log where reason = 'Restored from Cancelled Records'`)).rows;
    expect(reasons).toHaveLength(4);
  });
});

describe('dispatch and shipping labels', () => {
  test('the lists answer in the current shape (empty before anything is dispatched)', async () => {
    expect(await ok(api().get('/dispatch?sort=-createdAt&limit=1000'))).toMatchObject({ data: [], pagination: { total: 0 } });
    expect(await ok(api().get('/shipping-label?limit=10'))).toMatchObject({ data: [], pagination: { total: 0 } });
  });
});

describe('the app shell\'s master preload (lead decision 2026-11-01: <master>_pick, every role)', () => {
  test('with the pick rights only: the preload lists answer active rows, names and codes only; records and the Deleted tab need _read', async () => {
    const [role] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Pickers only', $2) returning id`, [tenantId, EVERY_ROLE_RIGHTS])).rows;
    const [user] = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'picker', 'Picker', 'patelaryan2707+picker@gmail.com', 'x') returning id, token_version`, [tenantId])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [tenantId, user.id, role.id]);
    const picker = as((await app.get(DbService).forTenant(tenantId, (tx) => app.get(AuthService).openSession(tx, tenantId, { id: user.id, tokenVersion: user.token_version }))).accessToken);
    // The preload's own requests (MasterDataContext)
    const clients = await ok(picker.get('/client?status=all&limit=10000'));
    expect(clients.data).toEqual([{ _id: ids.client, id: ids.client, clientName: 'Mehta Pharma Pvt Ltd', clientCode: expect.any(String), status: 1 }]);
    expect((await ok(picker.get('/product?status=1&limit=15000'))).data[0]).toEqual({ _id: ids.product, id: ids.product, productName: 'Paracetamol 500 mg Carton', productCode: expect.any(String), client: ids.client, category: ids.box, status: 1 });
    expect((await ok(picker.get('/category?status=1&limit=500'))).data.find((c: { _id: string }) => c._id === ids.box)).toEqual({ _id: ids.box, id: ids.box, name: 'Box', code: 'PARC-BO', allowedPaperTypes: [ids.artCard], sizeDimensions: 3, processForm: 'general', status: 1 });
    for (const path of ['/paper-type', '/order-mode', '/machine', '/coating', '/lamination', '/pesting', '/binding', '/offset-die', '/emboss-block', '/foils-block', '/paper', '/ink-and-chemical', '/supplier', '/vendor']) {
      const res = await picker.get(`${path}?status=1&limit=500`);
      expect([path, res.status]).toEqual([path, 200]);
      for (const row of res.body.data.data) expect(Object.keys(row).every((k) => !['email', 'gstNo', 'officeAddress', 'rate', 'createdAt'].includes(k))).toBe(true);
    }
    // The paper the test made: its name and code only
    expect(Object.keys((await ok(picker.get('/paper?status=1&limit=1000'))).data[0]).sort()).toEqual(expect.arrayContaining(['_id', 'status']));
    // A record, the Deleted tab, a dropdown: still the read right
    for (const path of [`/client/${ids.client}`, '/client?status=deleted', '/client/dropdown', `/product/${ids.product}`]) {
      const res = await picker.get(path);
      expect([path, res.status, res.body.message]).toEqual([path, 403, NO_PERMISSION]);
    }
  });
});

describe('rights and ids', () => {
  test('a user without the right: the current app\'s 403; an id of nothing here: its 404 in its words', async () => {
    const [role] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Viewer', '{client_read}') returning id`, [tenantId])).rows;
    const [user] = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'viewer', 'Viewer', 'patelaryan2707+viewer@gmail.com', 'x') returning id, token_version`, [tenantId])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [tenantId, user.id, role.id]);
    const viewer = (await app.get(DbService).forTenant(tenantId, (tx) => app.get(AuthService).openSession(tx, tenantId, { id: user.id, tokenVersion: user.token_version }))).accessToken;
    const denied = await as(viewer).get('/order-received');
    expect([denied.status, denied.body.message]).toEqual([403, NO_PERMISSION]);
    expect((await as(viewer).get('/client')).status).toBe(200);
    const missing = await api().get('/order-received/0123456789abcdef01234567');
    expect([missing.status, missing.body.message]).toEqual([404, 'Order not found']);
    // An SOB's id on the order path is not an order
    expect((await api().get(`/order-received/${ids.sob}`)).status).toBe(404);
  });
});

describe('what the current app did that the comparison with production found missing (2026-11-03)', () => {
  test('the SOB takes the product\'s size; the ArtWork puts its design number on the product; the SOB page shows the order\'s ETC, batches and quantity history; a Job Card is found by its PO number', async () => {
    // The product master's size: a new SOB starts with it (the current app copied it)
    await ok(api().put(`/product/${ids.product}`, { size: '125x60x70' }));
    const order = await ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo: 'MPPL/PO/CMP-77', poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad',
      isBatchRequired: 'true', batchCreationMode: 'manual', batches: [{ batchName: 'B1', qty: 6000 }, { batchName: 'B2', qty: 4000 }], artWorkNumber: 'AW-CMP', etc: 12,
    }), 201);
    await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
    let sob = await ok(api().get(`/sales-order-booking/by-order/${order._id}`));
    sob = await ok(api().get(`/sales-order-booking/${sob._id}`));
    expect(sob.sizeInMm).toBe('125 x 60 x 70');
    // The team's SOB form reads the order's ETC, batches and batch mode, on the SOB and under its order
    expect(sob).toMatchObject({ etc: 12, batchCreationMode: 'manual', isBatchRequired: 'true' });
    expect(sob.orderReceivedId).toMatchObject({ _id: order._id, etc: 12, isBatchRequired: 'true', batchCreationMode: 'manual' });
    expect(sob.orderReceivedId.batches.map((b: { batchName: string; qty: number }) => [b.batchName, b.qty])).toEqual([['B1', 6000], ['B2', 4000]]);
    expect(sob.quantityLogs).toEqual([]);

    // Update Quantity: the SOB page's Quantity Change History, from the order's change documents
    await ok(api().put(`/sales-order-booking/${sob._id}/update-quantity`, {
      newQuantity: 12000, batches: [{ _id: sob.batches[0]._id, batchName: 'B1', qty: 8000 }, { _id: sob.batches[1]._id, batchName: 'B2', qty: 4000 }], reason: 'Client Change Request', remark: 'two more cartons a box',
    }));
    const after = await ok(api().get(`/sales-order-booking/${sob._id}`));
    expect(after.quantityLogs).toEqual([expect.objectContaining({
      previousQuantity: 10000, newQuantity: 12000, updatedByName: 'E2E Admin', reason: 'Client Change Request', remark: 'two more cartons a box',
      batchBreakdown: [{ batchName: 'B1', previousQty: 6000, newQty: 8000, action: 'updated' }, { batchName: 'B2', previousQty: 4000, newQty: 4000, action: 'unchanged' }],
    })]);

    // The SOB completed, its ArtWork made: the product master keeps its design number
    await ok(api().patch(`/sales-order-booking/${sob._id}`, { printingFrontSide: { ...front, pantoneInkCodes: [ids.p186] }, printingBackSide: back, processSide: 'both', salesOrderBookingStatus: 'complete' }));
    const artWork = await ok(api().get(`/art-work/by-sob/${sob._id}`));
    expect(artWork.artWorkNumber).toBe('AW-CMP');
    expect((await ok(api().get(`/product/${ids.product}`))).artWork).toBe('AW-CMP');
    // A new design number on the order (no Job Card yet): the product follows; a placeholder never replaces it
    await ok(api().put(`/order-received/${order._id}`, { artWorkNumber: 'AW-CMP-2' }));
    expect((await ok(api().get(`/product/${ids.product}`))).artWork).toBe('AW-CMP-2');
    const [change] = (await owner.query(`select reason from change_log where doc_type = 'PRODUCT' and changes::text like '%AW-CMP-2%' order by seq desc limit 1`)).rows;
    expect(change.reason).toMatch(/^Design number of ArtWork A-\d+ \(OR-\d+\)$/);

    // The Job Card list finds a card by its order's PO number (the team's change, production 2026-10-29)
    const found = await ok(api().get(`/job-card-generate?search=${encodeURIComponent('MPPL/PO/T1')}`));
    expect(found.data.map((c: { _id: string }) => c._id)).toContain(ids.card);
    expect((await ok(api().get(`/job-card-generate?search=${encodeURIComponent('MPPL/PO/NONE')}`))).data).toEqual([]);
  });
});

describe('TEAM compare 2026-12-21: the order form', () => {
  test('the order\'s own Comment (TEAM\'s, 0309) is kept and read back, at most 1000 characters; a batch expiring in its manufacturing month is refused; a complete order is still edited until a Job Card is made', async () => {
    const order = await ok(api().post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: ids.email, client: ids.client, products: [ids.product], category: ids.box, paperType: ids.artCard,
      poNo: 'MPPL/PO/CMT', poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false',
      comment: 'Client visit on Friday',
    }), 201);
    expect(order).toMatchObject({ comment: 'Client visit on Friday', jobCardGenerated: false, jobCards: [] });
    expect((await ok(api().get(`/order-received/${order._id}`))).comment).toBe('Client visit on Friday');
    expect((await ok(api().put(`/order-received/${order._id}`, { comment: 'Visit moved to Monday' }))).comment).toBe('Visit moved to Monday');
    // A new comment is also the reason of the change in its history
    const history = (await owner.query(`select reason from change_log where doc_id = (select id from documents where tenant_id = $1 and number = $2 and doc_type = 'OR') and action = 'update' order by seq`, [tenantId, order.orderNo])).rows.map((r) => r.reason);
    expect(history).toContain('Visit moved to Monday');
    expect((await api().put(`/order-received/${order._id}`, { comment: 'x'.repeat(1001) })).body.message).toBe('Comment is at most 1000 characters');
    // TEAM's "Exp Date must be after Mfg Date." on the server too
    const sameMonth = await api().put(`/order-received/${order._id}`, { isBatchRequired: 'true', batches: [{ batchName: 'B1', qty: 1000, mfgDate: '10/2026', expDate: '10/2026' }] });
    expect(sameMonth.body.message).toBe('Batch 1 (B1): Exp Date must be after Mfg Date (2026-10 is not after 2026-10)');
    // Complete, no Job Card yet: still edited (TEAM's limited edit)
    await ok(api().patch(`/order-received/${order._id}`, { orderReceivedStatus: 'complete' }));
    expect(await ok(api().put(`/order-received/${order._id}`, { extraNotes: 'Pack in fives', comment: 'Packing agreed' }))).toMatchObject({ orderReceivedStatus: 'complete', extraNotes: 'Pack in fives', comment: 'Packing agreed' });
  });
});
