/**
 * Process step rules (no database): kinds in either app's words, what each artwork needs, the plates from the
 * sheet's colours, the details per kind, who a step goes to (someone with an email, always), the file (a plate's or
 * die drawing's a CDR / PDF), the vendor's answer, the designer's decision, the tool a repeat order reuses.
 */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import type { PrintSide } from '../../src/db/schema/sales';
import type { StepDetails } from '../../src/db/schema/process-steps';
import {
  answerOf, assertKindAllows, checkDetails, checkFile, checkResponse, defaultDetails, drawingTypeOf, emailsOf, isRepeat, modeOf, modesOf, needs, normalDetails, platesOf, plateStatusOf,
  recipientsOf, reusableTool, reviewOf, RowProcess, sidesOf, stepKindOf, stepRight, toolForRepeat, vendorDetails, whyNotRespond, withMode,
} from '../../src/modules/process-steps/domain/process-step-rules';

const refusal = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : String(e);
  }
};
const side = (p: Partial<PrintSide> = {}): PrintSide => ({
  colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkIds: [], coatingIds: [], laminationIds: [], foils: false, foilsDetails: [], spotUv: false, pages: null, ...p,
});
const row = (p: Partial<RowProcess> = {}): RowProcess => ({ front: side(), back: side(), dieCut: false, emboss: false, dieCutEmboss: false, plateCoating: { front: false, back: false }, ...p });
const cmyk = { c: true, m: true, y: true, k: true, pantone: false };

describe('kinds and what an artwork needs', () => {
  test('kinds in our words or the current app\'s; their old rights', () => {
    expect(['printing_plate', 'printing-plate', 'printingPlate', 'Coating Plate', 'die-drawing', 'foils', 'EMBOSS'].map(stepKindOf))
      .toEqual(['printing_plate', 'printing_plate', 'printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss']);
    expect(refusal(() => stepKindOf('lamination'))).toBe('The process is one of: printing_plate, coating_plate, die_drawing, foils, emboss');
    expect([stepRight('printing_plate', 'create'), stepRight('die_drawing', 'delete'), stepRight('foils', 'read')]).toEqual(['printingPlate_create', 'dieDrawing_delete', 'foils_read']);
  });

  test('a plate when it prints, a coating plate only with a plate-needing coating, a die drawing when die cut, foils and emboss when it has them', () => {
    const plain = row();
    expect((['printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss'] as const).map((k) => needs(k, plain))).toEqual([false, false, false, false, false]);
    expect(needs('printing_plate', row({ back: side({ colors: { ...side().colors, pantone: true }, pantoneInkIds: ['x'] }) }))).toBe(true);
    expect(needs('coating_plate', row({ plateCoating: { front: false, back: true } }))).toBe(true);
    expect([needs('die_drawing', row({ dieCut: true })), needs('die_drawing', row({ dieCutEmboss: true })), needs('emboss', row({ dieCutEmboss: true }))]).toEqual([true, true, true]);
    expect(needs('foils', row({ front: side({ foils: true, foilsDetails: ['Gold'] }) }))).toBe(true);
  });

  test('the plates: one per process colour and per Pantone ink, each side over every artwork; foils and coating from the rows', () => {
    const a = row({ front: side({ colors: cmyk }) });
    const b = row({ front: side({ colors: { ...side().colors, k: true, pantone: true }, pantoneInkIds: ['p1', 'p2'] }), back: side({ colors: { ...side().colors, k: true } }) });
    const s = sidesOf([a, b]);
    expect(s.front).toEqual({ c: true, m: true, y: true, k: true, pantoneInkIds: ['p1', 'p2'] });
    expect([platesOf(s.front), platesOf(s.back)]).toEqual([6, 1]);
    expect(defaultDetails('printing_plate', [a, b])).toEqual({ kind: 'printing_plate', frontPlates: 6, backPlates: 1, extras: [] });
    expect(defaultDetails('coating_plate', [row({ plateCoating: { front: true, back: true } })])).toMatchObject({ plates: 2 });
    expect(defaultDetails('foils', [row({ back: side({ foils: true, foilsDetails: ['Gold', 'Silver'] }) })])).toEqual({
      kind: 'foils', front: { on: false, colours: [], description: null, mode: 'new' }, back: { on: true, colours: ['Gold', 'Silver'], description: null, mode: 'new' },
    });
  });
});

describe('details', () => {
  test('each kind its own: counts, extra plates with their reasons, revisions, foil sides; what is not given stays', () => {
    const plate = defaultDetails('printing_plate', [row({ front: side({ colors: cmyk }) })]);
    const edited = checkDetails(plate, { backPlates: 2, extras: [{ date: '2026-10-30', side: 'front', colour: 'k', detail: 'scratched', reason: 'Plate damaged on press' }] });
    expect(edited).toEqual({ kind: 'printing_plate', frontPlates: 4, backPlates: 2, extras: [{ date: '2026-10-30', designerId: null, side: 'front', colour: 'k', detail: 'scratched', reason: 'Plate damaged on press' }] });
    expect(refusal(() => checkDetails(plate, { extras: [{ date: '2026-10-30', side: 'front', colour: 'k' }] }))).toBe('Extra plate 1: say why it is needed (the reason)');
    expect(refusal(() => checkDetails(plate, { extras: [{ date: '30/10/2026', side: 'front', colour: 'k', reason: 'x' }] }))).toBe('Extra plate 1: the date is a date like 2026-10-30');
    expect(refusal(() => checkDetails(plate, { extras: [{ date: '2026-10-30', side: 'top', colour: 'k', reason: 'x' }] }))).toBe('Extra plate 1: the side is front or back');
    expect(refusal(() => checkDetails(plate, { frontPlates: -1 }))).toBe('The front plates is a whole number from 0 to 99');
    const coating = defaultDetails('coating_plate', [row({ plateCoating: { front: true, back: false } })]);
    expect(checkDetails(coating, { colourCode: 'DO-1', extras: [{ date: '2026-10-30', count: 2, reason: 'Worn out' }] })).toMatchObject({ plates: 1, colourCode: 'DO-1', extras: [{ count: 2 }] });
    const die = defaultDetails('die_drawing', [row({ dieCut: true })]);
    expect(checkDetails(die, { reference: 'Old die OD-7', revisions: [{ date: '2026-10-30', revisionNo: 1, reason: 'Flap 2 mm' }] })).toMatchObject({ reference: 'Old die OD-7', revisions: [{ revisionNo: 1, reason: 'Flap 2 mm' }] });
    const foils = defaultDetails('foils', [row({ front: side({ foils: true, foilsDetails: ['Gold'] }) })]);
    expect(checkDetails(foils, { front: { description: 'Logo only' }, back: { on: true, colours: ['Silver'] } })).toEqual({
      kind: 'foils', front: { on: true, colours: ['Gold'], description: 'Logo only', mode: 'new' }, back: { on: true, colours: ['Silver'], description: null, mode: 'new' },
    });
    expect(refusal(() => checkDetails(foils, { back: { on: true } }))).toBe('The back side has foils: say which (its colours)');
    expect(refusal(() => checkDetails(foils, { front: { on: false } }))).toBe('A foils step has foils on the front, the back or both');
    // The vendor's page doesn't show who of ours made an extra plate
    expect(vendorDetails({ ...edited, extras: [{ ...(edited as { extras: object[] }).extras[0], designerId: '7d3c1d4e-1111-4b0c-9a71-2f4d6b2a0c11' }] } as never)).toMatchObject({ extras: [{ designerId: null }] });
  });
});

describe('sending', () => {
  const vendor = { name: 'Ajanta Plates', email: 'patelaryan2707+orders-ajantaplates-in@gmail.com' };
  test('to the vendor and / or typed emails, as ticked; every one ticked has an email; none ticked, no email', () => {
    expect(recipientsOf({ sendToVendor: true, vendor, sendToManual: true, manualEmails: ['hetnpatel2004+cc-parth-in@gmail.com', 'patelaryan2707+orders-ajantaplates-in@gmail.com'] })).toEqual([
      { email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', kind: 'vendor' }, { email: 'hetnpatel2004+cc-parth-in@gmail.com', kind: 'manual' },
    ]);
    // None ticked (owner 2026-12-25): sent with no email; the vendor is still needed
    expect(recipientsOf({ sendToVendor: false, vendor, sendToManual: false, manualEmails: ['patelaryan2707+a-b-in@gmail.com'] })).toEqual([]);
    expect(refusal(() => recipientsOf({ sendToVendor: false, vendor: null, sendToManual: false, manualEmails: [] }))).toBe('Choose the vendor (a supplier with the tooling role)');
    expect(refusal(() => recipientsOf({ sendToVendor: true, vendor: null, sendToManual: false, manualEmails: [] }))).toBe('Choose the vendor (a supplier with the tooling role)');
    // The current app marked it "Sent to Vendor" with no email gone out
    expect(refusal(() => recipientsOf({ sendToVendor: true, vendor: { name: 'Shiv Dies', email: null }, sendToManual: false, manualEmails: [] }))).toBe('Shiv Dies has no email: add it on the supplier, or send to a manual email instead');
    expect(refusal(() => recipientsOf({ sendToVendor: false, vendor: null, sendToManual: true, manualEmails: [] }))).toBe('Give the manual email (or untick it)');
    expect(emailsOf('patelaryan2707+a-x-in@gmail.com, patelaryan2707+b-y-in@gmail.com; patelaryan2707+a-x-in@gmail.com')).toEqual(['patelaryan2707+a-x-in@gmail.com', 'patelaryan2707+b-y-in@gmail.com']);
    expect(refusal(() => emailsOf(['not-an-email']))).toBe('Not a valid manual email 1: not-an-email');
  });

  test('the file: a web address; a plate\'s or die drawing\'s a CDR or PDF (by its address, or the name given with a Drive link)', () => {
    expect(checkFile('printing_plate', 'https://files.example/plates/JS-1%20front.CDR', null)).toEqual({ fileUrl: 'https://files.example/plates/JS-1%20front.CDR', fileName: null });
    expect(checkFile('die_drawing', 'https://drive.google.com/file/d/1AbC/view', 'die JS-1.pdf')).toEqual({ fileUrl: 'https://drive.google.com/file/d/1AbC/view', fileName: 'die JS-1.pdf' });
    expect(refusal(() => checkFile('die_drawing', 'https://drive.google.com/file/d/1AbC/view', null))).toBe('A die drawing file is a CDR (.cdr) or PDF (.pdf): give the file\'s name with its Google Drive link');
    expect(refusal(() => checkFile('coating_plate', 'https://files.example/plate.png', null))).toBe('A coating plate file is a CDR (.cdr) or PDF (.pdf): link to one');
    expect(refusal(() => checkFile('printing_plate', 'https://drive.google.com/file/d/1AbC/view', 'front.png'))).toBe('A printing plate file is a CDR (.cdr) or PDF (.pdf): front.png is not one');
    // Foils and emboss: any link
    expect(checkFile('foils', 'https://drive.google.com/file/d/1AbC/view', null).fileUrl).toBe('https://drive.google.com/file/d/1AbC/view');
    expect(refusal(() => checkFile('emboss', '', null))).toBe('Give the file: its Google Drive link');
    expect(refusal(() => checkFile('emboss', 'ftp://files.example/a.pdf', null))).toBe('The file link is not a web address: ftp://files.example/a.pdf');
  });
});

describe('the vendor and the designer', () => {
  test('the vendor\'s answer: ready or needs change, with a message, one link; only while the step waits for them', () => {
    expect([answerOf('Ready'), answerOf('needs change'), answerOf('needs-change')]).toEqual(['ready', 'needs_change', 'needs_change']);
    expect(refusal(() => answerOf('maybe'))).toBe('The answer is ready or needs change');
    expect(checkResponse({ answer: 'ready', message: ' Plates dispatched today ', attachmentUrl: 'https://files.example/challan.pdf' })).toEqual({ answer: 'ready', message: 'Plates dispatched today', attachmentUrl: 'https://files.example/challan.pdf' });
    expect(refusal(() => checkResponse({ answer: 'ready', message: ' ' }))).toBe('Write a message: what is ready, or what has to change');
    expect(['sent', 'viewed', 'responded'].map((s) => whyNotRespond(s, 'PS-1'))).toEqual([null, null, null]);
    expect(whyNotRespond('correction_required', 'PS-1')).toBe('The designer asked for corrections on PS-1: the corrected request comes with a new link');
    expect(whyNotRespond('done', 'PS-1')).toBe('PS-1 is done: no more responses');
    expect(whyNotRespond('cancelled', 'PS-1')).toBe('This link is no longer active');
    expect([plateStatusOf('pending'), plateStatusOf('responded'), plateStatusOf('correction_required')]).toEqual(['Not Sent', 'Vendor Response Received', 'Need Corrections']);
  });

  test('the designer decides on a die drawing only (in the current app\'s words); a die drawing is approved, never marked done', () => {
    expect([reviewOf('Approved'), reviewOf('Need Corrections'), reviewOf('Rejected'), reviewOf('request_correction')]).toEqual(['approved', 'correction_required', 'rejected', 'correction_required']);
    expect(refusal(() => reviewOf('ok'))).toBe('The designer\'s action is Approved, Need Corrections or Rejected');
    expect(refusal(() => assertKindAllows('printing_plate', 'review', 'PS-1'))).toBe('Only a die drawing is approved by the designer: mark PS-1 done instead');
    // Plates are tools too (owner 2026-11-19): every kind keeps the tool it makes
    expect(refusal(() => assertKindAllows('coating_plate', 'tool', 'PS-1'))).toBe(null);
    expect(refusal(() => assertKindAllows('emboss', 'tool', 'PS-1'))).toBe(null);
  });
});

describe('the team\'s modes, drafts and the die drawing\'s type (owner decision 2026-10-31)', () => {
  test('a mode is new or repeat (any case); only a side with foils has one, a side taken off is new; emboss its own', () => {
    expect([modeOf('Repeat', 'x'), modeOf(' new ', 'x')]).toEqual(['repeat', 'new']);
    expect(refusal(() => modeOf('again', 'The emboss mode'))).toBe('The emboss mode is new or repeat');
    expect(refusal(() => modeOf(undefined, 'The front foils mode'))).toBe('The front foils mode is new or repeat');
    const foils = defaultDetails('foils', [row({ front: side({ foils: true, foilsDetails: ['Gold'] }) })]);
    const repeat = checkDetails(foils, { front: { mode: 'REPEAT' } });
    expect(repeat).toMatchObject({ front: { mode: 'repeat' }, back: { mode: 'new' } });
    expect(refusal(() => checkDetails(foils, { back: { mode: 'repeat' } }))).toBe('The back side has no foils: only a side with foils is new or repeat');
    // Turned on with its mode at once; turned off: new
    expect(checkDetails(foils, { back: { on: true, colours: ['Silver'], mode: 'repeat' } })).toMatchObject({ back: { on: true, mode: 'repeat' } });
    expect(checkDetails(checkDetails(repeat, { back: { on: true, colours: ['Silver'] } }), { front: { on: false } })).toMatchObject({ front: { on: false, mode: 'new' } });
    const emboss = defaultDetails('emboss', [row({ emboss: true })]);
    expect([emboss, checkDetails(emboss, { mode: 'repeat' })]).toEqual([{ kind: 'emboss', description: null, mode: 'new' }, { kind: 'emboss', description: null, mode: 'repeat' }]);
    expect(refusal(() => checkDetails(emboss, { mode: 'later' }))).toBe('The emboss mode is new or repeat');
    // Its kinds (Het 2026-11-21: kept on the step): the master's names (Process Options › Emboss type), any case, each once, in the master's order
    const types = ['Brand Name', 'Brail', 'Picture'];
    expect(checkDetails(emboss, { types: ['picture', 'Brand Name', 'Picture'] }, types)).toMatchObject({ types: ['Brand Name', 'Picture'] });
    expect(refusal(() => checkDetails(emboss, { types: ['Hologram'] }, types))).toBe('The emboss type is one of: Brand Name, Brail, Picture');
    expect(refusal(() => checkDetails(emboss, { types: ['Brail'] }, []))).toBe('Add the emboss types in Master › Process Options › Emboss type first');
    // One it already has stays offered, made inactive in the master since
    expect(checkDetails({ ...emboss, types: ['Old Kind'] } as typeof emboss, { types: ['Old Kind', 'Brail'] }, types)).toMatchObject({ types: ['Brail', 'Old Kind'] });
    expect([modesOf(repeat), modesOf(emboss), modesOf(defaultDetails('die_drawing', [row({ dieCut: true })]))]).toEqual(['repeat/new', 'new', '']);
  });

  test('a repeat: every side with foils repeat, or the emboss; a tool reused makes it one, a new one after all new again', () => {
    const both = defaultDetails('foils', [row({ front: side({ foils: true, foilsDetails: ['Gold'] }), back: side({ foils: true, foilsDetails: ['Silver'] }) })]);
    const front = checkDetails(both, { front: { mode: 'repeat' } });
    expect([isRepeat(both), isRepeat(front), isRepeat(checkDetails(front, { back: { mode: 'repeat' } }))]).toEqual([false, false, true]);
    const onlyFront = defaultDetails('foils', [row({ front: side({ foils: true, foilsDetails: ['Gold'] }) })]);
    expect([isRepeat(withMode(onlyFront, 'repeat')), withMode(onlyFront, 'repeat')]).toEqual([true, expect.objectContaining({ front: expect.objectContaining({ mode: 'repeat' }), back: expect.objectContaining({ mode: 'new' }) })]);
    expect(withMode(withMode(both, 'repeat'), 'new')).toEqual(both);
    const emboss = defaultDetails('emboss', [row({ emboss: true })]);
    expect([isRepeat(emboss), isRepeat(withMode(emboss, 'repeat'))]).toEqual([false, true]);
    // Other kinds have no mode
    const die = defaultDetails('die_drawing', [row({ dieCut: true })]);
    expect([isRepeat(die), withMode(die, 'repeat')]).toEqual([false, die]);
  });

  test('a die drawing\'s type: auto (made from the sheet) unless said, manual; a step saved before the modes and the type: new and auto', () => {
    expect([drawingTypeOf('Manual'), drawingTypeOf('auto')]).toEqual(['manual', 'auto']);
    expect(refusal(() => drawingTypeOf('cad'))).toBe('The die drawing\'s type is auto, manual or repeat');
    expect(defaultDetails('die_drawing', [row({ dieCut: true })])).toEqual({ kind: 'die_drawing', reference: null, revisions: [], drawingType: 'auto' });
    const manual = defaultDetails('die_drawing', [row({ dieCut: true })], { drawingType: 'manual' });
    expect([manual.kind === 'die_drawing' && manual.drawingType, checkDetails(manual, { drawingType: 'AUTO' })]).toEqual(['manual', { kind: 'die_drawing', reference: null, revisions: [], drawingType: 'auto' }]);
    const old = (d: object) => normalDetails(d as StepDetails);
    expect(old({ kind: 'die_drawing', reference: 'R', revisions: [] })).toEqual({ kind: 'die_drawing', reference: 'R', revisions: [], drawingType: 'auto' });
    expect(old({ kind: 'foils', front: { on: true, colours: ['Gold'], description: null }, back: { on: false, colours: [], description: null } })).toMatchObject({ front: { mode: 'new' }, back: { mode: 'new' } });
    expect(old({ kind: 'emboss', description: 'x' })).toEqual({ kind: 'emboss', description: 'x', mode: 'new' });
    // Already there: kept
    expect(old({ kind: 'emboss', description: null, mode: 'repeat' })).toEqual({ kind: 'emboss', description: null, mode: 'repeat' });
    expect(old({ kind: 'printing_plate', frontPlates: 4, backPlates: 0, extras: [] })).toEqual({ kind: 'printing_plate', frontPlates: 4, backPlates: 0, extras: [] });
    // A draft is not sent yet: the plate status says so
    expect(plateStatusOf('draft')).toBe('Not Sent');
  });
});

describe('reusable tools', () => {
  const r = (p: object = {}) => ({ productId: 'p1', productName: 'Pantop 40 carton', designNumber: 'PNT-40', repeat: true, ...p });
  const t = (p: object = {}) => ({ id: 't1', code: 'OD-1', productId: 'p1', artworkNumber: null, ups: 6, ...p });
  test('a repeat order reuses the newest active tool made for its product or design number, at its UPS; otherwise why not', () => {
    expect(reusableTool('offset_die', [t()], [r({ repeat: false })], 6)).toEqual({ tool: null, why: null });
    expect(reusableTool('offset_die', [t({ id: 't2', code: 'OD-2' }), t()], [r()], 6).tool?.code).toBe('OD-2');
    expect(reusableTool('foils_block', [t({ productId: null, artworkNumber: 'pnt-40', ups: null })], [r({ productId: 'p9' })], 3).tool?.id).toBe('t1');
    expect(reusableTool('offset_die', [], [r()], 6)).toEqual({ tool: null, why: 'Repeat order, but no active offset die is made for Pantop 40 carton yet: a new one is needed' });
    expect(reusableTool('offset_die', [t({ ups: 4 })], [r()], 6)).toEqual({ tool: null, why: 'Repeat order, but OD-1 has 4 UPS and this prints 6: a new offset die is needed' });
    // Every artwork of a die drawing must be one the tool was made for
    expect(reusableTool('offset_die', [t()], [r(), r({ productId: 'p2', productName: 'Pantop 20 carton', designNumber: 'PNT-20' })], 6).tool).toBe(null);
  });

  test('a step the team set to repeat: the block it would reuse (also for a new order), or why none', () => {
    const block = (p: object = {}) => t({ code: 'FB-1', ...p });
    expect(toolForRepeat('foils_block', [block()], [r({ repeat: false })], 6)).toEqual({ tool: block(), why: null });
    expect(toolForRepeat('foils_block', [], [r({ repeat: false })], 6)).toEqual({ tool: null, why: 'No active foils block is registered for Pantop 40 carton: register the one made before (tool master), or set the mode to new' });
    expect(toolForRepeat('emboss_block', [block({ code: 'EB-1', ups: 4 })], [r()], 6)).toEqual({ tool: null, why: 'EB-1 has 4 UPS and this prints 6: register the emboss block at 6 UPS, or set the mode to new' });
  });
});
