/**
 * MR → RFQ → quotes → award → PO, and the direct MR → PO path. The quantity rules the module promises:
 * nothing is bought against an unapproved MR, an RFQ asks at most what the MR still needs, a quote offers at
 * most what was asked, awards stay within the quote and the line, POs are capped at the MR's remaining need,
 * and MR ordered quantities are re-summed from live POs (cancel gives them back).
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const rfqService = require('../../modules/inventory/services/vendorRFQ.service');
const poService = require('../../modules/inventory/services/purchaseOrder.service');
const mrService = require('../../modules/inventory/services/materialRequisition.service');
const Supplier = require('../../modules/master/models/supplier.model');

const { MaterialRequisition, PurchaseOrder, VendorRFQ } = fx.models;

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();
const plus = (days) => new Date(Date.now() + days * 864e5);

// Unregistered supplier in the company's own state: no GST on its lines, so money is plain quantity × rate
const supplier = (name) => Supplier.create({ supplierName: name, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });

const approvedMr = async (quantity = 100, overrides = {}) => MaterialRequisition.create({
  requisitionNo: await MaterialRequisition.generateRequisitionNo(),
  requestedBy: user,
  requiredDate: plus(10),
  origin: 'job_card',
  jobCard: new mongoose.Types.ObjectId(),
  mrStatus: 'approved',
  docstatus: 1,
  approvedAt: new Date(),
  approvedBy: user,
  items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity, unit: 'Kg' }],
  status: 1,
  createdBy: user,
  ...overrides,
});
const mrLine = async (mr) => (await MaterialRequisition.findById(mr._id).lean()).items[0];
const planOf = async (mr) => (await mrService.getRfqPlan(await MaterialRequisition.findById(mr._id).lean())).items[0];

const directPo = (mr, sup, quantity, rate = 10) => poService.create({
  supplier: sup._id,
  materialRequisition: mr._id,
  expectedDeliveryDate: plus(7),
  items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity, unit: 'Kg', rate, mrItemIndex: 0 }],
}, user);

const makeRfq = (mr, suppliers, quantity = 100) => rfqService.create({
  materialRequisition: mr._id,
  rfqDate: new Date(),
  validUntil: plus(5),
  suppliers: suppliers.map((s) => ({ supplier: s._id })),
  items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity, unit: 'Kg', mrItemIndex: 0 }],
}, user);
const quote = (rfq, sup, quotedQty, rate, extra = {}) => rfqService.recordQuote(rfq._id, {
  supplier: sup._id, quoteDate: new Date(), validUntil: plus(30),
  items: [{ rfqItemIndex: 0, itemName: 'Kraft paper', quotedQty, unit: 'Kg', rate }],
  ...extra,
}, user);

describe('direct PO against an MR', () => {
  test('orders are capped at what the MR still needs; ordered quantities are re-summed, and come back on cancel', async () => {
    const mr = await approvedMr(100);
    const sup = await supplier('A');
    expect(await planOf(mr)).toMatchObject({ need: 100, onOrder: 0, rfqQty: 0, toRfq: 100 });

    const first = await directPo(mr, sup, 60);
    expect(first).toMatchObject({ poStatus: 'draft', subtotal: 600, totalAmount: 600 });
    expect((await mrLine(mr)).poQty).toBe(60);
    expect(await planOf(mr)).toMatchObject({ onOrder: 60, toRfq: 40 });

    await expect(directPo(mr, sup, 50)).rejects.toThrow(/still needs only 40 Kg to be bought \(60 already on order\); this PO orders 50/);
    const second = await directPo(mr, sup, 40);
    expect((await mrLine(mr)).poQty).toBe(100);
    expect((await planOf(mr)).toRfq).toBe(0);

    await poService.cancel(first._id, user, 'supplier cannot deliver');
    expect((await mrLine(mr)).poQty).toBe(40);
    expect((await planOf(mr)).toRfq).toBe(60);
    expect((await PurchaseOrder.findById(second._id).lean()).poStatus).toBe('draft');
  });

  test('nothing is ordered against an MR that is not approved', async () => {
    const mr = await approvedMr(100, { mrStatus: 'pending_approval', docstatus: 0, approvedAt: undefined });
    const sup = await supplier('A');
    await expect(directPo(mr, sup, 10)).rejects.toThrow(/is not approved, so nothing can be ordered/);
    await expect(makeRfq(mr, [sup], 10)).rejects.toThrow(/only be raised for an approved/);
  });

  test('a line linked to the wrong MR line is refused', async () => {
    const mr = await approvedMr(100);
    const sup = await supplier('A');
    await expect(poService.create({
      supplier: sup._id, materialRequisition: mr._id, expectedDeliveryDate: plus(7),
      items: [{ itemType: 'other', itemName: 'Something else', quantity: 1, unit: 'Kg', rate: 1, mrItemIndex: 0 }],
    }, user)).rejects.toThrow(/is not the item on line 1/);
  });
});

describe('RFQ → quotes → award → PO', () => {
  test('the RFQ asks at most the open need, quotes offer at most what was asked, the award makes the PO', async () => {
    const mr = await approvedMr(100);
    const [a, b] = await Promise.all([supplier('A'), supplier('B')]);

    await expect(makeRfq(mr, [a, b], 110)).rejects.toThrow(/only 100 Kg still needs an RFQ \(requested 110\)/);
    const rfq = await makeRfq(mr, [a, b], 100);
    expect(rfq).toMatchObject({ rfqStatus: 'draft', docstatus: 0 });
    expect(rfq.items[0]).toMatchObject({ mrItemIndex: 0, quantity: 100 });
    expect(await planOf(mr)).toMatchObject({ rfqQty: 100, toRfq: 0 });
    // A second RFQ for the same need is refused while this one is open
    await expect(makeRfq(mr, [a], 10)).rejects.toThrow(/only 0 Kg still needs an RFQ/);

    await expect(quote(rfq, a, 50, 9)).rejects.toThrow(/Quotes can only be recorded for sent RFQs/);
    const sent = await rfqService.sendToSuppliers(rfq._id, user, 'manual');
    expect(sent).toMatchObject({ rfqStatus: 'sent', docstatus: 1 });

    await expect(quote(rfq, a, 120, 9)).rejects.toThrow(/asks for 100 Kg; the quoted quantity cannot be more/);
    const qa = (await quote(rfq, a, 100, 9)).quote;
    expect((await rfqService.getById(rfq._id)).rfqStatus).toBe('partially_received');
    await expect(quote(rfq, a, 100, 8)).rejects.toThrow(/Quote already received/);
    const qb = (await quote(rfq, b, 100, 11)).quote;
    expect((await rfqService.getById(rfq._id)).rfqStatus).toBe('all_received');

    const awarded = await rfqService.selectQuote(rfq._id, qa._id, user, 'lowest landed cost');
    expect(awarded.rfqStatus).toBe('closed');
    expect(awarded.awards).toHaveLength(1);
    expect(awarded.awards[0]).toMatchObject({ rfqItemIndex: 0, quantity: 100, rate: 9 });

    const { purchaseOrders, rfq: after } = await rfqService.generatePurchaseOrder(rfq._id, user);
    expect(purchaseOrders).toHaveLength(1);
    const po = purchaseOrders[0];
    expect(po).toMatchObject({ poStatus: 'draft', subtotal: 900 });
    expect(String(po.supplier._id)).toBe(String(a._id));
    expect(po.items[0]).toMatchObject({ quantity: 100, rate: 9, mrItemIndex: 0 });
    expect(after.rfqStatus).toBe('po_generated');
    expect((await mrLine(mr)).poQty).toBe(100);
    expect(await planOf(mr)).toMatchObject({ rfqQty: 0, onOrder: 100, toRfq: 0 });
    await expect(rfqService.generatePurchaseOrder(rfq._id, user)).rejects.toThrow(/already generated|must be selected before generating/);

    // The supplier backs out: cancelling the PO reopens the award and the MR's need
    await poService.cancel(po._id, user, 'supplier boiler failure');
    const released = await VendorRFQ.findById(rfq._id).lean();
    expect(released.rfqStatus).toBe('closed');
    expect(released.awards[0].purchaseOrder).toBeFalsy();
    expect((await mrLine(mr)).poQty).toBe(0);
    expect(await planOf(mr)).toMatchObject({ onOrder: 0, toRfq: 0, rfqQty: 100 });
    expect(String(qb._id)).toBeTruthy();
  });

  test('a split award makes one PO per supplier and cannot exceed the line or the quotes', async () => {
    const mr = await approvedMr(100);
    const [a, b] = await Promise.all([supplier('A'), supplier('B')]);
    const rfq = await makeRfq(mr, [a, b], 100);
    await rfqService.sendToSuppliers(rfq._id, user, 'manual');
    const qa = (await quote(rfq, a, 60, 9)).quote;
    const qb = (await quote(rfq, b, 100, 11)).quote;

    await expect(rfqService.selectQuote(rfq._id, null, user, 'split', [
      { rfqItemIndex: 0, quoteId: qa._id, quantity: 70 }, { rfqItemIndex: 0, quoteId: qb._id, quantity: 30 },
    ])).rejects.toThrow(/quoted 60 Kg; it cannot be awarded 70/);
    await expect(rfqService.selectQuote(rfq._id, null, user, 'split', [
      { rfqItemIndex: 0, quoteId: qa._id, quantity: 60 }, { rfqItemIndex: 0, quoteId: qb._id, quantity: 50 },
    ])).rejects.toThrow(/add up to 110 Kg, more than the 100/);

    await rfqService.selectQuote(rfq._id, null, user, 'split', [
      { rfqItemIndex: 0, quoteId: qa._id, quantity: 60 }, { rfqItemIndex: 0, quoteId: qb._id, quantity: 40 },
    ]);
    const { purchaseOrders } = await rfqService.generatePurchaseOrder(rfq._id, user);
    const byQty = purchaseOrders.map((p) => [String(p.supplier._id), p.items[0].quantity, p.items[0].rate]).sort((x, y) => x[1] - y[1]);
    expect(byQty).toEqual([[String(b._id), 40, 11], [String(a._id), 60, 9]]);
    expect((await mrLine(mr)).poQty).toBe(100);
  });

  test('an expired quotation cannot be awarded; an unsent RFQ cannot be awarded at all', async () => {
    const mr = await approvedMr(100);
    const a = await supplier('A');
    const rfq = await makeRfq(mr, [a], 100);
    await expect(rfqService.selectQuote(rfq._id, new mongoose.Types.ObjectId(), user, 'x')).rejects.toThrow(/only be selected after receiving quotes/);
    await rfqService.sendToSuppliers(rfq._id, user, 'manual');
    const qa = (await quote(rfq, a, 100, 9, { validUntil: plus(-2) })).quote;
    await expect(rfqService.selectQuote(rfq._id, qa._id, user, 'x')).rejects.toThrow(/has expired/);
  });

  test('cancelling an RFQ frees the MR need; an RFQ with a PO cannot be cancelled', async () => {
    const mr = await approvedMr(100);
    const a = await supplier('A');
    const rfq = await makeRfq(mr, [a], 100);
    expect((await planOf(mr)).toRfq).toBe(0);
    await rfqService.cancel(rfq._id, user, 'raised by mistake');
    expect((await VendorRFQ.findById(rfq._id).lean()).rfqStatus).toBe('cancelled');
    expect((await planOf(mr)).toRfq).toBe(100);

    const rfq2 = await makeRfq(mr, [a], 100);
    await rfqService.sendToSuppliers(rfq2._id, user, 'manual');
    const qa = (await quote(rfq2, a, 100, 9)).quote;
    await rfqService.selectQuote(rfq2._id, qa._id, user, 'only one');
    await rfqService.generatePurchaseOrder(rfq2._id, user);
    await expect(rfqService.cancel(rfq2._id, user, 'too late now')).rejects.toThrow();
  });
});
