/**
 * BREAK 2: concurrent clicks (Promise.all). Exactly one of conflicting requests may win; losers get 4xx (never 5xx);
 * the shared invariants and the MR's own counters hold afterwards.
 */
const db = require('../../helpers/db');
const { build, MR, day, idOf, statuses, models } = require('./setup');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(10 * 60 * 1000);

let h;
beforeAll(async () => { h = await build(); });

const no5xx = (results, label) => results.forEach((r, i) => expect({ label, i, status: r.status < 500 }).toEqual({ label, i, status: true }));
const wins = (results) => results.filter((r) => r.status >= 200 && r.status < 300).length;

describe('races on review', () => {
  test('submit ×5 at once: one wins', async () => {
    const mr = await h.draftMr([['Race submit', 3]]);
    const res = await Promise.all([1, 2, 3, 4, 5].map(() => h.submit(mr)));
    no5xx(res, 'submit x5');
    expect(wins(res)).toBe(1);
    expect((await h.raw(mr)).mrStatus).toBe('pending_approval');
    await h.check('submit x5', mr);
  });

  test('legacy approve (B) vs legacy reject (C) ×4 rounds: exactly one wins and the state is the winner\'s', async () => {
    for (let k = 0; k < 4; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await h.submittedMr([[`Ar ${k}`, 3]]);
      // eslint-disable-next-line no-await-in-loop
      const [a, r] = await Promise.all([h.B.post(`${MR}/${idOf(mr)}/approve`, { comment: 'approved ok' }), h.C.post(`${MR}/${idOf(mr)}/reject`, { reason: 'no budget this month' })]);
      no5xx([a, r], `round ${k}`);
      expect(wins([a, r])).toBe(1);
      // eslint-disable-next-line no-await-in-loop
      const doc = await h.raw(mr);
      expect(doc.mrStatus).toBe(a.status === 200 ? 'approved' : 'rejected');
      expect(doc.reviewHistory).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      await h.check(`approve vs reject ${k}`, mr);
    }
  });

  test('review-lines approve-all (B) vs review-lines reject-all (C) vs legacy approve (C) at once: one wins', async () => {
    const mr = await h.submittedMr([['Rl race a', 3], ['Rl race b', 4]]);
    const res = await Promise.all([
      h.decide(mr, { 'Rl race a': { decision: 'approved' }, 'Rl race b': { decision: 'approved' } }, h.B),
      h.decide(mr, { 'Rl race a': { decision: 'rejected', reason: 'not this one' }, 'Rl race b': { decision: 'rejected', reason: 'not this one' } }, h.C),
      h.C.post(`${MR}/${idOf(mr)}/approve`, { comment: 'approve them all' }),
    ]);
    no5xx(res, 'review race');
    expect(wins(res)).toBe(1);
    expect((await h.raw(mr)).reviewHistory).toHaveLength(1);
    await h.check('review race', mr);
  });

  test('release a held line (review-lines) vs edit decision of another line at the same moment: one wins, counters right', async () => {
    const mr = await h.submittedMr([['Rel a', 3], ['Rel b', 4], ['Rel c', 5]]);
    expect((await h.decide(mr, { 'Rel a': { decision: 'approved' }, 'Rel b': { decision: 'hold' }, 'Rel c': { decision: 'approved' } })).status).toBe(200);
    const res = await Promise.all([
      h.decide(mr, { 'Rel b': { decision: 'approved' } }, h.B),
      h.editDecide(mr, { 'Rel c': { decision: 'rejected', reason: 'found in old stock' } }, h.C),
    ]);
    no5xx(res, 'release vs edit');
    expect(wins(res)).toBeGreaterThanOrEqual(1);
    await h.check('release vs edit', mr);
  });

  test('two edit decisions of the same line (approve less vs reject) at once: one wins', async () => {
    const mr = await h.submittedMr([['Ed race', 10], ['Ed keep', 2]]);
    expect((await h.decide(mr, { 'Ed race': { decision: 'approved' }, 'Ed keep': { decision: 'approved' } })).status).toBe(200);
    const res = await Promise.all([
      h.editDecide(mr, { 'Ed race': { decision: 'approved', approvedQty: 4, reason: 'only four needed' } }, h.B),
      h.editDecide(mr, { 'Ed race': { decision: 'rejected', reason: 'not needed at all' } }, h.C),
    ]);
    no5xx(res, 'edit vs edit');
    expect(wins(res)).toBe(1);
    await h.check('edit vs edit', mr);
  });
});

describe('races on send / send back / undo / cancel', () => {
  test('send-for-rfq of the same line ×4: one wins, one history entry', async () => {
    const mr = await h.submittedMr([['Snd a', 3], ['Snd b', 3]]);
    await h.decide(mr, { 'Snd a': { decision: 'approved' }, 'Snd b': { decision: 'approved' } });
    const res = await Promise.all([1, 2, 3, 4].map(() => h.sendFor(mr, ['Snd a'])));
    no5xx(res, 'send x4');
    expect(wins(res)).toBe(1);
    const doc = await h.raw(mr);
    expect(doc.reviewHistory.filter((e) => e.action === 'sent_for_rfq')).toHaveLength(1);
    expect(doc.awaitingRfqSend).toBe(true);
    await h.check('send x4', mr);
  });

  test('send line A for RFQ vs send back line B at the same moment: both may pass, counters right', async () => {
    const mr = await h.submittedMr([['Mix a', 3], ['Mix b', 3]]);
    await h.decide(mr, { 'Mix a': { decision: 'approved' }, 'Mix b': { decision: 'approved' } });
    expect((await h.sendFor(mr, ['Mix b'])).status).toBe(200);
    const res = await Promise.all([h.sendFor(mr, ['Mix a']), h.sendBack(mr, ['Mix b'])]);
    no5xx(res, 'send vs send back');
    await h.check('send vs send back', mr);
  });

  test('send back vs undo send of the same line ×3 rounds: one wins', async () => {
    for (let k = 0; k < 3; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await h.approvedSent([[`Sbu ${k}`, 3]]);
      // eslint-disable-next-line no-await-in-loop
      const res = await Promise.all([h.sendBack(mr, [`Sbu ${k}`]), h.undoSend(mr, [`Sbu ${k}`])]);
      no5xx(res, `sb vs undo ${k}`);
      expect(wins(res)).toBe(1);
      // eslint-disable-next-line no-await-in-loop
      await h.check(`sb vs undo ${k}`, mr);
    }
  });

  test('cancel vs send-for-rfq vs RFQ creation at the same moment: consistent (a cancelled MR never has an open RFQ)', async () => {
    for (let k = 0; k < 3; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await h.submittedMr([[`Cs ${k}`, 3], [`Cs2 ${k}`, 3]]);
      // eslint-disable-next-line no-await-in-loop
      await h.decide(mr, { [`Cs ${k}`]: { decision: 'approved' }, [`Cs2 ${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      await h.sendFor(mr, [`Cs ${k}`]);
      // eslint-disable-next-line no-await-in-loop
      const res = await Promise.all([
        h.R.post(`${MR}/${idOf(mr)}/cancel`, { reason: 'client cancelled the job' }),
        h.sendFor(mr, [`Cs2 ${k}`]),
        h.rfqFor(mr, `Cs ${k}`, 3),
      ]);
      no5xx(res, `cancel race ${k}`);
      // eslint-disable-next-line no-await-in-loop
      const doc = await h.raw(mr);
      // eslint-disable-next-line no-await-in-loop
      const openRfqs = await models.VendorRFQ.countDocuments({ materialRequisition: doc._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } });
      if (doc.mrStatus === 'cancelled') expect(openRfqs).toBe(0);
      // eslint-disable-next-line no-await-in-loop
      await h.check(`cancel race ${k}`, mr);
    }
  });

  test('resubmit the same rejected line ×3 at once: one wins', async () => {
    const mr = await h.submittedMr([['Rs ok', 3], ['Rs no', 3]]);
    await h.decide(mr, { 'Rs ok': { decision: 'approved' }, 'Rs no': { decision: 'rejected', reason: 'wrong size given' } });
    const res = await Promise.all([2, 4, 6].map((q) => h.rejectedLines(mr, { 'Rs no': { action: 'resubmit', quantity: q } })));
    no5xx(res, 'resubmit x3');
    expect(wins(res)).toBe(1);
    const doc = await h.raw(mr);
    expect(doc.items[1].rejectionLog.filter((e) => e.event === 'resubmitted')).toHaveLength(1);
    await h.check('resubmit x3', mr);
  });

  test('accept rejection vs resubmit of the same line at once: one wins', async () => {
    const mr = await h.submittedMr([['Ar ok', 3], ['Ar no', 3]]);
    await h.decide(mr, { 'Ar ok': { decision: 'approved' }, 'Ar no': { decision: 'rejected', reason: 'wrong size given' } });
    const res = await Promise.all([h.rejectedLines(mr, { 'Ar no': { action: 'accept' } }), h.rejectedLines(mr, { 'Ar no': { action: 'resubmit', quantity: 2 } }, h.R2)]);
    no5xx(res, 'accept vs resubmit');
    expect(wins(res)).toBe(1);
    await h.check('accept vs resubmit', mr);
  });
});

describe('races on the Job Card paper limit', () => {
  const paperBody = (jc, lines, quantity, extra = {}) => ({ jobCard: idOf(jc), requiredDate: day(5), requestingDepartment: 'production', items: [{ ...lines[0], quantity }], ...extra });

  test('three main MRs (POST /) for one Job Card at once: one MR', async () => {
    const jc = await h.simpleJobCard(800);
    const lines = await h.R.ok.get(`${MR}/job-card-lines/${jc._id}`);
    const res = await Promise.all([h.R, h.R2, h.R].map((who) => who.post(MR, paperBody(jc, lines, 500))));
    no5xx(res, 'main x3');
    expect(wins(res)).toBe(1);
    expect(await models.MaterialRequisition.countDocuments({ jobCard: jc._id, status: 1 })).toBe(1);
    await h.check('main x3');
  });

  test('two supplementary MRs that together exceed the Job Card paper, created at the same moment: only one may pass', async () => {
    const jc = await h.simpleJobCard(1000);
    const lines = await h.R.ok.get(`${MR}/job-card-lines/${jc._id}`);
    const main = await h.R.ok.post(MR, paperBody(jc, lines, 600));
    const supp = (who) => who.post(MR, paperBody(jc, lines, 300, { mrType: 'supplementary', supplementaryReason: { category: 'other', text: 'extra cartons for the client' } }));
    const res = await Promise.all([supp(h.R), supp(h.R2)]);
    no5xx(res, 'supp x2');
    const { need, asked } = await h.jobCardPaper(jc._id);
    // 600 + 300 + 300 = 1,200 > 1,000: one of the two must be refused
    expect({ wins: wins(res), asked, need }).toEqual({ wins: 1, asked: 900, need: 1000 });
    await h.check('supp x2', main);
  });

  test('two draft supplementary MRs raised by edit (PUT) at the same moment above the Job Card paper: only one may pass (×6 rounds)', async () => {
    const overs = [];
    for (let k = 0; k < 6; k += 1) {
      /* eslint-disable no-await-in-loop */
      const jc = await h.simpleJobCard(1000);
      const lines = await h.R.ok.get(`${MR}/job-card-lines/${jc._id}`);
      await h.R.ok.post(MR, paperBody(jc, lines, 600));
      const mk = () => h.R.ok.post(MR, paperBody(jc, lines, 100, { mrType: 'supplementary', supplementaryReason: { category: 'other', text: 'extra cartons for the client' } }));
      const s1 = await mk();
      const s2 = await mk();
      const grow = (mr, who) => who.put(`${MR}/${mr._id}`, { items: [{ ...lines[0], _id: idOf(mr.items[0]._id), quantity: 300 }] });
      const res = await Promise.all([grow(s1, h.R), grow(s2, h.R2)]);
      no5xx(res, `edit x2 round ${k}`);
      const { need, asked } = await h.jobCardPaper(jc._id);
      if (asked > need) overs.push({ round: k, asked, need, statuses: statuses(res), submits: statuses([await h.submit(s1), await h.submit(s2)]) });
      /* eslint-enable no-await-in-loop */
    }
    // 600 + 300 + 300 = 1,200 sheets on a 1,000-sheet Job Card must never be saved
    expect(overs).toEqual([]);
  });
});

describe('edit vs submit interleaved (deterministic: the submit lands between the edit\'s read and its save)', () => {
  const uom = require('../../../modules/inventory/services/uom');

  test('a draft edit whose save comes after a submit must not change the submitted MR', async () => {
    const mr = await h.draftMr([['Inter gum', 5]]);
    const real = uom.resolveLineFactors;
    let injected = null;
    const spy = jest.spyOn(uom, 'resolveLineFactors').mockImplementation(async (...args) => {
      if (armed && !injected) {
        injected = 'pending';
        injected = (await h.submit(mr, h.R2)).status;
      }
      return real(...args);
    });
    let armed = true;
    let edit;
    try {
      edit = await h.R.put(`${MR}/${mr._id}`, { items: [{ _id: idOf(mr.items[0]._id), itemType: 'other', itemName: 'Inter gum', quantity: 99, unit: 'Pcs' }] });
    } finally {
      armed = false;
      spy.mockRestore();
    }
    const doc = await h.raw(mr);
    // The submit went through first; the approver must decide on what was submitted (5), not on a later edit (99)
    expect({ submit: injected, status: doc.mrStatus, qty: doc.items[0].quantity, edit: edit.status }).toEqual({ submit: 200, status: 'pending_approval', qty: 5, edit: expect.any(Number) });
  });
});

describe('more lifecycle races', () => {
  test('cancel vs legacy approve vs review-lines ×3 rounds: one end state, never "cancelled but approved lines waiting to send"', async () => {
    for (let k = 0; k < 3; k += 1) {
      /* eslint-disable no-await-in-loop */
      const mr = await h.submittedMr([[`Cva ${k}`, 3]]);
      const res = await Promise.all([
        h.R.post(`${MR}/${idOf(mr)}/cancel`, { reason: 'not needed any more' }),
        h.B.post(`${MR}/${idOf(mr)}/approve`, { comment: 'approved ok' }),
        h.decide(mr, { [`Cva ${k}`]: { decision: 'hold' } }, h.C),
      ]);
      no5xx(res, `cancel vs approve ${k}`);
      const doc = await h.raw(mr);
      if (doc.mrStatus === 'cancelled') expect(doc.docstatus).toBe(2);
      await h.check(`cancel vs approve ${k}`, mr);
      /* eslint-enable no-await-in-loop */
    }
  });

  test('delete vs submit of a draft ×4 at once: either deleted or submitted, never both', async () => {
    for (let k = 0; k < 4; k += 1) {
      /* eslint-disable no-await-in-loop */
      const mr = await h.draftMr([[`Dvs ${k}`, 3]]);
      const [del, sub] = await Promise.all([h.R.delete(`${MR}/${idOf(mr)}`), h.submit(mr, h.R2)]);
      no5xx([del, sub], `delete vs submit ${k}`);
      const doc = await h.raw(mr);
      const deleted = doc.status === 2;
      // A deleted MR is never left "pending approval" in the review queue (and vice versa)
      expect({ k, bothWon: del.status === 200 && sub.status === 200 && (deleted ? doc.mrStatus === 'pending_approval' : false) }).toEqual({ k, bothWon: false });
      /* eslint-enable no-await-in-loop */
    }
  });
});
