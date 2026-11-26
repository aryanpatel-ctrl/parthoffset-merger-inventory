/**
 * The order flow's master-data rules (no database): code patterns with the category part, category and paper type
 * codes, client GST details and addresses, product GSM, size, rate and the reasons for a rate or GSM change.
 */
import { describe, expect, test } from 'vitest';
import { abbreviation, categoryCode, categoryCodeFromName, defaultSizeDimensions, paperTypeCode, paperTypeIdsOf } from '../../src/modules/masters/domain/categories';
import { checkCodePattern, renderCode, sameNumberRegex } from '../../src/modules/masters/domain/code-patterns';
import { idOf, masterName } from '../../src/common/fields';
import { STANDARD_ORDER_MODES } from '../../src/modules/masters/domain/order-modes';
import { INDIAN_STATES, sameState, stateCodeOfName, stateNameOfCode } from '../../src/core/tax/indian-states';
import { placeOfSupply, placeOfSupplyView } from '../../src/core/tax/place-of-supply';
import { checkAddress, checkAddresses, checkPincode, clientStateCode, gstDetails } from '../../src/modules/masters/domain/parties';
import { checkGsm, checkGsmReason, checkRate, checkRateReason, effectiveDate, isRealChange, localToday, parseSize } from '../../src/modules/masters/domain/products';

describe('code patterns with parts', () => {
  test('P{#####}{CAT} gives the current app\'s product codes; a pattern without the part still works', () => {
    expect(renderCode('P{#####}{CAT}', 1, { CAT: 'BO' })).toBe('P00001BO');
    expect(renderCode('P{#####}{CAT}', 12, { CAT: 'LB' })).toBe('P00012LB');
    expect(renderCode('P{#####}{CAT}', 3)).toBe('P00003');
    expect(renderCode('PRD{#####}', 7, { CAT: 'BO' })).toBe('PRD00007');
    expect(renderCode('PARC{####}', 1)).toBe('PARC0001');
  });

  test('the same running number under any category is one number (an imported P00007LB keeps 7 from a Box)', () => {
    const same = new RegExp(sameNumberRegex('P{#####}{CAT}', 7, ['CAT']));
    expect(['P00007LB', 'P00007BO', 'P00007'].every((c) => same.test(c))).toBe(true);
    expect(['P00008BO', 'P000071BO', 'XP00007BO'].some((c) => same.test(c))).toBe(false);
    // 6 digits past 99999: P100000BO is number 100000, never 10000 + "0BO"
    expect(new RegExp(sameNumberRegex('P{#####}{CAT}', 10000, ['CAT'])).test('P100000BO')).toBe(false);
    expect(sameNumberRegex('CLI{####}', 1)).toBe('^CLI0001$');
  });

  test('patterns: one running number, no date parts, only the kind\'s own parts', () => {
    expect(() => checkCodePattern('P{#####}{CAT}', ['CAT'])).not.toThrow();
    expect(() => checkCodePattern('P{#####}{CAT}')).toThrow(/Unknown part \{CAT\}/);
    expect(() => checkCodePattern('P-{YYYY}-{#}', ['CAT'])).toThrow(/no date parts/);
    expect(() => checkCodePattern('{CAT}', ['CAT'])).toThrow(/exactly one running number/);
    expect(() => renderCode('P{#####}{CAT}', 1, { CAT: 'b o' })).toThrow(/Not a valid code part/);
  });
});

describe('categories and paper types', () => {
  test('codes from the name as the current app: its standard categories, else initials or first two letters', () => {
    expect(['Box', 'Label', 'Leaflet', 'Brochure', 'Catch Cover', 'Wall Calendar', 'Table Calendar', 'Visual - Ad'].map((n) => categoryCodeFromName(n)))
      .toEqual(['BO', 'LB', 'LF', 'BR', 'CC', 'WC', 'TC', 'VA']);
    expect([categoryCodeFromName('Mono Carton'), categoryCodeFromName('sticker'), categoryCodeFromName('3D Box')]).toEqual(['MC', 'ST', null]);
    expect([abbreviation('Art Paper'), abbreviation('Maplitho'), abbreviation('FBB'), abbreviation('Kraft-Liner (Brown)')]).toEqual(['AP', 'MA', 'FB', 'KL']);
    expect(categoryCode(' bx2 ')).toBe('BX2');
    expect(() => categoryCode('2BX')).toThrow(/starting with a letter/);
    expect(() => categoryCode('PARC-BO')).toThrow(/1 to 6 capital letters/);
  });

  test('boxes and catch covers are measured L x B x H; a category has at least one paper type', () => {
    expect([defaultSizeDimensions('Box'), defaultSizeDimensions('catch cover'), defaultSizeDimensions('Label')]).toEqual([3, 3, 2]);
    expect(() => paperTypeIdsOf([])).toThrow('A category needs at least one paper type');
    expect(() => paperTypeIdsOf(undefined)).toThrow('A category needs at least one paper type');
    expect(paperTypeIdsOf(['a', 'a', 'b'])).toEqual(['a', 'b']);
    expect([paperTypeCode(null, 'Art Paper'), paperTypeCode(' fbb-1 ', 'Folding Box Board')]).toEqual(['AP', 'FBB-1']);
  });

  test('names are trimmed with single spaces; ids are checked before they reach the database', () => {
    expect(masterName('  Art   Paper ', 'A paper type')).toBe('Art Paper');
    expect(() => masterName('   ', 'A paper type')).toThrow('A paper type needs a name');
    expect(() => idOf('12', 'client')).toThrow('Not a valid client id: 12');
    expect(() => idOf(undefined, 'category')).toThrow('Choose the category');
  });

  test('the standard order modes are the owner\'s list', () => {
    expect(STANDARD_ORDER_MODES).toEqual(['Courier', 'EMail', 'Physical', 'Whatsapp']);
  });
});

describe('clients: GST details and addresses', () => {
  test('with a GSTIN a client is registered, its PAN and GST state from it; without one, unregistered', () => {
    expect(gstDetails({ gstin: '27aapfu0939f1zv' })).toEqual({ gstRegistrationType: 'registered', gstin: '27AAPFU0939F1ZV', pan: 'AAPFU0939F', stateCode: '27', taxId: null });
    expect(gstDetails({ pan: 'abcde1234f' })).toMatchObject({ gstRegistrationType: 'unregistered', gstin: null, pan: 'ABCDE1234F' });
    expect(() => gstDetails({ gstin: '27AAPFU0939F1ZW' })).toThrow(/wrong check character/);
    expect(() => gstDetails({ gstRegistrationType: 'registered' })).toThrow('A registered client needs its GSTIN');
    expect(() => gstDetails({ gstin: '27AAPFU0939F1ZV', pan: 'ABCDE1234F' })).toThrow(/is not the one in GSTIN/);
    expect(gstDetails({ gstRegistrationType: 'overseas', taxId: 'DE811569869' })).toMatchObject({ gstin: null, taxId: 'DE811569869' });
    expect(() => gstDetails({ taxId: 'DE811569869' })).toThrow(/Only an overseas client/);
  });

  test('an address in India has its state, city, district and a 6-digit PIN code; elsewhere they are optional', () => {
    const office = { kind: 'office', address: '12 MIDC', state: 'Maharashtra', city: 'Pune', district: 'Pune', pincode: '411019' };
    expect(checkAddress(office, 1)).toMatchObject({ kind: 'office', country: 'India', pincode: '411019' });
    expect(() => checkAddress({ ...office, district: '' }, 1)).toThrow('Office address 1 in India needs its district');
    expect(() => checkAddress({ ...office, pincode: '041101' }, 1)).toThrow('Not a valid PIN code: 041101');
    expect(() => checkAddress({ kind: 'factory' }, 2)).toThrow('Factory address 2 needs its address');
    expect(() => checkAddress({ kind: 'warehouse', address: 'x' }, 1)).toThrow(/office or factory/);
    expect(checkAddress({ kind: 'factory', address: '1 High St', country: 'United Kingdom', pincode: 'SW1A 1AA' }, 1)).toMatchObject({ country: 'United Kingdom', state: null });
    expect(checkPincode('SW1A 1AA', 'United Kingdom')).toBe('SW1A 1AA');
  });

  test('one office and at most three factories (a main factory and two more units, as the current app)', () => {
    const f = { kind: 'factory', address: 'x', state: 'Gujarat', city: 'Sanand', district: 'Ahmedabad', pincode: '382110' };
    expect(checkAddresses([f, f, f])).toHaveLength(3);
    expect(() => checkAddresses([f, f, f, f])).toThrow('A client has at most 3 factory addresses');
    expect(() => checkAddresses([{ ...f, kind: 'office' }, { ...f, kind: 'office' }])).toThrow('A client has one office address');
  });
});

describe('clients: the GST state and the place of supply (owner decision 2026-10-31)', () => {
  const office = { kind: 'office', address: '12 MIDC', state: 'Maharashtra', city: 'Pune', district: 'Pune', pincode: '411019' };
  const factory = { kind: 'factory', address: 'Plot 25, GIDC', state: 'Gujarat', city: 'Halol', district: 'Panchmahal', pincode: '389350' };
  const unregistered = gstDetails({});

  test('the GST state list: every code once, the names as the current app\'s; names as people type them', () => {
    expect(INDIAN_STATES).toHaveLength(37);
    expect(new Set(INDIAN_STATES.map((s) => s.code)).size).toBe(37);
    expect(INDIAN_STATES.find((s) => s.code === '24')?.name).toBe('Gujarat');
    expect(['gujarat', '  GUJARAT ', 'Jammu & Kashmir', 'Daman and Diu', 'Orissa', 'Pondicherry', 'Andaman & Nicobar Islands', 'Telangana', 'Andhra Pradesh'].map(stateCodeOfName))
      .toEqual(['24', '24', '01', '26', '21', '34', '35', '36', '37']);
    expect([stateCodeOfName('Gujrat'), stateCodeOfName(''), stateCodeOfName(null)]).toEqual([null, null, null]);
    // A GSTIN still on an old code is the state it is part of now
    expect([stateNameOfCode('25'), stateNameOfCode('28'), stateNameOfCode('99')]).toEqual(['Dadra and Nagar Haveli and Daman and Diu', 'Andhra Pradesh', null]);
    expect([sameState('25', '26'), sameState('28', '37'), sameState('24', '27')]).toEqual([true, true, false]);
  });

  test('from the GSTIN; without one from the billing address (the office, else the first address); none overseas', () => {
    const registered = gstDetails({ gstin: '27AAPFU0939F1ZV' });
    // A GSTIN decides, whatever the addresses say
    expect(clientStateCode(registered, checkAddresses([factory]))).toBe('27');
    expect(clientStateCode(unregistered, checkAddresses([factory, office]))).toBe('27');
    expect(clientStateCode(unregistered, checkAddresses([factory]))).toBe('24');
    expect(clientStateCode(unregistered, checkAddresses([{ ...factory, state: 'dadra & nagar haveli' }]))).toBe('26');
    expect(clientStateCode(gstDetails({ gstRegistrationType: 'overseas' }), checkAddresses([{ kind: 'office', address: 'Unter den Linden 1', country: 'Germany' }]))).toBeNull();
    expect(() => clientStateCode(unregistered, [])).toThrow("Give the client's GSTIN or its address with the state: GST needs the place of supply");
    expect(() => clientStateCode(unregistered, checkAddresses([{ ...office, state: 'Gujrat' }])))
      .toThrow('Office address 1: "Gujrat" is not a state or union territory of India (GST state list): check its spelling');
    expect(() => clientStateCode(unregistered, checkAddresses([factory, { kind: 'office', address: '1 High St', country: 'United Kingdom' }])))
      .toThrow('Office address 2 is in United Kingdom: a client without a GSTIN takes its GST state from its address in India; make it overseas (export) or give its GSTIN');
  });

  test('the place of supply: CGST + SGST within the company\'s state, IGST for another state or an SEZ unit, export overseas', () => {
    const gujarat = { stateCode: '24' };
    expect(placeOfSupply(gujarat, { gstRegistrationType: 'unregistered', stateCode: '24' })).toEqual({ supplyType: 'intra_state', isInterState: false, stateCode: '24' });
    expect(placeOfSupply(gujarat, { gstRegistrationType: 'unregistered', stateCode: '27' })).toEqual({ supplyType: 'inter_state', isInterState: true, stateCode: '27' });
    expect(placeOfSupply(gujarat, { gstRegistrationType: 'registered', stateCode: '24' }).isInterState).toBe(false);
    expect(placeOfSupply(gujarat, { gstRegistrationType: 'sez', stateCode: '24' })).toEqual({ supplyType: 'inter_state', isInterState: true, stateCode: '24' });
    expect(placeOfSupply(gujarat, { gstRegistrationType: 'overseas', stateCode: null })).toEqual({ supplyType: 'export', isInterState: true, stateCode: null });
    expect(placeOfSupply({ stateCode: '26' }, { gstRegistrationType: 'registered', stateCode: '25' }).supplyType).toBe('intra_state');
    expect(() => placeOfSupply(gujarat, { gstRegistrationType: 'unregistered', stateCode: null })).toThrow('The client has no GST state: its place of supply is not known');
    expect(() => placeOfSupply({ stateCode: null }, { gstRegistrationType: 'unregistered', stateCode: '24' })).toThrow(/The company has no GST state/);
  });

  test('the place of supply as an order shows it (owner decision 2026-10-31): within the state, another state, export, in words and tax heads; not known: why', () => {
    const gujarat = { stateCode: '24' };
    expect(placeOfSupplyView(gujarat, { gstRegistrationType: 'registered', stateCode: '24' })).toEqual({
      supplyType: 'intra_state', label: 'Within the state', taxes: 'CGST + SGST', sez: false, clientStateCode: '24', clientState: 'Gujarat', companyStateCode: '24', companyState: 'Gujarat', note: null,
    });
    expect(placeOfSupplyView(gujarat, { gstRegistrationType: 'unregistered', stateCode: '27' })).toMatchObject({ supplyType: 'inter_state', label: 'Another state', taxes: 'IGST', clientState: 'Maharashtra' });
    expect(placeOfSupplyView(gujarat, { gstRegistrationType: 'sez', stateCode: '24' })).toMatchObject({ supplyType: 'inter_state', label: 'Another state (SEZ unit)', taxes: 'IGST', sez: true });
    expect(placeOfSupplyView(gujarat, { gstRegistrationType: 'overseas', stateCode: null })).toMatchObject({ supplyType: 'export', label: 'Export', taxes: 'IGST', clientState: null });
    // An old code is the state it is part of now
    expect(placeOfSupplyView({ stateCode: '26' }, { gstRegistrationType: 'registered', stateCode: '25' })).toMatchObject({ supplyType: 'intra_state', clientState: 'Dadra and Nagar Haveli and Daman and Diu' });
    expect(placeOfSupplyView(gujarat, { gstRegistrationType: 'unregistered', stateCode: null })).toEqual({
      supplyType: null, label: null, taxes: null, sez: false, clientStateCode: null, clientState: null, companyStateCode: '24', companyState: 'Gujarat', note: 'The client has no GST state: its place of supply is not known',
    });
  });
});

describe('products', () => {
  test('GSM is a whole number from 1 to 2000 (owner 2026-11-22: one limit with paper); a rate has at most 4 decimals (owner 2026-11-03: ₹0.185 a piece)', () => {
    expect(checkGsm('300')).toBe(300);
    expect(checkGsm(1000)).toBe(1000);
    expect(() => checkGsm(2001)).toThrow(/1 to 2000/);
    expect(() => checkGsm(250.5)).toThrow(/whole number/);
    expect(() => checkGsm(null)).toThrow('A product needs its GSM');
    expect([checkRate(12.5), checkRate('0.07'), checkRate(null), checkRate(10.07)]).toEqual([12.5, 0.07, null, 10.07]);
    expect([checkRate(0.185), checkRate('1.2345')]).toEqual([0.185, 1.2345]);
    expect(() => checkRate(1.23456)).toThrow('Rate has at most 4 decimals (1.23456)');
    expect(() => checkRate(-1)).toThrow(/0 or more/);
  });

  test('size: L x B, or L x B x H for boxes and catch covers, in one spelling', () => {
    expect(parseSize('10X20x 5', 3)).toBe('10 x 20 x 5');
    expect(parseSize(' 210 x 297.0 ', 2)).toBe('210 x 297');
    expect(parseSize('', 3)).toBeNull();
    expect(() => parseSize('10 x 20', 3)).toThrow(/sizes are L x B x H/);
    expect(() => parseSize('10 x 20 x 5', 2)).toThrow(/sizes are L x B \(/);
    expect(() => parseSize('10 x 0', 2)).toThrow(/each a number above 0/);
    expect(() => parseSize('A4', 2)).toThrow(/L x B or L x B x H/);
  });

  test('a rate or GSM change is from one value above 0 to another: the first value is no change', () => {
    expect([isRealChange(10, 12), isRealChange(null, 12), isRealChange(0, 12), isRealChange(10, null), isRealChange(10, 10)]).toEqual([true, false, false, false, false]);
  });

  test('reasons from the Reasons master (owner 2026-11-21: was a list in the code); one needing a note says what', () => {
    const rate = ['Price Hike', 'GSM Change', 'Paper Change', 'Process Change'].map((label) => ({ label, needsNote: false })).concat([{ label: 'Other', needsNote: true }]);
    const gsm = [{ label: 'Client Request', needsNote: false }, { label: 'Other', needsNote: true }];
    expect(checkRateReason('Price Hike, other:  supplier raised board rates', rate)).toBe('Price Hike, Other: supplier raised board rates');
    expect(() => checkRateReason('', rate)).toThrow(/Give the reason for the rate change/);
    expect(() => checkRateReason('Other', rate)).toThrow(/Say what the other reason/);
    expect(() => checkRateReason('Price Hike, Festival', rate)).toThrow('"Festival" is not a reason for a rate change (use: Price Hike, GSM Change, Paper Change, Process Change, Other)');
    expect(checkGsmReason('Client Request', gsm)).toBe('Client Request');
    expect(checkGsmReason('Other: stronger box', gsm)).toBe('Other: stronger box');
    expect(() => checkGsmReason('Price Hike', gsm)).toThrow(/not a reason for a GSM change/);
    // A company's own reason is taken; one it took off is not
    expect(checkRateReason('Festival', [{ label: 'Festival', needsNote: false }])).toBe('Festival');
  });

  test('made in the product master a change takes effect today; from an order document, its date (never the future)', () => {
    expect(localToday('Asia/Kolkata', new Date('2026-10-30T20:00:00Z'))).toBe('2026-10-31');
    expect(effectiveDate(undefined, 'product_master', '2026-10-30', 'rate')).toBe('2026-10-30');
    expect(() => effectiveDate('2026-10-29', 'product_master', '2026-10-30', 'rate')).toThrow(/takes effect today \(2026-10-30\), not 2026-10-29/);
    expect(effectiveDate('2026-10-29', 'order_received', '2026-10-30', 'rate')).toBe('2026-10-29');
    expect(() => effectiveDate('2026-11-02', 'sales_order_booking', '2026-10-30', 'GSM')).toThrow(/future date/);
    expect(() => effectiveDate('30/10/2026', 'order_received', '2026-10-30', 'rate')).toThrow(/a date like/);
  });
});
