/** A Work Order's operations lane (owner 2026-11-21), no database: each step's state and why, and the job's summary */
import { describe, expect, test } from 'vitest';
import { LaneStepFacts, laneStateOf, laneSummaryOf } from '../../src/modules/manufacturing/domain/operation-lane';
import { checkHolds, checkStateOf } from '../../src/modules/manufacturing/domain/in-process-check';

const step = (extra: Partial<LaneStepFacts> = {}): LaneStepFacts => ({ id: 's', seq: 1, label: 'Die-cut', status: 'open', timerRunning: false, available: 100, sourceLabel: 'Printing', needs: [], ...extra });

describe('a step\'s state', () => {
  test('done, running on its timer, paused, started; ready only with something to take and its needs there', () => {
    expect(laneStateOf(step({ status: 'completed' }), 'in_process').state).toBe('done');
    expect(laneStateOf(step({ status: 'work_in_progress', timerRunning: true }), 'in_process').state).toBe('running');
    expect(laneStateOf(step({ status: 'on_hold' }), 'in_process')).toEqual({ state: 'on_hold', reason: 'Paused: Resume goes on' });
    expect(laneStateOf(step({ status: 'work_in_progress' }), 'in_process').state).toBe('started');
    expect(laneStateOf(step(), 'in_process')).toEqual({ state: 'ready', reason: null });
  });

  test('waiting, and why: the job not in process or stopped, the step before not given yet, its own needs', () => {
    expect(laneStateOf(step(), 'not_started')).toEqual({ state: 'waiting', reason: 'Its material is not issued yet (Issue Material)' });
    expect(laneStateOf(step(), 'stopped')).toEqual({ state: 'waiting', reason: 'The job is stopped: open it again first' });
    expect(laneStateOf(step({ available: 0 }), 'in_process')).toEqual({ state: 'waiting', reason: 'Waits for Printing' });
    expect(laneStateOf(step({ available: 0, sourceLabel: null }), 'in_process')).toEqual({ state: 'waiting', reason: 'Waits for its paper to be issued' });
    expect(laneStateOf(step({ needs: ['Die: being made (PS-12)'] }), 'in_process')).toEqual({ state: 'waiting', reason: 'Needs Die: being made (PS-12)' });
    expect(laneStateOf(step({ status: 'work_in_progress', available: 0 }), 'in_process')).toEqual({ state: 'waiting', reason: 'Waits for Printing to give more' });
    // The step before is finished and everything it gave is taken (JOB-021126's die cutting): it is finished, not waited on
    expect(laneStateOf(step({ status: 'work_in_progress', available: 0, sourceDone: true }), 'in_process')).toEqual({ state: 'started', reason: 'Everything Printing gave is taken: open it and press Complete' });
    expect(laneStateOf(step({ status: 'work_in_progress', available: 0, sourceDone: true, sourceCheck: 'pending', sourceHeld: true }), 'in_process').state).toBe('waiting');
    // A first step that took all it was planned to take (owner 2026-12-04, OPC-2026-27-0122): finished the same way
    expect(laneStateOf(step({ status: 'work_in_progress', available: 0, sourceLabel: null, allTaken: true }), 'in_process')).toEqual({ state: 'started', reason: 'Everything it was planned to take is taken: open it and press Complete' });
    expect(laneStateOf(step({ status: 'work_in_progress', available: 0, sourceLabel: null }), 'in_process').state).toBe('waiting');
  });
});

describe('the job\'s summary', () => {
  test('steps done of all; now at: the running one, else paused, started, ready, the first waiting with why; all done', () => {
    const lane = [
      { label: 'Printing', state: 'done' as const, reason: null }, { label: 'Die-cut', state: 'running' as const, reason: null },
      { label: 'Pasting', state: 'waiting' as const, reason: 'Needs Glue' },
    ];
    expect(laneSummaryOf(lane)).toEqual({ done: 1, total: 3, nowAt: 'Die-cut: running', nowState: 'running' });
    expect(laneSummaryOf([lane[0], { ...lane[2], reason: 'Waits for Die-cut' }]).nowAt).toBe('Pasting: waits for Die-cut');
    expect(laneSummaryOf([lane[0]])).toEqual({ done: 1, total: 1, nowAt: 'All steps done', nowState: 'done' });
    expect(laneSummaryOf([]).nowAt).toBeNull();
  });
});

describe('the in-process check between steps (owner 2026-11-21; ERPNext: Quality Inspection Required, Stop or Warn)', () => {
  test('a ticked step: nothing to check before it gave something; pending, rejected, accepted from its latest check', () => {
    expect(checkStateOf({ required: false, entered: 50, latest: null })).toBe('none');
    expect(checkStateOf({ required: true, entered: 0, latest: null })).toBe('none');
    expect(checkStateOf({ required: true, entered: 50, latest: null })).toBe('pending');
    expect(checkStateOf({ required: true, entered: 50, latest: 'rejected' })).toBe('rejected');
    expect(checkStateOf({ required: true, entered: 50, latest: 'accepted' })).toBe('accepted');
  });

  test('its output waits on Stop, goes on on Warn; never once accepted', () => {
    const stop = { missing: 'stop' as const, rejected: 'stop' as const };
    expect([checkHolds('pending', stop), checkHolds('rejected', stop), checkHolds('accepted', stop), checkHolds('none', stop)]).toEqual([true, true, false, false]);
    expect([checkHolds('pending', { missing: 'warn', rejected: 'stop' }), checkHolds('rejected', { missing: 'stop', rejected: 'warn' })]).toEqual([false, false]);
  });

  test('the step waits for QC (even completed), or was rejected; the next waits for that check (held) or is warned', () => {
    expect(laneStateOf(step({ status: 'work_in_progress', check: 'pending' }), 'in_process')).toEqual({ state: 'qc', reason: 'Waiting for its quality check' });
    expect(laneStateOf(step({ status: 'completed', check: 'pending' }), 'in_process').state).toBe('qc');
    expect(laneStateOf(step({ status: 'work_in_progress', check: 'rejected' }), 'in_process').state).toBe('qc_rejected');
    expect(laneStateOf(step({ status: 'work_in_progress', timerRunning: true, check: 'pending' }), 'in_process').state).toBe('running');
    expect(laneStateOf(step({ available: 0, sourceCheck: 'pending', sourceHeld: true }), 'in_process')).toEqual({ state: 'waiting', reason: 'Quality Inspection of Printing is not submitted' });
    expect(laneStateOf(step({ available: 0, sourceCheck: 'rejected', sourceHeld: true }), 'in_process')).toEqual({ state: 'waiting', reason: 'Quality Inspection of Printing is rejected' });
    expect(laneStateOf(step({ sourceCheck: 'pending', sourceHeld: false }), 'in_process')).toEqual({ state: 'ready', reason: 'Warning: Quality Inspection of Printing is not submitted' });
    expect(laneSummaryOf([{ label: 'Printing', state: 'qc', reason: null }, { label: 'Die-cut', state: 'waiting', reason: 'Quality Inspection of Printing is not submitted' }]).nowAt).toBe('Printing: waiting for QC');
  });
});
