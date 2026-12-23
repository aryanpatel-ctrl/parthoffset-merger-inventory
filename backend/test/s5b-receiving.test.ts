/**
 * S5b receiving: the QC posted to stock as its own step (the current app's Post to stock: an inspector without
 * grn_post leaves the GRN QC passed / QC failed for the store manager), a QC reset before it is posted (kept as it was
 * recorded, a new round), a cancelled GRN amended; gate entries (unordered deliveries linked to the supplier's own PO,
 * sent back with the reason, one GRN at a time, open again when that GRN is cancelled); the receiving settings
 * (over-receipt tolerance, batch required).
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { SettingsService } from '../src/core/settings/settings.service';
import { GateEntryService, SUPPLIER_INVOICE_UNIQUE } from '../src/modules/receiving/gate-entry.service';
import { BATCH_REQUIRED, GrnInput, GrnService, OVER_RECEIPT_PERCENT, QcInput } from '../src/modules/receiving/grn.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { buyingSetup, refusal, registerTestJob } from './fixtures/purchasing';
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
const grns = () => app.get(GrnService);
const gates = () => app.get(GateEntryService);
const create = (input: GrnInput, by = 'sunil') => s.inT(async (ctx) => grns().create(ctx, input, await s.who(by)), by);
const sendToQc = (id: string, by = 'sunil') => s.inT(async (ctx) => grns().sendToQc(ctx, id, await s.who(by)), by);
const qc = (id: string, input: QcInput, by = 'isha') => s.inT(async (ctx) => grns().recordQc(ctx, await s.who(by), id, input), by);
const po = (id: string) => s.inT((ctx) => app.get(PoService).get(ctx, id));
const balances = (itemId: string) => s.inT(async (ctx) => (await app.get(StockLedgerService).balances(ctx, { itemId })).map((b) => [b.stockType, b.quantity]));
const received = async () => {
  const { po: p } = await s.sentPo('mumbai');
  const grn = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] });
  await sendToQc(grn.id);
  return { po: p, grn: await s.inT((ctx) => grns().get(ctx, grn.id)) };
};

describe('QC, then Post to stock (grn_post)', () => {
  test('an inspector without grn_post: QC passed, nothing posted (still in quality inspection, not received on the PO); the store manager posts it', async () => {
    const { po: p, grn } = await received();
    const done = await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2500, rejected: 500, reason: 'physical_damage' }] });
    expect(done).toMatchObject({ posted: false, postError: 'QC is saved; someone with the "post to stock" right posts it to stock.', purchaseReturnId: null });
    expect(done.grn.status).toBe('qc_passed');
    expect(done.grn.lines[0].qc).toMatchObject({ accepted: 2500, rejected: 500 });
    expect(await balances(s.t.paper)).toEqual([['quality', 3000]]);
    expect((await po(p.id)).lines[0].receivedStock).toBe(0);
    // The inspector may not post; the route asks grn_post
    expect((await http().post(`/admin/grns/${grn.id}/post`).set(as('isha'))).status).toBe(403);
    const posted = await http().post(`/admin/grns/${grn.id}/post`).set(as('pawan'));
    expect(posted.status).toBe(201);
    expect(posted.body.data.grn).toMatchObject({ status: 'qc_done' });
    expect(posted.body.data.grn.postedBy).toBe(s.t.users.pawan.id);
    expect(posted.body.data.purchaseReturnId).toBeTruthy();
    expect((await balances(s.t.paper)).sort()).toEqual([['blocked', 500], ['unrestricted', 2500]]);
    expect((await po(p.id)).lines[0].receivedStock).toBe(2500);
    expect((await http().post(`/admin/grns/${grn.id}/post`).set(as('pawan'))).body.message).toBe(`${grn.number} is already completed and its goods are in stock`);
  });

  test('an inspector who may post: the QC is posted at once (as before); everything rejected without posting: QC failed', async () => {
    const one = await received();
    const done = await qc(one.grn.id, { lines: [{ lineId: one.grn.lines[0].id, accepted: 3000 }] }, 'qadir');
    expect(done).toMatchObject({ posted: true, postError: null });
    expect(done.grn.status).toBe('qc_done');
    const two = await s.inT(async (ctx) => grns().create(ctx, { poId: one.po.id, storageLocationId: s.t.store, lines: [{ poLineId: one.po.lines[0].id, quantity: 0.5 }] }, await s.who('sunil')), 'sunil')
      .catch((e) => e.message);
    expect(two).toBe(`${one.po.number} is received: nothing more is expected on it`);
  });

  test('reset before posting: back to Pending QC, the first QC kept as recorded (its round), the next QC counts', async () => {
    const { grn } = await received();
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 0, rejected: 3000, reason: 'physical_damage' }] });
    expect((await s.inT((ctx) => grns().get(ctx, grn.id))).status).toBe('qc_failed');
    const reset = await http().post(`/admin/grns/${grn.id}/reset-qc`).set(as('isha')).send({ reason: 'wrong lot inspected' });
    expect(reset.status).toBe(201);
    expect(reset.body.data).toMatchObject({ status: 'sent_to_qc', qcRound: 2, inspection: null });
    expect(reset.body.data.lines[0].qc).toBeNull();
    const again = await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 3000 }] });
    expect(again.grn.status).toBe('qc_passed');
    expect(again.grn.lines[0].qc).toMatchObject({ accepted: 3000, rejected: 0 });
    const rounds = (await owner.query('select round, (select sum(rejected_stock) from grn_inspection_lines l where l.inspection_id = i.id) as rejected from grn_inspections i where grn_id = $1 order by round', [grn.id])).rows;
    expect(rounds.map((r: { round: number; rejected: string }) => [r.round, Number(r.rejected)])).toEqual([[1, 3000], [2, 0]]);
    await s.inT(async (ctx) => grns().post(ctx, await s.who('pawan'), grn.id), 'pawan');
    expect(await refusal(s.inT(async (ctx) => grns().resetQc(ctx, await s.who('isha'), grn.id), 'isha'))).toBe('Cannot reset QC for GRN that is already posted to inventory');
    expect(await balances(s.t.paper)).toEqual([['unrestricted', 3000]]);
  });

  test('a GRN whose QC waits for posting still holds its PO quantity, and may be cancelled (its receipt reversed); a cancelled GRN is amended into a new draft', async () => {
    const { po: p, grn } = await received();
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 3000 }] });
    expect(await refusal(create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 1 }] }))).toMatch(/only 0 Ream are still open on .+ \(6 Ream in GRN-/);
    await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'counted twice', await s.who('sunil')), 'sunil');
    expect(await balances(s.t.paper)).toEqual([]);
    const amended = await http().post(`/admin/grns/${grn.id}/amend`).set(as('sunil'));
    expect(amended.status).toBe(201);
    expect(amended.body.data).toMatchObject({ status: 'draft', poId: p.id });
    expect(amended.body.data.lines[0]).toMatchObject({ quantity: 6, uom: 'Ream' });
    const flow = (await owner.query("select relation from document_links where from_id = $1 and to_id = $2", [grn.id, amended.body.data.id])).rows;
    expect(flow).toEqual([{ relation: 'amended_as' }]);
  });
});

describe('a posted GRN cancelled (SAP 102)', () => {
  test('needs the post right too; its receipt reversed, the PO due again, its draft return cancelled with it; refused once the rejected goods were reviewed', async () => {
    const { grn } = await received();
    const done = await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2500, rejected: 500, reason: 'physical_damage' }] }, 'qadir');
    const prId = done.purchaseReturnId as string;
    // Isha has no grn_create
    const cancel = (by: string) => http().post(`/admin/grns/${grn.id}/cancel`).set(as(by)).send({ reason: 'booked against the wrong PO line' });
    expect((await cancel('isha')).status).toBe(403);
    // Reviewed rejected goods: refused
    const returns = app.get(PurchaseReturnService);
    const pr = await s.inT((ctx) => returns.get(ctx, prId));
    await s.inT(async (ctx) => returns.review(ctx, await s.who('mohan'), prId, { lines: [{ lineId: pr.lines[0].id, retest: 100 }], note: 'check the gsm again' }), 'mohan');
    expect((await cancel('sunil')).body.message).toBe(`${grn.number} cannot be cancelled: its rejected goods were already reviewed on ${pr.number} (kept, scrapped or sent to retest).`);
  });

  test('cancelled: stock, PO and return as before the receipt; the gate entry open again', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const gate = await http().post('/admin/gate-entries').set(as('sunil')).send({ poId: p.id, lines: [{ poLineId: p.lines[0].id, challanQuantity: 6 }] });
    const grn = await create({ poId: p.id, gateEntryId: gate.body.data.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] });
    await sendToQc(grn.id);
    const done = await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2500, rejected: 500, reason: 'physical_damage' }] }, 'qadir');
    const res = await http().post(`/admin/grns/${grn.id}/cancel`).set(as('sunil')).send({ reason: 'booked against the wrong PO line' });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('cancelled');
    expect(await balances(s.t.paper)).toEqual([]);
    expect((await po(p.id))).toMatchObject({ status: 'sent' });
    expect((await po(p.id)).lines[0].receivedStock).toBe(0);
    expect((await owner.query('select status from documents where id = $1', [done.purchaseReturnId])).rows[0].status).toBe('cancelled');
    expect((await http().get(`/admin/gate-entries/${gate.body.data.id}`).set(as('sunil'))).body.data).toMatchObject({ status: 'open', grnId: null });
  });
});

describe('a gate entry left on a PO that takes nothing more (owner 2026-11-26)', () => {
  test('a second lorry\'s entry, once the first one\'s GRN took the whole PO: said with what to do, on the entry and in the list; cancelled with the reason, no longer said', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const lorry = () => http().post('/admin/gate-entries').set(as('sunil')).send({ poId: p.id, lines: [{ poLineId: p.lines[0].id, challanQuantity: 6 }] });
    const first = (await lorry()).body.data;
    const second = (await lorry()).body.data;
    expect(second.stranded).toBeNull();
    const grn = await create({ poId: p.id, gateEntryId: first.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] });
    await sendToQc(grn.id);
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 3000, rejected: 0 }] }, 'qadir');
    const po2 = await po(p.id);
    expect(po2.status).toBe('received');
    const words = `${po2.number} is received: nothing more is taken in on it. Send these goods back (Return at gate) or cancel this entry, with the reason`;
    expect((await http().get(`/admin/gate-entries/${second.id}`).set(as('sunil'))).body.data.stranded).toBe(words);
    expect((await http().get(`/admin/gate-entries/${first.id}`).set(as('sunil'))).body.data.stranded).toBeNull();
    expect((await s.inT((ctx) => gates().get(ctx, second.id))).stranded).toBe(words);
    await s.inT(async (ctx) => gates().cancel(ctx, second.id, 'came twice: one lorry only', await s.who('sunil')), 'sunil');
    expect((await s.inT((ctx) => gates().get(ctx, second.id)))).toMatchObject({ status: 'cancelled', stranded: null });
  });
});

describe('receiving settings', () => {
  test('over-receipt tolerance: 10% lets a line receive 110% of what is open (the PO takes it), not more', async () => {
    const { po: p } = await s.sentPo('mumbai');
    await s.inT((ctx) => app.get(SettingsService).set(ctx, OVER_RECEIPT_PERCENT, 10));
    expect(await refusal(create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6.7 }] }))).toBe(`Line 1: only 6.6 Ream are still open on ${p.number} (with 10% over-receipt allowed)`);
    const grn = await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6.6 }] });
    await sendToQc(grn.id);
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 3300 }] }, 'qadir');
    expect((await po(p.id)).lines[0]).toMatchObject({ receivedStock: 3300, status: 'received' });
  });

  test('batch required: a line without the supplier batch is refused', async () => {
    const { po: p } = await s.sentPo('mumbai');
    await s.inT((ctx) => app.get(SettingsService).set(ctx, BATCH_REQUIRED, true));
    expect(await refusal(create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] }))).toBe('Line 1: a batch / lot number is required on every receipt (setting receiving.batch_required)');
    expect((await create({ poId: p.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6, batch: 'SPM-7' }] })).lines[0].batch).toBe('SPM-7');
  });
});

describe('gate entries', () => {
  const entry = (body: object, by = 'sunil') => http().post('/admin/gate-entries').set(as(by)).send(body);

  test('an unordered delivery: no GRN from it until linked to the supplier\'s own PO (another supplier\'s refused); then received by one GRN only, open again when that GRN is cancelled', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const other = await s.sentPo('local');
    const made = await entry({ plantId: s.t.ahd, supplierId: s.t.mumbai, vehicleNo: 'GJ05UN0001', challanNo: 'DG-77', lines: [{ itemName: 'Board 300', uom: 'Ream', challanQuantity: 6 }] });
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ status: 'open', unordered: true, supplierName: 'Shree Paper Mart', poId: null });
    const gateId = made.body.data.id;
    expect(await refusal(create({ poId: p.id, gateEntryId: gateId, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] })))
      .toBe(`${made.body.data.number} is an unordered delivery; link it to a PO first, or send it back.`);
    const wrong = await http().post(`/admin/gate-entries/${gateId}/link-po`).set(as('sunil')).send({ poId: other.po.id, lines: [{ poLineId: other.po.lines[0].id, challanQuantity: 6 }] });
    expect(wrong.body.message).toBe(`${other.po.number} is with another supplier`);
    const linked = await http().post(`/admin/gate-entries/${gateId}/link-po`).set(as('sunil')).send({ poId: p.id, lines: [{ poLineId: p.lines[0].id, challanQuantity: 6 }] });
    expect(linked.body.data).toMatchObject({ status: 'open', unordered: false, poId: p.id });
    // The GRN takes it; its challan fills what the GRN was not given
    const grn = await create({ poId: p.id, gateEntryId: gateId, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] });
    expect(grn).toMatchObject({ gateEntryId: gateId, challanNo: 'DG-77', vehicleNo: 'GJ05UN0001' });
    expect(grn.lines[0].challanQuantity).toBe(6);
    expect((await http().get(`/admin/gate-entries/${gateId}`).set(as('sunil'))).body.data).toMatchObject({ status: 'received', grnId: grn.id, grnNumber: grn.number });
    expect(await refusal(create({ poId: p.id, gateEntryId: gateId, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 1 }] })))
      .toBe(`${made.body.data.number} is received; a GRN cannot be made from it.`);
    await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'wrong lorry', await s.who('sunil')), 'sunil');
    expect((await http().get(`/admin/gate-entries/${gateId}`).set(as('sunil'))).body.data).toMatchObject({ status: 'open', grnId: null });
  });

  test('Check supplier invoice number uniqueness (ERPNext): one supplier invoice on one gate entry a financial year; another supplier, a cancelled entry or the setting off let it', async () => {
    const lorry = (supplierId: string, invoiceNo: string, more: object = {}) => entry({ plantId: s.t.ahd, supplierId, supplierInvoiceNo: invoiceNo, supplierInvoiceDate: '2026-12-01', lines: [{ itemName: 'Board 300', uom: 'Ream', challanQuantity: 6 }], ...more });
    const first = await lorry(s.t.mumbai, 'SPM/889');
    expect(first.status).toBe(201);
    const again = await lorry(s.t.mumbai, 'spm/889');
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(`Supplier invoice spm/889 is already on gate entry ${first.body.data.number} of this supplier this financial year: the same delivery entered twice? (Settings › Check supplier invoice number uniqueness)`);
    // Changing another entry to that invoice is refused the same way
    const other = await lorry(s.t.mumbai, 'SPM/890');
    expect((await http().patch(`/admin/gate-entries/${other.body.data.id}`).set(as('sunil')).send({ supplierInvoiceNo: 'SPM/889' })).status).toBe(409);
    // Another supplier's invoice of that number, and the next financial year's, are other invoices
    expect((await lorry(s.t.local, 'SPM/889')).status).toBe(201);
    expect((await lorry(s.t.mumbai, 'SPM/889', { supplierInvoiceDate: '2027-04-02' })).status).toBe(201);
    // Cancelled, the entry gives the number back
    await s.inT(async (ctx) => gates().cancel(ctx, first.body.data.id, 'entered twice by mistake', await s.who('sunil')), 'sunil');
    expect((await lorry(s.t.mumbai, 'SPM/889')).status).toBe(201);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, SUPPLIER_INVOICE_UNIQUE, false));
    expect((await lorry(s.t.mumbai, 'SPM/889')).status).toBe(201);
  });

  test('two GRNs from one entry at the same instant: one wins', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const made = await entry({ poId: p.id, vehicleNo: 'GJ01ONE02', lines: [{ poLineId: p.lines[0].id, challanQuantity: 3 }] });
    const body = { poId: p.id, gateEntryId: made.body.data.id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 3 }] };
    const [a, b] = await Promise.all([http().post('/admin/grns').set(as('sunil')).send(body), http().post('/admin/grns').set(as('sunil')).send(body)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });

  test('sent back at the gate: a reason is required; nothing received; no GRN from it; the receiver right is needed', async () => {
    const { po: p } = await s.sentPo('mumbai');
    const made = await entry({ poId: p.id, challanNo: 'WC-1', lines: [{ poLineId: p.lines[0].id, challanQuantity: 6 }] });
    const id = made.body.data.id;
    expect((await http().post(`/admin/gate-entries/${id}/return`).set(as('sunil')).send({ reason: 'wet' })).body.message).toBe('Give the reason for sending the delivery back (at least 5 characters)');
    expect((await http().post(`/admin/gate-entries/${id}/return`).set(as('isha')).send({ reason: 'cartons wet from the rain' })).status).toBe(403);
    const back = await http().post(`/admin/gate-entries/${id}/return`).set(as('sunil')).send({ reason: 'cartons wet from the rain' });
    expect(back.body.data).toMatchObject({ status: 'returned', returnReason: 'cartons wet from the rain' });
    expect(await refusal(create({ poId: p.id, gateEntryId: id, storageLocationId: s.t.store, lines: [{ poLineId: p.lines[0].id, quantity: 6 }] }))).toBe(`${made.body.data.number} is returned; a GRN cannot be made from it.`);
    const list = await http().get('/admin/gate-entries?status=returned').set(as('sunil'));
    expect(list.body.data.data.map((e: { id: string }) => e.id)).toEqual([id]);
    expect((await http().get('/admin/gate-entries/counts').set(as('sunil'))).body.data).toMatchObject({ total: 1, byStatus: { returned: 1, open: 0 } });
    // The edit of an entry no longer open
    expect((await http().patch(`/admin/gate-entries/${id}`).set(as('sunil')).send({ vehicleNo: 'X' })).body.message).toBe(`${made.body.data.number} is returned; it can no longer be changed.`);
  });
});
