/**
 * The current screens' receiving paths on the platform (/compat/admin/inventory/{grn, gate-entries, purchase-return,
 * debit-note, activity}): a GRN made the way the GRN form sends it (poItemIndex, receivedQty, storageLocation), sent
 * to QC, its QC recorded by the inspector in the PO line's unit (posted at once: grnStatus posted), the current app's
 * refusals in its words, the Quality Check list's filter, the counts; the purchase return the QC made (review, send by
 * hand, debit-note decision, goods sent back), its debit note settled; gate entries answered as none; ids 24-hex.
 * POs are made through the platform's own buying chain (test/fixtures/purchasing.ts).
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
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

const L = (id: string) => legacyId(id) as string;
const HEX = /^[0-9a-f]{24}$/;
const call = (method: 'get' | 'post' | 'put' | 'delete', path: string, who: string, body?: unknown) => {
  const req = http()[method](`/compat/admin/inventory${path}`).set('Authorization', `Bearer ${s.t.users[who].token}`);
  return body === undefined ? req : req.send(body as object);
};
const today = () => new Date(`${inDays(0)}T00:00:00.000Z`).toISOString();
/** The GRN form's body: lines of the PO by their place on it */
const grnBody = (poId: string, items: { poItemIndex: number; receivedQty: number; batchNumber?: string; countedStockQty?: number | string }[], location = s.t.store) => ({
  purchaseOrder: L(poId), receiptDate: today(), challanNumber: 'CH-1', items: items.map((i) => ({ ...i, storageLocation: L(location) })),
});

describe('GRN and Quality Check', () => {
  test('made, sent to QC and checked as the current screens do; refusals in the current words; posted at the QC', async () => {
    const { po } = await s.sentPo('local');
    // The current app's refusals, before any GRN: more than ordered; a quarantine bin
    const over = await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 1, receivedQty: 6 }]));
    expect(over.status).toBe(400);
    expect(over.body.message).toBe('"Process Cyan": only 5 Kg can still be received (ordered 5, accepted so far 0).');
    const bin = await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 1, receivedQty: 5 }], s.t.qc));
    expect(bin.status).toBe(400);
    expect(bin.body.message).toBe('"Process Cyan": QC area is a quarantine bin, not a store bin. Choose a store bin for the receipt (rejected goods go to quarantine on their own when the GRN is posted).');
    expect((await call('post', '/grn', 'qadir', grnBody(po.id, [{ poItemIndex: 1, receivedQty: 5 }]))).body).toMatchObject({ status: false, message: 'You do not have permission for this action' });

    const made = await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 0, receivedQty: 3000, batchNumber: 'MILL-1' }, { poItemIndex: 1, receivedQty: 5 }]));
    expect(made.status).toBe(201);
    const grn = made.body.data;
    expect(grn._id).toMatch(HEX);
    expect(grn).toMatchObject({ grnStatus: 'draft', docstatus: 0, challanNumber: 'CH-1', purchaseOrder: { _id: L(po.id), poNumber: po.number }, receivedBy: { name: 'sunil' } });
    expect(grn.items[0]).toMatchObject({ receivedQty: 3000, acceptedQty: 3000, rejectedQty: 0, unit: 'Sheets', batchNumber: 'MILL-1', orderedQty: 3000, qcStatus: 'pending', locationName: 'Main store' });
    expect(grn.items[1]).toMatchObject({ itemName: 'Process Cyan', receivedQty: 5, unit: 'Kg', rate: 760, amount: 3800 });
    expect(JSON.stringify(grn)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    const paper = grn.items[0].itemName as string;
    const busy = await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 1, receivedQty: 1 }]));
    expect(busy.body.message).toBe(`"Process Cyan": only 0 Kg can still be received (ordered 5, accepted so far 0, in other open GRNs 5 (${grn.grnNumber})).`);

    // The GRN list and the Quality Check list (its filter)
    const draftList = await call('get', `/grn?filter=${encodeURIComponent(JSON.stringify({ $and: [{ grnStatus: { $in: ['draft'] } }] }))}`, 'sunil');
    expect(draftList.body.data.data.map((r: { _id: string }) => r._id)).toEqual([grn._id]);
    expect(draftList.body.data.data[0]).toMatchObject({ grnNumber: grn.grnNumber, purchaseOrder: { poNumber: po.number }, items: [{ batchNumber: 'MILL-1', receivedQty: 3000 }, { receivedQty: 5 }] });
    const qcView = await call('get', `/grn?filter=${encodeURIComponent(JSON.stringify({ $and: [{ grnStatus: { $in: ['qc_passed', 'qc_failed'] } }] }))}`, 'sunil');
    expect(qcView.body.data).toMatchObject({ data: [], pagination: { total: 0 } });

    const sent = await call('post', `/grn/${grn._id}/submit-qc`, 'sunil');
    expect(sent.status).toBe(200);
    expect(sent.body.data).toMatchObject({ grnStatus: 'pending_qc', qcSubmittedBy: { name: 'sunil' } });
    const inQc = await call('get', `/grn?filter=${encodeURIComponent(JSON.stringify({ $and: [{ grnStatus: { $in: ['pending_qc'] } }, { qcSubmittedAt: { $ne: null } }] }))}`, 'qadir');
    expect(inQc.body.data.pagination.total).toBe(1);

    // The receiver is not the inspector; accepted + rejected = received; a rejection needs its reason
    const own = await call('post', `/grn/${grn._id}/complete-qc`, 'sunil', { items: [{ itemIndex: 0, acceptedQty: 3000, rejectedQty: 0 }, { itemIndex: 1, acceptedQty: 5, rejectedQty: 0 }] });
    expect(own.status).toBe(403);
    expect(own.body.message).toBe(`You received ${grn.grnNumber}: only a role with 'QC own receipt' may record its quality check (the receiver is not the inspector). Ask a QC inspector, or log in as one.`);
    const sum = await call('post', `/grn/${grn._id}/complete-qc`, 'qadir', { items: [{ itemIndex: 0, acceptedQty: 2900, rejectedQty: 50, rejectionReasonCode: 'physical_damage' }, { itemIndex: 1, acceptedQty: 5, rejectedQty: 0 }] });
    expect(sum.status).toBe(400);
    expect(sum.body.message).toBe(`"${paper}": accepted (2900) + rejected (50) must equal received (3000)`);
    const reason = await call('post', `/grn/${grn._id}/complete-qc`, 'qadir', { items: [{ itemIndex: 0, acceptedQty: 2900, rejectedQty: 100 }, { itemIndex: 1, acceptedQty: 5, rejectedQty: 0 }] });
    expect(reason.body.message).toBe(`"${paper}": choose the rejection reason`);

    const done = await call('post', `/grn/${grn._id}/complete-qc`, 'qadir', {
      items: [{ itemIndex: 0, acceptedQty: 2900, rejectedQty: 100, rejectionReasonCode: 'physical_damage' }, { itemIndex: 1, acceptedQty: 5, rejectedQty: 0 }], qualityCheckNotes: 'edges torn',
    });
    expect(done.status).toBe(200);
    const pr = done.body.data.purchaseReturn;
    expect(pr.returnNumber).toMatch(/^PR-/);
    expect(done.body.message).toBe(`${grn.grnNumber} completed: 2,905 accepted added to stock; 100 rejected: purchase return ${pr.returnNumber} created.`);
    expect(done.body.data).toMatchObject({ grnStatus: 'posted', docstatus: 1, posted: true, postedToInventory: true, qualityCheckedBy: { name: 'qadir' }, qualityCheckNotes: 'edges torn' });
    expect(done.body.data.items[0]).toMatchObject({ acceptedQty: 2900, rejectedQty: 100, qcStatus: 'partial', rejectionReasonCode: 'physical_damage' });
    expect(done.body.data.stockValue.total).toBeGreaterThan(0);
    expect(done.body.data.afterQc.summary).toContain(`100 Sheets to be returned (${pr.returnNumber} not sent yet)`);
    expect(done.body.data.afterQc.lines[0]).toMatchObject({ index: 0, inStockQty: 2900, open: true });

    // Post: the QC posted it already (the inspector holds grn_post): never twice; no reset once posted; counts; the activity
    expect((await call('post', `/grn/${grn._id}/post`, 'mohan')).status).toBe(403);
    const post = await call('post', `/grn/${grn._id}/post`, 'sunil');
    expect(post.status).toBe(400);
    expect(post.body.message).toBe(`${grn.grnNumber} is already completed and its goods are in stock`);
    expect((await call('post', `/grn/${grn._id}/reset-qc`, 'qadir')).body.message).toBe('Cannot reset QC for GRN that is already posted to inventory');
    const counts = (await call('get', '/grn/counts', 'sunil')).body.data;
    expect(counts.byStatus).toEqual({ draft: 0, pending_qc: 0, qc_passed: 0, qc_failed: 0, posted: 1, cancelled: 0 });
    expect(counts.sentToQc.posted).toBe(1);
    const activity = (await call('get', `/activity/grn/${grn._id}`, 'sunil')).body.data;
    expect(activity.docId).toBe(grn._id);
    const texts = activity.entries.map((e: { actor: { name: string }; text: string }) => `${e.actor?.name}: ${e.text}`);
    expect(texts).toContain('sunil: submitted this for quality check');
    expect(texts.some((t: string) => t.startsWith('qadir: completed the quality check: 2905 accepted, 100 rejected'))).toBe(true);
  });

  test('a Ream line is checked in Ream and recorded in Sheets; a GRN cancelled before its QC; a draft deleted from the list', async () => {
    const { po } = await s.sentPo('mumbai');
    const first = (await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 0, receivedQty: 2 }]))).body.data;
    await call('post', `/grn/${first._id}/submit-qc`, 'sunil');
    const short = await call('post', `/grn/${first._id}/cancel`, 'sunil', { reason: '' });
    expect(short.status).toBe(400);
    const cancelled = await call('post', `/grn/${first._id}/cancel`, 'sunil', { reason: 'booked on the wrong PO' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data).toMatchObject({ grnStatus: 'cancelled', docstatus: 2 });
    expect(cancelled.body.data.remarks).toContain('Cancelled: booked on the wrong PO');

    const grn = (await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 0, receivedQty: 4 }]))).body.data;
    expect(grn.items[0]).toMatchObject({ unit: 'Ream', receivedQty: 4, conversionFactor: 500, rate: 4500 });
    await call('post', `/grn/${grn._id}/submit-qc`, 'sunil');
    const done = await call('post', `/grn/${grn._id}/complete-qc`, 'qadir', { items: [{ itemIndex: 0, acceptedQty: 3.5, rejectedQty: 0.5, rejectionReasonCode: 'physical_damage' }] });
    expect(done.status).toBe(200);
    expect(done.body.data.items[0]).toMatchObject({ acceptedQty: 3.5, rejectedQty: 0.5 });
    const pr = (await call('get', `/purchase-return/${done.body.data.purchaseReturn._id}`, 'mohan')).body.data;
    expect(pr.items[0]).toMatchObject({ rejectedQty: 250, returnQty: 250, unit: 'Sheets', rate: 9, amount: 2250 });

    const draft = (await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 0, receivedQty: 1 }]))).body.data;
    expect((await call('delete', `/grn/${grn._id}?reason=wrong`, 'sunil')).body.message).toMatch(/^Only a draft GRN can be deleted\. .* is posted and its goods are in stock\.$/);
    const gone = await call('delete', `/grn/${draft._id}?reason=typed twice`, 'sunil');
    expect(gone.body).toMatchObject({ status: true, message: 'GRN deleted successfully', data: { grnStatus: 'cancelled' } });
    expect((await call('get', '/grn/ffffffffffffffffffffffff', 'sunil')).status).toBe(404);
  });
});

describe('paper bought by weight, its sheets counted (catch weight, owner 2026-11-03)', () => {
  test('the GRN form sends the sheets counted: expected by the weight, counted, the difference; at QC the stock takes the count at the weight\'s value', async () => {
    const { po } = await s.sentPo('mumbai');
    const far = await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 0, receivedQty: 6, countedStockQty: 2000 }]));
    expect([far.status, far.body.message]).toEqual([400, 'Line 1: 2000 Sheets counted is 33.3% off the 3000 Sheets the weight gives (10% allowed): check the count']);
    const grn = (await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 0, receivedQty: 6, countedStockQty: '2970' }]))).body.data;
    expect(grn.items[0]).toMatchObject({ unit: 'Ream', receivedQty: 6, expectedStockQty: 3000, countedStockQty: 2970, countDifference: -30 });
    await call('post', `/grn/${grn._id}/submit-qc`, 'sunil');
    const done = (await call('post', `/grn/${grn._id}/complete-qc`, 'qadir', { items: [{ itemIndex: 0, acceptedQty: 6, rejectedQty: 0 }] })).body.data;
    // The PO's 6 Ream received; in stock 2970 sheets worth the 6 Ream's 27000
    expect(done.items[0]).toMatchObject({ acceptedQty: 6, countedStockQty: 2970 });
    expect(done.stockValue).toMatchObject({ lines: [{ unit: 'Sheets', quantity: 2970, rate: 9.0909, value: 27000 }], total: 27000 });
    // Not counted: the weight's figure stands
    const plain = (await call('get', `/grn/${(await call('post', '/grn', 'sunil', grnBody((await s.sentPo('mumbai')).po.id, [{ poItemIndex: 0, receivedQty: 1 }]))).body.data._id}`, 'sunil')).body.data;
    expect(plain.items[0]).toMatchObject({ expectedStockQty: 500, countedStockQty: null, countDifference: null });
  });
});

describe('Purchase return and debit note', () => {
  test('review, sent by hand, debit note decision, goods sent back, debit note settled: the return closes', async () => {
    const { po } = await s.sentPo('local');
    const grn = (await call('post', '/grn', 'sunil', grnBody(po.id, [{ poItemIndex: 0, receivedQty: 3000 }, { poItemIndex: 1, receivedQty: 5 }]))).body.data;
    await call('post', `/grn/${grn._id}/submit-qc`, 'sunil');
    const qc = (await call('post', `/grn/${grn._id}/complete-qc`, 'qadir', { items: [{ itemIndex: 0, acceptedQty: 2900, rejectedQty: 100, rejectionReasonCode: 'physical_damage' }, { itemIndex: 1, acceptedQty: 5, rejectedQty: 0 }] })).body.data;
    const prId = qc.purchaseReturn._id;
    expect(prId).toMatch(HEX);

    const list = (await call('get', '/purchase-return', 'mohan')).body.data;
    expect(list.data[0]).toMatchObject({ _id: prId, returnStatus: 'draft', grn: { grnNumber: grn.grnNumber }, items: [{ unit: 'Sheets', returnQty: 100 }] });
    expect((await call('get', '/purchase-return/counts', 'mohan')).body.data.byStatus).toMatchObject({ draft: 1, sent_to_vendor: 0, closed: 0 });
    let full = (await call('get', `/purchase-return/${prId}/full`, 'mohan')).body.data;
    expect(full).toMatchObject({ returnStatus: 'draft', grn: { grnNumber: grn.grnNumber }, purchaseOrder: { poNumber: po.number }, decision: null });
    expect(full.items[0]).toMatchObject({ rejectedQty: 100, returnQty: 100, keptQty: 0, unit: 'Sheets', rejectionReasonCode: 'physical_damage' });
    expect(full.proposedRecoveredCharges.freight).toBeGreaterThan(0);

    const reviewed = await call('post', `/purchase-return/${prId}/review`, 'mohan', { note: 'edges usable for small jobs', lines: [{ lineId: full.items[0]._id, keep: 20 }] });
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.message).toBe('Reviewed');
    expect(reviewed.body.data.items[0]).toMatchObject({ keptQty: 20, returnQty: 80 });
    expect((await call('get', `/purchase-return/${prId}/supplier-link`, 'mohan')).status).toBe(400);

    const sent = await call('post', `/purchase-return/${prId}/send-to-vendor`, 'mohan', { sendVia: 'manual' });
    expect(sent.status).toBe(200);
    expect(sent.body.data.returnStatus).toBe('sent_to_vendor');
    full = (await call('get', `/purchase-return/${prId}/full`, 'mohan')).body.data;
    // Freight changed from the PO's share on the screen: the dialog's Remarks are the reason (the UAT copy, 2026-11-04:
    // the screen has no other box, so any other amount was refused for a field it can't fill)
    const freight = full.proposedRecoveredCharges.freight + 100;
    const noWhy = await call('post', `/purchase-return/${prId}/decision`, 'mohan', { type: 'debit_note', recoveredCharges: { freight, unloading: 0 } });
    expect([noWhy.status, noWhy.body.message]).toEqual([400, expect.stringContaining('say why in Remarks, at least 5 characters')]);
    const decided = await call('post', `/purchase-return/${prId}/decision`, 'mohan', { type: 'debit_note', remarks: 'we also paid loading for the rejected sheets', recoveredCharges: { freight, unloading: 0 } });
    expect(decided.status).toBe(200);
    expect((await owner.query(`select charges_proposed::float as p, charges_reason as r from debit_notes`)).rows).toEqual([{ p: full.proposedRecoveredCharges.freight, r: 'we also paid loading for the rejected sheets' }]);
    expect(decided.body.data).toMatchObject({ returnStatus: 'debit_note_raised', decision: { type: 'debit_note' }, debitNote: { debitNoteStatus: 'accepted' } });
    expect(decided.body.message).toMatch(/^Debit note DN-\S+ raised for ₹[\d,.]+; urgent MR-\S+ created to buy elsewhere\.$/);
    // The re-order MR knows what it buys again (the RFQ form's earlier-RFQ panel and its sourcing): the purchase return,
    // its debit note and the PO that failed, with that PO's supplier
    // The purchase return names the re-order MR it made (the one in its message), not the MR the goods were first bought for
    expect(decided.body.data.urgentRequisition).toMatchObject({ requisitionNo: /urgent (MR-\S+) created/.exec(decided.body.message)?.[1] });
    const reorderId = decided.body.data.urgentRequisition._id;
    const failedPo = { _id: legacyId(po.id), poNumber: po.number, supplierName: 'Gujarat Board House', supplier: legacyId(s.t.local) };
    const sourcing = (await call('get', `/material-requisition/${reorderId}/shortfall-sourcing`, 'nita')).body.data;
    expect(sourcing).toMatchObject({ applies: true, returnNumber: full.returnNumber, debitNoteNumber: decided.body.data.debitNote.debitNoteNumber, failedPo, excludedSuppliers: [legacyId(s.t.local)] });
    const earlier = (await call('get', `/material-requisition/${reorderId}/earlier-rfq`, 'nita')).body.data;
    expect(earlier.why).toMatchObject({ kind: 'debit_note', failedPo, purchaseReturn: { _id: prId, returnNumber: full.returnNumber, grn: { grnNumber: grn.grnNumber } } });
    const back = await call('post', `/purchase-return/${prId}/goods-returned`, 'mohan', { dispatchDate: today(), dispatchChallanNo: 'DC-1', vehicleNumber: 'GJ01AB1234' });
    expect(back.body).toMatchObject({ message: 'Goods sent back recorded', data: { dispatchChallanNo: 'DC-1', vehicleNumber: 'GJ01AB1234' } });

    const dnId = decided.body.data.debitNote._id;
    const notes = (await call('get', '/debit-note', 'mohan')).body.data;
    expect(notes.data[0]).toMatchObject({ _id: dnId, debitNoteStatus: 'accepted', purchaseReturn: { returnNumber: full.returnNumber } });
    const dn = (await call('get', `/debit-note/${dnId}`, 'mohan')).body.data;
    expect(dn.items.find((l: { kind: string }) => l.kind === 'goods')).toMatchObject({ quantity: 80, unit: 'Sheets' });
    expect((await call('post', `/debit-note/${dnId}/send`, 'mohan')).status).toBe(400);
    const part = await call('post', `/debit-note/${dnId}/settle`, 'mohan', { settledAmount: 1, settledAgainst: 'CN-9' });
    expect(part.status).toBe(400);
    expect(part.body.message).toContain('part settlements are not on the platform yet');
    const settled = await call('post', `/debit-note/${dnId}/settle`, 'mohan', { settledAmount: dn.totalAmount, settledAgainst: 'CN-9', settlementRemarks: 'adjusted in the next bill' });
    expect(settled.body).toMatchObject({ message: 'Settlement recorded', data: { debitNoteStatus: 'settled', settledAgainst: 'CN-9', settledAmount: dn.totalAmount } });
    expect((await call('get', '/debit-note/counts', 'mohan')).body.data.byStatus).toMatchObject({ accepted: 0, settled: 1 });
    expect((await call('get', `/purchase-return/${prId}/full`, 'mohan')).body.data.returnStatus).toBe('closed');
    const prActivity = (await call('get', `/activity/pr/${prId}`, 'mohan')).body.data.entries.map((e: { text: string }) => e.text);
    expect(prActivity).toEqual(expect.arrayContaining(['created this from the quality check', 'reviewed the rejected goods', 'marked this as sent', "recorded the supplier's choice: debit note"]));
    expect((await call('get', `/activity/debitNote/${dnId}`, 'mohan')).body.data.entries.map((e: { text: string }) => e.text)).toContain('recorded this as settled');
  });
});

describe('Gate entries (S5b)', () => {
  test('recorded with a PO as the current form sends it; listed, counted, read; its GRN takes it (gateEntry on the GRN); a second GRN refused in the current words', async () => {
    expect((await call('get', '/gate-entries/counts', 'sunil')).body.data).toEqual({ total: 0, byStatus: { open: 0, received: 0, returned: 0, cancelled: 0 } });
    expect((await call('get', '/gate-entries/aaaaaaaaaaaaaaaaaaaaaaaa', 'sunil')).status).toBe(404);
    expect((await call('post', '/gate-entries', 'sunil', { vehicleNumber: 'GJ01', items: [{ itemName: 'Glue', challanQty: 1 }] })).body.message).toBe('Say who the delivery is from (supplier, or the name on the challan)');
    const { po } = await s.sentPo('mumbai');
    const poId = L(po.id);
    const lineId = L(po.lines[0].id);
    const made = await call('post', '/gate-entries', 'sunil', { purchaseOrder: poId, vehicleNumber: 'GJ01ONE01', challanNumber: 'OO-1', items: [{ poItemId: lineId, challanQty: 6 }] });
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ entryStatus: 'open', unordered: false, vehicleNumber: 'GJ01ONE01', purchaseOrder: { _id: poId }, supplier: { supplierName: 'Shree Paper Mart' } });
    expect(made.body.data.items[0]).toMatchObject({ poItemId: lineId, challanQty: 3000, unit: 'Sheets' });
    const list = (await call('get', '/gate-entries?entryStatus=open&limit=100', 'sunil')).body.data;
    expect(list.data.map((e: { gateEntryNumber: string }) => e.gateEntryNumber)).toEqual([made.body.data.gateEntryNumber]);
    expect(list.pagination).toMatchObject({ total: 1, pages: 1 });
    const body = { purchaseOrder: poId, gateEntry: made.body.data._id, receiptDate: inDays(0), items: [{ poItemIndex: 0, receivedQty: 6, storageLocation: L(s.t.store) }] };
    const grn = await call('post', '/grn', 'sunil', body);
    expect(grn.status).toBe(201);
    expect(grn.body.data).toMatchObject({ challanNumber: 'OO-1', gateEntry: { gateEntryNumber: made.body.data.gateEntryNumber, entryStatus: 'received' } });
    const again = await call('post', '/grn', 'sunil', body);
    expect(again.status).toBe(400);
    expect(again.body.message).toBe(`${made.body.data.gateEntryNumber} is received; a GRN cannot be made from it.`);
    const activity = (await call('get', `/activity/gateEntry/${made.body.data._id}`, 'sunil')).body.data;
    expect(activity.entries.map((e: { text: string }) => e.text)).toEqual(expect.arrayContaining(['created this', 'received this (GRN)']));
  });
});
