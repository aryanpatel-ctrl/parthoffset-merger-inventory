/**
 * Deferred masters fixes (2026-11-28): one location shape for clients, suppliers and vendors (MASTERS-18), the
 * category / paper type code prefixes as settings (MASTERS-17), the status words the screens' registry uses
 * (FRONTEND-SHARED-06) and the GST registrations that need a GST No in the enums.
 */
import { describe, expect, test } from 'vitest';
import { cityObject, countryObject, isIndiaName, placeName, stateObject } from '../../src/compat/location-shapes';
import * as inventoryShapes from '../../src/compat/inventory/masters/old-masters';
import * as orderShapes from '../../src/compat/orders/masters/master-shapes';
import { inventoryEnums } from '../../src/compat/inventory/stock/old-enums';
import { NEEDS_GSTIN } from '../../src/modules/masters/domain/parties';
import { CODE_PREFIX } from '../../src/modules/masters/domain/categories';

describe('one location shape', () => {
  test('iso2 is "" when unknown, a city is { id, name }; clients and suppliers share it', () => {
    expect(countryObject('India')).toEqual({ name: 'India', iso2: 'IN' });
    expect(countryObject('Nepal')).toEqual({ name: 'Nepal', iso2: '' });
    expect(stateObject('Gujarat', 'India')).toEqual({ name: 'Gujarat', iso2: 'GJ' });
    expect(stateObject('Gujarat', null)).toEqual({ name: 'Gujarat', iso2: 'GJ' });
    expect(stateObject('Bagmati', 'Nepal')).toEqual({ name: 'Bagmati', iso2: '' });
    expect(cityObject('Vapi')).toEqual({ id: 'Vapi', name: 'Vapi' });
    expect([cityObject(''), countryObject(null), stateObject(undefined)]).toEqual([null, null, null]);
    expect(isIndiaName('IN') && isIndiaName(' india ') && !isIndiaName('')).toBe(true);
    // The same functions on both sides of the compat layer
    expect(inventoryShapes.cityObject).toBe(cityObject);
    expect(orderShapes.stateObject).toBe(stateObject);
  });

  test('placeName: the order masters read a location not sent as null, the inventory masters as undefined', () => {
    expect([placeName({ name: ' Surat ' }), placeName('Surat'), placeName(''), placeName(undefined)]).toEqual(['Surat', 'Surat', null, undefined]);
    expect([orderShapes.placeName({ name: ' Surat ' }), orderShapes.placeName(undefined), orderShapes.placeName('')]).toEqual(['Surat', null, null]);
  });

  test('a client shows its office city as { id, name } (the form compares office and factory cities by id)', () => {
    const client = orderShapes.oldClient({ id: 'c1', name: 'Mehta', addresses: [{ kind: 'office', address: 'A', country: 'India', state: 'Gujarat', city: 'Ahmedabad' }] }) as Record<string, unknown>;
    expect(client.officeCity).toEqual({ id: 'Ahmedabad', name: 'Ahmedabad' });
    expect(client.officeState).toEqual({ name: 'Gujarat', iso2: 'GJ' });
  });
});

describe('code prefixes', () => {
  const { DEFAULT_CODE_PREFIXES, oldCategory, oldPaperType, oldProduct, paperTypeInput, withoutPrefix, withPrefix } = orderShapes;
  test('the defaults keep today\'s PARC- / PARPT-', () => {
    expect(DEFAULT_CODE_PREFIXES).toEqual({ category: 'PARC-', paperType: 'PARPT-' });
    expect(oldCategory({ id: 'c', name: 'Box', code: 'BO', paperTypes: [{ id: 'p', name: 'Art Paper', code: 'AP' }] })).toMatchObject({ code: 'PARC-BO', allowedPaperTypes: [{ code: 'PARPT-AP' }] });
    expect(withoutPrefix('PARC-', 'PARC-BO')).toBe('BO');
    expect(withoutPrefix('PARC-', 'parc bo')).toBe('bo');
  });

  test('a prefix set shows on categories, their paper types and products, and is taken off what the forms send', () => {
    const prefixes = { category: 'CAT-', paperType: 'PT-' };
    expect(oldCategory({ id: 'c', name: 'Box', code: 'BO', paperTypes: [{ id: 'p', code: 'AP' }] }, { prefixes })).toMatchObject({ code: 'CAT-BO', allowedPaperTypes: [{ code: 'PT-AP' }] });
    expect(oldPaperType({ id: 'p', code: 'AP' }, prefixes).code).toBe('PT-AP');
    expect((oldProduct({ id: 'x', category: { id: 'c', name: 'Box', code: 'BO' }, client: { id: 'k', name: 'K' } }, { prefixes }).category as Record<string, unknown>).code).toBe('CAT-BO');
    expect(paperTypeInput({ code: 'PT-AP' }, prefixes)).toEqual({ code: 'AP' });
    // No prefix: the bare code
    expect([withPrefix('', 'BO'), withoutPrefix('', ' BO ')]).toEqual(['BO', 'BO']);
    expect(CODE_PREFIX.test('PARC-') && CODE_PREFIX.test('') && !CODE_PREFIX.test('A B')).toBe(true);
  });
});

describe('enums', () => {
  test('status words are the screens\' status registry\'s', () => {
    const s = inventoryEnums().statuses as Record<string, { value: string; label: string }[]>;
    const word = (doc: string, value: string) => s[doc].find((o) => o.value === value)?.label;
    expect([word('mr', 'under_review'), word('mr', 'fulfilled'), word('po', 'supplier_rejected'), word('grn', 'qc_passed'), word('grn', 'posted'), word('rfq', 'po_generated'), word('purchaseReturn', 'draft')])
      .toEqual(['In review', 'Fulfilled', 'Supplier rejected', 'QC done', 'Posted', 'Sent for PO', 'Not sent']);
  });

  test('the GST registrations that need a GST No are the server\'s own list', () => {
    expect(inventoryEnums().gstNeededFor).toEqual([...NEEDS_GSTIN]);
  });
});
