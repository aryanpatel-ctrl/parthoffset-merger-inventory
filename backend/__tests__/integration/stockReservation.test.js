/**
 * Reservation shown on stock screens (S3): derived from the open Job Card MRs, spread over the lots the way an
 * issue would take them; held bins are never available. The stored reservedQty counter plays no part.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const stockService = require('../../modules/inventory/services/inventoryStock.service');
const reservation = require('../../modules/inventory/services/stockReservation.service');

const { MaterialRequisition } = fx.models;

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();
const approvedJobCardMr = async (quantity) => MaterialRequisition.create({
  requisitionNo: await MaterialRequisition.generateRequisitionNo(), requestedBy: user, requiredDate: new Date(), origin: 'job_card',
  jobCard: new mongoose.Types.ObjectId(), mrStatus: 'approved', docstatus: 1, approvedAt: new Date(), approvedBy: user,
  items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity, unit: 'Kg' }], status: 1, createdBy: user,
});

test('the stock list shows the derived reservation per lot and zero availability in held bins', async () => {
  const bin = await fx.location();
  const quarantine = await fx.location({ locationType: 'quarantine' });
  const older = await fx.stock({ itemName: 'Kraft paper', unit: 'Kg', quantity: 30, location: bin._id, batchNumber: 'OLD' });
  const newer = await fx.stock({ itemName: 'Kraft paper', unit: 'Kg', quantity: 30, location: bin._id, batchNumber: 'NEW' });
  const held = await fx.stock({ itemName: 'Kraft paper', unit: 'Kg', quantity: 10, location: quarantine._id, batchNumber: 'REJ' });
  // The stored counter says nothing is reserved…
  expect((await fx.reload(older._id)).reservedQty).toBe(0);
  const mr = await approvedJobCardMr(40);

  const { data } = await stockService.getAll({ limit: 50 });
  const row = (id) => data.find((r) => String(r._id) === String(id));
  expect(row(older._id)).toMatchObject({ reservedQty: 30, availableQty: 0 });
  expect(row(newer._id)).toMatchObject({ reservedQty: 10, availableQty: 20 });
  expect(row(held._id)).toMatchObject({ reservedQty: 0, availableQty: 0, held: true });
  expect(row(older._id).reservedFor).toEqual([expect.objectContaining({ requisitionNo: mr.requisitionNo, qty: 40 })]);

  const grouped = await stockService.getStockGroupedByItem();
  const kraft = grouped.find((g) => g._id.itemName === 'Kraft paper');
  expect(kraft).toMatchObject({ totalQuantity: 70, totalReserved: 40, totalAvailable: 20 });
});

test('an item nobody has requisitioned is fully available; allocate and decorateRows agree', async () => {
  const bin = await fx.location();
  const row = await fx.stock({ itemName: 'Loose paper', unit: 'Kg', quantity: 12, location: bin._id });
  const [decorated] = await reservation.decorateRows([await fx.reload(row._id)]);
  expect(decorated).toMatchObject({ reservedQty: 0, availableQty: 12, reservedFor: [] });
  const { items } = await reservation.allocate([reservation.keyOf(decorated)]);
  expect(items.get(reservation.keyOf(decorated))).toMatchObject({ onHand: 12, reserved: 0, free: 12 });
});
