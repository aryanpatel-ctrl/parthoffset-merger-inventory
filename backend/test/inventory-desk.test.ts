/**
 * What the inventory screens do by sheets and by pallet (owner 2027-01-01), by their own calls: a job's MR approved in one
 * click; paper bought by the Kg counted in sheets, a line a pallet, on the GRN; checked in sheets; put in a rack; scanned
 * to the job; a transfer on its way; a rack counted; bad sheets for a smaller size; a customer's own paper
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { RIGHTS } from '../src/modules/users/domain/permission-catalogue';
import { MrService } from '../src/modules/stock/mr.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { paperSheetsPerKg } from '../src/modules/masters/domain/item-types';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let token: string;
let boss: string;
type Res = { status: number; body: { status: boolean; message: string; data: any } };

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  // One person with every right, as the owner of a small factory
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'boss', $2) returning id`, [s.t.tenantId, RIGHTS.map((r) => r.key)])).rows;
  boss = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'boss', 'Boss', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows[0].id;
  await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: boss, roleId, plantId: s.t.ahd }));
  token = (await http().post('/admin/auth/login').send({ userName: 'boss', password: 'pw' })).body.accessToken;
});

const L = (uuid: string) => legacyId(uuid) as string;
const auth = () => ({ Authorization: `Bearer ${token}` });
const call = (method: 'get' | 'post' | 'put', path: string, body: object = {}) => {
  const r = http()[method](`/compat/admin${path}`).set(auth());
  return (method === 'get' ? r : r.send(body)) as unknown as Promise<Res>;
};
const ok = async (method: 'get' | 'post' | 'put', path: string, body: object = {}) => {
  const r = await call(method, path, body);
  expect([path, r.status < 300, r.status < 300 ? '' : r.body.message]).toEqual([path, true, '']);
  return r.body;
};
const get = async (path: string) => (await ok('get', path)).data;
const post = (path: string, body: object = {}) => ok('post', path, body);
const no = async (path: string, body: object = {}) => { const r = await call('post', path, body); expect([path, r.status >= 400]).toEqual([path, true]); return r.body.message; };
const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await owner.query(text, params)).rows as T[];

/** A job's requisition waiting for approval */
const jobMr = async (lines: { itemId: string; quantity: number }[]) => {
  const jobId = randomUUID();
  await s.inT((ctx) => app.get(DocumentService).register(ctx, { id: jobId, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }));
  const mr = await s.inT((ctx) => app.get(MrService).create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines }), 'ravi');
  await s.inT((ctx) => app.get(MrService).submit(ctx, mr.id), 'ravi');
  return mr;
};
const KG = Math.round((3000 / paperSheetsPerKg(300, 23, 36)) * 1000) / 1000;

/** The setup's MR with its 3000 sheets on a sent PO by the Kg */
const bought = async () => {
  const { mr, rfq } = await s.sentRfq({ paperIn: 'Kg' });
  const paper = rfq.lines[0];
  await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 92, gstPercent: 12 }] });
  const reviews = app.get(QuotationReviewService);
  const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
  await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, paper.id, [{ supplierId: s.t.local }]), 'kavya');
  const { poIds } = await s.inT(async (ctx) => reviews.sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
  const pos = app.get(PoService);
  await s.inT((ctx) => pos.update(ctx, poIds[0], { deliveryDate: inDays(7), modeOfTransport: 'road' }), 'nita');
  await s.inT(async (ctx) => pos.send(ctx, poIds[0], 'manual', await s.who('nita')), 'nita');
  expect(await q(`select quantity::float as q, uom, quantity_stock::float as stock from po_lines`)).toEqual([{ q: KG, uom: 'Kg', stock: 3000 }]);
  return { mr, poId: poIds[0] };
};
/** The GRN form's lines: a row a pallet, the challan's total on the first */
const rows = (counts: unknown[], challan?: number) => counts.map((c, i) => ({ poItemIndex: 0, inSheets: true, countedSheets: c, challanSheets: i === 0 ? challan : undefined, storageLocation: L(s.t.store) }));
const received = async (poId: string, counts: number[], challan?: number) => {
  const g = (await post('/inventory/grn', { purchaseOrder: L(poId), receiptDate: inDays(0), challanNumber: 'CH-1', items: rows(counts, challan) })).data;
  return { id: g._id as string, number: g.grnNumber as string, items: g.items as any[] };
};
/** Its check as Quality Check sends it: the refused sheets of each pallet */
const checked = async (grnId: string, refused: number[], reason = 'physical_damage') => {
  await post(`/inventory/grn/${grnId}/submit-qc`);
  const g = await get(`/inventory/grn/${grnId}`);
  return (await post(`/inventory/grn/${grnId}/complete-qc`, { items: g.items.map((l: any, itemIndex: number) => ({ itemIndex, acceptedStockQty: l.expectedStockQty - refused[itemIndex], rejectedStockQty: refused[itemIndex], ...(refused[itemIndex] ? { rejectionReasonCode: reason } : {}) })) })).data;
};
const ref = (p: any) => ({ itemId: p.itemId, storageLocationId: p.storageLocationId, batch: p.batch });

describe('the inventory screens by sheets and by pallet', () => {
  test('GRN by pallet, changed while a draft → QC in sheets → rack → scanned to the job', async () => {
    const { mr, poId } = await bought();
    expect(await no('/inventory/grn', { purchaseOrder: L(poId), receiptDate: inDays(0), items: rows(['']) })).toBe('Enter the count first');
    const grn = await received(poId, [1500, 1400], 3000);
    expect(grn.items).toMatchObject([
      { pallet: `${grn.number}-P1`, countedSheets: 1500, challanSheets: 3000, pallets: 2, unit: 'Kg', stockUom: 'Sheets', orderedStockQty: 3000, specification: 'Art Card, 300 GSM, 23 × 36 in' },
      { pallet: `${grn.number}-P2`, countedSheets: 1400, challanSheets: null }]);
    // The store counted again: the same draft takes the new count, and still a line a pallet
    await ok('put', `/inventory/grn/${grn.id}`, { purchaseOrder: L(poId), receiptDate: inDays(0), items: rows([1500, 1480], 3000) });
    expect(await q(`select batch, received_stock::float as sheets from grn_lines order by line_no`)).toEqual([{ batch: `${grn.number}-P1`, sheets: 1500 }, { batch: `${grn.number}-P2`, sheets: 1480 }]);
    const done = await checked(grn.id, [30, 0]);
    expect(done).toMatchObject({ posted: true });
    expect((await get(`/inventory/grn/${grn.id}`)).items).toMatchObject([{ acceptedStockQty: 1470, rejectedStockQty: 30 }, { acceptedStockQty: 1480, rejectedStockQty: 0 }]);

    const rack = (await post('/inventory-desk/racks', { storageLocationId: s.t.store, name: 'Rack A1' })).data.id;
    expect(await no('/inventory-desk/racks', { storageLocationId: s.t.store, name: 'rack a1' })).toBeTruthy();
    const { lots, racks } = await get(`/inventory-desk/lots?grn=${grn.id}`);
    expect(racks.map((r: any) => r.name)).toEqual(['Rack A1']);
    expect(lots.map((p: any) => [p.batch, p.quantity, p.rack])).toEqual([[`${grn.number}-P1`, 1470, null], [`${grn.number}-P2`, 1480, null]]);
    await post('/inventory-desk/lots/rack', { lots: lots.map((p: any) => ({ ...ref(p), rackId: rack })) });
    expect((await get(`/inventory-desk/lots?item=${L(s.t.paper)}`)).lots.map((p: any) => p.rack)).toEqual(['Rack A1', 'Rack A1']);

    // The store scans the second pallet: that one is taken, the oldest stays
    const [p2] = await get(`/inventory-desk/store/find?code=${grn.number}-P2`);
    expect(p2).toMatchObject({ quantity: 1480, rack: 'Rack A1', item: { size: '23 × 36 in', gsm: 300 } });
    const issue = (await post('/inventory/material-issue', { materialRequisition: L(mr.id), issueDate: inDays(0), issuedTo: L(boss), items: [{ itemType: 'paper', item: L(s.t.paper), mrItemIndex: 0, issuedQty: 1480, unit: 'Sheets' }] })).data;
    await post(`/inventory/material-issue/${issue._id}/issue`, { scanned: [{ itemIndex: 0, lots: [ref(p2)] }] });
    expect(await q(`select batch, quantity::float as q from stock_balances where item_id = $1 and stock_type = 'unrestricted' and storage_location_id = $2 and quantity > 0`, [s.t.paper, s.t.store])).toEqual([{ batch: `${grn.number}-P1`, q: 1470 }]);
  });

  test('all the sheets counted: the PO is complete, whatever the Kg rounds to; more than ordered is taken too', async () => {
    const { poId } = await bought();
    const grn = await received(poId, [1001, 999, 1000]);
    await checked(grn.id, [0, 0, 0]);
    expect(await q(`select d.status from purchase_orders p join documents d on d.id = p.id`)).toEqual([{ status: 'received' }]);
    expect(await q(`select received_stock::float as s, received_qty::float as k from po_lines`)).toEqual([{ s: 3000, k: KG }]);
  });

  test('more sheets than ordered are received as counted', async () => {
    const { poId } = await bought();
    const grn = await received(poId, [3010]);
    await checked(grn.id, [0]);
    expect(await q(`select sum(quantity)::float as q from stock_balances where item_id = $1`, [s.t.paper])).toEqual([{ q: 3010 }]);
  });

  test('after the PO everything is said in sheets: the gate, the lists, the retest, the return and its debit note; the money stays the PO\'s', async () => {
    const { poId } = await bought();
    const noKg = (v: unknown) => expect(JSON.stringify(v)).not.toMatch(/\bKg\b/);
    // The gate: 3000 sheets on the challan, kept in the PO's unit, said in sheets again
    const [{ id: lineId }] = await q<{ id: string }>('select id from po_lines');
    const gate = (await post('/inventory/gate-entries', { purchaseOrder: L(poId), vehicleNumber: 'GJ01AB1234', challanNumber: 'CH-1', items: [{ poItemId: L(lineId), unit: 'Sheets', challanQty: 3000 }] })).data;
    expect(gate.items).toMatchObject([{ unit: 'Sheets', challanQty: 3000 }]);
    expect(await q('select uom, challan_quantity::float as q from gate_entry_lines')).toEqual([{ uom: 'Kg', q: KG }]);

    const grn = await received(poId, [1500, 1500], 3000);
    await checked(grn.id, [100, 0]);
    const after = await get(`/inventory/grn/${grn.id}`);
    expect(after.afterQc.lines).toMatchObject([{ unit: 'Sheets', receivedQty: 1500, rejectedAtQc: 100, inStockQty: 1400 }]);
    noKg(after.afterQc);
    const list = (await get('/inventory/grn?limit=5')).data ?? await get('/inventory/grn?limit=5');
    expect(list[0].items).toMatchObject([{ unit: 'Sheets', receivedQty: 1500, acceptedQty: 1400, rejectedQty: 100 }, { unit: 'Sheets', receivedQty: 1500 }]);

    const prId = after.purchaseReturn._id ?? after.purchaseReturn;
    const pr = await get(`/inventory/purchase-return/${prId}`);
    expect(pr.items).toMatchObject([{ unit: 'Sheets', rejectedQty: 100, returnQty: 100 }]);
    const [{ money }] = await q<{ money: number }>('select taxable_amount::float as money from purchase_returns');
    expect(pr.items[0].amount).toBe(money);
    noKg(pr.items);

    // 60 of them looked at again: 40 pass, 20 fail, asked and answered in sheets
    const line = pr.items[0]._id;
    const sent = (await post(`/inventory/purchase-return/${prId}/review`, { note: 'check these again', lines: [{ lineId: line, keep: 0, retest: 60, scrap: 0 }] })).data;
    expect(sent.items).toMatchObject([{ retestQty: 60, unit: 'Sheets' }]);
    const tested = (await post(`/inventory/purchase-return/${prId}/retest-result`, { note: 'looked at again', lines: [{ lineId: line, passed: 40, failed: 20 }] })).data;
    expect(tested.items).toMatchObject([{ keptQty: 40, returnQty: 60, retestQty: 0 }]);
    noKg(tested.reviewLog);

    await post(`/inventory/purchase-return/${prId}/send-to-vendor`, { sendVia: 'manual' });
    // A complaint to the supplier from its return: one open at a time, closed once cause and correction are written
    const capa = (await post(`/capa/returns/${prId}`, { problem: 'The sheets came damp and curled' })).data;
    expect(capa).toMatchObject({ status: 'open', returnNumber: expect.any(String), supplierName: expect.any(String) });
    expect(await no(`/capa/returns/${prId}`, { problem: 'The same once more' })).toContain('is open for this return already');
    expect(await no(`/capa/${capa._id}/done`, { note: 'Checked the next lot' })).toContain('the root cause');
    await ok('put', `/capa/${capa._id}`, { rootCause: 'Carried without a cover', corrective: 'The lot was taken back', preventive: 'Covered truck from now on' });
    expect((await post(`/capa/${capa._id}/done`, { note: 'Checked the next lot' })).data.status).toBe('done');
    expect((await get(`/capa/returns/${prId}`)).map((c: any) => c.number)).toEqual([capa.number]);
    const decided = (await post(`/inventory/purchase-return/${prId}/decision`, { type: 'debit_note', remarks: 'agreed on the phone' })).data;
    const dn = await get(`/inventory/debit-note/${decided.debitNote._id}`);
    const goods = dn.items.find((l: any) => l.kind === 'goods');
    expect(goods).toMatchObject({ unit: 'Sheets', quantity: 60 });
    const [kept] = await q<{ q: number; rate: number; amount: number; uom: string }>(`select quantity::float as q, unit_value::float as rate, taxable_amount::float as amount, uom from debit_note_lines where quantity_stock = 60`);
    expect(kept.uom).toBe('Kg');
    expect(goods.amount).toBe(kept.amount);
    expect(Math.abs(kept.amount - kept.q * kept.rate)).toBeLessThan(0.01);
  });

  test('a pallet that does not match is used for a smaller size', async () => {
    const { poId } = await bought();
    const grn = await received(poId, [2000, 1000]);
    await checked(grn.id, [2000, 1000], 'poor_surface');
    const [{ id }] = await q<{ id: string }>(`select id from purchase_returns`);
    const ret = await get(`/inventory/purchase-return/${L(id)}/full`);
    expect(ret.items).toHaveLength(2);
    // The pallet of 2000 (the first)
    const line = [...ret.items].sort((a: any, b: any) => b.returnQty - a.returnQty)[0];
    const cut = (x: object) => ({ lineId: line._id, widthIn: 20, lengthIn: 30, sheets: 2001, ...x });
    expect(await no(`/inventory-desk/returns/${L(id)}/smaller`, cut({}))).toContain('give at most');
    expect(await no(`/inventory-desk/returns/${L(id)}/smaller`, cut({ widthIn: 40, lengthIn: 60, sheets: 5 }))).toContain('does not fit');
    await post(`/inventory-desk/returns/${L(id)}/smaller`, cut({ widthIn: 23, lengthIn: 18, sheets: 1900 }));
    expect(await q(`select b.quantity::float as q from stock_balances b join items i on i.id = b.item_id where (i.attributes->>'lengthIn')::numeric = 18 and b.quantity > 0`)).toEqual([{ q: 1900 }]);
    // Only that pallet's sheets left the rejected goods
    expect(await q(`select sum(quantity)::float as q from stock_balances where stock_type = 'blocked'`)).toEqual([{ q: 1000 }]);
  });

  test('a transfer on its way: in transit, received short, the missing ones settled; a rack count corrects it', async () => {
    const store2 = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'GOD', name: 'Second godown' }));
    const { mr, poId } = await bought();
    const grn = await received(poId, [3000]);
    await checked(grn.id, [0]);
    const [lot] = await get(`/inventory-desk/store/find?code=${grn.number}-P1`);
    const body = { purpose: 'transfer', fromLocation: L(s.t.store), toLocation: L(store2.id), items: [{ inventoryStock: lot.stockId, quantity: 3000 }] };
    const t = (await post('/inventory/stock-transfers', body)).data;
    expect(t).toMatchObject({ mayBeSent: true, onWay: false });
    expect((await post(`/inventory/stock-transfers/${t._id}/send`)).data).toMatchObject({ onWay: true, mayBeSent: false });
    expect(await no(`/inventory/stock-transfers/${t._id}/send`)).toBeTruthy();
    // On its way: no job may take it
    const mi = (await post('/inventory/material-issue', { materialRequisition: L(mr.id), issueDate: inDays(0), issuedTo: L(boss), items: [{ itemType: 'paper', item: L(s.t.paper), mrItemIndex: 0, issuedQty: 100, unit: 'Sheets' }] }).catch(() => null))?.data;
    if (mi) await no(`/inventory/material-issue/${mi._id}/issue`);
    expect(await no(`/inventory/stock-transfers/${t._id}/receive`, { items: [{ itemIndex: 0, quantity: 3001 }] })).toBeTruthy();
    await post(`/inventory/stock-transfers/${t._id}/receive`, { items: [{ itemIndex: 0, quantity: 2990 }] });
    // The 10 missing are still on the way, not back at the sender (gap 4); nobody posts there but the transfer
    const inPlaces = () => q(`select l.name as place, b.batch, b.quantity::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.quantity > 0 and b.item_id = $1 order by 1`, [s.t.paper]);
    expect(await inPlaces()).toEqual([{ place: 'In transit', batch: lot.batch, q: 10 }, { place: 'Second godown', batch: lot.batch, q: 2990 }]);
    const after = await get(`/inventory/stock-transfers/${t._id}`);
    expect(after).toMatchObject({ onWay: true, partReceived: true, items: [{ received: 2990, onWay: 10 }] });
    expect(await no(`/inventory/stock-transfers/${t._id}/cancel`, { reason: 'Sent by mistake' })).toContain('received or settled already');
    expect(await no(`/inventory/stock-transfers/${t._id}/settle`, { as: 'found', reason: 'x' })).toContain('Say what happened');
    expect((await post(`/inventory/stock-transfers/${t._id}/receive`, { items: [{ itemIndex: 0, quantity: 4 }] })).data).toMatchObject({ onWay: true });
    // 4 of the 6 never left: back in the store, under their own number (the pallet's own is at the other place)
    await post(`/inventory/stock-transfers/${t._id}/settle`, { as: 'found', reason: 'Left on the floor', items: [{ itemIndex: 0, quantity: 4 }] });
    const done = (await post(`/inventory/stock-transfers/${t._id}/settle`, { as: 'lost', reason: 'Torn on the lorry' })).data;
    expect(done).toMatchObject({ transferStatus: 'submitted', onWay: false, items: [{ received: 2994, returned: 4, lost: 2, onWay: 0 }] });
    expect(await inPlaces()).toEqual([{ place: 'Main store', batch: `${lot.batch}-A`, q: 4 }, { place: 'Second godown', batch: lot.batch, q: 2994 }]);
    expect(await s.inT((ctx) => app.get(StockLedgerService).reconcile(ctx))).toEqual([]);
    // The count does not say what the system has, and says nothing when it matches
    const seen = await get(`/inventory-desk/store/count?storageLocationId=${store2.id}&rackId=none`);
    expect(seen).toEqual([{ itemId: lot.itemId, batch: lot.batch, item: expect.any(Object) }]);
    const count = (counted: unknown) => ({ storageLocationId: store2.id, rackId: 'none', lines: [{ itemId: lot.itemId, batch: lot.batch, counted }] });
    expect(await no('/inventory-desk/store/count', count(''))).toContain('Count every pallet');
    expect((await post('/inventory-desk/store/count', count(2994))).message).toBe('Everything matches');
    const c = (await post('/inventory-desk/store/count', count(2985))).data;
    expect(await q(`select count(*)::int as n from documents where number = $1`, [c.number])).toEqual([{ n: 1 }]);
  });

  test('a customer\'s own paper: kept apart at no value, checked, its bad sheets and its balance given back', async () => {
    const [{ id: clientId }] = await q<{ id: string }>(`insert into clients (tenant_id, code, name, gst_registration_type) values ($1, 'CUC', 'Customer C', 'unregistered') returning id`, [s.t.tenantId]);
    const choices = await get('/inventory-desk/customer-paper/choices');
    expect(choices.customers).toEqual([{ id: clientId, name: 'Customer C' }]);
    await post('/inventory-desk/customer-paper', { clientId, paperId: L(s.t.paper), scrapOwner: 'customer', challanNo: 'C-9', rows: [{ counted: 500 }, { counted: 490 }] });
    const tab = (k: string) => get(`/inventory-desk/customer-paper?page=1&limit=25&filter=${encodeURIComponent(JSON.stringify({ $and: [{ paperTab: { $in: [k] } }] }))}`);
    const waiting = await tab('waiting_qc');
    expect(waiting).toMatchObject({ total: 1, counts: { waiting: 1, give: 0 }, data: [{ customer: 'Customer C', item: { owner: 'Customer C' }, lines: [{ quantity: 500 }, { quantity: 490 }] }] });
    const [cp] = waiting.data;
    await post(`/inventory-desk/customer-paper/${cp.id}/qc`, { lines: [{ lineId: cp.lines[0].lineId, matches: true, damaged: 10 }, { lineId: cp.lines[1].lineId, matches: false }] });
    expect(await q(`select sum(value)::float as v, sum(quantity)::float as q from stock_balances`)).toEqual([{ v: 0, q: 490 }]);
    expect((await tab('to_give_back')).total).toBe(1);
    await post(`/inventory-desk/customer-paper/${cp.id}/bad-back`);
    expect((await tab('to_give_back')).total).toBe(0);
    const itemId = cp.item.id;
    expect((await get(`/inventory-desk/lots?item=${itemId}`)).lots).toMatchObject([{ quantity: 490, item: { owner: 'Customer C' } }]);
    // Never on another job, whoever sends it: the rule is the server's, not only the picker's
    const uuid = (await q<{ id: string }>(`select id from items where owner_client_id = $1`, [clientId]))[0].id;
    await expect(jobMr([{ itemId: uuid, quantity: 100 }])).rejects.toThrow('goes only to that customer\'s job');
    expect((await post(`/inventory-desk/customer-paper/balance/${itemId}`, { challanNo: 'RB-1' })).data).toMatchObject({ quantity: 490, challanNo: 'RB-1' });
    expect(await no(`/inventory-desk/customer-paper/balance/${itemId}`)).toBe('Nothing is left over to return');
    // Another receipt of the same paper comes on the same item; typed wrong, it is cancelled
    await post('/inventory-desk/customer-paper', { clientId, paperId: L(s.t.paper), challanNo: 'C-10', rows: [{ counted: 100 }] });
    expect(await q(`select count(*)::int as n from items where owner_client_id is not null`)).toEqual([{ n: 1 }]);
    await post(`/inventory-desk/customer-paper/${(await tab('waiting_qc')).data[0].id}/cancel`, { reason: 'Typed twice' });
    expect((await tab('waiting_qc')).total).toBe(0);
    // A paper of the same name in another size is another item: two sizes are never one stock
    const [{ id: other }] = await q<{ id: string }>(`insert into items (tenant_id, code, item_type, name, stock_uom, attributes) select tenant_id, 'OTHER-SIZE', item_type, name, stock_uom, attributes || '{"widthIn": 31, "lengthIn": 41}' from items where id = $1 returning id`, [s.t.paper]);
    await post('/inventory-desk/customer-paper', { clientId, paperId: L(other), challanNo: 'C-11', rows: [{ counted: 100 }] });
    expect((await q<{ name: string }>(`select name from items where owner_client_id is not null order by created_at`)).map((r) => r.name)).toEqual([expect.stringContaining('(Customer C\'s own)'), expect.stringContaining('31 × 41 (Customer C\'s own)')]);
  });

  test('Review in one click: what is short waits to be sent for RFQ', async () => {
    const mr = await jobMr([{ itemId: s.t.paper, quantity: 3000 }]);
    expect((await post(`/inventory-desk/needs/${L(mr.id)}/approve`)).message).toBe(`${mr.number} approved. One item is to buy: send for RFQ.`);
    expect(await q(`select status from documents where id = $1`, [mr.id])).toEqual([{ status: 'approved' }]);
    expect(await no(`/inventory-desk/needs/${L(mr.id)}/approve`)).toBeTruthy();
  });
});
