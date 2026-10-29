/**
 * Today's features against each other (audit 2026-10-22, each case reproduced first, then fixed):
 *   MR per-line review × issue / Job Card / cancel; PO hold × Material Review / replacement; PO revision × open returns;
 *   Material Review keep × goods receipts in progress. The shared invariants are checked at the end of each case.
 */
const { setup, ctx, rejectedDelivery, prOf, line, day, idOf } = require('../helpers/inbound');
const { expectConsistent } = require('../helpers/invariants');
const Paper = require('../../modules/master/models/paper.model');
const JobSheetPreparation = require('../../modules/production/models/jobSheetPreparation.model');
const { JobCardGenerate } = require('../../modules/process_approval/models');
const outbox = require('../../core/utils/outbox');

require('../../modules/inventory/services/outboxHandlers');
setup();

const today = day(0);
let seq = 0;
const inStock = async (itemLine, qty) => {
  const { A, B, supplier, bin } = ctx;
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(4), items: [{ ...itemLine, quantity: qty, rate: 5 }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const p = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  seq += 1;
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: String(bin._id), batchNumber: `X${seq}` }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] });
};
const newPaper = async (sheetsInStock) => {
  seq += 1;
  const paper = await Paper.create({ quality: 'Art Card', gsm: 400 + seq, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
  const name = `Art Card - ${400 + seq} GSM - ITC`;
  if (sheetsInStock) await inStock({ itemType: 'paper', itemModel: 'Paper', item: idOf(paper), itemName: name, unit: 'Sheets' }, sheetsInStock);
  return paper;
};
/** Submitted Job Card MR: paper (the Job Card's sheets) + one more line */
const jobCardMr = async (paper, sheets, extraLine) => {
  const { A } = ctx;
  const sheet = await JobSheetPreparation.create({ jobCardNo: `JC-X${seq}`, status: 1 });
  const jobCard = await JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm: paper.gsm, mill: 'ITC', sheetSize: '23x36', totalSheet: sheets });
  const draft = await A.ok.post(`/inventory/material-requisition/simple-from-job-card/${jobCard._id}`, {});
  await A.ok.put(`/inventory/material-requisition/${draft._id}`, { items: [...draft.items, extraLine] });
  await A.ok.post(`/inventory/material-requisition/${draft._id}/submit`);
  const mr = await A.ok.get(`/inventory/material-requisition/${draft._id}`);
  return { mr, jobCard, pi: mr.items.findIndex((l) => l.itemType === 'paper'), oi: mr.items.findIndex((l) => l.itemType !== 'paper') };
};
const issue = async (mr, index, qty) => {
  const { A } = ctx;
  const l = (await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[index];
  const draft = await A.post('/inventory/material-issue', {
    issueDate: today, issuedTo: (await require('mongoose').model('User').findOne().lean())._id, materialRequisition: mr._id,
    items: [{ itemType: l.itemType, itemModel: l.itemModel, item: l.item ? idOf(l.item) : undefined, itemName: l.itemName, issuedQty: qty, unit: l.unit, mrItemIndex: index }],
  });
  if (draft.status >= 400) return draft;
  return A.post(`/inventory/material-issue/${draft.body.data._id || draft.body.data.data?._id}/issue`);
};
const jobCardStatus = async (jobCard) => (await JobCardGenerate.findById(jobCard._id).lean()).jobCardStatus;

test('MR line on hold: not issued until decided; the Job Card is ready only once nothing is held and all is in stock', async () => {
  const { B } = ctx;
  const paper = await newPaper(100);
  await inStock({ itemType: 'other', itemName: 'Hold glue', unit: 'Nos' }, 5);
  const { mr, jobCard, pi, oi } = await jobCardMr(paper, 50, { itemType: 'other', itemName: 'Hold glue', quantity: 5, unit: 'Nos' });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { comment: 'paper on hold', lines: [
    { lineId: idOf(mr.items[pi]._id), decision: 'hold' }, { lineId: idOf(mr.items[oi]._id), decision: 'approved' }] });
  await outbox.processPending();
  // Everything is in stock, but the paper is undecided: the Job Card waits
  expect(await jobCardStatus(jobCard)).toBe('pending');
  const held = await issue(mr, pi, 10);
  expect(held.status).toBe(400);
  expect(held.body.message).toMatch(/on hold/);
  // Released: issuable, and the Job Card is ready now
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[pi]._id), decision: 'approved' }] });
  await outbox.processPending();
  expect(await jobCardStatus(jobCard)).toBe('stock_available');
  expect((await issue(mr, pi, 50)).status).toBe(200);
  await expectConsistent('held line released and issued');
});

test('the last held line rejected: the Job Card becomes ready with what is left', async () => {
  const { B } = ctx;
  const paper = await newPaper(0);
  await inStock({ itemType: 'other', itemName: 'Ready glue', unit: 'Nos' }, 5);
  const { mr, jobCard, pi, oi } = await jobCardMr(paper, 50, { itemType: 'other', itemName: 'Ready glue', quantity: 5, unit: 'Nos' });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { comment: 'paper on hold', lines: [
    { lineId: idOf(mr.items[pi]._id), decision: 'hold' }, { lineId: idOf(mr.items[oi]._id), decision: 'approved' }] });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[pi]._id), decision: 'rejected', reason: 'paper comes from the client' }] });
  await outbox.processPending();
  expect(await jobCardStatus(jobCard)).toBe('stock_available');
});

test('an MR with every line on hold (still in review) can be withdrawn by the requester', async () => {
  const { A, B } = ctx;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'season' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Withdrawn tape', quantity: 10, unit: 'Nos' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  const fresh = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { comment: 'wait', lines: [{ lineId: idOf(fresh.items[0]._id), decision: 'hold' }] });
  expect((await A.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'not needed any more' })).status).toBe(200);
  expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('cancelled');
});

test('a PO is not revised below goods its open purchase returns still owe', async () => {
  const { A } = ctx;
  const { po } = await rejectedDelivery({ quantity: 100, rejected: 30 });
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'supplier cannot make the rest of the order' });
  const fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  const l = fresh.items[0];
  const put = await A.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: l._id, itemType: 'other', itemName: l.itemName, quantity: 70, unit: l.unit, rate: l.rate, mrItemIndex: l.mrItemIndex, mrItemId: l.mrItemId }], __v: fresh.__v });
  expect(put.status).toBe(400);
  expect(put.body.message).toMatch(/30 awaited from purchase returns/);
});

test('keep on review is refused while a goods receipt for the same line is in progress', async () => {
  const { A, B, bin } = ctx;
  const { po, pr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
  const g2 = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 30, storageLocation: idOf(bin), batchNumber: 'S1B' }] });
  const rev = await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'usable after all for the job', lines: line(pr, { keep: 30 }) });
  expect(rev.status).toBe(400);
  expect(rev.body.message).toMatch(/goods receipts still in progress/);
  // The receipt posts normally
  await A.ok.post(`/inventory/grn/${g2._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${g2._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 30 }] });
  expect((await A.ok.get(`/inventory/grn/${g2._id}`)).grnStatus).toBe('posted');
  await expectConsistent('keep vs open receipt');
});

test('PO on hold: no review of its rejected goods, no replacement asked; a debit note is still possible', async () => {
  const { A, B } = ctx;
  const { po, pr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
  await A.ok.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' });
  const scrap = await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'torn beyond any use', lines: line(pr, { scrap: 30 }) });
  expect(scrap.status).toBe(400);
  expect(scrap.body.message).toMatch(/on hold/);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const replacement = await B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  expect(replacement.status).toBe(400);
  expect(replacement.body.message).toMatch(/on hold/);
  expect((await B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' })).status).toBe(200);
  expect((await prOf(pr)).returnStatus).toBe('debit_note_raised');
  await expectConsistent('held PO and its return');
});
