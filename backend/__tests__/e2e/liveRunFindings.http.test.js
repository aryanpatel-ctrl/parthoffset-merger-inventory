/**
 * Findings of the full-pipeline run on the live test API and the chaos walk (2026-10-22), each reproduced, then fixed:
 *   1. a debit note on a RE-ORDER MR's PO: the new re-order points at that re-order MR (no quantity asked twice)
 *   2. MR close and RFQ create at the same moment never both succeed
 *   3. MR submit double click submits once
 *   4. a hold ends with the order (cancelled / closed by a debit note): no resume, no "go ahead" notice
 *   5. review with retest and send-to-supplier at the same moment never leave a sent return with an open retest
 */
const { setup, ctx, rejectedDelivery, receive, prOf, line, day, idOf } = require('../helpers/inbound');
const { expectConsistent } = require('../helpers/invariants');
const OutboxEvent = require('../../core/models/outboxEvent.model');

setup();

const approvedAdvanceMr = async (itemName, quantity) => {
  const { A, B } = ctx;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  return mr;
};

test('1. a re-order of a re-order points at the re-order MR whose PO line was cut; nothing is asked twice', async () => {
  const { A, B, supplier } = ctx;
  const { pr, mr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const reorder1 = await A.ok.get(`/inventory/material-requisition/${idOf((await prOf(pr)).urgentRequisition)}`);
  expect(idOf(reorder1.parentRequisition)).toBe(idOf(mr._id));
  if (reorder1.mrStatus === 'pending_approval') await B.ok.post(`/inventory/material-requisition/${reorder1._id}/approve`, { comment: 'buy again elsewhere' });
  await B.post(`/inventory/material-requisition/${reorder1._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  // The re-order is bought: 30, of which 5 are rejected and settled by a debit note too
  const po2 = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: reorder1._id, expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName: reorder1.items[0].itemName, quantity: 30, unit: 'Kg', rate: 10, mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po2._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po2._id}/send-to-vendor`, { sendVia: 'manual' });
  const g2 = await receive(po2, 30, 5, 'RO2');
  const pr2 = await prOf(idOf(g2.purchaseReturn));
  await A.ok.post(`/inventory/purchase-return/${pr2._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr2._id}/decision`, { type: 'debit_note' });
  const reorder2 = await A.ok.get(`/inventory/material-requisition/${idOf((await prOf(pr2)).urgentRequisition)}`);
  expect(idOf(reorder2.parentRequisition)).toBe(idOf(reorder1._id));
  // The first re-order MR no longer asks for the 5: the second one does
  const plan1 = await A.ok.get(`/inventory/material-requisition/${reorder1._id}/rfq-plan`);
  expect(plan1.items[0].toRfq).toBe(0);
  await expectConsistent('re-order of a re-order');
});

test('2. MR close and RFQ create at the same moment never both succeed', async () => {
  const { A, B, supplier } = ctx;
  for (let i = 0; i < 4; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const mr = await approvedAdvanceMr(`Race tape ${i}`, 100);
    // eslint-disable-next-line no-await-in-loop
    const [closed, rfq] = await Promise.all([
      B.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'no longer needed' }),
      A.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: `Race tape ${i}`, quantity: 100, unit: 'Kg', mrItemIndex: 0 }] }),
    ]);
    expect({ i, both: closed.status < 300 && rfq.status < 300 }).toEqual({ i, both: false });
  }
});

test('3. MR submit clicked twice at once: submitted once', async () => {
  const { A } = ctx;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Double submit glue', quantity: 5, unit: 'Kg' }],
  });
  const [a, b] = await Promise.all([A.post(`/inventory/material-requisition/${mr._id}/submit`), A.post(`/inventory/material-requisition/${mr._id}/submit`)]);
  expect([a.status, b.status].sort()).toEqual([200, 409]);
});

test('4. a hold ends with the order: cancelled or closed by a debit note, no resume and no "go ahead" notice', async () => {
  const { A, B } = ctx;
  // Cancelled while on hold
  const { po } = await rejectedDelivery({ quantity: 20, rejected: 0 });
  const p0 = await A.ok.post('/inventory/purchase-order', { supplier: idOf(ctx.supplier), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Hold end board', quantity: 10, unit: 'Kg', rate: 5 }] });
  await A.ok.post(`/inventory/purchase-order/${p0._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${p0._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-order/${p0._id}/hold`, { reason: 'client payment pending' });
  await A.ok.post(`/inventory/purchase-order/${p0._id}/cancel`, { reason: 'client cancelled the job' });
  const cancelled = await A.ok.get(`/inventory/purchase-order/${p0._id}`);
  expect(cancelled.hold.active).toBe(false);
  expect(cancelled.holdHistory.map((h) => h.action)).toEqual(['held', 'ended']);
  expect((await A.post(`/inventory/purchase-order/${p0._id}/resume`, {})).body.message).toMatch(/nothing to resume/);
  // Closed by a debit note while on hold
  const { po: p1, pr } = await rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-order/${p1._id}/hold`, { reason: 'client payment pending' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const closed = await A.ok.get(`/inventory/purchase-order/${p1._id}`);
  expect(['closed', 'received']).toContain(closed.poStatus);
  expect(closed.hold.active).toBe(false);
  expect((await A.post(`/inventory/purchase-order/${p1._id}/resume`, {})).status).toBe(400);
  expect(await OutboxEvent.countDocuments({ type: 'po.holdNotice', 'payload.poId': idOf(p1._id), 'payload.kind': 'resumed' })).toBe(0);
  expect(po).toBeTruthy();
  await expectConsistent('hold ends with the order');
});

test('5. review with a retest and send-to-supplier at the same moment never leave a sent return with an open retest', async () => {
  const { A, B } = ctx;
  for (let i = 0; i < 8; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { pr } = await rejectedDelivery({ quantity: 40, rejected: 10 });
    // eslint-disable-next-line no-await-in-loop
    await Promise.all([
      B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'part to be re-measured', lines: line(pr, { retest: 2 }) }),
      A.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' }),
    ]);
    // eslint-disable-next-line no-await-in-loop
    const after = await prOf(pr);
    const stuck = !['draft', 'submitted'].includes(after.returnStatus) && (after.items[0].retestQty || 0) > 0;
    expect({ i, stuck }).toEqual({ i, stuck: false });
  }
});
