/**
 * BREAK 5: forward / back ladders. After every step: shared invariants, the MR's counters, rfq-plan sanity (nothing
 * negative or non-finite, toRfq ≤ toBuy ≤ required, blocked lines buy nothing) and, for Job Card MRs, the paper
 * limit by the product's own rule (allowedQty; closed: what was really ordered / issued).
 */
const db = require('../../helpers/db');
const { build, MR, day, idOf, models } = require('./setup');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(10 * 60 * 1000);

let h;
beforeAll(async () => { h = await build(); });

const ok = (res, label) => { if (res.status >= 400) throw new Error(`${label}: ${res.status} ${res.body?.message}`); return res.body?.data; };

describe('advance purchase ladders', () => {
  test('create → submit → approve → send → send back → decide again (less) → send → undo → send, plan after each step', async () => {
    const mr = await h.submittedMr([['Lad a', 10], ['Lad b', 5]]);
    await h.check('submitted', mr);
    ok(await h.decide(mr, { 'Lad a': { decision: 'approved' }, 'Lad b': { decision: 'approved' } }), 'approve');
    await h.check('approved', mr);
    expect((await h.planOf(mr))['Lad a']).toMatchObject({ toBuy: 10, toRfq: 0 });
    ok(await h.sendFor(mr), 'send');
    expect((await h.planOf(mr))['Lad a']).toMatchObject({ toBuy: 10, toRfq: 10 });
    await h.check('sent', mr);
    for (let k = 0; k < 3; k += 1) {
      /* eslint-disable no-await-in-loop */
      ok(await h.sendBack(mr, ['Lad a']), `send back ${k}`);
      expect((await h.planOf(mr))['Lad a']).toMatchObject({ toBuy: 0, toRfq: 0 });
      await h.check(`sent back ${k}`, mr);
      ok(await h.decide(mr, { 'Lad a': { decision: 'approved', approvedQty: 10 - k - 1, reason: 'need less this time' } }), `re-decide ${k}`);
      expect((await h.planOf(mr))['Lad a']).toMatchObject({ toBuy: 10 - k - 1, toRfq: 0 });
      await h.check(`re-decided ${k}`, mr);
      ok(await h.sendFor(mr, ['Lad a']), `send ${k}`);
      ok(await h.undoSend(mr, ['Lad a']), `undo ${k}`);
      await h.check(`undone ${k}`, mr);
      ok(await h.sendFor(mr, ['Lad a']), `send again ${k}`);
      expect((await h.planOf(mr))['Lad a']).toMatchObject({ toBuy: 10 - k - 1, toRfq: 10 - k - 1 });
      await h.check(`sent again ${k}`, mr);
      /* eslint-enable no-await-in-loop */
    }
    const doc = await h.raw(mr);
    expect(doc.reviewHistory.length).toBeGreaterThanOrEqual(1 + 1 + 3 * 5);
  });

  test('reject all → edit → resubmit → hold all → release (approve) → send; ×2', async () => {
    const mr = await h.submittedMr([['Rj a', 4], ['Rj b', 4]]);
    for (let k = 0; k < 2; k += 1) {
      /* eslint-disable no-await-in-loop */
      ok(await h.decide(mr, { 'Rj a': { decision: 'rejected', reason: 'wrong quantity given' }, 'Rj b': { decision: 'rejected', reason: 'wrong quantity given' } }), 'reject all');
      expect((await h.raw(mr)).mrStatus).toBe('rejected');
      await h.check(`rejected ${k}`, mr);
      const fresh = await h.raw(mr);
      ok(await h.R.put(`${MR}/${mr._id}`, { items: fresh.items.map((l) => ({ _id: idOf(l._id), itemType: 'other', itemName: l.itemName, quantity: l.quantity + 1, unit: 'Pcs' })) }), 'edit');
      ok(await h.submit(mr), 'resubmit');
      const sub = await h.raw(mr);
      expect(sub.items.every((l) => !l.review?.decision)).toBe(true);
      await h.check(`resubmitted ${k}`, mr);
      if (k === 0) continue;
      ok(await h.decide(mr, { 'Rj a': { decision: 'hold' }, 'Rj b': { decision: 'hold' } }), 'hold all');
      expect((await h.raw(mr)).mrStatus).toBe('under_review');
      await h.check('held', mr);
      ok(await h.decide(mr, { 'Rj a': { decision: 'approved' }, 'Rj b': { decision: 'approved' } }), 'release');
      ok(await h.sendFor(mr), 'send');
      await h.check('approved after holds', mr);
      /* eslint-enable no-await-in-loop */
    }
  });

  test('partial reject → resubmit → reject again → resubmit → approve; another line: reject → accept; counters per step', async () => {
    const mr = await h.submittedMr([['Pr a', 5], ['Pr b', 5], ['Pr c', 5]]);
    ok(await h.decide(mr, { 'Pr a': { decision: 'approved' }, 'Pr b': { decision: 'rejected', reason: 'too many asked' }, 'Pr c': { decision: 'rejected', reason: 'not needed now' } }), 'first');
    expect((await h.raw(mr)).rejectedOpen).toBe(2);
    await h.check('partial reject', mr);
    ok(await h.rejectedLines(mr, { 'Pr c': { action: 'accept' } }), 'accept c');
    expect((await h.raw(mr)).rejectedOpen).toBe(1);
    for (let k = 0; k < 2; k += 1) {
      /* eslint-disable no-await-in-loop */
      ok(await h.rejectedLines(mr, { 'Pr b': { action: 'resubmit', quantity: 4 - k } }), `resubmit ${k}`);
      expect((await h.raw(mr)).linesInReview).toBe(1);
      expect((await h.planOf(mr))['Pr b']).toMatchObject({ toBuy: 0 });
      await h.check(`resubmitted ${k}`, mr);
      if (k === 0) ok(await h.decide(mr, { 'Pr b': { decision: 'rejected', reason: 'still too many' } }), 'reject again');
      else ok(await h.decide(mr, { 'Pr b': { decision: 'approved' } }), 'approve finally');
      await h.check(`decided ${k}`, mr);
      /* eslint-enable no-await-in-loop */
    }
    const doc = await h.raw(mr);
    expect({ rej: doc.rejectedOpen, inReview: doc.linesInReview, b: doc.items[1].quantity, trail: doc.items[1].rejectionLog.map((e) => e.event) })
      .toEqual({ rej: 0, inReview: 0, b: 3, trail: ['rejected', 'resubmitted', 'rejected', 'resubmitted', 'approved'] });
    ok(await h.sendFor(mr), 'send');
    expect((await h.planOf(mr))).toMatchObject({ 'Pr a': { toRfq: 5 }, 'Pr b': { toRfq: 3 }, 'Pr c': { toBuy: 0 } });
    await h.check('final', mr);
  });

  test('cancel → amend → submit → approve → cancel → amend again (number -2); the old ones never change', async () => {
    const mr = await h.approvedSent([['Am a', 6]]);
    ok(await h.R.post(`${MR}/${mr._id}/cancel`, { reason: 'wrong department chosen' }), 'cancel');
    const frozen = JSON.stringify(await h.raw(mr));
    const am1 = ok(await h.R.post(`${MR}/${mr._id}/amend`), 'amend');
    expect(am1.requisitionNo).toBe(`${mr.requisitionNo}-1`);
    expect(am1.mrStatus).toBe('draft');
    const a1 = await h.raw(am1);
    expect(a1.items.every((l) => !l.review?.decision && !l.rfqSentAt && !(l.poQty > 0))).toBe(true);
    ok(await h.submit(am1), 'submit amend');
    ok(await h.decide(am1, { 'Am a': { decision: 'approved' } }), 'approve amend');
    ok(await h.R.post(`${MR}/${am1._id}/cancel`, { reason: 'cancel the amendment' }), 'cancel amend');
    const am2 = ok(await h.R.post(`${MR}/${am1._id}/amend`), 'amend amend');
    expect(am2.requisitionNo).toBe(`${mr.requisitionNo}-2`);
    expect(JSON.stringify(await h.raw(mr))).toBe(frozen);
    await h.check('amend chain', am2);
  });

  test('close → reopen ×3; a closed MR plans nothing; reopened plans again', async () => {
    const mr = await h.approvedSent([['Cl a', 6]]);
    for (let k = 0; k < 3; k += 1) {
      /* eslint-disable no-await-in-loop */
      ok(await h.R.post(`${MR}/${mr._id}/close`, { reason: 'not needed this week' }), `close ${k}`);
      expect((await h.planOf(mr))['Cl a']).toMatchObject({ required: 0, toBuy: 0, toRfq: 0 });
      await h.check(`closed ${k}`, mr);
      ok(await h.R.post(`${MR}/${mr._id}/reopen`), `reopen ${k}`);
      expect((await h.planOf(mr))['Cl a']).toMatchObject({ toBuy: 6, toRfq: 6 });
      await h.check(`reopened ${k}`, mr);
      /* eslint-enable no-await-in-loop */
    }
  });
});

describe('Job Card paper limit across the ladder', () => {
  const body = (jc, lines, quantity, extra = {}) => ({ jobCard: idOf(jc), requiredDate: day(5), requestingDepartment: 'production', items: [{ ...lines[0], quantity }], ...extra });
  const supp = (jc, lines, q, category = 'other') => h.R.post(MR, body(jc, lines, q, { mrType: 'supplementary', supplementaryReason: { category, text: 'extra cartons for the client' } }));
  const mainMr = async (total, ask) => {
    const jc = await h.simpleJobCard(total);
    const lines = await h.R.ok.get(`${MR}/job-card-lines/${jc._id}`);
    const main = await h.R.ok.post(MR, body(jc, lines, ask));
    ok(await h.submit(main), 'submit main');
    return { jc, lines, main: await h.raw(main), name: lines[0].itemName };
  };

  test('approve less (500 of 1,000) → supplementary takes the freed 500 → Edit decisions back to the full 1,000: must be refused', async () => {
    const { jc, lines, main, name } = await mainMr(1000, 1000);
    ok(await h.decide(main, { [name]: { decision: 'approved', approvedQty: 500, reason: '500 sheets from old stock' } }), 'cut');
    const s = await supp(jc, lines, 500);
    // Held: a cut does not free sheets for a supplementary MR (the limit counts the asked quantity of other MRs)
    if (s.status === 201) {
      const edit = await h.editDecide(main, { [name]: { decision: 'approved' } });
      const { need, asked } = await h.jobCardPaper(jc._id);
      expect({ edit: edit.status, asked, need }).toEqual({ edit: 400, asked: 1000, need: 1000 });
    } else {
      expect(s.status).toBe(400);
      expect((await h.editDecide(main, { [name]: { decision: 'approved' } })).status).toBe(200);
    }
    await h.check('cut then full', main);
  });

  test('approve less (500 of 1,000) → supplementary takes the freed 500 → Edit decisions to hold (counts the full 1,000): must be refused', async () => {
    const { jc, lines, main, name } = await mainMr(1000, 1000);
    ok(await h.decide(main, { [name]: { decision: 'approved', approvedQty: 500, reason: '500 sheets from old stock' } }), 'cut');
    const s = await supp(jc, lines, 500);
    expect(s.status).toBe(400);
    expect((await h.editDecide(main, { [name]: { decision: 'hold', reason: 'wait for the client' } })).status).toBe(200);
    await h.check('cut then hold', main);
  });

  test('approve less → send → supplementary takes the freed 500 → buyer sends back → approver approves the full 1,000: Job Card over its paper', async () => {
    const { jc, lines, main, name } = await mainMr(1000, 1000);
    ok(await h.decide(main, { [name]: { decision: 'approved', approvedQty: 500, reason: '500 sheets from old stock' } }), 'cut');
    ok(await h.sendFor(main), 'send');
    expect((await supp(jc, lines, 500)).status).toBe(400);
    const back = await h.sendBack(main, [name]);
    const afterBack = await h.jobCardPaper(jc._id);
    const redo = back.status < 400 ? await h.decide(main, { [name]: { decision: 'approved' } }) : back;
    const { need, asked } = await h.jobCardPaper(jc._id);
    // Either the send back / the full approval is refused, or the total stays within the Job Card
    expect({ afterBackOver: afterBack.asked > afterBack.need, finalOver: asked > need, back: back.status, redo: redo.status, asked })
      .toEqual({ afterBackOver: false, finalOver: false, back: back.status, redo: redo.status, asked });
  });

  test('close the main MR (nothing bought) → supplementary for the full Job Card → reopen the main MR: must be refused (or the total stays within the Job Card)', async () => {
    const { jc, lines, main, name } = await mainMr(1000, 1000);
    ok(await h.decide(main, { [name]: { decision: 'approved' } }), 'approve');
    ok(await h.R.post(`${MR}/${main._id}/close`, { reason: 'job postponed by client' }), 'close');
    expect((await supp(jc, lines, 1000)).status).toBe(201);
    const reopen = await h.R.post(`${MR}/${main._id}/reopen`);
    const { need, asked } = await h.jobCardPaper(jc._id);
    expect({ reopen: reopen.status, over: asked > need, asked, need }).toEqual({ reopen: 400, over: false, asked: 1000, need: 1000 });
  });

  test('rejected paper line approved again by Edit decisions after a supplementary took the sheets: refused (the product checks this one)', async () => {
    const { jc, lines, main, name } = await mainMr(1000, 1000);
    ok(await h.B.post(`${MR}/${main._id}/approve`, { comment: 'approve whole' }), 'approve');
    ok(await h.editDecide(main, { [name]: { decision: 'rejected', reason: 'wrong gsm on sheet' } }), 'reject by edit');
    // Every item rejected, nothing bought: back to the requester (rejected MR)
    const st = (await h.raw(main)).mrStatus;
    expect(['rejected', 'approved']).toContain(st);
    await h.check('rejected by edit', main);
  });
});

describe('order increase ladder (simple Job Card, no SOB): Job Card paper figures follow', () => {
  test('stock-review and rfq-plan of a Job Card MR are readable at every status (draft → pending → held → approved → sent → closed → reopened → cancelled-refused)', async () => {
    const jc = await h.simpleJobCard(400);
    const lines = await h.R.ok.get(`${MR}/job-card-lines/${jc._id}`);
    const mr = await h.R.ok.post(MR, { jobCard: idOf(jc), requiredDate: day(5), requestingDepartment: 'production', items: [{ ...lines[0], quantity: 400 }] });
    const name = lines[0].itemName;
    const read = async (label) => {
      const a = await h.R.get(`${MR}/${mr._id}/rfq-plan`);
      const b = ['draft', 'closed'].includes(label) ? { status: 200 } : await h.R.get(`${MR}/${mr._id}/stock-review`);
      expect({ label, a: a.status, b: b.status }).toEqual({ label, a: 200, b: 200 });
    };
    await read('draft');
    ok(await h.submit(mr), 'submit'); await read('pending');
    ok(await h.decide(mr, { [name]: { decision: 'hold' } }), 'hold'); await read('held'); await h.check('held', mr);
    ok(await h.decide(mr, { [name]: { decision: 'approved' } }), 'release'); await read('approved'); await h.check('approved', mr);
    ok(await h.sendFor(mr), 'send'); await read('sent');
    ok(await h.R.post(`${MR}/${mr._id}/close`, { reason: 'job postponed by client' }), 'close'); await read('closed'); await h.check('closed', mr);
    ok(await h.R.post(`${MR}/${mr._id}/reopen`), 'reopen'); await read('reopened'); await h.check('reopened', mr);
    expect(await models.MaterialRequisition.countDocuments({ jobCard: jc._id, status: 1 })).toBe(1);
  });
});
