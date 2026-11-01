/**
 * Master-data rules (no database): GSTIN / PAN, units, item types and their details, paper conversions.
 */
import { describe, expect, test } from 'vitest';
import { gstinCheckChar, normaliseGstin, normalisePan, panOf, stateCodeOf } from '../../src/core/tax/gstin';
import { defaultPurchaseUoms, paperName, paperSheetsPerKg, parseAttributes } from '../../src/modules/masters/domain/item-types';
import { unitOf } from '../../src/modules/masters/domain/units';

describe('GSTIN and PAN', () => {
  test('a published example GSTIN passes; its state and PAN are read from it', () => {
    expect(normaliseGstin(' 27aapfu0939f1zv ')).toBe('27AAPFU0939F1ZV');
    expect([stateCodeOf('27AAPFU0939F1ZV'), panOf('27AAPFU0939F1ZV')]).toEqual(['27', 'AAPFU0939F']);
  });

  test('a wrong check character (a typing mistake) or a wrong shape is refused', () => {
    expect(() => normaliseGstin('27AAPFU0939F1ZW')).toThrow('wrong check character');
    expect(() => normaliseGstin('27AAPFU0939F1Z')).toThrow('Not a valid GSTIN');
    expect(gstinCheckChar('24AAACA1234A1Z')).toBe('Q');
    expect(() => normalisePan('ABCDE1234')).toThrow('Not a valid PAN');
  });
});

describe('units', () => {
  test('the current app\'s spelling, matched without regard to case', () => {
    expect([unitOf('sheets'), unitOf('KG'), unitOf('Ream')]).toEqual(['Sheets', 'Kg', 'Ream']);
    expect(() => unitOf('bags')).toThrow('Unknown unit "bags"');
  });
});

describe('item types', () => {
  test('paper details are checked; unknown fields are refused', () => {
    expect(parseAttributes('paper', { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 })).toMatchObject({ gsm: 300 });
    expect(() => parseAttributes('paper', { quality: 'Art Card' })).toThrow(/Paper details: gsm/);
    expect(() => parseAttributes('paper', { quality: 'Art Card', gsm: 300, colour: 'white' })).toThrow(/Unrecognized key/);
    expect(() => parseAttributes('other', { anything: 1 })).toThrow(/Other details/);
  });

  test('paper is named as the current app names it', () => {
    expect(paperName({ quality: 'Art Card', gsm: 300, mill: 'ITC' })).toBe('Art Card - 300 GSM - ITC');
    expect(paperName({ quality: 'Duplex', gsm: 350 })).toBe('Duplex - 350 GSM');
  });

  test('paper by the kg: 300 GSM at 23 × 36 inches is about 6.24 sheets per kg; Ream = 500 sheets', () => {
    // 1000 g ÷ (300 g/m² × 0.5842 m × 0.9144 m) = 6.239948
    expect(paperSheetsPerKg(300, 23, 36)).toBe(6.239948);
    expect(defaultPurchaseUoms('paper', 'Sheets', { quality: 'Art Card', gsm: 300, widthIn: 23, lengthIn: 36 }).map((u) => u.uom)).toEqual(['Ream', 'Kg']);
    expect(defaultPurchaseUoms('paper', 'Sheets', { quality: 'Art Card', gsm: 300 }).map((u) => u.uom)).toEqual(['Ream']); // no size: no Kg
    expect(defaultPurchaseUoms('ink', 'Kg', {})).toEqual([]);
  });
});
