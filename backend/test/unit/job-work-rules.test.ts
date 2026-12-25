import { describe, expect, it } from 'vitest';
import {
  closeWhy, DOWNTIME_NEXT, materialChoiceWhy, materialSendWhy, minutesBetween, otherLineWhy, otherStillOut, outsideOf, receiveWhy, sendWhy, SendFacts, stillToRun, toolChoiceWhy,
} from '../../src/modules/manufacturing/domain/job-work-rules';

const facts = (over: Partial<SendFacts> = {}): SendFacts => ({
  status: 'draft', woNumber: 'WO-1', woStatus: 'running', label: 'Die cutting', quantity: 1470, stillToRun: 1470, inUnit: 'sheets', source: 'downtime',
  run: { way: 'in_house', status: 'paused' }, downtimeStatus: 'open', awaitingQc: 0, tools: [], before: [], nextStarts: 'finished', hasTemplate: true, ...over,
});

describe('job work rules (PDF pages 13-14)', () => {
  it('still to run is the input ready less what is outside (PDF page 14: 2,670 in, 1,200 done, up to 1,470 out)', () => {
    expect(stillToRun(2670 - 1200, 0)).toBe(1470);
    expect(stillToRun(1470, 1470)).toBe(0);
    expect(stillToRun(10, 12)).toBe(0);
    // PDF page 13: 2,700 sent, 2,650 + 30 back: 20 outside; 20 more: none
    expect(outsideOf(2700, 2680)).toBe(20);
    expect(outsideOf(2700, 2700)).toBe(0);
  });

  it('sends only what is still to run, after QC passed what waits, while the machine is open or under repair', () => {
    expect(sendWhy(facts())).toEqual([]);
    expect(sendWhy(facts({ quantity: 1471 }))).toEqual(['Only 1470 sheets of Die cutting are still to run: this sends 1471']);
    expect(sendWhy(facts({ awaitingQc: 40 }))).toEqual(['40 of Die cutting\'s output wait for QC: it passes before it leaves']);
    expect(sendWhy(facts({ downtimeStatus: 'tested' }))).toEqual(['Its breakdown entry is tested: job work is made while the machine is open or under repair']);
    expect(sendWhy(facts({ hasTemplate: false }))[0]).toMatch(/^What comes back is checked before it goes on/);
    expect(sendWhy(facts({ status: 'sent' }))).toEqual(['It is at the job worker already']);
    expect(sendWhy(facts({ woStatus: 'ready_to_schedule' }))).toEqual(['WO-1 is ready to schedule: job work goes once the work order is released']);
    expect(sendWhy(facts({ source: 'plan', run: null, before: [{ seq: 2, label: 'Printing', done: false, forward: 900 }] }))).toEqual(['Waiting for 2 Printing: it goes once Printing is finished']);
    expect(sendWhy(facts({ source: 'plan', run: null, tools: [{ label: 'Die', ready: false, says: 'Not requested' }] }))).toEqual(['Die: Not requested']);
    // Its own store material goes with the challan, so it is issued first (the 50-order run 2026-12-25: a film bought for
    // a lamination at a job worker stayed in the store); a run already out took it with its first challan
    const film = [{ itemName: 'BOPP Film', issuedQty: 0 }];
    expect(sendWhy(facts({ source: 'plan', run: null, storeLines: film }))).toEqual(['"BOPP Film" is not issued yet: ask the store (Send for material issue, on its Shop Floor card), it goes with the challan']);
    expect(sendWhy(facts({ source: 'plan', run: null, storeLines: [{ itemName: 'BOPP Film', issuedQty: 13.2 }] }))).toEqual([]);
    expect(sendWhy(facts({ source: 'plan', run: { way: 'job_work', status: 'running' }, storeLines: film }))).toEqual([]);
  });

  it('receives at most what is outside; closes once nothing is outside and QC took every receipt', () => {
    expect(receiveWhy({ status: 'sent', outside: 20, inUnit: 'sheets', uses: 21 })).toBe('Only 20 sheets are at the job worker on it: this receipt accounts for 21');
    expect(receiveWhy({ status: 'sent', outside: 0, inUnit: 'sheets', uses: 1 })).toBe('Nothing is outside on it');
    expect(receiveWhy({ status: 'draft', outside: 0, inUnit: 'sheets', uses: 1 })).toBe('Send it first');
    expect(receiveWhy({ status: 'sent', outside: 20, inUnit: 'sheets', uses: 20 })).toBeNull();
    expect(closeWhy({ status: 'sent', outside: 20, inUnit: 'sheets', qcOpen: null })).toMatch(/^20 sheets are still at the job worker/);
    expect(closeWhy({ status: 'sent', outside: 0, inUnit: 'sheets', qcOpen: 'QC first: 5 held (entry 1)' })).toBe('QC first: 5 held (entry 1)');
    expect(closeWhy({ status: 'sent', outside: 0, inUnit: 'sheets', qcOpen: null })).toBeNull();
    expect(closeWhy({ status: 'draft', outside: 0, inUnit: 'sheets', qcOpen: null })).toBe('It is not sent yet: cancel the draft instead');
  });

  it('a breakdown goes Open > Under repair > Tested > Released > Closed, one step each', () => {
    expect(['open', 'under_repair', 'tested', 'released'].map((s) => DOWNTIME_NEXT[s as keyof typeof DOWNTIME_NEXT]?.to)).toEqual(['under_repair', 'tested', 'released', 'closed']);
    expect(DOWNTIME_NEXT.closed).toBeUndefined();
    expect(minutesBetween(new Date('2026-12-25T10:00:00Z'), new Date('2026-12-25T11:30:20Z'))).toBe(90);
  });

  it('what goes with it (owner 2026-12-25): store material not sent or less than its share says why; a floor item goes only ticked, within its line\'s room and what the floor has', () => {
    const film = { itemName: 'BOPP film', uom: 'Kg', source: 'wip' as const, share: 4, there: 6, send: true, quantity: 4, reason: null };
    expect(materialChoiceWhy(film, 3)).toBeNull();
    expect(materialChoiceWhy({ ...film, send: false }, 3)).toBe('"BOPP film" does not go: say why (at least 3 characters), the job worker uses its own?');
    expect(materialChoiceWhy({ ...film, send: false, reason: 'they laminate with their own film' }, 3)).toBeNull();
    expect(materialChoiceWhy({ ...film, quantity: 3 }, 3)).toBe('"BOPP film": 3 Kg is less than its share (4 Kg): say why (at least 3 characters)');
    expect(materialChoiceWhy({ ...film, quantity: 0 }, 3)).toBe('"BOPP film": how much goes? More than 0, or untick it');
    expect(materialSendWhy({ ...film, issued: false })).toBe('"BOPP film" is not issued yet: ask the store (Send for material issue, on its Shop Floor card), it goes with the challan');
    expect(materialSendWhy({ ...film, quantity: 7, issued: true })).toBe('"BOPP film": 6 Kg are in the job\'s work in process, 7 to send: ask for more (Extra material) or send less');
    const glue = { itemName: 'Adhesive', uom: 'Kg', source: 'floor' as const, share: 1.2, there: 5, send: false, quantity: 0, reason: null };
    expect([materialChoiceWhy(glue, 3), materialSendWhy({ ...glue, issued: true })]).toEqual([null, null]);
    expect(materialSendWhy({ ...glue, send: true, quantity: 2, issued: true, room: 1.5 })).toBe('"Adhesive": only 1.5 Kg more of it are planned for the job, 2 to send: ask for extra (Extra material) or send less');
    expect(materialSendWhy({ ...glue, send: true, quantity: 6, issued: true, room: 10 })).toBe('"Adhesive": 5 Kg on the floor, 6 to send: bring it from the store first (Floor supply)');
    // Straight from the store (owner 2026-12-25): never asks for an issue slip; within the line's room and what the store has
    const fromStore = { ...film, source: 'store' as const, there: 10 };
    expect([materialChoiceWhy(fromStore, 3), materialSendWhy({ ...fromStore, issued: false, room: 8 })]).toEqual([null, null]);
    expect(materialChoiceWhy({ ...fromStore, send: false }, 3)).toBe('"BOPP film" does not go: say why (at least 3 characters), the job worker uses its own?');
    expect(materialSendWhy({ ...fromStore, quantity: 9, issued: true, room: 8 })).toBe('"BOPP film": only 8 Kg more of it are planned for the job, 9 to send: ask for extra (Extra material) or send less');
    expect(materialSendWhy({ ...fromStore, quantity: 11, issued: true, room: 20 })).toBe('"BOPP film": the store has 10 Kg of it for this job, 11 to send: receive it first (its PO), or send less');
  });

  it('tools and other things on the challan; they block the close until back, handed on or kept with why', () => {
    expect(toolChoiceWhy({ label: 'Die', send: false, reason: '' }, 3)).toBe('Die does not go: say why (at least 3 characters), the job worker has its own?');
    expect(toolChoiceWhy({ label: 'Die', send: true, reason: null }, 3)).toBeNull();
    expect(otherLineWhy({ description: '', quantity: 1, unit: 'Nos' }, 1)).toBe('Line 1: say what it is (a sample, a proof, a reference carton…)');
    expect(otherLineWhy({ description: 'Sample', quantity: NaN, unit: 'Nos' }, 2)).toBe('Line 2 (Sample): how many? More than 0');
    expect(otherLineWhy({ description: 'Sample', quantity: 1, unit: ' ' }, 3)).toBe('Line 3 (Sample): its unit (Nos, sheets, sets…)');
    expect(otherStillOut({ mustReturn: true, quantity: 2, backQty: 0.5, keptReason: null })).toBe(1.5);
    expect(otherStillOut({ mustReturn: true, quantity: 2, backQty: 0, keptReason: 'kept for the repeat' })).toBe(0);
    expect(otherStillOut({ mustReturn: false, quantity: 2, backQty: 0, keptReason: null })).toBe(0);
    const sent = { status: 'sent', outside: 0, inUnit: 'sheets', qcOpen: null };
    expect(closeWhy({ ...sent, toolsOut: ['Die'], itemsOut: ['Sample (1 Nos)'] })).toBe('Die is still at the job worker: mark it back (Tool back) first');
    expect(closeWhy({ ...sent, itemsOut: ['Sample (1 Nos)'] })).toBe('Sample (1 Nos) must come back: mark it back, or kept by the job worker with why, first');
    expect(closeWhy({ ...sent, outside: 5, toolsOut: ['Die'] })).toMatch(/^5 sheets are still at the job worker/);
    expect(closeWhy({ ...sent, toolsOut: [], itemsOut: [] })).toBeNull();
    expect(sendWhy(facts({ goesWith: ['"Adhesive": 5 Kg on the floor, 6 to send: bring it from the store first (Floor supply)'] }))).toEqual(['"Adhesive": 5 Kg on the floor, 6 to send: bring it from the store first (Floor supply)']);
  });
});
