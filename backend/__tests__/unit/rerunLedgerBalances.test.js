/**
 * scripts/rerun-ledger-balances.js: a lot's running balance in posting order, anchored on its quantity now (rows
 * written before 2026-10-24 carry it in the order they were written).
 */
const { balancesOf } = require('../../scripts/rerun-ledger-balances');

test('a receipt dated before an older entry gets the balance of its date; the later row follows; a right lot is left alone', () => {
  // Posting order: 30 on day −8 (written last, so it kept 100 → 130), then 100 on day −1 (written first: 0 → 100)
  const rows = [
    { _id: 'b', transactionId: 'TXN-2', quantity: 30, balanceBefore: 100, balanceAfter: 130 },
    { _id: 'a', transactionId: 'TXN-1', quantity: 100, balanceBefore: 0, balanceAfter: 100 },
  ];
  expect(balancesOf(rows, 130).map((c) => [c._id, c.now])).toEqual([['b', [0, 30]], ['a', [30, 130]]]);
  expect(balancesOf([{ _id: 'x', quantity: 10, balanceBefore: 0, balanceAfter: 10 }, { _id: 'y', quantity: -4, balanceBefore: 10, balanceAfter: 6 }], 6)).toEqual([]);
  // Stock from before the ledger: anchored on the quantity now, so the first row starts above zero
  expect(balancesOf([{ _id: 'z', quantity: -5, balanceBefore: 0, balanceAfter: -5 }], 15)[0].now).toEqual([20, 15]);
});
