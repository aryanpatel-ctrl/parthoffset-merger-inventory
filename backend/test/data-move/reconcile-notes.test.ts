import { describe, expect, it } from 'vitest';
import { reconciliationText, Reconciliation } from '../../src/data-move/reconcile';

/** The reconciliation's review notes: listed for the owner, never a difference */
describe('data move reconciliation: review notes', () => {
  const base: Reconciliation = { tenantId: 't1', checks: [{ name: 'order flow: inconsistent chains', compared: 2, differences: 0 }], differences: [] };

  it('lists the notes under "Review after the move:" and still says no differences', () => {
    const text = reconciliationText({ ...base, notes: [{ check: 'order flow: inconsistent chains', line: 'SOB-3 cancelled, its A-3 approved' }] });
    expect(text.split('\n')[0]).toContain('no differences');
    expect(text).toContain('ok   order flow: inconsistent chains: 2 compared');
    expect(text).toContain('Review after the move:\n  - [order flow: inconsistent chains] SOB-3 cancelled, its A-3 approved');
  });

  it('prints no review heading without notes (and none when the field is absent)', () => {
    expect(reconciliationText({ ...base, notes: [] })).not.toContain('Review after the move');
    expect(reconciliationText(base)).not.toContain('Review after the move');
  });

  it('keeps the differences as they were, with the notes after them', () => {
    const text = reconciliationText({
      ...base,
      checks: [{ name: 'orders', compared: 1, differences: 1 }],
      differences: [{ check: 'orders', what: 'Order OR-1: status', source: 'complete', target: 'pending' }],
      notes: [{ check: 'orders', line: 'OR-2 cancelled, its SOB-2 pending' }],
    });
    expect(text.split('\n')[0]).toContain('1 DIFFERENCES');
    expect(text.indexOf('[orders] Order OR-1: status')).toBeLessThan(text.indexOf('Review after the move:'));
  });
});
