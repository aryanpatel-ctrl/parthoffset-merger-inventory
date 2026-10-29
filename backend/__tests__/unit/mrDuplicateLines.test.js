/**
 * mrDuplicateLines (2026-10-26 review): server-built lines of one item merge across units of the same stock unit;
 * substitute lines are never duplicates; `involving` limits a refusal to the lines just changed.
 */
const { mergeDuplicateLines, duplicatesOf, duplicateMessage } = require('../../modules/inventory/services/mrDuplicateLines');

const paper = (over) => ({ itemType: 'paper', item: '64b7f0c2a1b2c3d4e5f60718', itemName: 'Maplitho', stockUom: 'Sheets', ...over });

test('Ream and Sheets of one paper become one line, in the first line\'s unit', () => {
  const merged = mergeDuplicateLines([paper({ quantity: 2, unit: 'Ream', conversionFactor: 500 }), paper({ quantity: 100, unit: 'Sheets', conversionFactor: 1 })]);
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({ unit: 'Ream', quantity: 2.2 });
});

test('lines with no common stock unit stay apart', () => {
  const merged = mergeDuplicateLines([
    { itemType: 'other', itemName: 'Glue', quantity: 2, unit: 'Drum' },
    { itemType: 'other', itemName: 'Glue', quantity: 5, unit: 'Kg' },
  ]);
  expect(merged).toHaveLength(2);
});

test('a substitute line is never a duplicate; involving limits the refusal', () => {
  const lines = [{ itemType: 'other', itemName: 'A' }, { itemType: 'other', itemName: 'B' }, { itemType: 'other', itemName: 'B', substituteOf: 'x' }];
  expect(duplicatesOf(lines)).toEqual([]);
  const old = [{ itemType: 'other', itemName: 'A' }, { itemType: 'other', itemName: 'A' }, { itemType: 'other', itemName: 'C' }];
  expect(duplicateMessage(old)).toBe('A is already on line 1. Change its quantity instead.');
  expect(duplicateMessage(old, { involving: new Set([2]) })).toBe('');
  expect(duplicateMessage(old, { involving: new Set([1]) })).toBe('A is already on line 1. Change its quantity instead.');
});
