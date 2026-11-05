/** Whether a Job Card may go to the floor (no database; M1c) */
import { describe, expect, test } from 'vitest';
import { ReadyFacts, readyCheckOf } from '../../src/modules/manufacturing/domain/ready-check';

const clear: ReadyFacts = {
  artworks: [{ number: 'A-1', status: 'approved' }], tools: [{ label: 'Printing Plate', ready: true, open: [] }], mr: { number: 'MR-1', status: 'approved' },
  paper: { name: 'FBB', needed: 1500, issued: 0, reserved: 1500, uom: 'Sheets' }, output: [{ sob: 'SOB-1', planned: 3000, asked: 3000 }], short: [], notes: [], planBlocks: [], materialShort: 'block',
};
const stateOf = (f: Partial<ReadyFacts>, key: string) => readyCheckOf({ ...clear, ...f }).items.find((i) => i.key === key)?.state;

describe('the ready check', () => {
  test('a job on hold stops, and the right to go on short does not pass it', () => {
    const r = readyCheckOf({ ...clear, hold: 'client payment pending', short: [{ name: 'Cyan', short: 1, uom: 'Kg' }] });
    expect(r.blocks).toContain('Not on hold: On hold: client payment pending. Resume it first');
    expect(r.overridable).toBe(false);
  });

  test('all clear: nothing blocks, nothing warns', () => {
    const { blocks, warnings, items } = readyCheckOf(clear);
    expect([blocks, warnings]).toEqual([[], []]);
    expect(items.every((i) => i.state === 'ok')).toBe(true);
  });

  test('each thing missing blocks, and says what', () => {
    expect(readyCheckOf({ ...clear, artworks: [{ number: 'A-1', status: 'sent' }] }).blocks).toEqual(['Artworks approved: A-1 not approved yet']);
    expect(readyCheckOf({ ...clear, tools: [{ label: 'Die Drawing', ready: false, open: ['DD-1'] }] }).blocks).toEqual(['Die Drawing: Still open: DD-1']);
    expect(readyCheckOf({ ...clear, tools: [{ label: 'Die Drawing', ready: false, open: [] }] }).blocks).toEqual(['Die Drawing: Not made yet']);
    expect(readyCheckOf({ ...clear, mr: null }).blocks).toEqual(['MR Stock Complete: No MR raised yet']);
    expect(readyCheckOf({ ...clear, mr: { number: 'MR-1', status: 'under_review' } }).blocks).toEqual(['MR Stock Complete: MR-1 is under review']);
    expect(readyCheckOf({ ...clear, planBlocks: ['Printing (front): no machine'] }).blocks).toEqual(['Job steps: Printing (front): no machine']);
  });

  test('paper held counts what is issued and what is reserved; a sheet short refuses', () => {
    expect(stateOf({ paper: { ...clear.paper!, issued: 1000, reserved: 500 } }, 'paper')).toBe('ok');
    const { blocks } = readyCheckOf({ ...clear, paper: { ...clear.paper!, reserved: 1499 } });
    expect(blocks).toEqual(['MR Stock Complete: MR-1: stock not complete', 'Paper reserved: FBB: 1,499 of 1,500 Sheets held, 1 short']);
  });

  test('a closed or fulfilled MR is ready too', () => {
    for (const status of ['approved', 'fulfilled', 'closed']) expect(stateOf({ mr: { number: 'MR-1', status } }, 'mr')).toBe('ok');
  });

  test('materials short stop it and can be overridden, or only warn by the plant; a tool only a later step needs warns, one printing needs refuses', () => {
    const short = [{ name: 'Cyan', short: 0.022, uom: 'Kg' }];
    expect(readyCheckOf({ ...clear, short })).toMatchObject({ blocks: ['MR Stock Complete: MR-1: stock not complete', 'Inks and other materials: Short: Cyan 0.022 Kg'], warnings: [], overridable: true });
    expect(readyCheckOf({ ...clear, short, materialShort: 'warn' })).toMatchObject({ blocks: [], warnings: ['Inks and other materials: Short: Cyan 0.022 Kg'], overridable: false });
    // Anything else stopping it too: no override
    expect(readyCheckOf({ ...clear, short, mr: null }).overridable).toBe(false);
    expect(readyCheckOf({ ...clear, short, paper: { ...clear.paper!, reserved: 1 } }).overridable).toBe(false);
    expect(readyCheckOf(clear).overridable).toBe(false);
    const tool = { label: 'Die Drawing', ready: false, open: ['DD-1'], laterStep: true };
    const later = readyCheckOf({ ...clear, tools: [tool] });
    expect([later.blocks, later.warnings]).toEqual([[], ['Die Drawing: Still open: DD-1. Needed after printing']]);
    expect(readyCheckOf({ ...clear, tools: [{ ...tool, laterStep: false }] }).blocks).toEqual(['Die Drawing: Still open: DD-1']);
    expect(stateOf({ tools: [{ ...tool, ready: true }] }, 'tool:Die Drawing')).toBe('ok');
  });

  test('the steps giving fewer pieces than the job makes warn; equal or more is fine', () => {
    expect(stateOf({ output: [{ sob: 'SOB-1', planned: 3200, asked: 3000 }] }, 'output')).toBe('ok');
    const { warnings } = readyCheckOf({ ...clear, output: [{ sob: 'SOB-1', planned: 2633, asked: 3000 }] });
    expect(warnings).toEqual(['Enough sheets for the order: SOB-1: the steps give 2,633 of 3,000 pieces. Add wastage on the Job Sheet, or go on knowing it will fall short']);
  });

  test('a note from the materials warns', () => {
    expect(readyCheckOf({ ...clear, notes: ['The back has no PDF read'] }).warnings).toEqual(['To check: The back has no PDF read']);
  });
});
