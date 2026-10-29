/**
 * History / traceability fixes (2026-10-24), through the HTTP API on the in-memory database:
 *   - gate entry: audit log + its own Activity (recorded, header changed, linked to a PO, sent back) for grn_read
 *   - PO: submit says "approved (POs have no approval step)", never "below the approval limit"; no "changed the value
 *     of Items" when only system figures moved (received / pending / stock unit / amounts); hold / resume with who
 *     and why, kept after the resume
 *   - MR: a buyer's Send back and an approver's Undo send are their own entries; a later review step lists every
 *     item it decided
 *   - a Joi refusal's top message is the first field message (backend/middlewares/validate.middleware.js)
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const { Joi } = require('../../validators');
const { validate } = require('../../middlewares/validate.middleware');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const MR = '/inventory/material-requisition';
let R; let B; let Buyer; let Store; let Reader; let supplier; let bin;

beforeAll(async () => {
  R = api(await makeUser({ name: 'Hist Requester', superAdmin: true }));
  B = api(await makeUser({ name: 'Hist Approver', superAdmin: true }));
  Buyer = api(await makeUser({ name: 'Hist Buyer', superAdmin: true }));
  Store = api(await makeUser({ name: 'Hist Store', superAdmin: true }));
  // Can open GRNs (and so gate entries), nothing else
  Reader = api(await makeUser({ name: 'Hist Reader', permissions: ['grn_read'] }));
  supplier = await Supplier.create({ supplierName: 'Hist Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

const feedOf = async (who, docType, id) => (await who.ok.get(`/inventory/activity/${docType}/${idOf(id)}`)).entries;
// makeUser numbers the names ("Hist Buyer 3"): the person, without the number
const nameOf = (e) => (e?.actor?.name || '?').replace(/ \d+$/, '');
const textsOf = (entries) => entries.map((e) => `${nameOf(e)}: ${e.text}${e.comment ? ` (${e.comment})` : ''}`);
const sentPo = async (name, qty = 10) => {
  const po = await Buyer.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(5), modeOfTransport: 'road', items: [{ itemType: 'other', itemName: name, quantity: qty, unit: 'Nos', rate: 10 }] });
  await Buyer.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return Buyer.ok.get(`/inventory/purchase-order/${po._id}`);
};

// ================================================================================================ gate entry
test('gate entry: every change is in its Activity with who did it; an unordered delivery linked to a PO; sent back with the reason', async () => {
  const po = await sentPo('Hist gate board');
  const ge = await Store.ok.post('/inventory/gate-entries', { purchaseOrder: idOf(po), vehicleNumber: 'GJ01AB1234', challanNumber: 'CH-1', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 10 }] });
  await Store.ok.put(`/inventory/gate-entries/${ge._id}`, { vehicleNumber: 'GJ01AB9999' });
  await Store.ok.post(`/inventory/gate-entries/${ge._id}/return`, { reason: 'wrong board grade on the truck' });

  const entries = await feedOf(Reader, 'gateEntry', ge);
  const texts = textsOf(entries);
  expect(texts).toEqual(expect.arrayContaining([
    'Hist Store: created this',
    'Hist Store: sent the delivery back at the gate (wrong board grade on the truck)',
  ]));
  const vehicle = entries.find((e) => e.type === 'field_change' && e.change?.field === 'vehicleNumber');
  expect({ who: nameOf(vehicle), from: vehicle?.change?.from, to: vehicle?.change?.to }).toEqual({ who: 'Hist Store', from: 'GJ01AB1234', to: 'GJ01AB9999' });

  // Unordered (no PO), then linked to the PO: one "linked this to PO-…" step with a link
  const loose = await Store.ok.post('/inventory/gate-entries', { supplier: idOf(supplier), items: [{ itemName: 'Hist gate board', unit: 'Nos', challanQty: 10 }] });
  expect(loose.unordered).toBe(true);
  await Store.ok.post(`/inventory/gate-entries/${loose._id}/link-po`, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(po.items[0]._id), challanQty: 10 }] });
  const linked = (await feedOf(Reader, 'gateEntry', loose)).find((e) => e.type === 'po');
  expect({ text: linked?.text, who: nameOf(linked), link: linked?.link?.id }).toEqual({ text: `linked this to ${po.poNumber}`, who: 'Hist Store', link: idOf(po) });

  // Received on a GRN: "received the goods on GRN-…"
  const ge2 = await Store.ok.post('/inventory/gate-entries', { purchaseOrder: idOf(po), vehicleNumber: 'GJ01AB5555', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 10 }] });
  const grn = await Store.ok.post('/inventory/grn', { purchaseOrder: idOf(po), gateEntry: idOf(ge2), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'HG1' }] });
  const received = (await feedOf(Reader, 'gateEntry', ge2)).find((e) => e.type === 'received');
  expect(received?.text).toBe(`received the goods on ${grn.grnNumber}`);

  // Someone without grn_read: refused
  const outsider = api(await makeUser({ name: 'Hist Outsider', permissions: ['materialRequisition_read'] }));
  expect((await outsider.get(`/inventory/activity/gateEntry/${ge._id}`)).status).toBe(403);
  await expectConsistent('gate entry history');
});

// ================================================================================================ purchase order
test('PO: submit says it was approved because POs have no approval step; receiving and posting add no "changed the value of Items"', async () => {
  const po = await sentPo('Hist po board');
  const grn = await Store.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 4, storageLocation: String(bin._id), batchNumber: 'HP1' }] });
  await Store.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await Store.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 4 }] });

  const entries = await feedOf(Buyer, 'po', po);
  const texts = textsOf(entries);
  expect(texts).toEqual(expect.arrayContaining(['Hist Buyer: submitted this and approved it (POs have no approval step)']));
  expect(texts.filter((t) => /approval limit|costlier/.test(t))).toEqual([]);
  expect(entries.filter((e) => e.type === 'field_change' && e.change?.field === 'items').map(nameOf)).toEqual([]);

  // A real line change (rate) during a revision still shows
  await Buyer.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill changed the rate' });
  const fresh = await Buyer.ok.get(`/inventory/purchase-order/${po._id}`);
  await Buyer.ok.put(`/inventory/purchase-order/${po._id}`, { items: fresh.items.map((l) => ({ itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: 12, _id: idOf(l._id) })) });
  const after = await feedOf(Buyer, 'po', po);
  expect(after.filter((e) => e.type === 'field_change' && e.change?.field === 'items').map(nameOf)).toEqual(['Hist Buyer']);
  const submitted = textsOf(after).filter((t) => /submitted revision/.test(t));
  expect(submitted.every((t) => /POs have no approval step/.test(t))).toBe(true);
});

test('PO: hold and resume are in the timeline with who and why, also after the resume', async () => {
  const po = await sentPo('Hist hold board');
  await Buyer.ok.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' });
  await B.ok.post(`/inventory/purchase-order/${po._id}/resume`, { note: 'payment received today' });
  const entries = await feedOf(Buyer, 'po', po);
  const hold = entries.find((e) => e.type === 'hold' && /put this on hold/.test(e.text));
  const resume = entries.find((e) => e.type === 'resumed');
  expect({ who: nameOf(hold), why: hold?.comment }).toEqual({ who: 'Hist Buyer', why: 'client payment pending' });
  expect({ who: nameOf(resume), text: resume?.text, why: resume?.comment }).toEqual({ who: 'Hist Approver', text: 'resumed this (off hold)', why: 'payment received today' });
  expect(new Date(resume.at) >= new Date(hold.at)).toBe(true);
});

// ================================================================================================ material requisition
const draftMr = (items) => R.ok.post(MR, {
  origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
  requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })),
});
const raw = (mr) => fx.models.MaterialRequisition.findById(idOf(mr)).lean();
const lineId = async (mr, name) => idOf((await raw(mr)).items.find((l) => l.itemName === name)._id);
const decide = async (mr, decisions) => B.ok.post(`${MR}/${idOf(mr)}/review-lines`, {
  lines: await Promise.all(Object.entries(decisions).map(async ([name, d]) => ({ lineId: await lineId(mr, name), ...d }))),
});

test('MR: Send back and Undo send are their own entries (not "resubmitted"); a later review step lists every item it decided', async () => {
  const mr = await draftMr([['HistA', 10], ['HistB', 10], ['HistC', 10]]);
  await R.ok.post(`${MR}/${mr._id}/submit`);
  // One approved, two on hold; the held two decided later in one step: approved for less, rejected
  await decide(mr, { HistA: { decision: 'approved' }, HistB: { decision: 'hold' }, HistC: { decision: 'hold' } });
  await decide(mr, { HistB: { decision: 'approved', approvedQty: 4, reason: 'four are enough now' }, HistC: { decision: 'rejected', reason: 'not needed this month' } });
  await B.ok.post(`${MR}/${mr._id}/send-for-rfq`, {});
  await Buyer.ok.post(`${MR}/${mr._id}/send-back`, { lineIds: [await lineId(mr, 'HistA')], reason: 'rate doubled, confirm quantity' });
  await B.ok.post(`${MR}/${mr._id}/undo-send`, { lineIds: [await lineId(mr, 'HistB')] });

  const entries = await feedOf(R, 'mr', mr);
  const back = entries.find((e) => e.type === 'sent_back');
  const undone = entries.find((e) => e.type === 'send_undone');
  expect({ who: nameOf(back), text: back?.text, comment: back?.comment }).toEqual({ who: 'Hist Buyer', text: 'sent items back to Review', comment: 'Sent back to Review: HistA (rate doubled, confirm quantity)' });
  expect({ who: nameOf(undone), text: undone?.text }).toEqual({ who: 'Hist Approver', text: 'took items back from the RFQ list' });
  expect(textsOf(entries).filter((t) => /resubmitted this for review/.test(t))).toEqual([]);
  const released = entries.find((e) => e.type === 'hold_released');
  expect(released?.text).toBe('decided the items on hold: HistB approved for 4 of 10 Pcs, HistC rejected');

  // HistA (sent back) decided again: the resubmitted-items step names it
  await decide(mr, { HistA: { decision: 'approved', approvedQty: 6, reason: 'six at the new rate' } });
  const again = (await feedOf(R, 'mr', mr)).filter((e) => e.type === 'lines_reviewed' || e.type === 'hold_released');
  expect(again.map((e) => e.text)).toEqual(expect.arrayContaining([expect.stringMatching(/^decided the (resubmitted items|items on hold): HistA approved for 6 of 10 Pcs$/)]));
});

// ================================================================================================ validation message
test('a validation refusal: the top message is the first field message, every message stays in errors[]', () => {
  const schema = Joi.object({ reason: Joi.string().min(5).required(), quantity: Joi.number().min(1).required() });
  const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
  const next = jest.fn();
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  validate(schema)({ body: { reason: 'abc', quantity: 0 }, method: 'POST', originalUrl: '/x' }, res, next);
  log.mockRestore();
  expect(next).not.toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(400);
  const body = res.json.mock.calls[0][0];
  expect(body.message).toBe('reason length must be at least 5 characters long');
  expect(body.errors).toEqual(['"reason" length must be at least 5 characters long', '"quantity" must be greater than or equal to 1']);
});
