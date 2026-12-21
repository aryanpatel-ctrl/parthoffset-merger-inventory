import { CheckState, checkWords } from './in-process-check';

/**
 * A Work Order's operations as the supervisor sees them (owner 2026-11-21: the Work Order page lists its operations in the
 * planned order, the ones that may go on open, the others waiting with why). Rules only, no database:
 *   - done: its final entry made; running: its timer runs on the machine; on hold: paused; started: entries, no timer now;
 *   - an open step is ready when the job is in process, what the step before it gave (the paper issued, for the first)
 *     leaves it something to take, and its own material and tools are there (the readiness); otherwise it waits, and why;
 *   - steps may overlap (owner's choice): a step starts on what the step before it has given so far.
 *   - a step whose process needs an in-process check (owner 2026-11-21) waits for QC once it has given something, until
 *     its check is accepted (rejected: it waits for a new one); the step after it waits for that check (Stop), or goes on
 *     with a warning (Warn). See domain/in-process-check.ts
 * Its summary for the Shop Floor list: steps done of all, and where the job is now, in words
 */
export type LaneState = 'done' | 'running' | 'on_hold' | 'qc' | 'qc_rejected' | 'started' | 'ready' | 'waiting' | 'cancelled';

export interface LaneStepFacts {
  id: string; seq: number; label: string; status: string; timerRunning: boolean; available: number;
  /** The step it takes from (null: the paper issued to the job) */
  sourceLabel: string | null;
  /** Its own material and tools not there yet (the readiness), in words; none: there */
  needs: string[];
  /** Its own in-process check, and the check of the step it takes from (held: its output waits for it) */
  check?: CheckState;
  sourceCheck?: CheckState;
  sourceHeld?: boolean;
  /** QC by quantity (owner 2026-12-13): its own QC words (what waits to be inspected, what rejected waits for a note) */
  qcReason?: string | null;
  /** What of the step it takes from still waits for that step's check (Stop), in words: what it waits for once it took the rest */
  sourceQc?: string | null;
  /** Its process waits for the step before to finish (owner 2026-12-13), and that step has not finished */
  waitsForSource?: boolean;
  /** The step it takes from is completed (its final entry): nothing more will come */
  sourceDone?: boolean;
  /** It took all it was planned to take (owner 2026-12-04, OPC-2026-27-0122: a first step that took all its sheets) */
  allTaken?: boolean;
}

export const laneStateOf = (s: LaneStepFacts, jobStatus: string): { state: LaneState; reason: string | null } => {
  if (s.status === 'cancelled') return { state: 'cancelled', reason: null };
  if (s.timerRunning) return { state: 'running', reason: null };
  if (s.status === 'on_hold') return { state: 'on_hold', reason: 'Paused: Resume goes on' };
  // What it gave waits for its quality check
  if (s.check === 'pending') return { state: 'qc', reason: s.qcReason ?? 'Waiting for its quality check' };
  if (s.check === 'on_hold') return { state: 'qc', reason: s.qcReason ?? 'Part of what it made is on quality hold: decide the hold (Inspect)' };
  if (s.check === 'rejected') return { state: 'qc_rejected', reason: s.qcReason ?? 'Its Quality Inspection is rejected: rework it (a corrective card), then inspect it again' };
  if (s.status === 'completed') return { state: 'done', reason: null };
  const held = (s.sourceHeld && s.sourceLabel ? checkWords(s.sourceCheck ?? 'none', s.sourceLabel) : null) ?? s.sourceQc ?? null;
  if (jobStatus === 'stopped') return { state: 'waiting', reason: 'The job is stopped: open it again first' };
  if (jobStatus === 'not_started') return { state: 'waiting', reason: 'Its material is not issued yet (Issue Material)' };
  // Warn (the setting): it goes on, saying the check before it is not done or was rejected
  const warned = s.sourceHeld || !s.sourceLabel ? null
    : s.sourceCheck === 'pending' ? `Warning: Quality Inspection of ${s.sourceLabel} is not submitted` : s.sourceCheck === 'rejected' ? `Warning: Quality Inspection of ${s.sourceLabel} is rejected`
      : s.sourceCheck === 'on_hold' ? `Warning: Quality Inspection of ${s.sourceLabel} is on hold` : null;
  if (s.status === 'work_in_progress') {
    if (s.available > 0) return { state: 'started', reason: warned };
    // Everything the finished step before gave is taken (owner 2026-12-02, JOB-021126's die cutting): nothing more comes,
    // so it is finished with a final entry (good and waste may be 0), not waited on
    if (s.sourceDone && !held) return { state: 'started', reason: `Everything ${s.sourceLabel} gave is taken: open it and press Complete` };
    // All it was planned to take is taken: it is finished the same way (more paper issued later still comes to it)
    if (s.allTaken && !held) return { state: 'started', reason: 'Everything it was planned to take is taken: open it and press Complete' };
    return { state: 'waiting', reason: held ?? `Waits for ${s.sourceLabel ?? 'more paper to be issued'} to give more` };
  }
  if (s.available <= 0) return { state: 'waiting', reason: held ?? (s.waitsForSource && s.sourceLabel ? `Waits for ${s.sourceLabel} to finish` : s.sourceLabel ? `Waits for ${s.sourceLabel}` : 'Waits for its paper to be issued') };
  if (s.needs.length) return { state: 'waiting', reason: `Needs ${s.needs.join('; ')}` };
  return { state: 'ready', reason: warned };
};

export const laneSummaryOf = (steps: { label: string; state: LaneState; reason: string | null }[]) => {
  const live = steps.filter((s) => s.state !== 'cancelled');
  const done = live.filter((s) => s.state === 'done').length;
  const pick = live.find((s) => s.state === 'running') ?? live.find((s) => s.state === 'on_hold') ?? live.find((s) => s.state === 'qc_rejected') ?? live.find((s) => s.state === 'qc') ?? live.find((s) => s.state === 'started')
    ?? live.find((s) => s.state === 'ready') ?? live.find((s) => s.state === 'waiting');
  const words: Record<LaneState, string> = { running: 'running', on_hold: 'paused', qc: 'waiting for QC', qc_rejected: 'QC rejected', started: 'started', ready: 'ready to start', waiting: '', done: '', cancelled: '' };
  const nowAt = !live.length ? null : !pick ? 'All steps done' : pick.state === 'waiting' ? `${pick.label}: ${pick.reason?.replace(/^./, (c) => c.toLowerCase())}` : `${pick.label}: ${words[pick.state]}`;
  return { done, total: live.length, nowAt, nowState: pick?.state ?? (live.length ? 'done' : null) };
};
