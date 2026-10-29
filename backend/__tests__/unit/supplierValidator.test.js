/**
 * Supplier update rules: an update that leaves the item types out keeps the saved ones. The create rules give a
 * new supplier an empty list; the update rules used to inherit that default and erased a supplier's item types,
 * which then hid it from every RFQ (the RFQ form lists only suppliers of the MR's item types).
 */
const { createSupplierSchema, updateSupplierSchema } = require('../../modules/master/validators/supplier.validator');

describe('supplier validator', () => {
  test('an update without item types does not touch them', () => {
    const { value, error } = updateSupplierSchema.validate({ email: 'orders@example.com' });
    expect(error).toBeUndefined();
    expect(value).not.toHaveProperty('itemTypes');
  });

  test('an update with item types still checks them', () => {
    expect(updateSupplierSchema.validate({ itemTypes: ['paper', 'other'] }).error).toBeUndefined();
    expect(updateSupplierSchema.validate({ itemTypes: ['metal'] }).error).toBeDefined();
  });

  test('a new supplier without item types gets an empty list', () => {
    const { value } = createSupplierSchema.validate({ supplierName: 'New Supplier' });
    expect(value.itemTypes).toEqual([]);
  });
});
