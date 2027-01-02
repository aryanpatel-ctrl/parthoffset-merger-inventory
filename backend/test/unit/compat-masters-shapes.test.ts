/**
 * The masters' mappings of the compatibility layer (src/compat/inventory/masters/old-masters.ts): the platform's
 * supplier master and item master as the current app's Supplier, Vendor, Paper and InkAndChemical documents, and the
 * current screens' bodies back to the platform's inputs (only the fields sent).
 */
import { describe, expect, test } from 'vitest';
import {
  cityObject, countryObject, dropdownStatus, findDuplicates, inkInput, ItemRecord, listStatus, oldInk, oldPaper, oldSupplier, oldVendor,
  paperInput, placeName, searchWords, sizeIn, sizeOut, stateObject, statusChange, supplierInput, SupplierRecord, vendorInput, stockLevelIn,
} from '../../src/compat/inventory/masters/old-masters';

const SUP = '3eed1b97-1b49-4317-85b6-138c25079fcd';
const USER = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const AT = new Date('2026-10-31T05:00:00.000Z');
const UUIDISH = /[0-9a-f]{8}-[0-9a-f]{4}-/i;

const supplier = (over: Partial<SupplierRecord> = {}): SupplierRecord => ({
  id: SUP, tenantId: USER, code: 'SUP0001', name: 'Alpha Paper House', mailingName: 'Alpha', gstRegistrationType: 'registered', gstin: '24AAACA1234A1ZQ',
  pan: 'AAACA1234A', stateCode: '24', country: 'India', state: 'Gujarat', city: 'Ahmedabad', pincode: '380001', address: 'Ring Road', factoryAddress: null,
  phone: '9876543210', email: 'patelaryan2707+alpha@gmail.com', website: null, contactName: 'Ravi', contactPhone: '9876500000', contactEmail: null,
  paymentTerms: '30 days', paymentTermsTemplateId: null, defaultPriceListId: null, whatsappNumber: null, whatsappGroupId: null, whatsappConsent: null, itemTypes: ['paper'], roles: ['material'], status: 1, createdBy: USER,
  createdAt: AT, updatedAt: AT, ...over,
});

const item = (over: Partial<ItemRecord> = {}): ItemRecord => ({
  id: SUP, tenantId: USER, code: 'PAP00001', itemType: 'paper', name: 'Art Card - 300 GSM - ITC', description: null, stockUom: 'Sheets', hsnCode: '4810',
  gstRate: 12, taxes: [], rate: '8.5000', rateUom: 'Sheets', shelfLifeDays: null, stockSection: 'store',
  attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36, isStandardPaper: true }, paperTypeId: null, status: 1, createdBy: USER,
  hasVariants: false, variantOf: null, qualityValueId: null, millValueId: null, itemGroupId: null, purchaseUom: null, overDeliveryReceiptAllowance: null, ownerClientId: null, scrapOwner: null, systemKey: null,
  createdAt: AT, updatedAt: AT, purchaseUoms: [{ uom: 'Ream', factor: 500 }], stockLevel: { reorderLevel: 50, reorderQty: 100 }, ...over,
});

describe('suppliers', () => {
  test('a supplier as the current Supplier document: its field names, location objects, 24-hex ids only', () => {
    const s = oldSupplier(supplier());
    expect(s).toMatchObject({
      _id: '3eed1b971b49431785b6138c', supplierCode: 'SUP0001', supplierName: 'Alpha Paper House', phoneNo: '9876543210', officeAddress: 'Ring Road',
      country: { name: 'India', iso2: 'IN' }, state: { name: 'Gujarat', iso2: 'GJ' }, city: { id: 'Ahmedabad', name: 'Ahmedabad' }, gstNo: '24AAACA1234A1ZQ',
      gstRegistrationType: 'registered', concernPersonName: 'Ravi', concernPersonPhoneNo: '9876500000', whatsappConsent: { given: false }, itemTypes: ['paper'], status: 1,
      createdBy: { _id: '9a1b2c3d4e5f4a6b8c7d0e1f', name: null },
    });
    expect(JSON.stringify(s)).not.toMatch(UUIDISH);
    expect(oldSupplier(supplier({ state: null, city: null })).state).toBeNull();
  });

  test('the journey specs\' body: names in, only what was sent (no status, no country)', () => {
    expect(supplierInput({ supplierName: 'Alpha Paper House', itemTypes: ['paper'], state: { name: 'Gujarat' }, gstRegistrationType: 'registered', gstNo: '24AAACA1234A1ZQ', status: 1 }))
      .toEqual({ name: 'Alpha Paper House', itemTypes: ['paper'], state: 'Gujarat', gstRegistrationType: 'registered', gstin: '24AAACA1234A1ZQ' });
    expect(supplierInput({ supplierName: 'Alpha Paper House Pvt Ltd' })).toEqual({ name: 'Alpha Paper House Pvt Ltd' });
  });

  test('the form\'s whole body: location objects as names, contact fields renamed, unknown fields dropped, empty texts cleared', () => {
    const body = {
      _id: 'x', supplierCode: 'SUP0001', supplierName: 'Alpha', mailingName: 'Alpha', phoneNo: '9876543210', officeAddress: 'Ring Road', country: { name: 'India', iso2: 'IN' },
      state: { name: 'Gujarat', iso2: 'GJ' }, city: { id: 'Ahmedabad', name: 'Ahmedabad' }, dist: '', pincode: '380001', email: '', concernPersonName: 'Ravi',
      concernPersonPhoneNo: '9876500000', concernPersonEmail: null, createdBy: { _id: 'u' }, whatsappConsent: { given: false }, status: '1',
    };
    expect(supplierInput(body)).toEqual({
      code: 'SUP0001', name: 'Alpha', mailingName: 'Alpha', phone: '9876543210', address: 'Ring Road', country: 'India', state: 'Gujarat', city: 'Ahmedabad', pincode: '380001',
      email: null, contactName: 'Ravi', contactPhone: '9876500000', contactEmail: null,
    });
  });

  test('locations: names to the forms\' objects and back', () => {
    expect(countryObject('India')).toEqual({ name: 'India', iso2: 'IN' });
    expect(countryObject('Nepal')).toEqual({ name: 'Nepal', iso2: '' });
    expect(stateObject('Maharashtra')).toEqual({ name: 'Maharashtra', iso2: 'MH' });
    expect(stateObject('Bagmati', 'Nepal')).toEqual({ name: 'Bagmati', iso2: '' });
    expect(cityObject(null)).toBeNull();
    expect([placeName({ name: ' Gujarat ', iso2: 'GJ' }), placeName('Gujarat'), placeName(''), placeName(undefined)]).toEqual(['Gujarat', 'Gujarat', null, undefined]);
  });

  test('the status a PUT sends: Cancel and Inactive deactivate with the reason, Revoke reactivates, none: no change', () => {
    expect(statusChange({ status: 3, editReasons: 'dup', cancelReason: 'duplicate entry' })).toEqual({ to: 0, reason: 'duplicate entry' });
    expect(statusChange({ status: 1, isRevoked: true })).toEqual({ to: 1, reason: 'Revoked' });
    expect(statusChange({ status: '1' })).toEqual({ to: 1, reason: null });
    expect(statusChange({ status: 0, editReasons: ['closed', 'moved'] })).toEqual({ to: 0, reason: 'closed, moved' });
    expect(statusChange({ supplierName: 'x' })).toBeNull();
  });

  test('list and dropdown status: the current tabs as the platform\'s active / inactive / all', () => {
    expect([undefined, '', 'all', '1', '0', '2', '3', 'deleted'].map(listStatus)).toEqual(['all', 'all', 'all', undefined, '0', '0', '0', '0']);
    expect([undefined, '1', 'all', '0'].map(dropdownStatus)).toEqual([undefined, undefined, 'all', '0']);
  });

  test('duplicates: same GSTIN on an active supplier blocks; on an inactive one, and PAN / name / phone / email, warn', () => {
    const base = { id: 'a1', name: 'Alpha Paper House Pvt. Ltd.', code: 'SUP0001', gstin: '24AAACA1234A1ZQ', pan: 'AAACA1234A', phone: '+91 98765 43210', contactPhone: null, email: 'patelaryan2707+a@gmail.com', contactEmail: null, status: 1 };
    const r = findDuplicates({ gstNo: '24aaaca1234a1zq', supplierName: 'x' }, [base, { ...base, id: 'b2', code: 'SUP0002', status: 0 }]);
    expect(r.blocking).toEqual([{ field: 'gstNo', reason: 'Same GST No (24AAACA1234A1ZQ)', supplier: { _id: 'a1', supplierName: 'Alpha Paper House Pvt. Ltd.', supplierCode: 'SUP0001' } }]);
    expect(r.warnings[0].reason).toContain('same GST No (24AAACA1234A1ZQ) on an inactive supplier');
    const w = findDuplicates({ supplierName: 'Alpha Paper House Ltd', phoneNo: '9876543210', email: 'PATELARYAN2707+a@gmail.com' }, [base]);
    expect(w).toEqual({ blocking: [], warnings: [{ reason: 'very similar name, same phone (9876543210), same email (patelaryan2707+a@gmail.com)', supplier: { _id: 'a1', supplierName: 'Alpha Paper House Pvt. Ltd.', supplierCode: 'SUP0001' } }] });
    // 0000000000 ("not known", where the old data had no phone) is nobody's: never a duplicate
    expect(findDuplicates({ supplierName: 'Other Name', phoneNo: '0000000000' }, [{ ...base, phone: '0000000000', contactPhone: '0000000000' }])).toEqual({ blocking: [], warnings: [] });
  });

  test('dropdown words: every word, filler words left out, × as x', () => {
    expect(searchWords('Art Card 300 GSM', ['gsm'])).toEqual(['art', 'card', '300']);
    expect(searchWords(' 23×36 ')).toEqual(['23x36']);
    expect(searchWords(undefined)).toEqual([]);
  });
});

describe('vendors', () => {
  test('a tooling supplier as the current Vendor document (no machine on the platform)', () => {
    const v = oldVendor(supplier({ roles: ['tooling'], itemTypes: [] }));
    expect(v).toMatchObject({ _id: '3eed1b971b49431785b6138c', vendorCode: 'SUP0001', vendorName: 'Alpha Paper House', machineId: null, gstNo: '24AAACA1234A1ZQ' });
    expect(v).not.toHaveProperty('supplierName');
  });

  test('a new vendor is a supplier with the role tooling; its GST registration from its GSTIN; an edit keeps a type that still fits', () => {
    expect(vendorInput({ vendorName: 'Ajanta Plates', vendorCode: 'PARV0001', phoneNo: '9876543210' })).toEqual({ name: 'Ajanta Plates', code: 'PARV0001', phone: '9876543210', gstRegistrationType: 'unregistered', roles: ['tooling'] });
    expect(vendorInput({ vendorName: 'Ajanta', gstNo: '24AAACA1234A1ZQ' })).toMatchObject({ gstin: '24AAACA1234A1ZQ', gstRegistrationType: 'registered', roles: ['tooling'] });
    expect(vendorInput({ gstNo: '24AAACA1234A1ZQ' }, { gstRegistrationType: 'composition', gstin: '24AAACA1234A1ZQ' })).toEqual({ gstin: '24AAACA1234A1ZQ', gstRegistrationType: 'composition' });
    expect(vendorInput({ gstNo: '' }, { gstRegistrationType: 'registered', gstin: '24AAACA1234A1ZQ' })).toEqual({ gstin: null, gstRegistrationType: 'unregistered' });
    expect(vendorInput({ vendorName: 'Renamed' }, { gstRegistrationType: 'registered', gstin: '24AAACA1234A1ZQ' })).toEqual({ name: 'Renamed' });
  });
});

describe('paper and ink & chemical', () => {
  test('a paper item as the current Paper document: its details, sizes as the form shows them, units with conversionFactor', () => {
    const p = oldPaper(item());
    expect(p).toMatchObject({
      _id: '3eed1b971b49431785b6138c', code: 'PAP00001', name: 'Art Card - 300 GSM - ITC', quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23.00 (584.20 mm)',
      sizeLength: '36.00 (914.40 mm)', isStandardPaper: 'Yes', hsnCode: '4810', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], purchaseRate: 8.5,
      purchaseRateUom: 'Sheets', reOrderQty: 100, minimumStockLevel: 50, otherStockCode: null, productGroupName: null, status: 1,
    });
    expect(JSON.stringify(p)).not.toMatch(UUIDISH);
    // No reorder level: the form's minimum and reorder quantity are empty
    expect(oldPaper(item({ stockLevel: null }))).toMatchObject({ reOrderQty: null, minimumStockLevel: null });
  });

  test('a Paper body as the platform\'s paper item: sizes in inches, Yes / No, numbers from text, no purchase units on a new one = the type\'s', () => {
    expect(paperInput({ quality: 'Art Card', gsm: '300', mill: 'ITC', sizeWidth: '23.00 (584.20 mm)', sizeLength: '36', isStandardPaper: 'Yes', purchaseRate: '8', reOrderQty: '100', minimumStockLevel: '', purchaseUoms: [], productGroupName: 'Board', status: 1 }))
      .toEqual({ itemType: 'paper', rate: 8, attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36, isStandardPaper: true } });
    // The minimum and reorder quantity are the item's reorder level, not the item's own (undefined: not sent, null: sent empty)
    expect([stockLevelIn({ reOrderQty: '100', minimumStockLevel: '' }, 'paper'), stockLevelIn({ reOrderQuantity: 5 }, 'ink'), stockLevelIn({}, 'paper')])
      .toEqual([{ level: null, qty: 100 }, { level: undefined, qty: 5 }, { level: undefined, qty: undefined }]);
    expect([sizeIn('23.5'), sizeIn(''), sizeIn('wide'), sizeOut(23.5)]).toEqual([23.5, null, 'wide', '23.50 (596.90 mm)']);
    // In cm (owner 2026-11-03): kept in inches; "(… mm)" is always inches and "(… in)" always cm, whatever the unit
    expect([sizeIn('58.42', 'cm'), sizeIn(60, 'cm'), sizeIn('58.42 (23.00 in)'), sizeIn('23.00 (584.20 mm)', 'cm')]).toEqual([23, 23.622047, 23, 23]);
    expect(paperInput({ quality: 'Art Card', gsm: '300', sizeUnit: 'cm', sizeWidth: '58.42', sizeLength: '91.44 (36.00 in)' }).attributes)
      .toEqual({ quality: 'Art Card', gsm: 300, widthIn: 23, lengthIn: 36, sizeUnit: 'cm' });
    // An edit in a cm paper's unit; back to inches clears the unit
    expect(paperInput({ sizeWidth: '60' }, { quality: 'Art Card', gsm: 300, widthIn: 23, sizeUnit: 'cm' }).attributes).toMatchObject({ widthIn: 23.622047, sizeUnit: 'cm' });
    expect(paperInput({ sizeUnit: 'inch', sizeWidth: '25' }, { quality: 'Art Card', gsm: 300, widthIn: 23, sizeUnit: 'cm' }).attributes).toEqual({ quality: 'Art Card', gsm: 300, widthIn: 25 });
    expect([oldPaper(item()).sizeUnit, oldPaper(item({ attributes: { quality: 'Art Card', gsm: 300, widthIn: 23, lengthIn: 36, sizeUnit: 'cm' } })).sizeUnit]).toEqual(['inch', 'cm']);
  });

  test('a Paper edit: the details sent over the stored ones (one sent empty is cleared), the rest kept', () => {
    const before = { quality: 'Art Card', gsm: 300, mill: 'ITC', finish: 'Gloss' };
    expect(paperInput({ mill: 'JK', finish: '' }, before)).toEqual({ attributes: { quality: 'Art Card', gsm: 300, mill: 'JK' } });
    expect(paperInput({ status: 3, cancelReason: 'x' }, before)).toEqual({});
    expect(paperInput({ purchaseUoms: [] }, before)).toEqual({ purchaseUoms: [] });
  });

  test('an ink item as the current InkAndChemical document, and its body back (the item code is the platform\'s code)', () => {
    const ink = item({ itemType: 'ink', code: 'INK001', name: 'Process Cyan', stockUom: 'Kg', rateUom: 'Kg', attributes: { materialQuality: 'Premium', packing: '1 Kg tin' }, purchaseUoms: [] });
    expect(oldInk(ink)).toMatchObject({ materialName: 'Process Cyan', itemCode: 'INK001', materialQuality: 'Premium', packing: '1 Kg tin', unitSymbol: 'Kg', purchaseUnit: 'Kg', supplierName: null, estimatedRate: null });
    expect(inkInput({ materialName: 'Process Cyan', itemCode: 'INK001', materialQuality: 'Premium', packing: '1 Kg tin', unitSymbol: 'Kg', purchaseRate: '450', supplierName: 'x', estimatedRate: '400', reOrderQuantity: '5' }))
      .toEqual({ itemType: 'ink', code: 'INK001', name: 'Process Cyan', stockUom: 'Kg', rate: 450, attributes: { materialQuality: 'Premium', packing: '1 Kg tin' } });
    expect(inkInput({ density: '1.2' }, { materialQuality: 'Premium' })).toEqual({ attributes: { materialQuality: 'Premium', density: '1.2' } });
  });
});
