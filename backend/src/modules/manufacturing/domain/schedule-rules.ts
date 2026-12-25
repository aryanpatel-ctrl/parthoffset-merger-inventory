import { DomainError } from '../../../core/domain-error';

/**
 * Scheduling rules (owner 2026-12-24; the 40-page PDF "Job sheet to shop floor" pages 6, 20, 22, 25): plain code, no
 * database. Times are milliseconds since the epoch; a shift's window is worked out by the database in the plant's zone.
 */

export const SLOT_MODES = ['machine', 'manual', 'outside'] as const;
export type SlotMode = (typeof SLOT_MODES)[number];
export const MODE_WORDS: Record<SlotMode, string> = { machine: 'On a machine', manual: 'By hand', outside: 'At a job worker' };

export const modeOf = (v: unknown): SlotMode => {
  const m = String(v ?? '').trim().toLowerCase();
  if (!(SLOT_MODES as readonly string[]).includes(m)) throw new DomainError(`Place it ${SLOT_MODES.map((x) => MODE_WORDS[x].toLowerCase()).join(', ')} (mode: ${SLOT_MODES.join(' / ')})`, 422);
  return m as SlotMode;
};

/**
 * An operation's minutes on a machine (PDF page 6: setup time + run time, run time = planned input / machine speed);
 * missing speed or setup data blocks the calculation, said with where to set it
 */
export const machineMinutes = (machine: { name: string; speedPerHour: number | null; makeReadyMinutes: number | null }, inQty: number): number => {
  const missing = [machine.speedPerHour && machine.speedPerHour > 0 ? null : 'speed', machine.makeReadyMinutes === null || machine.makeReadyMinutes === undefined ? 'make-ready (setup) minutes' : null].filter(Boolean);
  if (missing.length) throw new DomainError(`${machine.name} has no ${missing.join(' and no ')}: set ${missing.length > 1 ? 'them' : 'it'} in Master › Machines, the run time is worked out from them`, 422);
  return Math.max(1, Math.ceil(Number(machine.makeReadyMinutes) + (inQty / Number(machine.speedPerHour)) * 60));
};

const MIN = 60_000;

/**
 * The first start inside a shift's window, not before `notBefore`, where `minutes` fit between the machine's busy
 * slots (PDF: a slot is exclusive; the board refuses two operations on one machine at the same time). Null: no room
 */
export const firstFit = (window: { start: number; end: number }, busy: { start: number; end: number }[], minutes: number, notBefore = window.start): number | null => {
  let at = Math.max(window.start, notBefore);
  for (const b of [...busy].sort((x, y) => x.start - y.start)) {
    if (b.end <= at) continue;
    if (b.start >= at + minutes * MIN) break;
    at = Math.max(at, b.end);
  }
  return at + minutes * MIN <= window.end ? at : null;
};

/** Free minutes left in the window after `notBefore` (what a refusal says) */
export const freeMinutes = (window: { start: number; end: number }, busy: { start: number; end: number }[], notBefore = window.start): number => {
  const from = Math.max(window.start, notBefore);
  let used = 0;
  for (const b of busy) used += Math.max(0, Math.min(b.end, window.end) - Math.max(b.start, from));
  return Math.max(0, Math.floor((window.end - from - used) / MIN));
};

export const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

/**
 * The tools an operation uses (PDF pages 3, 22: plates Ready at release, the die before die cutting), by the Process
 * Approval step kinds the work order's tools come from
 */
export const OPERATION_TOOLS: Record<string, string[]> = {
  printing: ['printing_plate'],
  coating: ['coating_plate'],
  spot_uv: ['coating_plate'],
  die_cut: ['die_drawing'],
  die_cut_emboss: ['die_drawing', 'emboss'],
  emboss: ['emboss'],
  foil: ['foils'],
};

/**
 * Why an operation waits for the ones before it (owner 2026-12-25): it is placed (or released) once every operation it
 * comes after is finished, and finishing asks its QC to have passed (no lot waiting, held or in rework). waitsFor: those
 * not finished yet ("2 Coating"); none: null
 */
export const waitsForWords = (label: string, waitsFor: string[], verb: 'placed' | 'released'): string | null => {
  if (!waitsFor.length) return null;
  const one = waitsFor.length === 1;
  return `${waitsFor.join(', ')} ${one ? 'is' : 'are'} not finished yet: ${label} is ${verb} once ${one ? 'it is' : 'they are'} finished and ${one ? 'its' : 'their'} QC passed`;
};
