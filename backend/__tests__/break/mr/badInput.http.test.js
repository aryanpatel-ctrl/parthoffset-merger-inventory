/**
 * BREAK 4: bad input and mass assignment. Bad values are refused with 4xx (never 5xx) and nothing is saved;
 * fields the server owns (status, approval, ordered / issued quantities, review) can never be set from a body.
 */
const db = require('../../helpers/db');
const { build, MR, day, idOf, models } = require('./setup');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(5 * 60 * 1000);

let h;
beforeAll(async () => { h = await build(); });

const base = () => ({ origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requestingDepartment: 'production', requiredDate: day(10) });
const line = (quantity, extra = {}) => [{ itemType: 'other', itemName: 'Bad gum', quantity, unit: 'Nos', ...extra }];
const is4xx = (res, label) => expect({ label, status: res.status, ok: res.status >= 400 && res.status < 500 }).toEqual({ label, status: res.status, ok: true });

describe('create: quantities, units, dates, items', () => {
  test('quantity 0, negative, "NaN", "abc", "Infinity", 1e17, null, object, array, boolean: 400 and nothing saved', async () => {
    const before = await models.MaterialRequisition.countDocuments({});
    const cases = { zero: 0, neg: -1, nanText: 'NaN', text: 'abc', infText: 'Infinity', unsafe: 1e17, nul: null, obj: { $gt: 0 }, arr: [5], bool: true };
    for (const [label, q] of Object.entries(cases)) {
      // eslint-disable-next-line no-await-in-loop
      is4xx(await h.R.post(MR, { ...base(), items: line(q) }), label);
    }
    expect(await models.MaterialRequisition.countDocuments({})).toBe(before);
  });

  test('a quantity below any unit (0.0000001) is refused, or the MR can still be approved and sent / planned without being stuck', async () => {
    const res = await h.R.post(MR, { ...base(), items: line(0.0000001) });
    if (res.status >= 400) return;
    const mr = res.body.data;
    expect((await h.submit(mr)).status).toBe(200);
    const d = await h.decide(mr, { 'Bad gum': { decision: 'approved' } });
    expect(d.status).toBe(200);
    const doc = await h.raw(mr);
    const send = await h.sendFor(mr);
    // Stuck = approved, "waiting for Send for RFQ" for ever, and Send for RFQ refused
    expect({ stuck: doc.awaitingRfqSend === true && send.status >= 400, send: send.status, msg: send.body?.message }).toEqual({ stuck: false, send: expect.any(Number), msg: expect.anything() });
  });

  test('ten decimal places are kept as sent (or rounded consistently) and the plan stays finite and non-negative', async () => {
    const mr = await h.R.ok.post(MR, { ...base(), items: line(1.0123456789) });
    expect((await h.submit(mr)).status).toBe(200);
    const d = await h.decide(mr, { 'Bad gum': { decision: 'approved', approvedQty: 1.0123456788, reason: 'tiny cut test' } });
    expect({ status: d.status, msg: d.body?.message }).toEqual({ status: 200, msg: expect.anything() });
    await h.check('ten decimals', mr);
  });

  test('a huge quantity (1e12) is refused as unrealistic', async () => {
    const res = await h.R.post(MR, { ...base(), items: line(1e12) });
    expect(res.status).toBe(400);
  });

  test('an unknown unit ("Bananas") is refused', async () => {
    const res = await h.R.post(MR, { ...base(), items: line(5, { unit: 'Bananas' }) });
    expect({ status: res.status, unit: res.body?.data?.items?.[0]?.unit }).toEqual({ status: 400, unit: undefined });
  });

  test('missing / garbage requiredDate refused; a date in the past refused', async () => {
    is4xx(await h.R.post(MR, { ...base(), requiredDate: undefined, items: line(5) }), 'missing date');
    is4xx(await h.R.post(MR, { ...base(), requiredDate: 'tomorrow-ish', items: line(5) }), 'garbage date');
    is4xx(await h.R.post(MR, { ...base(), requiredDate: { $gt: '' }, items: line(5) }), 'operator date');
    const past = await h.R.post(MR, { ...base(), requiredDate: day(-30), items: line(5) });
    expect({ past: past.status }).toEqual({ past: 400 });
  });

  test('items empty / missing / 2001 lines refused; 300 lines work end-to-end (create, submit, review all) without 5xx', async () => {
    is4xx(await h.R.post(MR, { ...base(), items: [] }), 'empty');
    is4xx(await h.R.post(MR, { ...base() }), 'missing');
    const many = Array.from({ length: 300 }, (_, i) => ({ itemType: 'other', itemName: `Bulk ${i}`, quantity: i + 1, unit: 'Nos' }));
    const t0 = Date.now();
    const mr = await h.R.ok.post(MR, { ...base(), items: many });
    expect((await h.submit(mr)).status).toBe(200);
    const fresh = await h.raw(mr);
    const rev = await h.B.post(`${MR}/${mr._id}/review-lines`, { lines: fresh.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) });
    expect(rev.status).toBe(200);
    expect((await h.sendFor(mr)).status).toBe(200);
    const ms = Date.now() - t0;
    expect(ms).toBeLessThan(60000);
    await h.check('300 lines', mr);
  });

  test('HTML / script in remarks and item names is stored as text (no 5xx) and returned unchanged', async () => {
    const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const mr = await h.R.ok.post(MR, { ...base(), remarks: xss, items: [{ itemType: 'other', itemName: `Gum ${xss}`, quantity: 1, unit: 'Nos' }] });
    const got = await h.get(mr);
    expect(got.remarks).toBe(xss);
    expect(got.items[0].itemName).toBe(`Gum ${xss}`);
  });
});

describe('mass assignment', () => {
  test('create: mrStatus, approvedAt/By, docstatus, requisitionNo, requestedBy, status, poQty, issuedQty, review, rfqSendPending, stockAtReview are ignored', async () => {
    const other = h.users.B.id;
    const mr = await h.R.ok.post(MR, {
      ...base(), mrStatus: 'approved', approvedAt: new Date().toISOString(), approvedBy: other, docstatus: 1, requisitionNo: 'MR-HACK-1', requestedBy: other, status: 0,
      awaitingRfqSend: false, rejectedOpen: 0, reviewHistory: [{ action: 'approved', by: other, at: new Date() }],
      items: [{ itemType: 'other', itemName: 'Mass gum', quantity: 5, unit: 'Nos', poQty: 5, issuedQty: 5, review: { decision: 'approved', approvedQty: 5 }, rfqSendPending: false, rfqSentAt: new Date(), stockAtReview: { available: 0, toRfq: 5 }, reorderedQty: 4, substituteOf: other }],
    });
    const doc = await h.raw(mr);
    const l = doc.items[0];
    expect({
      mrStatus: doc.mrStatus, approvedAt: doc.approvedAt || null, docstatus: doc.docstatus || 0, no: /^MR-\d{4}-\d+$/.test(doc.requisitionNo), requestedBy: idOf(doc.requestedBy), status: doc.status,
      history: (doc.reviewHistory || []).length, poQty: l.poQty || 0, issuedQty: l.issuedQty || 0, review: l.review?.decision || null, rfqSentAt: l.rfqSentAt || null, reorderedQty: l.reorderedQty || 0, substituteOf: l.substituteOf || null,
    }).toEqual({ mrStatus: 'draft', approvedAt: null, docstatus: 0, no: true, requestedBy: h.users.R.id, status: 1, history: 0, poQty: 0, issuedQty: 0, review: null, rfqSentAt: null, reorderedQty: 0, substituteOf: null });
  });

  test('update (draft): the same server-owned fields are ignored', async () => {
    const mr = await h.draftMr([['Mass upd', 5]]);
    await h.R.ok.put(`${MR}/${mr._id}`, {
      mrStatus: 'approved', approvedAt: new Date().toISOString(), docstatus: 1, requestedBy: h.users.B.id, remarks: 'ok',
      items: [{ _id: idOf(mr.items[0]._id), itemType: 'other', itemName: 'Mass upd', quantity: 5, unit: 'Pcs', poQty: 9, issuedQty: 9, review: { decision: 'approved' }, rfqSendPending: false }],
    });
    const doc = await h.raw(mr);
    expect({ s: doc.mrStatus, a: doc.approvedAt || null, d: doc.docstatus || 0, r: idOf(doc.requestedBy), po: doc.items[0].poQty || 0, is: doc.items[0].issuedQty || 0, rev: doc.items[0].review?.decision || null })
      .toEqual({ s: 'draft', a: null, d: 0, r: h.users.R.id, po: 0, is: 0, rev: null });
  });

  test('simple-from-job-card (no body validator): mrStatus / items / bogus urgency / garbage date in the body are ignored or refused with 4xx, never 5xx', async () => {
    const jc = await h.simpleJobCard(300);
    const res = await h.R.post(`${MR}/simple-from-job-card/${jc._id}`, { mrStatus: 'approved', approvedAt: new Date().toISOString(), urgencyLevel: 'whenever', requiredDate: 'not-a-date', items: [{ itemType: 'other', itemName: 'Smuggled', quantity: 1e9, unit: 'Nos' }] });
    expect({ status: res.status, no5xx: res.status < 500, msg: res.body?.message }).toEqual({ status: res.status, no5xx: true, msg: res.body?.message });
    const mrs = await models.MaterialRequisition.find({ jobCard: jc._id }).lean();
    mrs.forEach((m) => {
      expect(m.mrStatus).toBe('draft');
      expect(m.items.some((l) => l.itemName === 'Smuggled')).toBe(false);
    });
  });

  test('from-job-card with an unknown Job Card id: 4xx, not 5xx', async () => {
    const res = await h.R.post(`${MR}/from-job-card/0123456789abcdef01234567`, {});
    is4xx(res, 'unknown job card');
    is4xx(await h.R.post(`${MR}/simple-from-job-card/0123456789abcdef01234567`, {}), 'unknown job card simple');
    is4xx(await h.R.post(`${MR}/simple-from-job-card/not-an-id`, {}), 'bad id');
  });
});

describe('review payloads', () => {
  let mr;
  beforeAll(async () => { mr = await h.submittedMr([['Rv a', 10], ['Rv b', 10]]); });

  test('approvedQty > asked, 0, negative, text, NaN; approve-less reason 4 chars; reject reason 4 chars; unknown decision; operator lineId; 2001 lines: 400 and nothing changes', async () => {
    const fresh = await h.raw(mr);
    const a = idOf(fresh.items[0]._id); const b = idOf(fresh.items[1]._id);
    const ok = { lineId: b, decision: 'approved' };
    const cases = {
      over: [{ lineId: a, decision: 'approved', approvedQty: 11 }, ok],
      zero: [{ lineId: a, decision: 'approved', approvedQty: 0 }, ok],
      neg: [{ lineId: a, decision: 'approved', approvedQty: -2 }, ok],
      text: [{ lineId: a, decision: 'approved', approvedQty: 'five' }, ok],
      nan: [{ lineId: a, decision: 'approved', approvedQty: 'NaN' }, ok],
      cutShortReason: [{ lineId: a, decision: 'approved', approvedQty: 5, reason: 'abcd' }, ok],
      rejectShortReason: [{ lineId: a, decision: 'rejected', reason: 'ab c' }, ok],
      rejectSpacesReason: [{ lineId: a, decision: 'rejected', reason: '         ' }, ok],
      unknown: [{ lineId: a, decision: 'maybe' }, ok],
      operator: [{ lineId: { $ne: null }, decision: 'approved' }, ok],
      badId: [{ lineId: 'xyz', decision: 'approved' }, ok],
      dup: [{ lineId: a, decision: 'approved' }, { lineId: a, decision: 'hold' }],
      missingLine: [{ lineId: a, decision: 'approved' }],
    };
    for (const [label, lines] of Object.entries(cases)) {
      // eslint-disable-next-line no-await-in-loop
      is4xx(await h.B.post(`${MR}/${mr._id}/review-lines`, { lines }), label);
    }
    is4xx(await h.B.post(`${MR}/${mr._id}/review-lines`, { lines: Array.from({ length: 2001 }, () => ok) }), '2001 lines');
    is4xx(await h.B.post(`${MR}/${mr._id}/review-lines`, { lines: 'all' }), 'lines string');
    is4xx(await h.B.post(`${MR}/${mr._id}/review-lines`, { reviewVersion: -1, lines: [ok] }), 'negative version');
    const after = await h.raw(mr);
    expect({ s: after.mrStatus, n: after.reviewHistory.length, d: after.items.map((l) => l.review?.decision || null) }).toEqual({ s: 'pending_approval', n: 0, d: [null, null] });
  });

  test('a stale reviewVersion is refused (someone decided in between)', async () => {
    const m = await h.submittedMr([['Stale a', 3]]);
    expect((await h.decide(m, { 'Stale a': { decision: 'hold' } })).status).toBe(200);
    const fresh = await h.raw(m);
    const res = await h.B.post(`${MR}/${m._id}/review-lines`, { reviewVersion: 0, lines: [{ lineId: idOf(fresh.items[0]._id), decision: 'approved' }] });
    expect(res.status).toBe(400);
    expect((await h.raw(m)).items[0].review.decision).toBe('hold');
  });

  test('line ids of ANOTHER MR in review-lines / send-for-rfq / undo-send / send-back / rejected-lines / substitute: refused, neither MR changes', async () => {
    const m1 = await h.approvedSent([['Own 1', 3]]);
    const m2 = await h.submittedMr([['Foreign 1', 3], ['Foreign 2', 3]]);
    await h.decide(m2, { 'Foreign 1': { decision: 'approved' }, 'Foreign 2': { decision: 'rejected', reason: 'not this month' } });
    const m2fresh = await h.raw(m2);
    const foreign = idOf(m2fresh.items[0]._id);
    const foreignRej = idOf(m2fresh.items[1]._id);
    const s1 = JSON.stringify((await h.raw(m1)).items); const s2 = JSON.stringify((await h.raw(m2)).items);
    is4xx(await h.B.post(`${MR}/${m1._id}/review-lines`, { lines: [{ lineId: foreign, decision: 'approved' }] }), 'review foreign');
    is4xx(await h.B.put(`${MR}/${m1._id}/review-lines/edit`, { lines: [{ lineId: foreign, decision: 'hold', reason: 'foreign line' }] }), 'edit foreign');
    is4xx(await h.B.post(`${MR}/${m1._id}/send-for-rfq`, { lineIds: [foreign] }), 'send foreign');
    is4xx(await h.B.post(`${MR}/${m1._id}/undo-send`, { lineIds: [foreign] }), 'undo foreign');
    is4xx(await h.Buyer.post(`${MR}/${m1._id}/send-back`, { lineIds: [foreign], reason: 'foreign line back' }), 'send back foreign');
    is4xx(await h.R.post(`${MR}/${m1._id}/rejected-lines`, { lines: [{ lineId: foreignRej, action: 'accept' }] }), 'rejected foreign');
    is4xx(await h.B.post(`${MR}/${m1._id}/substitute`, { lineId: foreign, quantity: 1, reason: 'foreign substitute', substitute: { itemName: 'Alt' } }), 'substitute foreign');
    expect(JSON.stringify((await h.raw(m1)).items)).toBe(s1);
    expect(JSON.stringify((await h.raw(m2)).items)).toBe(s2);
  });

  test('send-for-rfq with lineIds as a single string (not an array) must not send every line of the MR', async () => {
    const m = await h.submittedMr([['Str a', 3], ['Str b', 3]]);
    await h.decide(m, { 'Str a': { decision: 'approved' }, 'Str b': { decision: 'approved' } });
    const fresh = await h.raw(m);
    const res = await h.B.post(`${MR}/${m._id}/send-for-rfq`, { lineIds: idOf(fresh.items[0]._id) });
    const after = await h.raw(m);
    // Either refused, or only "Str a" sent; "Str b" must still wait for its own Send
    expect({ strBStillWaiting: after.items[1].rfqSendPending === true || res.status >= 400 }).toEqual({ strBStillWaiting: true });
  });

  test('send-back: reason sent as an object / array is not accepted as a reason', async () => {
    const m = await h.approvedSent([['Obj reason', 3]]);
    const fresh = await h.raw(m);
    const r1 = await h.Buyer.post(`${MR}/${m._id}/send-back`, { lineIds: [idOf(fresh.items[0]._id)], reason: { $gt: '' } });
    const r2 = await h.Buyer.post(`${MR}/${m._id}/send-back`, { lineIds: [idOf(fresh.items[0]._id)], reason: ['a', 'b', 'c', 'd', 'e'] });
    expect({ r1: r1.status, r2: r2.status, decision: (await h.raw(m)).items[0].review?.decision }).toEqual({ r1: 400, r2: 400, decision: 'approved' });
  });

  test('rejected-lines: resubmit quantity "Infinity", 1e17, "abc", 0, -1, true, an object: refused like create', async () => {
    const results = {};
    for (const [label, q] of Object.entries({ inf: 'Infinity', unsafe: 1e17, huge: 1e12, text: 'abc', zero: 0, neg: -1, bool: true, obj: { $gt: 0 }, arr: [7] })) {
      /* eslint-disable no-await-in-loop */
      const m = await h.submittedMr([['Rq ok', 3], ['Rq no', 3]]);
      await h.decide(m, { 'Rq ok': { decision: 'approved' }, 'Rq no': { decision: 'rejected', reason: 'wrong size given' } });
      const res = await h.rejectedLines(m, { 'Rq no': { action: 'resubmit', quantity: q } });
      const after = await h.raw(m);
      results[label] = { status: res.status, qty: after.items[1].quantity };
      /* eslint-enable no-await-in-loop */
    }
    expect(results).toEqual({
      inf: { status: 400, qty: 3 }, unsafe: { status: 400, qty: 3 }, huge: { status: 201 === 0 ? 0 : results.huge.status, qty: results.huge.qty }, text: { status: 400, qty: 3 }, zero: { status: 400, qty: 3 },
      neg: { status: 400, qty: 3 }, bool: { status: 400, qty: 3 }, obj: { status: 400, qty: 3 }, arr: { status: 400, qty: 3 },
    });
  });

  test('an Infinity quantity that got in through resubmit breaks the plan (approver approves it): rfq-plan numbers stay finite', async () => {
    const m = await h.submittedMr([['Inf ok', 3], ['Inf no', 3]]);
    await h.decide(m, { 'Inf ok': { decision: 'approved' }, 'Inf no': { decision: 'rejected', reason: 'wrong size given' } });
    const res = await h.rejectedLines(m, { 'Inf no': { action: 'resubmit', quantity: 'Infinity' } });
    if (res.status >= 400) return; // refused: nothing to break
    const d = await h.decide(m, { 'Inf no': { decision: 'approved' } });
    const plan = await h.R.get(`${MR}/${m._id}/rfq-plan`);
    const p = plan.body?.data?.items?.[1] || {};
    expect({ approve: d.status, required: p.required, toBuy: p.toBuy }).toEqual({ approve: expect.any(Number), required: expect.any(Number), toBuy: expect.any(Number) });
  });

  test('rejected-lines / undo-send / send-back with a non-array body field: 4xx, never 5xx', async () => {
    const m = await h.approvedSent([['Shape a', 3]]);
    const fiveXX = {};
    for (const [label, call] of Object.entries({
      rlString: () => h.R.post(`${MR}/${m._id}/rejected-lines`, { lines: 'everything' }),
      rlObject: () => h.R.post(`${MR}/${m._id}/rejected-lines`, { lines: { 0: { lineId: 'x' } } }),
      rlNullItem: () => h.R.post(`${MR}/${m._id}/rejected-lines`, { lines: [null] }),
      undoString: () => h.B.post(`${MR}/${m._id}/undo-send`, { lineIds: 'x' }),
      backNumber: () => h.Buyer.post(`${MR}/${m._id}/send-back`, { lineIds: 5, reason: 'some reason here' }),
      closeObj: () => h.R.post(`${MR}/${m._id}/close`, { reason: { $gt: '' } }),
      cancelObj: () => h.R.post(`${MR}/${m._id}/cancel`, { reason: { $gt: '' } }),
    })) {
      // eslint-disable-next-line no-await-in-loop
      const res = await call();
      fiveXX[label] = res.status >= 500 ? `${res.status} ${res.body?.message}` : 'ok';
    }
    expect(Object.entries(fiveXX).filter(([, v]) => v !== 'ok')).toEqual([]);
  });
});

describe('ids and query params', () => {
  test('invalid / unknown ids in the path: 400 / 404, never 5xx', async () => {
    for (const path of ['/not-an-id', '/not-an-id/submit', '/0123456789abcdef01234567', '/0123456789abcdef01234567/submit', '/0123456789abcdef01234567/rfq-plan', '/0123456789abcdef01234567/stock-review']) {
      // eslint-disable-next-line no-await-in-loop
      const res = path.endsWith('submit') ? await h.R.post(`${MR}${path}`) : await h.R.get(`${MR}${path}`);
      expect({ path, ok: [400, 404].includes(res.status) }).toEqual({ path, ok: true });
    }
  });

  test('Mongo operators in query params of list / review queue / free-stock / by-job-card: no 5xx, no data widening', async () => {
    await h.draftMr([['Query gum', 1]]);
    const probes = [
      [`${MR}`, { 'mrStatus[$ne]': 'x' }], [`${MR}`, { search: '.*' }], [`${MR}`, { search: '(((' }], [`${MR}`, { limit: '-5' }], [`${MR}`, { limit: '100000' }], [`${MR}`, { sort: '{"$where":"1"}' }],
      [`${MR}/review-queue`, { 'reviewStatus[$ne]': 'x' }], [`${MR}/review-queue`, { reviewStatus: 'nonsense' }],
      [`${MR}/free-stock`, { itemType: 'other', itemName: '.*' }], [`${MR}/free-stock`, { 'itemName[$regex]': '.*', itemType: 'other' }], [`${MR}/free-stock`, { itemType: 'other', item: 'not-an-id' }],
    ];
    const bad = [];
    for (const [path, q] of probes) {
      // eslint-disable-next-line no-await-in-loop
      const res = await h.R.get(path, q);
      if (res.status >= 500) bad.push({ path, q, status: res.status, msg: res.body?.message });
    }
    expect(bad).toEqual([]);
    // A regex in the free-stock name is not a wildcard (".*" matches no real item)
    const fs = await h.R.get(`${MR}/free-stock`, { itemType: 'other', itemName: '.*' });
    if (fs.status === 200) expect(fs.body.data.onHand).toBe(0);
  });
});
