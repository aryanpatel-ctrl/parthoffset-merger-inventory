import { BUILT_IN_CATALOGUE } from '../../src/modules/masters/domain/operations';
/**
 * The tools a job's steps need (blueprint: tooling is a production resource, checked for readiness, never a material
 * quantity): read from the steps that make them, shown with what the Tool master holds, said on a repeat order with none.
 */
import { describe, expect, test } from 'vitest';
import { toolKindsOf, toolPicture, toolWarnings, ToolHeld } from '../../src/modules/production/domain/tool-needs';

const die: ToolHeld = { id: 'd1', kind: 'offset_die', code: 'DIE-7', name: 'Rash Cure die', ups: 6, artworkNumber: 'GLE-RASH-26' };
const foilBlock: ToolHeld = { id: 'f1', kind: 'foils_block', code: 'FB-2', name: 'Gold logo', ups: null, artworkNumber: null };

describe('the tools a step needs', () => {
  test('from the step that makes them: die-cut a die, emboss a block, die-cut with emboss both, foil a foils block, printing and coating their plates (owner 2026-11-19); lamination none', () => {
    expect(toolKindsOf('die_cut', BUILT_IN_CATALOGUE)).toEqual(['offset_die']);
    expect(toolKindsOf('emboss', BUILT_IN_CATALOGUE)).toEqual(['emboss_block']);
    expect(toolKindsOf('die_cut_emboss', BUILT_IN_CATALOGUE)).toEqual(['offset_die', 'emboss_block']);
    expect(toolKindsOf('foil', BUILT_IN_CATALOGUE)).toEqual(['foils_block']);
    expect(toolKindsOf('printing', BUILT_IN_CATALOGUE)).toEqual(['printing_plate']);
    expect(toolKindsOf('coating', BUILT_IN_CATALOGUE)).toEqual(['coating_plate']);
    expect(toolKindsOf('lamination', BUILT_IN_CATALOGUE)).toEqual([]);
  });

  test('each kind needed once, with the steps that use it, ready when the master holds one; the product\'s other tools listed apart', () => {
    const p = toolPicture(['printing', 'die_cut', 'stripping', 'pasting'], [die, foilBlock], BUILT_IN_CATALOGUE);
    expect(p.needs).toEqual([{ kind: 'printing_plate', label: 'Printing Plate', for: ['Printing'], tools: [], ready: false }, { kind: 'offset_die', label: 'Offset Die', for: ['Die-cut'], tools: [die], ready: true }]);
    expect(p.others).toEqual([foilBlock]);
    const both = toolPicture(['die_cut_emboss', 'foil'], [], BUILT_IN_CATALOGUE);
    expect(both.needs.map((n) => [n.kind, n.ready, n.for])).toEqual([['offset_die', false, ['Die-cut with emboss']], ['emboss_block', false, ['Die-cut with emboss']], ['foils_block', false, ['Foil stamping']]]);
  });

  test('said on a repeat order whose tool is missing; nothing for a new design (its step makes it) or a tool in hand', () => {
    const missing = toolPicture(['die_cut', 'foil'], [die], BUILT_IN_CATALOGUE).needs;
    expect(toolWarnings('OR-9', missing, true)).toEqual(['OR-9: a repeat order, and no active foils block for this product or design is in the Tool master (Foil stamping). Enter the one you have, or its step makes a new one']);
    expect(toolWarnings('OR-9', missing, false)).toEqual([]);
    expect(toolWarnings('OR-9', toolPicture(['die_cut'], [die], BUILT_IN_CATALOGUE).needs, true)).toEqual([]);
  });
});
