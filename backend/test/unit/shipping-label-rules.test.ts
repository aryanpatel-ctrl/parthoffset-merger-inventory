/**
 * Shipping label rules (no database): the current form's required fields and messages, NOS and Bundle both or
 * neither, the shippers worked out from them (the leftover's handling asked for when the quantity is not whole
 * shippers), and each box's quantity and packing as the current PDF prints them.
 */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { addressLine, checkLabel, labelBoxes, shipperSizeText, shippersFor, weightText } from '../../src/modules/dispatch/domain/shipping-label-rules';

const refused = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof DomainError) return e.message;
    throw e;
  }
  return null;
};
const base = { companyName: 'Acme Pharma Ltd', senderCompanyName: 'Parth Offset', productName: 'Demo 40 carton', shippingAddress: 'Mumbai', billingAddress: 'Sampleville', quantity: 1050 };

describe('the label\'s fields', () => {
  test('required, with the current form\'s messages', () => {
    expect(refused(() => checkLabel({ ...base, companyName: ' ' }))).toBe('Company Name is required.');
    expect(refused(() => checkLabel({ ...base, companyName: 'x'.repeat(101) }))).toBe('Company Name cannot exceed 100 characters.');
    expect(refused(() => checkLabel({ ...base, shippingAddress: '' }))).toBe('Receiver is required.');
    expect(refused(() => checkLabel({ ...base, billingAddress: null }))).toBe('Sender is required.');
    expect(refused(() => checkLabel({ ...base, productName: undefined }))).toBe('Product Name is required.');
    expect(refused(() => checkLabel({ ...base, quantity: '' }))).toBe('Quantity is required.');
    expect(refused(() => checkLabel({ ...base, packing: 'Cartons' }))).toBe('Shipper Number is required.');
    expect(refused(() => checkLabel({ ...base, totalBoxes: 2 }))).toBe('Packing is required.');
    expect(refused(() => checkLabel({ ...base, packing: 'Cartons', totalBoxes: 0 }))).toBe('Total boxes must be a valid number greater than or equal to 1');
    expect(refused(() => checkLabel({ ...base, packing: 'Cartons', totalBoxes: 2, contact: 'B'.repeat(51) }))).toBe('Batch Number is at most 50 characters');
  });

  test('NOS and Bundle both or neither, each at least 1; the shippers and packing worked out from them', () => {
    expect(refused(() => checkLabel({ ...base, nos: 100 }))).toBe('Please provide both NOS and Bundle, or leave both empty.');
    expect(refused(() => checkLabel({ ...base, bundle: 5 }))).toBe('Please provide both NOS and Bundle, or leave both empty.');
    expect(refused(() => checkLabel({ ...base, nos: 0, bundle: 5 }))).toBe('NOS must be a valid number greater than 0.');
    expect(refused(() => checkLabel({ ...base, nos: 100, bundle: -1 }))).toBe('Bundle must be a valid number greater than 0.');
    // 1050 at 500 a shipper leaves 50: say where they go
    expect(refused(() => checkLabel({ ...base, nos: 100, bundle: 5 }))).toBe('Please select how to handle the leftover pieces.');
    expect(checkLabel({ ...base, nos: 100, bundle: 5, partialShipperHandling: 'separate' })).toMatchObject({ totalBoxes: 3, packing: '100 Nos x 5 Bundle', partialShipperHandling: 'separate' });
    expect(checkLabel({ ...base, nos: '100', bundle: '5', partialShipperHandling: 'add_to_last' })).toMatchObject({ totalBoxes: 2, nos: 100, bundle: 5 });
    // Whole shippers: no leftover handling kept; a typed packing kept
    expect(checkLabel({ ...base, quantity: '1000', nos: 100, bundle: 5, partialShipperHandling: 'separate', packing: '5 bundles of 100' })).toMatchObject({ totalBoxes: 2, partialShipperHandling: null, packing: '5 bundles of 100' });
    expect(refused(() => checkLabel({ ...base, nos: 100, bundle: 5, partialShipperHandling: 'separate', totalBoxes: 4 }))).toBe('1050 pieces at 500 a shipper (100 Nos x 5 Bundle) are 3 shippers, not 4');
    expect(refused(() => checkLabel({ ...base, nos: 100, bundle: 5, partialShipperHandling: 'later' }))).toBe('The leftover pieces go in a separate shipper or are added to the last (separate or add_to_last)');
    expect([shippersFor(300, 500, 'add_to_last'), shippersFor(300, 500, 'separate'), shippersFor(1000, 500, null)]).toEqual([1, 1, 2]);
  });
});

describe('each box as the PDF prints it', () => {
  const label = (quantity: number, nos: number | null, bundle: number | null, handling: string | null) => {
    const v = checkLabel({ ...base, quantity, nos, bundle, partialShipperHandling: handling, ...(nos ? {} : { packing: 'Cartons', totalBoxes: 2 }) });
    return labelBoxes(v).map((b) => `${b.boxNo}/${b.totalBoxes} ${b.quantityText} [${b.packing}]`);
  };

  test('full shippers and a separate part-filled one', () => {
    expect(label(1050, 100, 5, 'separate')).toEqual(['1/3 500 [100 Nos x 5 Bundle]', '2/3 500 [100 Nos x 5 Bundle]', '3/3 50 [100 Nos x 0 Bundle + 50 Box]']);
    expect(label(1250, 100, 5, 'separate')).toEqual(['1/3 500 [100 Nos x 5 Bundle]', '2/3 500 [100 Nos x 5 Bundle]', '3/3 250 [100 Nos x 2 Bundle + 50 Box]']);
  });

  test('the leftover added to the last full shipper', () => {
    expect(label(1250, 100, 5, 'add_to_last')).toEqual(['1/2 500 [100 Nos x 5 Bundle]', '2/2 700 + 50 = 750 [100 Nos x 7 Bundle + 50 Box]']);
    expect(label(1200, 100, 5, 'add_to_last')).toEqual(['1/2 500 [100 Nos x 5 Bundle]', '2/2 700 [100 Nos x 7 Bundle]']);
    // No full shipper: the one shipper holds the leftover alone (the current PDF counted 5 more bundles in)
    expect(label(300, 100, 5, 'add_to_last')).toEqual(['1/1 300 [100 Nos x 3 Bundle]']);
  });

  test('whole shippers, and without NOS and Bundle every box shows the whole quantity', () => {
    expect(label(1000, 100, 5, null)).toEqual(['1/2 500 [100 Nos x 5 Bundle]', '2/2 500 [100 Nos x 5 Bundle]']);
    expect(label(1050, null, null, null)).toEqual(['1/2 1050 [Cartons]', '2/2 1050 [Cartons]']);
  });

  test('shipper size, weights and addresses as printed', () => {
    expect(shipperSizeText('30 * 20 X 15 cm')).toBe('30x20x15 Cm');
    expect([shipperSizeText(''), weightText(null)]).toEqual([null, null]);
    expect([weightText('12.5 kgs'), weightText('8')]).toEqual(['12.5 Kg', '8 Kg']);
    expect(addressLine('Plot 12, Example Industrial Estate,\nRing Road,\n\n Sampleville')).toBe('Plot 12, Example Industrial Estate, Ring Road, Sampleville');
  });
});
