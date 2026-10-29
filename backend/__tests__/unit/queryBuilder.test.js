/**
 * ?filter= on list endpoints (core/utils/queryBuilder.js sanitizeFilter): known fields and comparison operators
 * only. It can neither read soft-deleted documents nor run server-side expressions.
 */
const mongoose = require('mongoose');
const { sanitizeFilter, schemaHasPath, parseFilter } = require('../../core/utils/queryBuilder');

const schema = new mongoose.Schema({
  poNumber: String,
  poStatus: String,
  status: Number,
  totalAmount: Number,
  supplier: mongoose.Schema.Types.ObjectId,
  items: [{ itemName: String, quantity: Number }],
  meta: mongoose.Schema.Types.Mixed,
});
const allowed = (key) => schemaHasPath(schema, key);

describe('schemaHasPath', () => {
  test('top-level, sub-document array and Mixed paths', () => {
    expect(allowed('poNumber')).toBe(true);
    expect(allowed('items.quantity')).toBe(true);
    expect(allowed('items.nope')).toBe(false);
    expect(allowed('meta.anything')).toBe(true);
    expect(allowed('nope')).toBe(false);
  });
});

describe('sanitizeFilter', () => {
  test('keeps plain values on known fields', () => {
    expect(sanitizeFilter({ poStatus: 'approved', totalAmount: 10 }, allowed)).toEqual({ poStatus: 'approved', totalAmount: 10 });
  });

  test('never lets a client touch the soft-delete flag or unknown fields', () => {
    expect(sanitizeFilter({ status: 2, secret: 1, poStatus: 'draft' }, allowed)).toEqual({ poStatus: 'draft' });
  });

  test('drops top-level operators and expressions ($where, $expr, $nor …); an $or of nothing allowed is dropped', () => {
    const q = sanitizeFilter({ $where: 'sleep(1000)', $expr: { $gt: ['$a', 1] }, $nor: [{ poStatus: 'x' }], $or: [{ status: 2 }], poStatus: 'draft' }, allowed);
    expect(q).toEqual({ poStatus: 'draft' });
  });

  test('the lists\' {$and: [pre, {$and: [...]}]} is kept, every clause sanitized by the same rules', () => {
    const q = sanitizeFilter({
      $and: [
        { poStatus: 'sent_to_vendor' },
        { $and: [{ poNumber: { $regex: 'PO-(2026', $options: 'i' } }, { status: 2 }, { $where: 'x' }, { unknownField: 1 }] },
        {},
      ],
    }, allowed);
    expect(q).toEqual({ $and: [{ poStatus: 'sent_to_vendor' }, { $and: [{ poNumber: { $regex: 'PO-\\(2026', $options: 'i' } }] }] });
    // nesting is bounded
    let deep = { poStatus: 'a' };
    for (let i = 0; i < 10; i += 1) deep = { $and: [deep] };
    expect(JSON.stringify(sanitizeFilter(deep, allowed))).not.toContain('poStatus');
  });

  test('keeps comparison operators with scalar values, drops the rest', () => {
    const q = sanitizeFilter({
      totalAmount: { $gte: 100, $lt: 500, $where: 'x', $function: {} },
      poStatus: { $in: ['draft', 'approved'] },
      supplier: { $ne: null },
    }, allowed);
    expect(q).toEqual({ totalAmount: { $gte: 100, $lt: 500 }, poStatus: { $in: ['draft', 'approved'] }, supplier: { $ne: null } });
  });

  test('a list becomes $in; nested objects inside $in are dropped', () => {
    expect(sanitizeFilter({ poStatus: ['a', 'b'] }, allowed)).toEqual({ poStatus: { $in: ['a', 'b'] } });
    expect(sanitizeFilter({ poStatus: { $in: [{ $gt: 1 }] } }, allowed)).toEqual({});
  });

  test('$regex is a literal contains search (escaped), $options only flags', () => {
    const q = sanitizeFilter({ poNumber: { $regex: 'PO-(2026', $options: 'i' } }, allowed);
    expect(q).toEqual({ poNumber: { $regex: 'PO-\\(2026', $options: 'i' } });
    expect(sanitizeFilter({ poNumber: { $options: 'i' } }, allowed)).toEqual({});
  });

  test('a service allow-list narrows the fields further', () => {
    const only = new Set(['poStatus']);
    expect(sanitizeFilter({ poStatus: 'draft', totalAmount: 1 }, (k) => only.has(k))).toEqual({ poStatus: 'draft' });
  });

  test('garbage in, empty query out', () => {
    expect(sanitizeFilter(null, allowed)).toEqual({});
    expect(sanitizeFilter([1, 2], allowed)).toEqual({});
    expect(sanitizeFilter(parseFilter('not json'), allowed)).toEqual({});
    expect(sanitizeFilter(parseFilter(encodeURIComponent('{"status":2}')), allowed)).toEqual({});
  });
});
