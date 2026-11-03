/** Countries and regions as system data (robustness check 2026-11-03): no website the browser must reach */
import { describe, expect, test } from 'vitest';
import { stateObject } from '../../src/compat/inventory/masters/old-masters';
import { COUNTRIES, STATES_OF } from '../../src/core/geo/countries';
import { INDIAN_STATES } from '../../src/core/tax/indian-states';

describe('countries and states', () => {
  test('the 249 ISO 3166-1 countries, each once, by name; no grouping or old code', () => {
    const list = COUNTRIES();
    expect(list.length).toBe(249);
    expect(new Set(list.map((c) => c.iso2)).size).toBe(249);
    expect(list.find((c) => c.iso2 === 'IN')).toEqual({ name: 'India', iso2: 'IN' });
    for (const code of ['EU', 'UN', 'XK', 'UK', 'YU', 'SU']) expect(list.some((c) => c.iso2 === code)).toBe(false);
    expect([...list].sort((a, b) => a.name.localeCompare(b.name, 'en'))).toEqual(list);
  });

  test("India's 36 states and union territories with the codes the screens keep (the same as a stored state's object); none for another country", () => {
    const states = STATES_OF('in');
    expect(states.length).toBe(36);
    expect(states.length).toBe(INDIAN_STATES.filter((s) => s.code !== '97').length);
    for (const s of states) expect(stateObject(s.name)?.iso2).toBe(s.iso2);
    expect(states.find((s) => s.name === 'Gujarat')?.iso2).toBe('GJ');
    expect(STATES_OF('AE')).toEqual([]);
  });
});
