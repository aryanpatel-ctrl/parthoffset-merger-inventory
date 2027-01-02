import { describe, expect, test } from 'vitest';
import { operationCode, operationLabelCode, scannedCode } from '../../src/modules/manufacturing/scan.service';

describe('a scanned code', () => {
  test('is cleaned of the spaces and the line end a scanner sends; empty or too long is refused', () => {
    expect(scannedCode('  WO-2026-0128\r\n')).toBe('WO-2026-0128');
    expect(() => scannedCode('   ')).toThrow('Scan a code or type a number');
    expect(() => scannedCode(undefined)).toThrow('Scan a code or type a number');
    expect(() => scannedCode('x'.repeat(121))).toThrow('too long');
  });

  test("a work order's operation is its number, a slash and the operation", () => {
    expect(operationCode('WO-2026-0128/3')).toEqual({ number: 'WO-2026-0128', seq: 3 });
    expect(operationCode('WO-2026-0128 / 12')).toEqual({ number: 'WO-2026-0128', seq: 12 });
    expect(operationCode('WO-2026-0128')).toBeNull();
    expect(operationCode('WO-2026-0128/')).toBeNull();
    expect(operationCode(operationLabelCode('WO-2026-0128', 7))).toEqual({ number: 'WO-2026-0128', seq: 7 });
  });
});
