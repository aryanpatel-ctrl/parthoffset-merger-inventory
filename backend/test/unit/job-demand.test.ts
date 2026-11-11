/**
 * Job Material Demand's rules: what was reserved, issued and returned is the item's, read live, and laid over its lines in
 * order; an MR asks each material once however many products use it.
 */
import { describe, expect, test } from 'vitest';
import { mrLinesOf, spreadOver } from '../../src/modules/production/domain/job-demand';

const line = (itemId: string, required: number) => ({ itemId, required, requiredStock: required });
const fig = (reserved: number, issued: number, returned: number) => ({ reserved, issued, returned });

describe('figures over an item\'s lines', () => {
  test('nothing yet: remaining is all of it', () => {
    expect(spreadOver([line('film', 72)], new Map())[0]).toMatchObject({ reserved: 0, issued: 0, returned: 0, remaining: 72 });
  });

  test('one line: issued, returned and what is still to go out', () => {
    expect(spreadOver([line('film', 72)], new Map([['film', fig(10, 50, 8)]]))[0]).toMatchObject({ reserved: 10, issued: 50, returned: 8, remaining: 30 });
  });

  test('two products of one glue: the first filled, then the next, adding up to the item', () => {
    const [a, b] = spreadOver([line('glue', 2), line('glue', 2)], new Map([['glue', fig(1, 3, 0)]]));
    expect([a.issued, a.reserved, a.remaining, b.issued, b.reserved, b.remaining]).toEqual([2, 0, 0, 1, 1, 1]);
  });

  test('more out than the job asks stays on the last line: seen, never lost', () => {
    const [a, b] = spreadOver([line('glue', 2), line('glue', 2)], new Map([['glue', fig(0, 5, 0)]]));
    expect([a.issued, b.issued, b.remaining]).toEqual([2, 3, 0]);
  });

  test('another item\'s figures don\'t touch this line', () => {
    expect(spreadOver([line('film', 72)], new Map([['glue', fig(1, 1, 1)]]))[0].issued).toBe(0);
  });
});

test('an MR asks a material once, the products added up, each saying what it is for', () => {
  const lines = mrLinesOf([
    { itemId: 'glue', quantity: 0.204, uom: 'Kg', how: 'per piece', orderNumber: 'OR-6' }, { itemId: 'glue', quantity: 0.204, uom: 'Kg', how: 'per piece', orderNumber: 'OR-7' },
    { itemId: 'plate', quantity: 4, uom: 'Nos', how: '4 plates', orderNumber: null },
  ]);
  expect(lines).toEqual([{ itemId: 'glue', quantity: 0.408, uom: 'Kg', for: ['OR-6: per piece', 'OR-7: per piece'] }, { itemId: 'plate', quantity: 4, uom: 'Nos', for: ['4 plates'] }]);
});
