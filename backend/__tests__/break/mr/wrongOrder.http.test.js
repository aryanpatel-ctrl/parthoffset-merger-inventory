/**
 * BREAK 1: actions in the wrong order. Every refused call must leave the MR exactly as it was (same status, same
 * review history length, same line flags), and nothing may answer 5xx.
 */
const db = require('../../helpers/db');
const { build, MR, day, idOf, models } = require('./setup');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(5 * 60 * 1000);

let h;
beforeAll(async () => { h = await build(); });

const snap = async (mr) => {
  const d = await h.raw(mr);
  return { mrStatus: d.mrStatus, docstatus: d.docstatus, history: (d.reviewHistory || []).length, items: d.items.map((l) => ({ q: l.quantity, dec: l.review?.decision || null, p: !!l.rfqSendPending })) };
};
const refused = (res, label) => {
  expect({ label, status: res.status }).toEqual({ label, status: expect.any(Number) });
  expect({ label, refused: res.status >= 400 && res.status < 500 }).toEqual({ label, refused: true });
};

describe('wrong order on a draft', () => {
  test('a draft: approve, reject, review-lines, edit decisions, send, undo, send back, rejected-lines, close, reopen, amend, cancel-with-nothing: all refused (4xx), nothing changes', async () => {
    const mr = await h.draftMr([['Draft glue', 5], ['Draft tape', 3]]);
    const before = await snap(mr);
    const id = idOf(mr);
    const lid = h.lineId(mr, 'Draft glue');
    const calls = {
      approve: () => h.B.post(`${MR}/${id}/approve`, { comment: 'looks fine' }),
      reject: () => h.B.post(`${MR}/${id}/reject`, { reason: 'not needed at all now' }),
      reviewLines: () => h.decide(mr, { 'Draft glue': { decision: 'approved' }, 'Draft tape': { decision: 'approved' } }),
      editDecisions: () => h.editDecide(mr, { 'Draft glue': { decision: 'hold', reason: 'wait for the budget' } }),
      sendForRfq: () => h.sendFor(mr),
      sendForRfqLine: () => h.sendFor(mr, ['Draft glue']),
      undoSend: () => h.undoSend(mr, ['Draft glue']),
      sendBack: () => h.sendBack(mr, ['Draft glue']),
      rejectedLines: () => h.R.post(`${MR}/${id}/rejected-lines`, { lines: [{ lineId: lid, action: 'resubmit', quantity: 4 }] }),
      close: () => h.R.post(`${MR}/${id}/close`, { reason: 'not needed any more' }),
      reopen: () => h.R.post(`${MR}/${id}/reopen`),
      amend: () => h.R.post(`${MR}/${id}/amend`),
      substitute: () => h.B.post(`${MR}/${id}/substitute`, { lineId: lid, quantity: 1, reason: 'other brand ok', substitute: { itemName: 'Other glue' } }),
    };
    for (const [label, call] of Object.entries(calls)) {
      // eslint-disable-next-line no-await-in-loop
      refused(await call(), label);
      // eslint-disable-next-line no-await-in-loop
      expect({ label, after: await snap(mr) }).toEqual({ label, after: before });
    }
    await h.check('draft wrong order', mr);
  });

  test('submit twice (one after the other): the second is refused; no extra history entry', async () => {
    const mr = await h.draftMr([['Twice glue', 2]]);
    expect((await h.submit(mr)).status).toBe(200);
    const s = await snap(mr);
    refused(await h.submit(mr), 'second submit');
    expect(await snap(mr)).toEqual(s);
  });
});

describe('wrong order after submit', () => {
  test('pending MR: edit (items / remarks / date) refused; send-for-rfq, undo, send back, edit decisions, rejected-lines, close, reopen, amend refused', async () => {
    const mr = await h.submittedMr([['Pend ink', 4], ['Pend gum', 6]]);
    const before = await snap(mr);
    const id = idOf(mr);
    const calls = {
      editItems: () => h.R.put(`${MR}/${id}`, { items: [{ itemType: 'other', itemName: 'Pend ink', quantity: 40, unit: 'Pcs' }] }),
      editRemarks: () => h.R.put(`${MR}/${id}`, { remarks: 'late change' }),
      editDate: () => h.R.put(`${MR}/${id}`, { requiredDate: day(30) }),
      sendForRfq: () => h.sendFor(mr),
      undoSend: () => h.undoSend(mr, ['Pend ink']),
      sendBack: () => h.sendBack(mr, ['Pend ink']),
      editDecisions: () => h.editDecide(mr, { 'Pend ink': { decision: 'approved' } }),
      rejectedLines: () => h.rejectedLines(mr, { 'Pend ink': { action: 'accept' } }),
      close: () => h.R.post(`${MR}/${id}/close`, { reason: 'not needed any more' }),
      reopen: () => h.R.post(`${MR}/${id}/reopen`),
      amend: () => h.R.post(`${MR}/${id}/amend`),
      partialReview: () => h.decide(mr, { 'Pend ink': { decision: 'approved' } }),
    };
    for (const [label, call] of Object.entries(calls)) {
      // eslint-disable-next-line no-await-in-loop
      refused(await call(), label);
      // eslint-disable-next-line no-await-in-loop
      expect({ label, after: await snap(mr) }).toEqual({ label, after: before });
    }
    await h.check('pending wrong order', mr);
  });

  test('an RFQ cannot be raised for a pending MR, a held line or an approved-but-unsent line', async () => {
    const mr = await h.submittedMr([['Rfq early a', 5], ['Rfq early b', 5]]);
    refused(await h.rfqFor(mr, 'Rfq early a', 5), 'rfq on pending MR');
    expect((await h.decide(mr, { 'Rfq early a': { decision: 'hold' }, 'Rfq early b': { decision: 'approved' } })).status).toBe(200);
    refused(await h.rfqFor(mr, 'Rfq early a', 5), 'rfq on held line');
    refused(await h.rfqFor(mr, 'Rfq early b', 5), 'rfq on approved but unsent line');
    expect((await h.sendFor(mr, ['Rfq early b'])).status).toBe(200);
    expect((await h.rfqFor(mr, 'Rfq early b', 5)).status).toBe(201);
    await h.check('rfq gating', mr);
  });

  test('approved MR: legacy approve / reject again refused; first-review review-lines refused for decided lines; items frozen; remarks allowed', async () => {
    const mr = await h.submittedMr([['Appr x', 5], ['Appr y', 5]]);
    expect((await h.decide(mr, { 'Appr x': { decision: 'approved' }, 'Appr y': { decision: 'approved' } })).status).toBe(200);
    const before = await snap(mr);
    refused(await h.B.post(`${MR}/${idOf(mr)}/approve`, { comment: 'again please' }), 'approve again');
    refused(await h.B.post(`${MR}/${idOf(mr)}/reject`, { reason: 'changed my mind on it' }), 'reject approved');
    refused(await h.decide(mr, { 'Appr x': { decision: 'rejected', reason: 'changed my mind' } }), 'review-lines decided line');
    refused(await h.R.put(`${MR}/${idOf(mr)}`, { items: [{ itemType: 'other', itemName: 'Appr x', quantity: 50, unit: 'Pcs' }, { itemType: 'other', itemName: 'Appr y', quantity: 5, unit: 'Pcs' }] }), 'edit items after approval');
    refused(await h.R.post(`${MR}/${idOf(mr)}/submit`), 'submit approved');
    refused(await h.R.delete(`${MR}/${idOf(mr)}`), 'delete approved');
    expect(await snap(mr)).toEqual(before);
    expect((await h.R.put(`${MR}/${idOf(mr)}`, { remarks: 'deliver to store 2' })).status).toBe(200);
    await h.check('approved wrong order', mr);
  });

  test('undo-send / send-back of a line that was never sent, and of a rejected line: refused', async () => {
    const mr = await h.submittedMr([['Unsent a', 5], ['Unsent b', 5]]);
    expect((await h.decide(mr, { 'Unsent a': { decision: 'approved' }, 'Unsent b': { decision: 'rejected', reason: 'not this month' } })).status).toBe(200);
    const before = await snap(mr);
    refused(await h.undoSend(mr, ['Unsent a']), 'undo unsent');
    refused(await h.sendBack(mr, ['Unsent a']), 'send back unsent');
    refused(await h.undoSend(mr, ['Unsent b']), 'undo rejected');
    refused(await h.sendBack(mr, ['Unsent b']), 'send back rejected');
    refused(await h.sendFor(mr, ['Unsent b']), 'send rejected line');
    expect(await snap(mr)).toEqual(before);
    await h.check('unsent', mr);
  });

  test('rejected-lines: resubmit / accept a line that is not rejected refused; accept twice refused; resubmit after accept refused', async () => {
    const mr = await h.submittedMr([['Rl ok', 5], ['Rl no', 5]]);
    expect((await h.decide(mr, { 'Rl ok': { decision: 'approved' }, 'Rl no': { decision: 'rejected', reason: 'wrong size given' } })).status).toBe(200);
    refused(await h.rejectedLines(mr, { 'Rl ok': { action: 'resubmit', quantity: 3 } }), 'resubmit approved line');
    refused(await h.rejectedLines(mr, { 'Rl ok': { action: 'accept' } }), 'accept approved line');
    expect((await h.rejectedLines(mr, { 'Rl no': { action: 'accept' } })).status).toBe(200);
    const s = await snap(mr);
    refused(await h.rejectedLines(mr, { 'Rl no': { action: 'accept' } }), 'accept twice');
    refused(await h.rejectedLines(mr, { 'Rl no': { action: 'resubmit', quantity: 2 } }), 'resubmit after accept');
    refused(await h.rejectedLines(mr, { 'Rl no': { action: 'delete' } }), 'unknown action');
    expect(await snap(mr)).toEqual(s);
    await h.check('rejected lines wrong order', mr);
  });
});

describe('wrong order at the end of life', () => {
  test('cancelled MR: every action refused (incl. review-lines, submit, edit, cancel again, close, reopen); amend works once', async () => {
    const mr = await h.submittedMr([['Canc a', 5]]);
    expect((await h.R.post(`${MR}/${idOf(mr)}/cancel`, { reason: 'job dropped by client' })).status).toBe(200);
    const before = await snap(mr);
    const id = idOf(mr);
    const calls = {
      review: () => h.decide(mr, { 'Canc a': { decision: 'approved' } }),
      approve: () => h.B.post(`${MR}/${id}/approve`, { comment: 'fine' }),
      reject: () => h.B.post(`${MR}/${id}/reject`, { reason: 'not needed at all now' }),
      submit: () => h.submit(mr),
      edit: () => h.R.put(`${MR}/${id}`, { remarks: 'x' }),
      cancel: () => h.R.post(`${MR}/${id}/cancel`, { reason: 'again and again' }),
      close: () => h.R.post(`${MR}/${id}/close`, { reason: 'not needed any more' }),
      reopen: () => h.R.post(`${MR}/${id}/reopen`),
      send: () => h.sendFor(mr),
      del: () => h.R.delete(`${MR}/${id}`),
    };
    for (const [label, call] of Object.entries(calls)) {
      // eslint-disable-next-line no-await-in-loop
      refused(await call(), label);
      // eslint-disable-next-line no-await-in-loop
      expect({ label, after: await snap(mr) }).toEqual({ label, after: before });
    }
    expect((await h.R.post(`${MR}/${id}/amend`)).status).toBe(201);
    refused(await h.R.post(`${MR}/${id}/amend`), 'amend twice');
    await h.check('cancelled', mr);
  });

  test('amend of an approved (not cancelled) MR is refused by the server', async () => {
    const mr = await h.approvedSent([['Amend live', 5]]);
    const before = await snap(mr);
    refused(await h.R.post(`${MR}/${idOf(mr)}/amend`), 'amend approved');
    expect(await snap(mr)).toEqual(before);
    expect(await models.MaterialRequisition.countDocuments({ amendedFrom: idOf(mr) })).toBe(0);
  });

  test('closed MR: review-lines, edit decisions, send, send back, undo, close again, cancel refused; reopen works once; reopen non-closed refused', async () => {
    const mr = await h.submittedMr([['Close a', 5], ['Close b', 5]]);
    expect((await h.decide(mr, { 'Close a': { decision: 'approved' }, 'Close b': { decision: 'hold' } })).status).toBe(200);
    refused(await h.R.post(`${MR}/${idOf(mr)}/reopen`), 'reopen approved (not closed)');
    expect((await h.R.post(`${MR}/${idOf(mr)}/close`, { reason: 'job finished early' })).status).toBe(200);
    const before = await snap(mr);
    const calls = {
      release: () => h.decide(mr, { 'Close b': { decision: 'approved' } }),
      edit: () => h.editDecide(mr, { 'Close a': { decision: 'rejected', reason: 'not needed now' } }),
      send: () => h.sendFor(mr),
      sendBack: () => h.sendBack(mr, ['Close a']),
      undo: () => h.undoSend(mr, ['Close a']),
      closeAgain: () => h.R.post(`${MR}/${idOf(mr)}/close`, { reason: 'closing it again' }),
      cancel: () => h.R.post(`${MR}/${idOf(mr)}/cancel`, { reason: 'cancel the closed one' }),
      rfq: () => h.rfqFor(mr, 'Close a', 5),
    };
    for (const [label, call] of Object.entries(calls)) {
      // eslint-disable-next-line no-await-in-loop
      refused(await call(), label);
      // eslint-disable-next-line no-await-in-loop
      expect({ label, after: await snap(mr) }).toEqual({ label, after: before });
    }
    expect((await h.R.post(`${MR}/${idOf(mr)}/reopen`)).status).toBe(200);
    refused(await h.R.post(`${MR}/${idOf(mr)}/reopen`), 'reopen twice');
    expect((await h.raw(mr)).mrStatus).toBe('approved');
    await h.check('closed then reopened', mr);
  });

  test('rejected MR (whole): cancel refused, review refused, send refused; edit + submit works', async () => {
    const mr = await h.submittedMr([['Rej whole', 5]]);
    expect((await h.B.post(`${MR}/${idOf(mr)}/reject`, { reason: 'please split into two MRs' })).status).toBe(200);
    refused(await h.R.post(`${MR}/${idOf(mr)}/cancel`, { reason: 'just cancel it' }), 'cancel rejected');
    refused(await h.decide(mr, { 'Rej whole': { decision: 'approved' } }), 'review rejected');
    refused(await h.sendFor(mr), 'send rejected');
    refused(await h.B.post(`${MR}/${idOf(mr)}/reject`, { reason: 'reject it a second time' }), 'reject twice');
    expect((await h.R.put(`${MR}/${idOf(mr)}`, { items: [{ itemType: 'other', itemName: 'Rej whole', quantity: 3, unit: 'Pcs' }] })).status).toBe(200);
    expect((await h.submit(mr)).status).toBe(200);
    expect((await h.raw(mr)).mrStatus).toBe('pending_approval');
    await h.check('rejected resubmitted', mr);
  });
});
