/**
 * The tool cycle (no database; the PDF Job_Sheet_to_Shop_Floor_Flow pages 3 and 19): Inspect > Ready > Issued >
 * Returned (Inspect) > Inspect; only a Ready tool is issued; a damaged one is blocked until repaired and inspected
 * again; damaged, repaired and retired say why; a return adds its uses.
 */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { blockedWhy, checkMove, moveOf, reuseBlockedWhy, TOOL_MOVES, usesOf } from '../../src/modules/masters/domain/tool-cycle';
import { reusableTool } from '../../src/modules/process-steps/domain/process-step-rules';

const refused = (f: () => unknown) => { try { f(); return null; } catch (e) { return e instanceof DomainError ? e.message : String(e); } };

describe('the tool cycle', () => {
  test('Inspect > Ready > Issued > Returned (to inspect) > Inspect; damaged is blocked until repaired and inspected again', () => {
    expect(checkMove('OD-1', 'inspect', 'inspect_ok', null)).toBe('ready');
    expect(checkMove('OD-1', 'ready', 'issue', null)).toBe('issued');
    expect(checkMove('OD-1', 'issued', 'return', null)).toBe('inspect');
    expect(checkMove('OD-1', 'inspect', 'inspect_damaged', 'rule chipped')).toBe('damaged');
    expect(checkMove('OD-1', 'damaged', 'repaired', 'rule replaced')).toBe('inspect');
    expect(checkMove('OD-1', 'ready', 'inspect_damaged', 'found bent in the rack')).toBe('damaged');
    expect(TOOL_MOVES.retire.to).toBe('retired');
    expect(TOOL_MOVES.reinstate.to).toBe('inspect');
  });

  test('received and returned are Ready (owner 2026-12-25): a return goes to inspection only where the factory inspects tools', () => {
    expect(checkMove('OD-1', 'issued', 'return', null, false)).toBe('ready');
    expect(checkMove('OD-1', 'issued', 'return', null, true)).toBe('inspect');
    expect(checkMove('OD-1', 'damaged', 'repaired', 'rule replaced', false)).toBe('inspect');
  });

  test('only a Ready tool is issued, each other condition says why', () => {
    expect(refused(() => checkMove('OD-1', 'damaged', 'issue', null))).toBe('OD-1 is damaged: it is repaired and inspected again first');
    expect(refused(() => checkMove('OD-1', 'inspect', 'issue', null))).toBe('OD-1 is to be inspected: inspect it first');
    expect(refused(() => checkMove('OD-1', 'issued', 'issue', null))).toBe('OD-1 is issued: it is returned and inspected first');
    expect(refused(() => checkMove('OD-1', 'retired', 'issue', null))).toBe('OD-1 is retired: bring it back and inspect it first');
    expect(blockedWhy('OD-1', 'ready')).toBeNull();
    expect(refused(() => checkMove('OD-1', 'ready', 'return', null))).toBe('OD-1 is ready: return is for a tool that is issued');
    expect(refused(() => checkMove('OD-1', 'issued', 'inspect_ok', null))).toBe('OD-1 is issued: inspected: ok is for a tool that is to inspect');
  });

  test('damaged and repaired say why; a return adds its uses (1 when none given)', () => {
    expect(refused(() => checkMove('OD-1', 'inspect', 'inspect_damaged', null))).toBe('Say why (damaged: OD-1)');
    expect(refused(() => checkMove('OD-1', 'damaged', 'repaired', null))).toBe('Say why (repaired: OD-1)');
    expect([usesOf(undefined), usesOf(''), usesOf(3), usesOf('12')]).toEqual([1, 1, 3, 12]);
    for (const bad of [0, -1, 1.5, 'a', 2_000_000]) expect(refused(() => usesOf(bad))).toBe('The uses are a whole number from 1 to 1,000,000');
    expect(moveOf('Inspect OK'.replace(' ', '_'))).toBe('inspect_ok');
    expect(refused(() => moveOf('scrap'))).toMatch(/^The move is one of issue, return/);
  });

  test('a repeat order never reuses a damaged tool: a sound one of the same UPS instead, else why', () => {
    expect([reuseBlockedWhy('OD-1', 'damaged'), reuseBlockedWhy('OD-1', 'inspect'), reuseBlockedWhy('OD-1', 'ready')]).toEqual(['OD-1 is damaged: it is repaired and inspected again first', null, null]);
    const row = { productId: 'p', productName: 'Pantop 40 carton', designNumber: null, repeat: true };
    const tool = (code: string, condition: string) => ({ id: code, code, productId: 'p', artworkNumber: null, ups: 6, condition });
    expect(reusableTool('offset_die', [tool('OD-2', 'damaged')], [row], 6)).toEqual({ tool: null, why: 'Repeat order, but OD-2 is damaged: it is repaired and inspected again first' });
    expect(reusableTool('offset_die', [tool('OD-2', 'damaged'), tool('OD-1', 'ready')], [row], 6).tool?.code).toBe('OD-1');
  });
});
