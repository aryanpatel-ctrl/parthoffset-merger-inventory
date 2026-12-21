import { describe, expect, it } from 'vitest';
import { looksLikeDate, searchTokensOf, serialPattern, tokenOf } from '../../src/modules/sales/domain/list-search';

// The Order Received / SOB lists' search box as TEAM's app read it (several numbers, "sob 1921", dates)
describe('list search', () => {
  it('one plain text is searched as it is', () => {
    expect(searchTokensOf('jain')).toBeNull();
    expect(searchTokensOf('1921')).toBeNull();
    expect(searchTokensOf('  ')).toBeNull();
  });

  it('commas split it into numbers; a prefix keeps that kind only', () => {
    expect(searchTokensOf('1921, 1922')).toEqual([{ kind: 'any', text: '1921', serial: '1921' }, { kind: 'any', text: '1922', serial: '1922' }]);
    expect(searchTokensOf('sob 0175')).toEqual([{ kind: 'sob', text: 'sob 0175', serial: '175' }]);
    expect(searchTokensOf('SOB-175, OR-12, PO/9')).toEqual([
      { kind: 'sob', text: 'SOB-175', serial: '175' }, { kind: 'order', text: 'OR-12', serial: '12' }, { kind: 'any', text: 'PO/9', serial: null },
    ]);
    // A full number keeps its text (no serial)
    expect(tokenOf('SOB-2026-27-0175')).toEqual({ kind: 'sob', text: 'SOB-2026-27-0175', serial: null });
  });

  it('a bare prefix or comma while typing asks nothing yet', () => {
    expect(searchTokensOf('SOB-,')).toEqual([]);
    expect(searchTokensOf(',')).toEqual([]);
    expect(searchTokensOf('SOB-')).toBeNull();
  });

  it('a serial matches the number\'s last part only', () => {
    const re = new RegExp(serialPattern('175'), 'i');
    expect(re.test('SOB-2026-27-0175')).toBe(true);
    expect(re.test('SOB-175')).toBe(true);
    expect(re.test('SOB-2026-27-1175')).toBe(false);
    expect(re.test('SOB-2026-27-0176')).toBe(false);
  });

  it('dates are compared only when the search looks like one', () => {
    expect(looksLikeDate('14/12/2026')).toBe(true);
    expect(looksLikeDate('2026-12')).toBe(true);
    expect(looksLikeDate('14/12')).toBe(true);
    expect(looksLikeDate('2026')).toBe(false);
    expect(looksLikeDate('jain')).toBe(false);
  });
});
