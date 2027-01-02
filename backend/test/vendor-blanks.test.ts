/**
 * Our blanks to a tooling vendor, both ways (owner 2026-12-26, "both options we need to keep"): out of our store on a
 * stock transfer of purpose send_to_vendor, and straight from the supplier on a PO delivered to the vendor, whose GRN
 * puts the accepted goods in the vendor's count. Each cancelled takes them back, refused once the vendor used them.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { DocumentPdfService } from '../src/integration/pdf/document-pdf.service';
import { ProgressQueue } from '../src/core/progress/progress-queue.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { VendorStockService } from '../src/modules/process-steps/vendor-stock.service';
import { DirectPoInput, DirectPoService } from '../src/modules/purchasing/direct-po.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../src/modules/stock/stock-transfer.service';
import { buyingSetup, gstin, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { pdfText, startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let plates: string;
let vendor: string;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  await s.inT(async (ctx) => {
    plates = (await app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Blank CTP plate 1030 x 790', stockUom: 'Nos', hsnCode: '8442', gstRate: 18 })).id;
    vendor = (await app.get(SuppliersService).create(ctx, { name: 'Ajanta Plates', gstin: gstin('24AABCA9876B1Z'), address: '12 Plate Lane', city: 'Ahmedabad', roles: ['tooling'], itemTypes: [] } as never)).id;
  });
});

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const transfers = () => app.get(StockTransferService);
const inStore = () => s.inT(async (ctx) => (await app.get(StockLedgerService).balances(ctx, { itemId: plates })).reduce((t, b) => t + b.quantity, 0));
const there = () => s.inT(async (ctx) => app.get(VendorStockService).balance(ctx, vendor, 'printing_plate'));
const history = () => s.inT(async (ctx) => (await app.get(VendorStockService).history(ctx, vendor, 'printing_plate')).moves.map((m) => [m.word, m.quantity, m.stepNumber]));
/** What the stock ledger has of our blank plates at the vendor: pieces, value, and each posting in order */
const inLedger = async () => {
  const rows = (await owner.query(`select m.movement_type as type, m.quantity::float as q, m.value::float as v, d.number, l.kind, l.supplier_id from stock_movements m join items i on i.id = m.item_id and i.system_key = 'blank_printing_plate'
    join storage_locations l on l.id = m.storage_location_id join material_documents x on x.id = m.material_doc_id left join documents d on d.id = x.reference_doc_id order by m.moment, m.created_at, m.line_no`)).rows;
  expect(rows.every((r) => r.kind === 'vendor' && r.supplier_id === vendor)).toBe(true);
  return { there: rows.reduce((t, r) => t + r.q, 0), worth: rows.reduce((t, r) => t + r.v, 0), lines: rows.map((r) => [r.type, r.q, r.v, r.number]) };
};
const opening = (quantity: number) => s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: plates, storageLocationId: s.t.store, batch: 'P1', quantity, uom: 'Nos', rate: 200 }] }));
const used = (count: number) => s.inT((ctx) => app.get(VendorStockService).count(ctx, { supplierId: vendor, kind: 'printing_plate', count, note: 'Counted at the vendor' }));
const toSend = (quantity: number, more: Record<string, unknown> = {}) => ({ purpose: 'send_to_vendor', toSupplierId: vendor, vendorStockKind: 'printing_plate', lines: [{ itemId: plates, storageLocationId: s.t.store, batch: 'P1', quantity }], ...more });

describe('from our store', () => {
  test('a draft moves nothing; sent, 500 leave the store into the vendor\'s count; cancelled, they come back and no count is left', async () => {
    await opening(800);
    const draft = await s.inT((ctx) => transfers().create(ctx, toSend(500)));
    expect([draft.toSupplierName, draft.vendorStockKind, draft.toLocationId, await inStore(), await there()]).toEqual(['Ajanta Plates', 'printing_plate', null, 800, { tracked: false, balance: 0 }]);
    const sent = await s.inT((ctx) => transfers().submit(ctx, draft.id));
    expect([sent.transfer.status, await inStore(), await there()]).toEqual(['submitted', 300, { tracked: true, balance: 500 }]);
    expect(await history()).toEqual([['Added', 500, draft.number]]);
    // In the stock ledger at the vendor's own place, worth what they were in our store (500 at 200): nothing left our stock unseen
    expect(await inLedger()).toEqual({ there: 500, worth: 100000, lines: [['blank_in', 500, 100000, draft.number]] });
    await s.inT((ctx) => transfers().cancel(ctx, draft.id, 'sent to the wrong vendor'));
    expect([await inStore(), await there()]).toEqual([800, { tracked: false, balance: 0 }]);
    expect((await history())[0]).toEqual(['Taken back', -500, draft.number]);
    expect(await inLedger()).toMatchObject({ there: 0, worth: 0 });
    // Its item is the platform's own: on no list, and nobody changes or activates it
    const sys = (await owner.query(`select id, code, status from items where system_key = 'blank_printing_plate'`)).rows[0];
    expect([sys.code, sys.status]).toEqual(['SYS-BLANK-PRINTING-PLATE', 0]);
    expect((await s.inT((ctx) => app.get(ItemsService).list(ctx, { type: 'other', status: 'all' }))).data.map((i) => i.id)).toEqual([plates]);
    expect(await refusal(s.inT((ctx) => app.get(ItemsService).setStatus(ctx, sys.id, 1)))).toMatch(/is kept by the platform/);
    expect(await refusal(s.inT((ctx) => app.get(ItemsService).update(ctx, sys.id, { name: 'Mine' })))).toMatch(/is kept by the platform/);
  });

  test('not cancelled once the vendor used some; nothing changes on a refusal', async () => {
    await opening(500);
    const t = await s.inT((ctx) => transfers().create(ctx, toSend(500)));
    await s.inT((ctx) => transfers().submit(ctx, t.id));
    await used(496);
    expect(await refusal(s.inT((ctx) => transfers().cancel(ctx, t.id, 'sent by mistake')))).toBe(`${t.number} can't be cancelled: Ajanta Plates has 496 of its 500 blank printing plates left`);
    expect([await inStore(), (await there()).balance]).toEqual([0, 496]);
    expect(await inLedger()).toEqual({ there: 496, worth: 99200, lines: [['blank_in', 500, 100000, t.number], ['blank_out', -4, -800, null]] });
  });

  test('counted before the ledger had it: the daily check posts it once, and the next change brings what is missing with it', async () => {
    const old = (quantity: number, what: string) => owner.query(`insert into vendor_tool_stock_moves (tenant_id, supplier_id, kind, quantity, what, note, created_at) values ($1, $2, 'printing_plate', $3, $4, 'before', now() - interval '2 days')`, [s.t.tenantId, vendor, quantity, what]);
    await old(50, 'added');
    const progress = app.get(ProgressQueue);
    expect((await s.inT((ctx) => progress.reconcile(ctx))).filter((d) => d.kind === 'vendor_stock')).toMatchObject([{ label: 'Our blanks at Ajanta Plates', stored: 1 }]);
    expect((await inLedger()).there).toBe(50);
    expect((await s.inT((ctx) => progress.reconcile(ctx))).filter((d) => d.kind === 'vendor_stock')).toEqual([]);
    await old(-10, 'counted');
    await used(35);
    expect((await inLedger()).lines.map((l) => l[1])).toEqual([50, -10, -5]);
  });

  test('refused: no vendor, not a tooling vendor, no kind, a location too, loose units, more than there is', async () => {
    await opening(10);
    const make = (more: Record<string, unknown>, quantity = 5) => refusal(s.inT((ctx) => transfers().create(ctx, toSend(quantity, more))));
    expect(await make({ toSupplierId: null })).toBe('Choose the vendor');
    expect(await make({ toSupplierId: s.t.mumbai })).toBe('Shree Paper Mart is not a tooling vendor (Master › Supplier)');
    expect(await make({ vendorStockKind: null })).toMatch(/^Choose what it is: blank printing plates/);
    expect(await make({ toLocationId: s.t.store })).toBe('Stock sent to a vendor has no destination location');
    expect(await make({}, 11)).toMatch(/only 10 Nos are in Main store/);
    await s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'I1', quantity: 2.5, uom: 'Kg', rate: 500 }] }));
    expect(await make({ lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, batch: 'I1', quantity: 2.5 }] })).toMatch(/is stocked in Kg: only goods counted in whole pieces are sent to a vendor$/);
  });

  test('over the screens: made, edited to another purpose and back, sent, its challan party and the movement\'s words', async () => {
    await opening(100);
    const row = (await http().get('/compat/admin/inventory/stock').set(as('ravi'))).body;
    const lots = (Array.isArray(row.data) ? row.data : row.data.data) as { _id: string; itemName: string }[];
    const lot = lots.find((l) => /Blank CTP/.test(l.itemName)) as { _id: string };
    const items = [{ inventoryStock: lot._id, quantity: 60 }];
    const made = await http().post('/compat/admin/inventory/stock-transfers').set(as('ravi')).send({ purpose: 'send_to_vendor', toVendor: legacyId(vendor), vendorStockKind: 'printing_plate', items });
    expect([made.status, made.body.data?.toVendor]).toEqual([201, expect.objectContaining({ _id: legacyId(vendor), supplierName: 'Ajanta Plates', address: '12 Plate Lane' })]);
    const id = made.body.data._id;
    // A scrap has no vendor: the form sends both empty
    const scrap = await http().put(`/compat/admin/inventory/stock-transfers/${id}`).set(as('ravi')).send({ purpose: 'scrap', toVendor: null, vendorStockKind: null, items });
    expect([scrap.status, scrap.body.data?.toVendor]).toEqual([200, null]);
    await http().put(`/compat/admin/inventory/stock-transfers/${id}`).set(as('ravi')).send({ purpose: 'send_to_vendor', toVendor: legacyId(vendor), vendorStockKind: 'printing_plate', items });
    expect((await http().post(`/compat/admin/inventory/stock-transfers/${id}/submit`).set(as('ravi'))).status).toBe(200);
    expect(await there()).toEqual({ tracked: true, balance: 60 });
    // Its form's vendor list: whoever moves stock may read it, never change the count
    const page = await http().get('/compat/admin/vendor-stock').set(as('ravi'));
    expect([page.status, page.body.data.vendors.map((v: { name: string }) => v.name)]).toEqual([200, ['Ajanta Plates']]);
    expect((await http().post('/compat/admin/vendor-stock/add').set(as('ravi')).send({ supplierId: legacyId(vendor), kind: 'printing_plate', quantity: 1 })).status).toBe(403);
  });
});

describe('straight from the supplier', () => {
  const direct = (more: Partial<DirectPoInput> = {}) => s.inT((ctx) => app.get(DirectPoService).create(ctx, undefined, {
    supplierId: s.t.local, plantId: s.t.ahd, deliveryDate: inDays(5), modeOfTransport: 'road', lines: [{ itemId: plates, quantity: 500, rate: 200 }], deliverToSupplierId: vendor, deliverToKind: 'printing_plate', ...more,
  }));
  const sentPo = async (more: Partial<DirectPoInput> = {}) => { const po = await direct(more); return s.inT((ctx) => app.get(PoService).send(ctx, po.id, 'manual')); };
  const received = async (po: Awaited<ReturnType<typeof sentPo>>, accepted: number, rejected = 0) => {
    const grn = await s.inT(async (ctx) => app.get(GrnService).create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: accepted + rejected }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => app.get(GrnService).sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    return (await s.inT(async (ctx) => app.get(GrnService).recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted, rejected, ...(rejected ? { reason: 'physical_damage' } : {}) }] }), 'qadir')).grn;
  };

  test('accepted goods never stay in our store: into the vendor\'s count, the rejected ones on their return; the GRN cancelled takes them back', async () => {
    const po = await sentPo();
    expect([po.deliverTo?.name, po.deliverToKind]).toEqual(['Ajanta Plates', 'printing_plate']);
    const grn = await received(po, 490, 10);
    expect(grn.status).toBe('qc_done');
    expect(grn.vendors).toEqual([{ id: vendor, name: 'Ajanta Plates', kind: 'printing_plate', quantity: 490 }]);
    // Only the 10 rejected lie with us (blocked), for the supplier
    expect([await inStore(), await there()]).toEqual([10, { tracked: true, balance: 490 }]);
    expect(await history()).toEqual([['Added', 490, grn.number]]);
    expect(await inLedger()).toMatchObject({ there: 490, worth: 98000 });
    expect((await s.inT((ctx) => app.get(PoService).get(ctx, po.id))).lines[0].receivedStock).toBe(490);
    const page = await http().get(`/compat/admin/inventory/grn/${legacyId(grn.id)}`).set(as('sunil'));
    expect(page.body.data.deliveredToVendors).toEqual([{ _id: legacyId(vendor), supplierName: 'Ajanta Plates', kind: 'printing_plate', quantity: 490 }]);
    expect(page.body.data.items[0].deliveredTo).toBe('Ajanta Plates');
    await s.inT((ctx) => app.get(GrnService).cancel(ctx, grn.id, 'counted wrong at the vendor'));
    expect([await inStore(), await there()]).toEqual([0, { tracked: false, balance: 0 }]);
    expect((await s.inT((ctx) => app.get(PoService).get(ctx, po.id))).lines[0].receivedStock).toBe(0);
  });

  test('a posted receipt says where its goods went, whatever its PO says since', async () => {
    const pos = app.get(PoService);
    const part = async (po: Awaited<ReturnType<typeof sentPo>>) => received(po, 100);
    const shown = async (id: string) => { const g = await s.inT((ctx) => app.get(GrnService).get(ctx, id)); return [g.vendors.map((v) => v.name), g.lines[0].deliveredTo]; };
    // To the vendor, then the rest to our store
    const a = await sentPo();
    const toVendor = await part(a);
    await s.inT((ctx) => pos.revise(ctx, a.id, 'the rest to our store'));
    await s.inT((ctx) => pos.update(ctx, a.id, { deliverToSupplierId: null, deliverToKind: null }));
    expect(await shown(toVendor.id)).toEqual([['Ajanta Plates'], 'Ajanta Plates']);
    // To our store, then the rest to the vendor
    const b = await sentPo({ deliverToSupplierId: null, deliverToKind: null });
    const toStore = await part(b);
    await s.inT((ctx) => pos.revise(ctx, b.id, 'the rest to the vendor'));
    await s.inT((ctx) => pos.update(ctx, b.id, { deliverToSupplierId: vendor, deliverToKind: 'printing_plate' }));
    expect(await shown(toStore.id)).toEqual([[], null]);
  });

  test('its GRN is not cancelled once the vendor used some', async () => {
    const grn = await received(await sentPo(), 500);
    await used(496);
    expect(await refusal(s.inT((ctx) => app.get(GrnService).cancel(ctx, grn.id, 'wrong receipt')))).toBe(`${grn.number} can't be cancelled: Ajanta Plates has 496 of its 500 blank printing plates left`);
    expect((await there()).balance).toBe(496);
  });

  test('the PO: set, changed back to our store, kept by a revision discarded and an amendment; printed', async () => {
    const pos = app.get(PoService);
    const po = await direct();
    expect((await s.inT((ctx) => pos.update(ctx, po.id, { deliverToSupplierId: null, deliverToKind: null }))).deliverTo).toBeNull();
    await s.inT((ctx) => pos.update(ctx, po.id, { deliverToSupplierId: vendor, deliverToKind: 'coating_plate' }));
    await s.inT((ctx) => pos.send(ctx, po.id, 'manual'));
    await s.inT((ctx) => pos.revise(ctx, po.id, 'deliver to our store'));
    expect((await s.inT((ctx) => pos.update(ctx, po.id, { deliverToSupplierId: null }).catch((e) => e.message)))).toMatchObject({ deliverToSupplierId: null, deliverToKind: null });
    expect(await s.inT((ctx) => pos.discardRevision(ctx, po.id))).toMatchObject({ deliverToSupplierId: vendor, deliverToKind: 'coating_plate' });
    expect(pdfText((await s.inT((ctx) => app.get(DocumentPdfService).po(ctx, po.id, null))).content)).toContain('Ajanta Plates, 12 Plate Lane, Ahmedabad');
    const page = await http().get(`/compat/admin/inventory/purchase-order/${legacyId(po.id)}`).set(as('nita'));
    expect([page.body.data.deliverToVendor, page.body.data.deliverToKind]).toEqual([{ _id: legacyId(vendor), supplierName: 'Ajanta Plates' }, 'coating_plate']);
    // The page's save: sent as the form has it, and back to our store
    const nita = (body: Record<string, unknown>) => http().put(`/compat/admin/inventory/purchase-order/${legacyId(po.id)}`).set(as('nita')).send(body);
    await s.inT((ctx) => pos.revise(ctx, po.id, 'change where it goes'));
    expect((await nita({ deliverToVendor: null, deliverToKind: null })).body.data.deliverToVendor).toBeNull();
    expect((await nita({ deliverToVendor: legacyId(vendor), deliverToKind: 'printing_plate' })).body.data.deliverToKind).toBe('printing_plate');
    await s.inT((ctx) => pos.discardRevision(ctx, po.id));
    await s.inT((ctx) => pos.cancel(ctx, po.id, 'ordered twice'));
    expect(await s.inT((ctx) => app.get(DirectPoService).amend(ctx, undefined, po.id))).toMatchObject({ deliverToSupplierId: vendor, deliverToKind: 'coating_plate' });
  });

  test('refused: goods not in whole pieces, not a tooling vendor, no kind, goods bought for a job; a PO to our store as before', async () => {
    expect(await refusal(direct({ lines: [{ itemId: s.t.ink, quantity: 5, rate: 800 }] }))).toMatch(/is stocked in Kg: only goods counted in whole pieces are delivered to Ajanta Plates$/);
    expect(await refusal(direct({ deliverToSupplierId: s.t.mumbai }))).toBe('Shree Paper Mart is not a tooling vendor (Master › Supplier)');
    expect(await refusal(direct({ deliverToKind: null }))).toMatch(/^Choose what it is/);
    const { po } = await s.sentPo('mumbai', { send: false });
    expect(await refusal(s.inT((ctx) => app.get(PoService).update(ctx, po.id, { deliverToSupplierId: vendor, deliverToKind: 'printing_plate' })))).toMatch(/is bought for a job: it comes to our store, not to Ajanta Plates$/);
    const grn = await received(await sentPo({ deliverToSupplierId: null, deliverToKind: null }), 500);
    expect([grn.vendorDocId, grn.vendors, await inStore(), await there()]).toEqual([null, [], 500, { tracked: false, balance: 0 }]);
  });
});
