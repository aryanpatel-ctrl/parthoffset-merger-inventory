/**
 * The enum catalogue the screens read (modules/inventory/services/enums.js): every value the server accepts has a
 * label, statuses match the model enums, and nothing is listed twice.
 */
const { catalogue, PO_LINE_STATUSES } = require('../../modules/inventory/services/enums');
const C = require('../../core/config/constants');

const values = (list) => list.map((o) => o.value);

test('every list is [{ value, label }] with unique, non-empty labels', () => {
  const cat = catalogue();
  const maps = ['statuses', 'unitsByItemType', 'unitAliases'];
  const lists = [...Object.entries(cat).filter(([k]) => !maps.includes(k)).map(([, v]) => v), ...Object.values(cat.statuses), ...Object.values(cat.unitsByItemType)];
  lists.forEach((list) => {
    expect(Array.isArray(list)).toBe(true);
    list.forEach((o) => {
      expect(typeof o.value).toBe('string');
      expect(typeof o.label).toBe('string');
      expect(o.label.trim()).not.toBe('');
      expect(o.label).not.toMatch(/_/);
    });
    expect(new Set(values(list)).size).toBe(list.length);
  });
});

test('status lists mirror the constants the models enforce', () => {
  const { statuses } = catalogue();
  expect(values(statuses.po)).toEqual(Object.values(C.PO_STATUS));
  expect(values(statuses.mr)).toEqual(Object.values(C.MR_STATUS));
  expect(values(statuses.grn)).toEqual(Object.values(C.GRN_STATUS));
  expect(values(statuses.purchaseReturn)).toEqual(Object.values(C.PURCHASE_RETURN_STATUS));
  expect(values(statuses.poLine)).toEqual(PO_LINE_STATUSES);
  expect(statuses.po.find((s) => s.value === 'closed').label).toBe('Closed');
  expect(statuses.po.find((s) => s.value === 'sent_to_vendor').label).toBe('Sent to supplier');
});

test('rejection reasons match what the GRN quality check accepts', () => {
  const { rejectionReasons } = catalogue();
  const grnValidator = require('fs').readFileSync(require.resolve('../../modules/inventory/validators/grn.validator.js'), 'utf8');
  rejectionReasons.forEach((r) => expect(grnValidator).toContain(`'${r.value}'`));
});

test('units: every alias points at a listed unit, every item type lists only those, the stock spellings are canonical', () => {
  const { units, unitsByItemType, unitAliases } = catalogue();
  const { normalizeUom } = require('../../modules/inventory/services/uom');
  const listed = new Set(units.map((u) => u.value));
  Object.values(unitAliases).forEach((u) => expect(listed.has(u)).toBe(true));
  Object.values(unitsByItemType).forEach((list) => list.forEach((u) => expect(listed.has(u.value)).toBe(true)));
  units.forEach((u) => expect(normalizeUom(u.value)).toBe(u.value));
  ['kgs', 'Pieces', 'Liters', 'Reams', 'Meters', 'Boxes', 'Rolls'].forEach((old) => expect(listed.has(normalizeUom(old))).toBe(true));
});
