/**
 * A draft PO made from an RFQ (Send for PO) whose lines change before it is sent: the RFQ's award follows the PO
 * (user request 2026-10-24: remove a line from a draft PO; lowering a quantity must not leave the award at the old
 * figure). A removed line's award is selected again without a PO (Send for PO makes a new draft for it, or Undo
 * selection); a lowered quantity lowers the award, the rest is to buy again on the MR. A later cancel releases only
 * what the PO had, so nothing is bought twice.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let s1; let s2;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Line buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Line approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  s1 = await Supplier.create({ ...base, supplierName: 'Line Supplier One' });
  s2 = await Supplier.create({ ...base, supplierName: 'Line Supplier Two' });
  await fx.location();
});

const ITEMS = [['Line Board', 100], ['Line Glue', 50]];

const setup = async (tag) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: tag }, requestingDepartment: 'production', requiredDate: day(12),
    items: ITEMS.map(([n, quantity]) => ({ itemType: 'other', itemName: `${n} ${tag}`, quantity, unit: 'Nos' })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: mr.items.map((l) => idOf(l._id)) });
  const rfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: mr._id, validUntil: day(10), suppliers: [{ supplier: idOf(s1) }, { supplier: idOf(s2) }],
    items: mr.items.map((l, i) => ({ itemType: 'other', itemName: l.itemName, quantity: l.quantity, unit: 'Nos', mrItemIndex: i })),
  });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const quote = async (s, rate) => (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, {
    supplier: idOf(s), validUntil: day(30), items: rfq.items.map((it, i) => ({ rfqItemIndex: i, itemName: it.itemName, quotedQty: it.quantity, unit: 'Nos', rate })),
  })).quote;
  const q1 = await quote(s1, 9);
  const q2 = await quote(s2, 10);
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1), selectionReason: 'cheapest' });
  const po = (await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`)).purchaseOrders[0];
  const plan = async () => Object.fromEntries((await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`)).items.map((p) => [p.itemName.split(' ')[1], { toRfq: p.toRfq, rfq: p.rfqQty, po: p.onOrder }]));
  const awards = async () => (await A.ok.get(`/inventory/rfq/${rfq._id}`)).awards.map((a) => [a.rfqItemIndex, a.quantity, !!a.purchaseOrder]).sort();
  return { mr, rfq, po, q1, q2, plan, awards };
};
const linesOf = (po) => po.items.map((l) => ({ itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, rate: l.rate, gstPercent: l.gstPercent, unit: l.unit }));

test('lower a quantity on the draft: the award follows; a later cancel releases only what the PO had (nothing bought twice)', async () => {
  const { mr, rfq, po, plan, awards } = await setup('LQ');
  const full = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  const items = linesOf(full).map((l) => (l.itemName.startsWith('Line Board') ? { ...l, quantity: 60 } : l));
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { items });
  expect(await awards()).toEqual([[0, 60, true], [1, 50, true]]);
  expect(await plan()).toMatchObject({ Board: { po: 60, toRfq: 40 }, Glue: { po: 50, toRfq: 0 } });
  await expectConsistent('quantity lowered');
  // The 40 bought on a direct PO; the RFQ PO sent, then cancelled: only its 60 come back to the RFQ
  const pre = await A.ok.get(`/inventory/purchase-order/prefill/${mr._id}?itemType=other`);
  const board = pre.lines.filter((l) => l.itemName.startsWith('Line Board'));
  expect(board.map((l) => l.quantity)).toEqual([40]);
  await A.ok.post('/inventory/purchase-order', { supplier: idOf(s2), materialRequisition: mr._id, expectedDeliveryDate: day(6), items: board.map((l) => ({ ...l, rate: 10 })) });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
  const after = await plan();
  expect(after.Board.po + after.Board.rfq).toBeLessThanOrEqual(100);
  expect((await A.ok.get(`/inventory/rfq/${rfq._id}`)).awards.find((a) => a.rfqItemIndex === 0).quantity).toBe(60);
  await expectConsistent('cancelled after lowering');
});

test('raise a lowered quantity back after the rest was bought elsewhere: refused (would buy it twice); within the need: allowed', async () => {
  const { mr, po, plan } = await setup('RB');
  const full = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  const withBoard = (q) => linesOf(full).map((l) => ({ ...l, _id: idOf(full.items.find((x) => x.itemName === l.itemName)._id), ...(l.itemName.startsWith('Line Board') ? { quantity: q } : {}) }));
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: withBoard(60) });
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: withBoard(80) }); // 40 still to buy: back up to 80 is fine
  expect(await plan()).toMatchObject({ Board: { po: 80, toRfq: 20 } });
  const pre = await A.ok.get(`/inventory/purchase-order/prefill/${mr._id}?itemType=other`);
  await A.ok.post('/inventory/purchase-order', { supplier: idOf(s2), materialRequisition: mr._id, expectedDeliveryDate: day(6), items: pre.lines.filter((l) => l.itemName.startsWith('Line Board')).map((l) => ({ ...l, rate: 10 })) });
  const back = await A.put(`/inventory/purchase-order/${po._id}`, { items: withBoard(100) });
  expect(back.status).toBe(400);
  expect(back.body.message).toMatch(/still needs only 0|needs only/i);
  expect(await plan()).toMatchObject({ Board: { po: 100, toRfq: 0 } });
  await expectConsistent('raise back refused');
});

test('remove a line from the draft: its award is selected again without a PO; Send for PO makes a new draft for it; the last line cannot go', async () => {
  const { rfq, po, plan, awards } = await setup('RL');
  const full = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  const keep = full.items.filter((l) => l.itemName.startsWith('Line Board')).map((l) => ({ ...linesOf({ items: [l] })[0], _id: idOf(l._id) }));
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: keep });
  expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items.map((l) => l.itemName)).toEqual(['Line Board RL']);
  expect(await awards()).toEqual([[0, 100, true], [1, 50, false]]);
  expect((await A.ok.get(`/inventory/rfq/${rfq._id}`)).rfqStatus).toBe('closed');
  expect(await plan()).toMatchObject({ Board: { po: 100 }, Glue: { po: 0, rfq: 50, toRfq: 0 } });
  await expectConsistent('line removed');
  // The last line cannot be removed (delete the draft instead); lines cannot be added
  expect((await A.put(`/inventory/purchase-order/${po._id}`, { items: [] })).status).toBe(400);
  expect((await A.put(`/inventory/purchase-order/${po._id}`, { items: [...keep, { ...keep[0], _id: undefined, itemName: 'Something else' }] })).status).toBe(400);
  // Send for PO again: a new draft for the Glue only, the RFQ is "Sent for PO" again
  const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
  expect(made.purchaseOrders.map((p) => p.items.map((l) => [l.itemName, l.quantity]))).toEqual([[['Line Glue RL', 50]]]);
  expect(await awards()).toEqual([[0, 100, true], [1, 50, true]]);
  expect((await A.ok.get(`/inventory/rfq/${rfq._id}`)).rfqStatus).toBe('po_generated');
  expect(await plan()).toMatchObject({ Board: { po: 100 }, Glue: { po: 50, rfq: 0 } });
  await expectConsistent('Glue sent for PO again');
});

test('an RFQ that opens again asks only for what the MR still needs: release of the last award, and Undo selection', async () => {
  // (a) PO lowered to 60, the other 40 bought on a direct PO, the RFQ PO cancelled and its award released: the RFQ
  // opens again for 60 Board (not 100), so it can never buy the 40 twice
  const a = await setup('RO');
  const full = await A.ok.get(`/inventory/purchase-order/${a.po._id}`);
  await A.ok.put(`/inventory/purchase-order/${a.po._id}`, { items: linesOf(full).map((l) => (l.itemName.startsWith('Line Board') ? { ...l, quantity: 60 } : l)) });
  const pre = await A.ok.get(`/inventory/purchase-order/prefill/${a.mr._id}?itemType=other`);
  await A.ok.post('/inventory/purchase-order', { supplier: idOf(s2), materialRequisition: a.mr._id, expectedDeliveryDate: day(6), items: pre.lines.filter((l) => l.itemName.startsWith('Line Board')).map((l) => ({ ...l, rate: 10 })) });
  await A.ok.post(`/inventory/purchase-order/${a.po._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-order/${a.po._id}/cancel`, { reason: 'supplier backed out' });
  await A.ok.post(`/inventory/rfq/${a.rfq._id}/drop-award`, { purchaseOrderId: idOf(a.po._id), reason: 'choose again on this RFQ' });
  // Released (fix 2026-10-24): closed with nothing awarded; the MR counts nothing in it (requestable on a new RFQ)
  const reopened = await A.ok.get(`/inventory/rfq/${a.rfq._id}`);
  expect({ status: reopened.rfqStatus, awards: reopened.awards.length }).toEqual({ status: 'closed', awards: 0 });
  expect(await a.plan()).toMatchObject({ Board: { po: 40, rfq: 0, toRfq: 60 }, Glue: { po: 0, rfq: 0, toRfq: 50 } });
  // Selecting another supplier on it asks only what the MR still needs: at most the 60 (the quote offered 100)
  await A.ok.post(`/inventory/rfq/${a.rfq._id}/select-quote`, { quoteId: idOf(a.q2), selectionReason: 'the other supplier' });
  expect(await a.awards()).toEqual([[0, 60, false], [1, 50, false]]);
  expect((await A.ok.get(`/inventory/rfq/${a.rfq._id}`)).items.map((it) => [it.itemName, it.quantity])).toEqual([['Line Board RO', 60], ['Line Glue RO', 50]]);
  await expectConsistent('reopened after release');

  // (b) Awarded only 70 of 100 (split award), the other 30 bought on a direct PO, then Undo selection: 70 asked again
  const b = await setup('RU');
  await A.ok.delete(`/inventory/purchase-order/${b.po._id}`);
  await A.ok.post(`/inventory/rfq/${b.rfq._id}/undo-selection`, { reason: 'award less this time' });
  await A.ok.post(`/inventory/rfq/${b.rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(b.q1), quantity: 70 }, { rfqItemIndex: 1, quoteId: idOf(b.q1), quantity: 50 }], selectionReason: 'only 70 board now' });
  expect(await b.plan()).toMatchObject({ Board: { rfq: 70, toRfq: 30 } });
  const preB = await A.ok.get(`/inventory/purchase-order/prefill/${b.mr._id}?itemType=other`);
  await A.ok.post('/inventory/purchase-order', { supplier: idOf(s2), materialRequisition: b.mr._id, expectedDeliveryDate: day(6), items: preB.lines.filter((l) => l.itemName.startsWith('Line Board')).map((l) => ({ ...l, rate: 10 })) });
  await A.ok.post(`/inventory/rfq/${b.rfq._id}/undo-selection`, { reason: 'compare once more' });
  expect((await A.ok.get(`/inventory/rfq/${b.rfq._id}`)).items.map((it) => it.quantity)).toEqual([70, 50]);
  expect(await b.plan()).toMatchObject({ Board: { po: 30, rfq: 70, toRfq: 0 } });
  await expectConsistent('reopened after undo selection');
});

test('a removed quotation can be entered again for the same supplier (the correct one)', async () => {
  const { rfq } = await (async () => {
    const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'QR' }, requestingDepartment: 'production', requiredDate: day(12), items: [{ itemType: 'other', itemName: 'Requote board', quantity: 50, unit: 'Nos' }] });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'approved' }] });
    await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: [idOf(mr.items[0]._id)] });
    const r = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(10), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: 'Requote board', quantity: 50, unit: 'Nos', mrItemIndex: 0 }] });
    await A.ok.post(`/inventory/rfq/${r._id}/send`, { sendVia: 'manual' });
    return { rfq: await A.ok.get(`/inventory/rfq/${r._id}`) };
  })();
  const body = (rate) => ({ supplier: idOf(s1), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'Requote board', quotedQty: 50, unit: 'Nos', rate }] });
  const wrong = (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, body(80))).quote;
  await A.ok.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(wrong)}/remove`, { reason: 'typed 80 instead of 8' });
  const right = await A.post(`/inventory/rfq/${rfq._id}/quote`, body(8));
  expect(right.status).toBe(200);
  const after = await A.ok.get(`/inventory/rfq/${rfq._id}`);
  expect(after.suppliers[0]).toMatchObject({ responseStatus: 'quoted' });
  expect(after.communicationLog.some((e) => e.type === 'quote_removed' && e.detail.includes(wrong.quoteNumber))).toBe(true);
  await expectConsistent('re-quoted');
});
