/**
 * S5b stock documents: stock transfers (draft → submitted → cancelled; putaway / transfer between usable locations,
 * release from quarantine never of what an open purchase return holds, scrap; nothing moved into a quarantine or scrap
 * location) and material issue slips of an approved MR (issued lot by lot, the earliest expiry first; returns to stock
 * or quarantine; the MR line needs it again; cancel by reversal while nothing is back).
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { SHORT_ISSUE } from '../src/modules/stock/material-issue.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StoragePolicyService } from '../src/modules/stock/storage-policy.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const ledger = () => app.get(StockLedgerService);
/** Opening stock of paper in the main store (batch, sheets, rate) */
const opening = (batch: string, quantity: number, rate = 9, expiryDate?: string) => s.inT(async (ctx) => ledger().post(ctx, {
  lines: [{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, batch, quantity, rate, ...(expiryDate ? { expiryDate } : {}) }], reason: 'opening',
}, { actor: await s.who('ravi') }), 'ravi');
const lots = () => s.inT(async (ctx) => (await ledger().balances(ctx, { itemId: s.t.paper })).filter((b) => b.quantity > 0).map((b) => [b.location, b.batch, b.stockType, b.quantity, b.value]).sort());
const press = () => s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'PRESS', name: 'Press side', kind: 'store' }));

describe('stock transfers', () => {
  test('a draft moves part of a lot when submitted (at its rate); more than the lot is refused; cancelled, it all goes back', async () => {
    await opening('K1', 600, 10);
    const b = await press();
    const T = '/admin/stock-transfers';
    const made = await http().post(T).set(as('ravi')).send({ purpose: 'transfer', toLocationId: b.id, reason: 'to the press', lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'K1', quantity: 200 }] });
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ status: 'draft', fromLocationId: s.t.store, toLocationId: b.id });
    const id = made.body.data.id;
    expect((await http().post(`${T}/${id}/submit`).set(as('ravi'))).status).toBe(201);
    expect(await lots()).toEqual([['Main store', 'K1', 'unrestricted', 400, 4000], ['Press side', 'K1-A', 'unrestricted', 200, 2000]]); // the part has its own number (gap 3)
    const over = await http().post(T).set(as('ravi')).send({ purpose: 'transfer', toLocationId: b.id, lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'K1', quantity: 500 }] });
    expect(over.body.message).toBe('"Art Card - 300 GSM - ITC": only 400 Sheets are in Main store (batch K1).');
    expect((await http().patch(`${T}/${id}`).set(as('ravi')).send({ reason: 'x' })).body.message).toMatch(/is submitted; only a draft can be edited/);
    const cancelled = await http().post(`${T}/${id}/cancel`).set(as('ravi')).send({ reason: 'wrong location chosen' });
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled' });
    expect(cancelled.body.data.reversalDocId).toBeTruthy();
    expect(await lots()).toEqual([['Main store', 'K1', 'unrestricted', 600, 6000]]);
    expect((await http().get(`${T}/counts`).set(as('ravi'))).body.data).toEqual({ total: 1, byStatus: { draft: 0, submitted: 0, cancelled: 1 } });
    expect((await http().get(`${T}?status=cancelled`).set(as('ravi'))).body.data.data.map((t: { id: string }) => t.id)).toEqual([id]);
  });

  test('only Floor Inventory items go to the production floor; a Store Inventory item stays in the store, and coming back is always allowed', async () => {
    await opening('K1', 100);
    const floor = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'FLOOR', name: 'Production Floor', kind: 'production' }));
    const T = '/admin/stock-transfers';
    const move = (fromLoc: string, toLoc: string, batch = 'K1') => http().post(T).set(as('ravi')).send({ purpose: 'transfer', toLocationId: toLoc, lines: [{ itemId: s.t.paper, storageLocationId: fromLoc, batch, quantity: 40 }] });
    const refused = await move(s.t.store, floor.id);
    expect([refused.status, refused.body.message]).toEqual([422, '"Art Card - 300 GSM - ITC" is Store Inventory: it stays in the store until it is issued to its job. Only Floor Inventory items go to Production Floor.']);
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.paper, { stockSection: 'floor' }));
    const made = await move(s.t.store, floor.id);
    expect(made.status).toBe(201);
    expect((await http().post(`${T}/${made.body.data.id}/submit`).set(as('ravi'))).status).toBe(201);
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.paper, { stockSection: 'store' }));
    const back = await move(floor.id, s.t.store, 'K1-A');
    expect(back.status).toBe(201);
    expect((await http().post(`${T}/${back.body.data.id}/submit`).set(as('ravi'))).status).toBe(201);
  });

  test('nothing moves into a quarantine or scrap location; usable stock is not "released"; a draft deleted is kept cancelled; stock_post needed', async () => {
    await opening('K1', 100);
    const scrapLoc = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'SCRAP', name: 'Scrap yard', kind: 'scrap' }));
    const T = '/admin/stock-transfers';
    const line = { itemId: s.t.paper, storageLocationId: s.t.store, batch: 'K1', quantity: 10 };
    expect((await http().post(T).set(as('ravi')).send({ purpose: 'transfer', toLocationId: s.t.qc, lines: [line] })).body.message).toMatch(/^Goods cannot be moved into a quarantine location with a stock transfer \(QC area\)/);
    expect((await http().post(T).set(as('ravi')).send({ purpose: 'transfer', toLocationId: scrapLoc.id, lines: [line] })).body.message).toMatch(/Use a scrap \(purpose "Scrap"\)/);
    const b = await press();
    expect((await http().post(T).set(as('ravi')).send({ purpose: 'release_from_quarantine', toLocationId: b.id, lines: [line] })).body.message).toBe('A release from quarantine starts in quarantine (blocked stock): "Art Card - 300 GSM - ITC" (batch K1) in Main store is usable stock.');
    expect((await http().post(T).set(as('sunil')).send({ purpose: 'scrap', lines: [line] })).status).toBe(403);
    const draft = await http().post(T).set(as('ravi')).send({ purpose: 'scrap', lines: [line] });
    const gone = await http().delete(`${T}/${draft.body.data.id}?reason=made twice`).set(as('ravi'));
    expect(gone.body.data).toMatchObject({ status: 'cancelled' });
    expect(gone.body.data.deletedAt).not.toBeNull();
    expect((await http().get(T).set(as('ravi'))).body.data.data).toHaveLength(0);
    // A scrap takes usable stock out
    const scrap = await http().post(T).set(as('ravi')).send({ purpose: 'scrap', reason: 'water damage', lines: [line] });
    await http().post(`${T}/${scrap.body.data.id}/submit`).set(as('ravi'));
    expect(await lots()).toEqual([['Main store', 'K1', 'unrestricted', 90, 810]]);
  });

  test('release from quarantine: blocked goods an open purchase return holds stay; once kept they are not the return\'s', async () => {
    const { po } = await s.sentPo('mumbai');
    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 6 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2500, rejected: 500, reason: 'physical_damage' }] }), 'qadir');
    const b = await press();
    const res = await http().post('/admin/stock-transfers').set(as('ravi')).send({ purpose: 'release_from_quarantine', toLocationId: b.id, lines: [{ itemId: s.t.paper, storageLocationId: s.t.qc, batch: `QC-${grn.number}`, stockType: 'blocked', quantity: 100 }] });
    expect(res.body.message).toMatch(/^"Art Card - 300 GSM - ITC": 500 Sheets in quarantine \(batch QC-GRN-\d{4}-\d{4}\) wait for an open purchase return \(PR-\d{4}-\d{4}: the supplier's goods until they are dispatched\); only 0 can be released\.$/);
  });
});

describe('material issue slips', () => {
  const MI = '/admin/material-issues';
  const approved = async () => {
    const mr = await s.approvedMr();
    return s.inT((ctx) => app.get(MrService).get(ctx, mr.id));
  };

  test('the over-issue allowance (owner 2026-11-17: a whole ream): 0% refuses more than the line needs; at 10% the last issue may round up, and the line needs nothing more', async () => {
    await opening('K1', 5000);
    const mr = await approved();
    const paper = mr.lines[0];
    const slip = (quantity: number) => http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: paper.id, quantity }] });
    expect((await slip(3200)).body.message).toBe(`Row #1: Item Art Card - 300 GSM - ITC cannot be transferred more than 3000 Sheets against Material Request ${mr.number} (3000 still to issue; 3200 asked)`);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'stock.over_issue_percent', 10));
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ stillToIssue: 3000, issueRoom: 3300 });
    expect((await slip(3400)).body.message).toBe(`Row #1: Item Art Card - 300 GSM - ITC cannot be transferred more than 3300 Sheets against Material Request ${mr.number} (3000 still to issue, the rest the over-issue allowance; 3400 asked)`);
    const made = await slip(3200);
    expect(made.status).toBe(201);
    const issued = await http().post(`${MI}/${made.body.data.id}/issue`).set(as('ravi'));
    expect(issued.status).toBe(201);
    const after = await s.inT((ctx) => app.get(MrService).get(ctx, mr.id));
    expect([after.lines[0].issuedQty, after.lines[0].stillToIssue, after.lines[0].issueRoom]).toEqual([3200, 0, 100]);
    expect(await lots()).toEqual([['Main store', 'K1', 'unrestricted', 1800, 16200]]);
  });

  test('issued lot by lot (the earliest expiry first), never more than the line needs; 5 back to stock; the MR needs them again; cancel refused once something is back', async () => {
    await opening('LATE', 2000, 9, '2027-12-31');
    await opening('SOON', 1000, 11, '2027-01-31');
    const mr = await approved();
    const paper = mr.lines[0];
    const over = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: paper.id, quantity: 3500 }] });
    expect(over.body.message).toBe(`Row #1: Item Art Card - 300 GSM - ITC cannot be transferred more than 3000 Sheets against Material Request ${mr.number} (3000 still to issue; 3500 asked)`);
    const made = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: paper.id, quantity: 1500 }] });
    expect(made.body.data).toMatchObject({ status: 'draft', mrNumber: mr.number });
    const id = made.body.data.id;
    const issued = await http().post(`${MI}/${id}/issue`).set(as('ravi'));
    expect(issued.status).toBe(201);
    expect(issued.body.data.status).toBe('issued');
    expect(issued.body.data.lines[0]).toMatchObject({ issuedQty: 1500, returnedQty: 0, outQty: 1500 });
    expect(issued.body.data.lines[0].lots.map((l: { batch: string; quantity: number }) => [l.batch, l.quantity])).toEqual([['SOON', 1000], ['LATE', 500]]);
    expect(await lots()).toEqual([['Main store', 'LATE', 'unrestricted', 1500, 13500]]);
    const mrAfter = await s.inT((ctx) => app.get(MrService).get(ctx, mr.id));
    expect(mrAfter.lines[0]).toMatchObject({ issuedQty: 1500, stillToIssue: 1500 });
    // 5 back, at the value they left with (the last lot first)
    const back = await http().post(`${MI}/${id}/returns`).set(as('ravi')).send({ lines: [{ lineId: issued.body.data.lines[0].id, quantity: 5, returnTo: 'stock', reason: 'left over after the run' }] });
    expect(back.status).toBe(201);
    expect(back.body.data).toMatchObject({ status: 'partially_returned' });
    expect(back.body.data.lines[0]).toMatchObject({ issuedQty: 1500, returnedQty: 5, outQty: 1495 });
    expect(back.body.data.returns[0]).toMatchObject({ returnNo: 1, quantity: 5, returnTo: 'stock', reason: 'left over after the run' });
    expect(await lots()).toEqual([['Main store', 'LATE', 'unrestricted', 1505, 13545]]);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 1495 });
    expect((await http().post(`${MI}/${id}/cancel`).set(as('ravi')).send({ reason: 'issued by mistake' })).body.message).toBe(`${made.body.data.number} has stock back from the floor: it can no longer be cancelled`);
    // The return cancelled: issued again
    const undone = await http().post(`${MI}/${id}/returns/1/cancel`).set(as('ravi')).send({ reason: 'counted wrong' });
    expect(undone.body.message).toBe('Return cancelled');
    expect(undone.body.data).toMatchObject({ status: 'issued' });
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 1500 });
    const cancelled = await http().post(`${MI}/${id}/cancel`).set(as('ravi')).send({ reason: 'issued by mistake' });
    expect(cancelled.body.data.status).toBe('cancelled');
    expect(await lots()).toEqual([['Main store', 'LATE', 'unrestricted', 2000, 18000], ['Main store', 'SOON', 'unrestricted', 1000, 11000]]);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 0 });
    const amended = await http().post(`${MI}/${id}/amend`).set(as('ravi'));
    expect(amended.body.data).toMatchObject({ status: 'draft' });
    expect(amended.body.data.lines[0].quantity).toBe(1500);
  });

  test('from the item\'s issue location first (its storage policy), elsewhere only for what it is short of; a line naming a place takes only from there; a draft says where', async () => {
    // MI-2026-0001 took Cyan from Main Store though its policy said the floor and the floor had it: the older lot won
    await opening('OLD', 2000, 9);
    const side = await press();
    await s.inT(async (ctx) => ledger().post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.paper, storageLocationId: side.id, batch: 'NEW', quantity: 1000, rate: 10 }], reason: 'opening' }, { actor: await s.who('ravi') }), 'ravi');
    await s.inT((ctx) => app.get(StoragePolicyService).save(ctx, { plantId: s.t.ahd, itemId: s.t.paper, issueLocationId: side.id }));
    const mr = await approved();
    const paper = mr.lines[0];
    const where = (l: { plannedFrom?: { locationName: string; batch: string; quantity: number }[]; lots?: { locationName: string; batch: string; quantity: number }[] }, k: 'plannedFrom' | 'lots') => (l[k] ?? []).map((x) => [x.locationName, x.batch, x.quantity]);
    const made = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: paper.id, quantity: 1200 }] });
    expect([where(made.body.data.lines[0], 'plannedFrom'), made.body.data.lines[0].plannedShort]).toEqual([[['Press side', 'NEW', 1000], ['Main store', 'OLD', 200]], 0]);
    const issued = await http().post(`${MI}/${made.body.data.id}/issue`).set(as('ravi'));
    expect([where(issued.body.data.lines[0], 'lots'), issued.body.data.lines[0].plannedFrom]).toEqual([[['Press side', 'NEW', 1000], ['Main store', 'OLD', 200]], null]);
    // The store picks the place: only from there (its lots in their order)
    const fromStore = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: paper.id, quantity: 100, storageLocationId: s.t.store }] });
    expect(where(fromStore.body.data.lines[0], 'plannedFrom')).toEqual([['Main store', 'OLD', 100]]);
    expect(where((await http().post(`${MI}/${fromStore.body.data.id}/issue`).set(as('ravi'))).body.data.lines[0], 'lots')).toEqual([['Main store', 'OLD', 100]]);
    // A place with too little is refused at that place, never filled from elsewhere
    const short = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: paper.id, quantity: 50, storageLocationId: side.id }] });
    expect(short.body.data.lines[0].plannedShort).toBe(50);
    expect((await http().post(`${MI}/${short.body.data.id}/issue`).set(as('ravi'))).body.message).toBe('Not enough stock of Art Card - 300 GSM - ITC at Press side: 0 Sheets available to issue (50 asked)');
    expect((await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: paper.id, quantity: 5, storageLocationId: s.t.qc }] })).body.message).toBe('"Art Card - 300 GSM - ITC": QC area is not a place stock is issued from (a store or the production floor)');
    expect(await lots()).toEqual([['Main store', 'OLD', 'unrestricted', 1700, 15300]]);
  });

  test('a short handover (audit 2026-12-13, the PDF: post only what arrived, the rest stays open): the slip issues what is there and drops a line with none; the MR keeps the rest to issue; nothing at all is refused', async () => {
    await opening('A', 1000, 9);
    const mr = await approved();
    const made = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 3000 }, { mrLineId: mr.lines[1].id, quantity: 5 }] });
    const issued = (await http().post(`${MI}/${made.body.data.id}/issue`).set(as('ravi'))).body.data;
    expect([issued.status, issued.lines.map((l: { mrLineId: string; quantity: number }) => [l.mrLineId, Number(l.quantity)])]).toEqual(['issued', [[mr.lines[0].id, 1000]]]);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines.map((l) => [l.issuedQty, l.stillToIssue])).toEqual([[1000, 2000], [0, 5]]);
    const none = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[1].id, quantity: 5 }] });
    expect((await http().post(`${MI}/${none.body.data.id}/issue`).set(as('ravi'))).body.message).toBe('Not enough stock of Process Cyan: 0 Kg available to issue (5 asked)');
  });

  test('everything issued: the MR is fulfilled; damaged goods back to quarantine (blocked) make it approved again; not enough stock is refused (the setting: refuse the whole slip)', async () => {
    await s.inT((ctx) => app.get(SettingsService).set(ctx, SHORT_ISSUE, 'refuse'));
    await opening('A', 3000, 9);
    const mr = await approved();
    const made = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 3000 }, { mrLineId: mr.lines[1].id, quantity: 5 }] });
    expect((await http().post(`${MI}/${made.body.data.id}/issue`).set(as('ravi'))).body.message).toBe('Not enough stock of Process Cyan: 0 Kg available to issue (5 asked)');
    const paperOnly = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 3000 }] });
    await http().delete(`${MI}/${made.body.data.id}`).set(as('ravi'));
    const issued = await http().post(`${MI}/${paperOnly.body.data.id}/issue`).set(as('ravi'));
    expect(issued.body.data.status).toBe('issued');
    const back = await http().post(`${MI}/${paperOnly.body.data.id}/returns`).set(as('ravi')).send({ lines: [{ lineId: issued.body.data.lines[0].id, quantity: 3000, returnTo: 'quarantine', reason: 'wet at the machine' }] });
    expect(back.body.data).toMatchObject({ status: 'returned' });
    expect(await lots()).toEqual([['QC area', 'A', 'blocked', 3000, 27000]]);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 0, stillToIssue: 3000 });
    const counts = (await http().get(`${MI}/counts`).set(as('ravi'))).body.data;
    expect(counts).toEqual({ total: 1, byStatus: { draft: 0, issued: 0, partially_returned: 0, returned: 1, cancelled: 0 } });
  });

  test('a fulfilled MR approved again by a return; all of it back, one return cancelled: the slip is partly returned again', async () => {
    await opening('A', 3000, 9);
    const mr = await approved();
    await s.inT((ctx) => ledger().post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.ink, storageLocationId: s.t.store, quantity: 5, rate: 800 }] }));
    const made = await http().post(MI).set(as('ravi')).send({ mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 3000 }, { mrLineId: mr.lines[1].id, quantity: 5 }] });
    const issued = (await http().post(`${MI}/${made.body.data.id}/issue`).set(as('ravi'))).body.data;
    const status = async () => (await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).status;
    expect(await status()).toBe('fulfilled');
    const ret = (lines: { lineId: string; quantity: number }[]) => http().post(`${MI}/${issued.id}/returns`).set(as('ravi')).send({ lines: lines.map((l) => ({ ...l, returnTo: 'stock', reason: 'left over after the run' })) });
    expect((await ret([{ lineId: issued.lines[0].id, quantity: 1000 }])).body.data.status).toBe('partially_returned');
    expect(await status()).toBe('approved');
    expect((await ret([{ lineId: issued.lines[0].id, quantity: 2000 }, { lineId: issued.lines[1].id, quantity: 5 }])).body.data.status).toBe('returned');
    const undone = await http().post(`${MI}/${issued.id}/returns/1/cancel`).set(as('ravi')).send({ reason: 'counted wrong' });
    expect(undone.body.data).toMatchObject({ status: 'partially_returned' });
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 1000, stillToIssue: 2000 });
  });
});
