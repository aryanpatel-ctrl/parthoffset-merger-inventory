/**
 * The tools a job's steps need (blueprint: tooling is a production resource, checked for readiness, never a material
 * quantity): read from the steps that make them, shown with what the Tool master holds, said on a repeat order with none.
 */
import { describe, expect, test } from 'vitest';
import { toolKindsOf, toolPicture, toolWarnings, ToolHeld } from '../../src/modules/production/domain/tool-needs';

const die: ToolHeld = { id: 'd1', kind: 'offset_die', code: 'DIE-7', name: 'Rash Cure die', ups: 6, artworkNumber: 'GLE-RASH-26' };
const foilBlock: ToolHeld = { id: 'f1', kind: 'foils_block', code: 'FB-2', name: 'Gold logo', ups: null, artworkNumber: null };

describe('the tools a step needs', () => {
  test('from the step that makes them: die-cut a die, emboss a block, die-cut with emboss both, foil a foils block; printing and lamination none', () => {
    expect(toolKindsOf('die_cut')).toEqual(['offset_die']);
    expect(toolKindsOf('emboss')).toEqual(['emboss_block']);
    expect(toolKindsOf('die_cut_emboss')).toEqual(['offset_die', 'emboss_block']);
    expect(toolKindsOf('foil')).toEqual(['foils_block']);
    expect(toolKindsOf('printing')).toEqual([]);
    expect(toolKindsOf('coating')).toEqual([]);
    expect(toolKindsOf('lamination')).toEqual([]);
  });

  test('each kind needed once, with the steps that use it, ready when the master holds one; the product\'s other tools listed apart', () => {
    const p = toolPicture(['printing', 'die_cut', 'stripping', 'pasting'], [die, foilBlock]);
    expect(p.needs).toEqual([{ kind: 'offset_die', label: 'Offset Die', for: ['Die-cut'], tools: [die], ready: true }]);
    expect(p.others).toEqual([foilBlock]);
    const both = toolPicture(['die_cut_emboss', 'foil'], []);
    expect(both.needs.map((n) => [n.kind, n.ready, n.for])).toEqual([['offset_die', false, ['Die-cut with emboss']], ['emboss_block', false, ['Die-cut with emboss']], ['foils_block', false, ['Foil stamping']]]);
  });

  test('said on a repeat order whose tool is missing; nothing for a new design (its step makes it) or a tool in hand', () => {
    const missing = toolPicture(['die_cut', 'foil'], [die]).needs;
    expect(toolWarnings('OR-9', missing, true)).toEqual(['OR-9: a repeat order, and no active foils block for this product or design is in the Tool master (Foil stamping). Enter the one you have, or its step makes a new one']);
    expect(toolWarnings('OR-9', missing, false)).toEqual([]);
    expect(toolWarnings('OR-9', toolPicture(['die_cut'], [die]).needs, true)).toEqual([]);
  });
});
