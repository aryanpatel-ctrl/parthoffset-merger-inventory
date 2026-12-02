/**
 * Paper counted in sheets and bought by the Kg, as the screens do it (the UAT copy, 2026-11-04): the whole need asked,
 * quoted, split and ordered in Kg ends in whole sheets; a quantity is never given more decimals than its unit keeps
 * (refused in words, never rounded silently); an RFQ is for one item type and asks only the suppliers of that type
 * (owner decision 2026-10-20).
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { paperSheetsPerKg } from '../src/modules/masters/domain/item-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { RFQ_BY_ITEM_TYPE, RfqService } from '../src/modules/purchasing/rfq.service';
import { MrService } from '../src/modules/stock/mr.service';
import { buyingSetup, gstin, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
const L = (uuid: string) => legacyId(uuid) as string;
type Res = { status: number; body: { status: boolean; message: string; data: any } };

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const as = (name: string) => {
  const auth = { Authorization: `Bearer ${s.t.users[name].token}` };
  return {
    get: (path: string) => http().get(`/compat/admin${path}`).set(auth) as unknown as Promise<Res>,
    post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set(auth).send(body) as unknown as Promise<Res>,
    put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set(auth).send(body) as unknown as Promise<Res>,
  };
};
const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await owner.query(text, params)).rows as T[];

// Art Card 300 GSM, 23 × 36 in: 6.239948 sheets a Kg; the MR's 3000 sheets are 480.773 Kg
const KG = Math.round((3000 / paperSheetsPerKg(300, 23, 36)) * 1000) / 1000;

describe('paper bought by the Kg', () => {
  test('all 3000 sheets asked as 480.773 Kg, quoted in full, split 300 Kg + 180.773 Kg: whole sheets at every step, nothing left over', async () => {
    const mr = await s.approvedMr();
    const paper = mr.lines[0].itemName;
    const rfq = await as('nita').post('/inventory/rfq', {
      materialRequisition: L(mr.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.mumbai) }, { supplier: L(s.t.local) }],
      items: [{ itemType: 'paper', itemName: paper, quantity: KG, unit: 'Kg', mrItemIndex: 0 }],
    });
    expect([rfq.status, rfq.body.message]).toEqual([201, 'Vendor RFQ created successfully']);
    const rfqId = rfq.body.data._id;
    expect(await q(`select quantity::float as q, asked_uom from rfq_lines`)).toEqual([{ q: 3000, asked_uom: 'Kg' }]);
    // The MR has nothing left to ask (no 0.0015 sheet left over)
    const more = await as('nita').post('/inventory/rfq', { materialRequisition: L(mr.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.local) }], items: [{ itemType: 'paper', itemName: paper, quantity: 1, unit: 'Sheets', mrItemIndex: 0 }] });
    expect([more.status, more.body.message]).toEqual([400, `${paper}: only 0 Sheets still needs an RFQ (requested 1).`]);
    expect((await as('nita').post(`/inventory/rfq/${rfqId}/send`, { sendVia: 'manual' })).status).toBe(200);
    const quotes: Record<string, string> = {};
    for (const [sup, rate] of [[s.t.mumbai, 82.1], [s.t.local, 85.2575]] as const) {
      const r = await as('nita').post(`/inventory/rfq/${rfqId}/quote`, { supplier: L(sup), validUntil: inDays(30), items: [{ rfqItemIndex: 0, itemName: paper, quotedQty: KG, unit: 'Kg', rate, gstPercent: 12 }] });
      expect([r.status, r.body.status]).toEqual([200, true]);
      quotes[sup] = r.body.data.quote?._id ?? r.body.data._id;
    }
    const cs = await as('nita').post(`/inventory/rfq/${rfqId}/send-for-review`, {});
    const csId = cs.body.data._id;
    const picked = await as('kavya').post(`/inventory/quotation-review/${csId}/select`, {
      awards: [{ rfqItemIndex: 0, quoteId: quotes[s.t.local], quantity: 300 }, { rfqItemIndex: 0, quoteId: quotes[s.t.mumbai], quantity: Math.round((KG - 300) * 1000) / 1000 }], selectionReason: 'split for supply risk',
    });
    expect([picked.status, picked.body.message]).toEqual([200, expect.any(String)]);
    expect(await q(`select quantity::float as q from review_awards order by quantity desc`)).toEqual([{ q: 1872 }, { q: 1128 }]);
    expect((await as('kavya').post(`/inventory/quotation-review/${csId}/send-for-po`, {})).status).toBe(200);
    expect(await q(`select quantity::float as q, uom, quantity_stock::float as stock from po_lines order by quantity desc`)).toEqual([{ q: 300, uom: 'Kg', stock: 1872 }, { q: 180.773, uom: 'Kg', stock: 1128 }]);
    // Received by the Kg: without a count the sheets by the factor, whole; a count of half a sheet is refused
    const [{ po_id: poId }] = await q<{ po_id: string }>(`select po_id from po_lines where quantity = 300`);
    expect((await as('nita').put(`/inventory/purchase-order/${L(poId)}`, { expectedDeliveryDate: inDays(7), modeOfTransport: 'road' })).status).toBe(200);
    expect((await as('nita').post(`/inventory/purchase-order/${L(poId)}/send-to-vendor`, { sendVia: 'manual' })).status).toBe(200);
    const grn = (items: object[]) => as('sunil').post('/inventory/grn', { purchaseOrder: L(poId), receiptDate: inDays(0), items });
    const half = await grn([{ poItemIndex: 0, receivedQty: 100, storageLocation: L(s.t.store), batchNumber: 'K1', countedStockQty: 623.5 }]);
    expect([half.status, half.body.message]).toEqual([400, expect.stringContaining('623.5 is not a quantity of Sheets (whole numbers only)')]);
    const tooFine = await grn([{ poItemIndex: 0, receivedQty: 100.0005, storageLocation: L(s.t.store), batchNumber: 'K1' }]);
    expect([tooFine.status, tooFine.body.message]).toEqual([400, expect.stringContaining('100.0005 is not a quantity of Kg (at most 3 decimals)')]);
    const made = await grn([{ poItemIndex: 0, receivedQty: 100.123, storageLocation: L(s.t.store), batchNumber: 'K1' }]);
    expect([made.status, made.body.message]).toEqual([201, 'GRN created successfully']);
    // 100.123 Kg × 6.239948 = 624.766 sheets: 625 whole sheets
    expect(await q(`select quantity::float as q, received_stock::float as stock from grn_lines`)).toEqual([{ q: 100.123, stock: 625 }]);
    // Valued at what the PO charges for 100.123 Kg (× ₹85.2575 = ₹8,536.2367), not 625 sheets × the sheet's price (₹8,539.41)
    expect((await as('sunil').post(`/inventory/grn/${made.body.data._id}/submit-qc`)).status).toBe(200);
    expect(await q(`select quantity::float as q, value::float as v from stock_balances`)).toEqual([{ q: 625, v: 8536.2367 }]);
    // 0.4 Kg is 2 whole sheets (5 a Kg on this GRN): accepted 0.3 + rejected 0.1 is 1.5 + 0.5 sheets, which must not
    // round up to 2 + 1 = 3 of the 2 received
    const small = await grn([{ poItemIndex: 0, receivedQty: 0.4, storageLocation: L(s.t.store), batchNumber: 'K2' }]);
    expect((await as('sunil').post(`/inventory/grn/${small.body.data._id}/submit-qc`)).status).toBe(200);
    const qc = await as('qadir').post(`/inventory/grn/${small.body.data._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 0.3, rejectedQty: 0.1, rejectionReasonCode: 'poor_surface', rejectionReason: 'scuffed' }] });
    expect([qc.status, qc.body.status]).toEqual([200, true]);
    expect(await q(`select l.accepted_stock::float as a, l.rejected_stock::float as r from grn_inspection_lines l join grn_lines g on g.id = l.grn_line_id where g.received_stock = 2`)).toEqual([{ a: 1, r: 1 }]);
  });

  /** The two Kg POs the screens' way (RFQ 480.773 Kg, split 300 local / 180.773 Mumbai), sent: their ids */
  const kgPos = async () => {
    const mr = await s.approvedMr();
    const paper = mr.lines[0].itemName;
    const rfq = (await as('nita').post('/inventory/rfq', { materialRequisition: L(mr.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.mumbai) }, { supplier: L(s.t.local) }], items: [{ itemType: 'paper', itemName: paper, quantity: KG, unit: 'Kg', mrItemIndex: 0 }] })).body.data._id;
    await as('nita').post(`/inventory/rfq/${rfq}/send`, { sendVia: 'manual' });
    const quotes: Record<string, string> = {};
    for (const [sup, rate] of [[s.t.mumbai, 82.1], [s.t.local, 85.2575]] as const) {
      const r = await as('nita').post(`/inventory/rfq/${rfq}/quote`, { supplier: L(sup), validUntil: inDays(30), items: [{ rfqItemIndex: 0, itemName: paper, quotedQty: KG, unit: 'Kg', rate, gstPercent: 12 }] });
      quotes[sup] = r.body.data.quote?._id ?? r.body.data._id;
    }
    const csId = (await as('nita').post(`/inventory/rfq/${rfq}/send-for-review`, {})).body.data._id;
    await as('kavya').post(`/inventory/quotation-review/${csId}/select`, { awards: [{ rfqItemIndex: 0, quoteId: quotes[s.t.local], quantity: 300 }, { rfqItemIndex: 0, quoteId: quotes[s.t.mumbai], quantity: Math.round((KG - 300) * 1000) / 1000 }], selectionReason: 'split' });
    await as('kavya').post(`/inventory/quotation-review/${csId}/send-for-po`, {});
    const pos = await q<{ po_id: string }>(`select po_id from po_lines order by quantity desc`);
    for (const p of pos) {
      await as('nita').put(`/inventory/purchase-order/${L(p.po_id)}`, { expectedDeliveryDate: inDays(7), modeOfTransport: 'road' });
      await as('nita').post(`/inventory/purchase-order/${L(p.po_id)}/send-to-vendor`, { sendVia: 'manual' });
    }
    return { paper, local: L(pos[0].po_id), mumbai: L(pos[1].po_id) };
  };

  test('the RFQ plan offers the units a paper is bought in; the supplier sees the Kg and the sheets it comes to', async () => {
    const mr = await s.approvedMr();
    const plan = (await as('meena').get(`/inventory/material-requisition/${L(mr.id)}/rfq-plan`)).body.data ?? (await as('meena').get(`/inventory/material-requisition/${L(mr.id)}/rfq-plan`)).body;
    const items = plan.items ?? plan.plan?.items;
    expect(items[0].buyUnits.map((u: { unit: string }) => u.unit).sort()).toEqual(['Kg', 'Ream']);
    expect(items[0].buyUnits.find((u: { unit: string }) => u.unit === 'Ream').perUnit).toBe(500);
    expect(items[1].buyUnits).toEqual([]);

    const { links } = await s.sentRfq({ paperIn: 'Kg' });
    const token = links[0].linkPath.split('/').at(-1);
    const page = await http().get(`/api/public/supplier-quote/acme/${token}`);
    expect(page.body.data.rfq.lines[0]).toMatchObject({ uom: 'Kg', inStock: { quantity: 3000, uom: 'Sheets' } });
    expect(page.body.data.rfq.lines[1].inStock).toBeUndefined();
  });

  test('SAP: the order unit leads — the PO counts the Kg as received and typed at QC; the return and its debit note bill the Kg rejected at the PO price', async () => {
    const { local } = await kgPos();
    const grn = async (qty: number, batch: string) => (await as('sunil').post('/inventory/grn', { purchaseOrder: local, receiptDate: inDays(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: L(s.t.store), batchNumber: batch }] })).body.data._id as string;
    const qcPosted = async (id: string, acceptedQty: number, rejectedQty: number) => {
      expect((await as('sunil').post(`/inventory/grn/${id}/submit-qc`)).status).toBe(200);
      const r = await as('qadir').post(`/inventory/grn/${id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty, rejectedQty, ...(rejectedQty ? { rejectionReasonCode: 'poor_surface', rejectionReason: 'scuffed' } : {}) }] });
      expect([r.status, r.body.data?.posted]).toEqual([200, true]);
    };
    const poLine = async () => (await as('nita').get(`/inventory/purchase-order/${local}`)).body.data.items[0];
    await qcPosted(await grn(120, 'L1'), 120, 0);
    expect(await poLine()).toMatchObject({ receivedQty: 120, pendingQty: 180 });
    // 130 Kg is 811 sheets (811.19); QC 95 Kg / 35 Kg as typed, the sheets 593 / 218 from them
    const g2 = await grn(130, 'L2');
    await qcPosted(g2, 95, 35);
    expect(await q(`select l.accepted_qty::float as a, l.rejected_qty::float as r, l.accepted_stock::float as sa, l.rejected_stock::float as sr from grn_inspection_lines l join grn_lines g on g.id = l.grn_line_id where g.quantity = 130`)).toEqual([{ a: 95, r: 35, sa: 593, sr: 218 }]);
    expect((await as('sunil').get(`/inventory/grn/${g2}`)).body.data.items[0]).toMatchObject({ acceptedQty: 95, rejectedQty: 35 });
    expect(await poLine()).toMatchObject({ receivedQty: 215, pendingQty: 85 });
    // The 35 Kg go back on a debit note: 35 Kg × ₹85.2575 = ₹2,984.01 (not 218 sheets × the sheet's price, ₹2,978.55)
    const [{ id: prId }] = await q<{ id: string }>(`select id from purchase_returns`);
    expect((await as('mohan').post(`/inventory/purchase-return/${L(prId)}/send-to-vendor`, { sendVia: 'manual' })).status).toBe(200);
    const dn = await as('mohan').post(`/inventory/purchase-return/${L(prId)}/decision`, { type: 'debit_note', remarks: 'no replacement' });
    expect([dn.status, dn.body.status]).toEqual([200, true]);
    expect(await q(`select quantity::float as q, uom, unit_value::float as r, taxable_amount::float as t from debit_note_lines where kind = 'goods'`)).toEqual([{ q: 35, uom: 'Kg', r: 85.2575, t: 2984.01 }]);
    expect(await poLine()).toMatchObject({ receivedQty: 215, shortClosedQty: 35, pendingQty: 50 });
  });
});

describe('an ink is bought in whole packs (SAP: the rounding value; owner 2026-11-04)', () => {
  /** An approved MR for this much of an ink packed so, sent for RFQ */
  const inkMr = async (quantity: number, attributes: Record<string, string>) => {
    const ink = await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', stockSection: 'store', name: `P ${quantity} ${Object.values(attributes).join()} C ${randomUUID().slice(0, 6)}`, hsnCode: '3215', gstRate: 18, attributes }));
    const mrs = app.get(MrService);
    const jobId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
    const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: ink.id, quantity, uom: 'Kg' }] }), 'ravi');
    await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
    await s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
    await s.inT(async (ctx) => mrs.sendForRfq(ctx, await s.who('meena'), mr.id), 'meena');
    return { mr, line: mr.lines[0], mrs };
  };
  const rfq = (mrLineId: string, quantity?: number) => s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId, ...(quantity ? { quantity } : {}) }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');

  test('0.182 Kg of a 1 Kg tin is asked as 1 Kg; the MR keeps 0.182 and nothing is left to ask', async () => {
    const { mr, line, mrs } = await inkMr(0.182, { packing: '1' });
    const answer = await as('meena').get(`/inventory/material-requisition/${L(mr.id)}/rfq-plan`);
    expect(JSON.stringify(answer.body)).toContain('"rfqQuantity":1');
    const made = await rfq(line.id);
    expect(made.lines[0].quantity).toBe(1);
    expect((await s.inT((ctx) => mrs.get(ctx, mr.id))).lines[0].quantity).toBe(0.182);
    expect((await s.inT((ctx) => mrs.figures(ctx, mr.id)))[0].figures).toMatchObject({ short: 0.182, inRfq: 1, toRfq: 0 });
  });

  test('whole packs of any size; a typed quantity goes up to its pack, but never beyond what the need rounds to', async () => {
    const a = await inkMr(2.1, { packing: '1.5' });
    expect((await rfq(a.line.id)).lines[0].quantity).toBe(3);
    const b = await inkMr(2.1, { packing: '1.5' });
    expect((await rfq(b.line.id, 1)).lines[0].quantity).toBe(1.5);
    const c = await inkMr(0.182, { packing: '1' });
    expect(await refusal(rfq(c.line.id, 1.5))).toMatch(/still needs only 0\.182 \(asked 1\.5\)/);
  });

  test('an exact number of packs stays, an ink with no packing is asked exactly', async () => {
    const a = await inkMr(3, { packing: '1' });
    expect((await rfq(a.line.id)).lines[0].quantity).toBe(3);
    const b = await inkMr(0.182, { density: '1.5' });
    expect((await rfq(b.line.id)).lines[0].quantity).toBe(0.182);
  });
});

describe('a quantity never has more decimals than its unit keeps (refused, never rounded)', () => {
  test('an MR line of 2999.5 Sheets or 5.0005 Kg is refused in words; 4.5 Ream (2250 sheets) is fine', async () => {
    const mrs = app.get(MrService);
    const make = (lines: { itemId: string; quantity: number; uom?: string }[]) => s.inT((ctx) => mrs.create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'test', plantId: s.t.ahd, lines }), 'ravi');
    await expect(make([{ itemId: s.t.paper, quantity: 2999.5 }])).rejects.toThrow('Line 1: 2999.5 is not a quantity of Sheets (whole numbers only)');
    await expect(make([{ itemId: s.t.ink, quantity: 5.0005 }])).rejects.toThrow('Line 1: 5.0005 is not a quantity of Kg (at most 3 decimals)');
    const ok = await make([{ itemId: s.t.paper, quantity: 4.5, uom: 'Ream' }]);
    expect(ok.lines[0]).toMatchObject({ quantity: 2250, entryQuantity: 4.5, entryUom: 'Ream' });
  });
});

describe('an RFQ is for one item type, asked only of the suppliers of that type (owner decision 2026-10-20)', () => {
  test('paper and ink on one RFQ, or ink asked of a paper-only supplier, are refused; a supplier with no item types is not restricted', async () => {
    // Parth Offset's way (the setting's default; the fixture's Acme mixes them)
    await s.inT((ctx) => app.get(SettingsService).set(ctx, RFQ_BY_ITEM_TYPE, true));
    const mr = await s.approvedMr();
    const base = { materialRequisition: L(mr.id), validUntil: inDays(5) };
    const paperLine = { itemType: 'paper', itemName: mr.lines[0].itemName, quantity: 3000, unit: 'Sheets', mrItemIndex: 0 };
    const inkLine = { itemType: 'ink', itemName: mr.lines[1].itemName, quantity: 5, unit: 'Kg', mrItemIndex: 1 };
    const mixed = await as('nita').post('/inventory/rfq', { ...base, suppliers: [{ supplier: L(s.t.local) }], items: [paperLine, inkLine] });
    expect([mixed.status, mixed.body.message]).toEqual([400, 'An RFQ is for one item type, but these lines are Paper and Ink & chemical. Make one RFQ per item type: each goes only to the suppliers of that type.']);
    const wrong = await as('nita').post('/inventory/rfq', { ...base, suppliers: [{ supplier: L(s.t.mumbai) }, { supplier: L(s.t.local) }], items: [inkLine] });
    expect([wrong.status, wrong.body.message]).toEqual([400, 'Shree Paper Mart does not supply Ink & chemical. Choose suppliers of Ink & chemical for this RFQ.']);
    const anyone = await s.inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Sabka Traders', gstin: gstin('24AABCS5678C1Z') }));
    const made = await as('nita').post('/inventory/rfq', { ...base, suppliers: [{ supplier: L(s.t.local) }, { supplier: L(anyone.id) }], items: [inkLine] });
    expect([made.status, made.body.message]).toEqual([201, 'Vendor RFQ created successfully']);
    // Added later, or edited onto the draft: the same rule
    const edit = await as('nita').put(`/inventory/rfq/${made.body.data._id}`, { suppliers: [{ supplier: L(s.t.mumbai) }] });
    expect([edit.status, edit.body.message]).toEqual([400, 'Shree Paper Mart does not supply Ink & chemical. Choose suppliers of Ink & chemical for this RFQ.']);
    expect((await as('nita').post(`/inventory/rfq/${made.body.data._id}/send`, { sendVia: 'manual' })).status).toBe(200);
    const add = await as('nita').post(`/inventory/rfq/${made.body.data._id}/suppliers`, { supplierIds: [L(s.t.mumbai)] });
    expect([add.status, add.body.message]).toEqual([400, 'Shree Paper Mart does not supply Ink & chemical. Choose suppliers of Ink & chemical for this RFQ.']);
  });
});

describe('GST heads of a purchase need the company\'s GST state', () => {
  test('a company with no GSTIN: a quote is refused in words, never taxed as within the state', async () => {
    const mr = await s.approvedMr();
    const rfq = await as('nita').post('/inventory/rfq', { materialRequisition: L(mr.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.mumbai) }], items: [{ itemType: 'paper', itemName: mr.lines[0].itemName, quantity: 3000, unit: 'Sheets', mrItemIndex: 0 }] });
    await as('nita').post(`/inventory/rfq/${rfq.body.data._id}/send`, { sendVia: 'manual' });
    await owner.query(`update companies set gstin = null, state_code = null`);
    const quoted = await as('nita').post(`/inventory/rfq/${rfq.body.data._id}/quote`, { supplier: L(s.t.mumbai), validUntil: inDays(30), items: [{ rfqItemIndex: 0, itemName: mr.lines[0].itemName, quotedQty: 3000, unit: 'Sheets', rate: 9.2, gstPercent: 12 }] });
    expect([quoted.status, quoted.body.message]).toEqual([400, 'The company has no GST state (no GSTIN): set its GSTIN before buying, so CGST + SGST or IGST can be told']);
    expect(await q(`select count(*)::int as n from quotes`)).toEqual([{ n: 0 }]);
  });
});
