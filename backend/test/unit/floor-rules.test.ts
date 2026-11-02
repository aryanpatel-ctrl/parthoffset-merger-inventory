/** The shop floor's masters' rules (no database): reason kinds and codes, times of day, a shift's times and length */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { REASON_CODES } from '../../src/db/schema/production-masters';
import { REASON_KIND_LIST, reasonCodeOf, reasonKindOf, shiftTimesOf, timeOfDayOf } from '../../src/modules/masters/domain/floor';

const refusal = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : String(e);
  }
};

describe('reasons', () => {
  test('the database knows the same kinds; a kind in our words or spaced; a code in capitals', () => {
    expect([...REASON_CODES]).toEqual(REASON_KIND_LIST);
    expect([reasonKindOf('QC reject'), reasonKindOf('close-short'), reasonKindOf('waste')]).toEqual(['qc_reject', 'close_short', 'waste']);
    expect([reasonCodeOf(' paper tear '), reasonCodeOf('pwr-1')]).toEqual(['PAPER_TEAR', 'PWR-1']);
    expect(refusal(() => reasonCodeOf(''))).toBe('A reason\'s code: capital letters, digits, - or _, up to 20 characters');
  });
});

describe('shifts', () => {
  test('a time of day as HH:MM; a shift\'s length, past midnight for a night shift', () => {
    expect(['6:00', '06:00', '18:30:00', '23:59', '0:00'].map((v) => timeOfDayOf(v, 'The start'))).toEqual(['06:00', '06:00', '18:30', '23:59', '00:00']);
    for (const bad of ['24:00', '6', '6.30', '06:60', null]) expect(refusal(() => timeOfDayOf(bad, 'The start'))).toBe('The start is a time of day, HH:MM (00:00 to 23:59)');
    expect(shiftTimesOf('06:00', '14:00')).toEqual({ startsAt: '06:00', endsAt: '14:00', crossesMidnight: false, hours: 8 });
    expect(shiftTimesOf('22:00', '06:00')).toEqual({ startsAt: '22:00', endsAt: '06:00', crossesMidnight: true, hours: 8 });
    expect(shiftTimesOf('20:00', '08:15').hours).toBe(12.25);
    expect(refusal(() => shiftTimesOf('06:00', '6:00'))).toBe('A shift ends at another time than it starts');
  });
});
