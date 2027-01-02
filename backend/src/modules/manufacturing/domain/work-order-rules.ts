/**
 * The Work Order's rules (manufacturing step 2; the 40-page PDF "Job sheet to shop floor", pages 4, 16, 24): plain code,
 * no database. Dates are calendar days written YYYY-MM-DD.
 */
import { waitsForWords } from './schedule-rules';

export const PRIORITIES = ['normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** The work order's statuses in order (PDF page 4), for the page's status bar; the first three are reached so far */
export const WO_STEPS = [
  { status: 'created', label: 'Created' },
  { status: 'material_pending', label: 'Material pending' },
  { status: 'ready_to_schedule', label: 'Ready to schedule' },
  { status: 'released', label: 'Released' },
  { status: 'running', label: 'Running' },
  { status: 'completed', label: 'Completed' },
  { status: 'closed', label: 'Closed' },
] as const;

const DAY = 86_400_000;
const asDay = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A day plus (or less) whole days */
export const addDays = (day: string, days: number): string => dayOf(asDay(day) + days * DAY);

/**
 * The material need-by date proposed (PDF page 4, test 07: due day 8 less 7 standard days = day 1). A proposal before
 * today is today (an MR can't be needed in the past); how says so. The work order keeps the date proposed on the day it
 * was made (its needByProposed), so a later look reads the same
 */
export const proposedNeedBy = (due: string, standardDays: number, today: string): { proposed: string; needBy: string; how: string } => {
  const proposed = addDays(due, -standardDays);
  const how = `due ${due} less ${standardDays} standard production day${standardDays === 1 ? '' : 's'}`;
  return proposed < today ? { proposed, needBy: today, how: `${how} = ${proposed}, past: ${today}` } : { proposed, needBy: proposed, how: `${how} = ${proposed}` };
};

/**
 * A planner's need-by date checked (PDF page 24: required; another date than the one proposed keeps its reason). Not
 * before today, not after the due date
 */
export const needByProblem = (e: { needBy: string; proposed: string; due: string; today: string; reason: string | null }): string | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.needBy) || Number.isNaN(asDay(e.needBy)) || dayOf(asDay(e.needBy)) !== e.needBy) return 'The material need-by date must be a real date (YYYY-MM-DD)';
  if (e.needBy < e.today) return `The material need-by date can't be in the past (${e.needBy})`;
  if (e.needBy > e.due) return `The material need-by date can't be after the due date (${e.due})`;
  if (e.needBy !== e.proposed && (e.reason ?? '').trim().length < 5) return `Say why the material is needed by ${e.needBy}, not ${e.proposed} as proposed (at least 5 characters)`;
  return null;
};

/** Held to within this (stock units): the MR's own HELD_EPS */
const HELD = 0.0005;

/**
 * What an MR line reads as on the work order (PDF page 16 MR line: Open > Decided > On the way > Part reserved > Fully
 * reserved): status only, no stock figure. Before its review: Open (Held, Rejected as decided); approved: by what is held
 * for it and what is bought or coming for it
 */
export const mrLineWord = (decision: string, f?: { stillToIssue: number; reserved: number; inRfq: number; onOrder: number; coming: number; onBuyingList?: number } | null, sentForRfq = false): string => {
  if (decision !== 'approved' || !f) return ({ pending: 'Open', approved: 'Decided', held: 'Held', rejected: 'Rejected' } as Record<string, string>)[decision] ?? decision;
  if (f.stillToIssue <= HELD) return 'Issued';
  if (f.stillToIssue - f.reserved <= HELD) return 'Fully reserved';
  if (f.reserved > HELD) return 'Part reserved';
  if (f.inRfq + f.onOrder + f.coming > HELD) return 'On the way';
  // Bought but not asked of a supplier yet: sent to the buyer for an RFQ, or (a floor item) on the Buying List
  if (sentForRfq) return 'Sent for RFQ';
  if ((f.onBuyingList ?? 0) > HELD) return 'On Buying List';
  return 'Decided';
};

/**
 * The MR's lines are the plan's lines (PDF page 21: every BOM line has one MR line): the same items with the same
 * quantities (stock units, to 0.001). What differs is named
 */
export const linesDiffer = (planned: { itemId: string; quantity: number; name: string }[], asked: { itemId: string; quantity: number }[]): string[] => {
  const sum = (xs: { itemId: string; quantity: number }[]) => xs.reduce((m, x) => m.set(x.itemId, (m.get(x.itemId) ?? 0) + x.quantity), new Map<string, number>());
  const want = sum(planned);
  const got = sum(asked);
  const nameOf = (id: string) => planned.find((p) => p.itemId === id)?.name ?? id;
  const out: string[] = [];
  for (const [id, q] of want) {
    const g = got.get(id);
    if (g === undefined) out.push(`${nameOf(id)} is missing`);
    else if (Math.abs(g - q) > 0.001) out.push(`${nameOf(id)} is ${g}, the plan says ${q}`);
  }
  for (const id of got.keys()) if (!want.has(id)) out.push('an item not on the plan is asked');
  return out;
};

/**
 * A tool a work order needs, as the Tooling Requests page and the work order say it (PDF pages 3, 19: a missing tool
 * raises a tooling request, never an MR line; our request is the Process Approval step, which ends with the tool in the
 * Tools master). From its step's status and, once the step gave a tool, the tool's condition
 */
export const TOOL_STATES = {
  not_requested: 'Not requested',
  requested: 'Requested: not sent to the vendor yet',
  with_vendor: 'With the vendor',
  to_review: 'Vendor answered: to review',
  correction: 'Correction asked',
  not_registered: 'Approved: tool not registered yet',
  inspect: 'To inspect',
  ready: 'Ready',
  reserved: 'Ready, reserved for its slot',
  issued: 'Issued (in use)',
  damaged: 'Damaged',
  refurbish: 'Refurbish required',
  retired: 'Retired',
} as const;
export type ToolState = keyof typeof TOOL_STATES;
/** The page's tabs: what is to request, in the works, made but not ready, ready */
export const TOOL_TABS: Record<string, ToolState[]> = {
  to_request: ['not_requested'],
  in_progress: ['requested', 'with_vendor', 'to_review', 'correction'],
  not_ready: ['not_registered', 'inspect', 'issued', 'damaged', 'refurbish', 'retired'],
  ready: ['ready', 'reserved'],
};
const STEP_STATES: Record<string, ToolState> = { pending: 'requested', draft: 'requested', sent: 'with_vendor', viewed: 'with_vendor', responded: 'to_review', correction_required: 'correction', rejected: 'correction', drawing_approved: 'with_vendor' };
export const toolState = (stepStatus: string | null, condition: string | null): ToolState => {
  if (!stepStatus) return 'not_requested';
  if (stepStatus in STEP_STATES) return STEP_STATES[stepStatus];
  if (!condition) return 'not_registered';
  return (condition in TOOL_STATES ? condition : 'not_registered') as ToolState;
};

/** The tool kinds a work order may need (Process Approval's): the ones Ready at release are a setting */
export const TOOL_KINDS = ['printing_plate', 'coating_plate', 'die_drawing', 'emboss', 'foils'] as const;
/** A late finish at release: shown on the checklist only (allow), or it stops the release (stop) */
export const RELEASE_LATE_RULES = ['allow', 'stop'] as const;
/** When the next operation may start on the floor: once the one before is finished, or once it has good output */
export const NEXT_STARTS = ['finished', 'output'] as const;

export interface ReleaseFacts {
  /** The Job Sheet's revision now and the plan's */
  sheetRevision: number; plannedRevision: number; jobSheetNumber: string;
  /** Its artworks not approved now */
  artworksNotApproved: string[];
  /** The plan's lines not worked out */
  incompleteLines: string[];
  /** The operation released (owner 2026-12-24: each on its own card, in route order) */
  step: { seq: number; label: string };
  /** Its MR lines not fully reserved (the MR line words); with no line of its own, hasMaterial false */
  materialWhy: string[]; hasMaterial: boolean;
  /** Its own tools (the kinds its operation uses) */
  tools: { kind: string; label: string; says: string; ready: boolean }[];
  /** The kinds that must be Ready when their operation is released; the rest are needed before it starts */
  toolsAtRelease: readonly string[];
  /** Every operation of the work order and whether it is placed (owner 2026-12-24: only its own slot is needed) */
  operations: { seq: number; label: string; placed: boolean }[];
  /** The operations it comes after that are not released yet ("1 Printing") */
  before: string[];
  /** The operations it comes after that are not finished yet, while it waits for them (owner 2026-12-25; a setting) */
  finishFirst?: string[];
  heldOrders: string[];
  /** Its sample not approved by the customer yet (owner 2027-01-01); none: nothing waits */
  sampleWaits?: string | null;
  /** Its sales orders cancelled now, and whether that is every one of them (then nothing is left to make it for) */
  cancelledOrders?: string[]; everyOrderCancelled?: boolean;
  /** The day the last placed operation ends, the days after it for final inspection and dispatch, the due date */
  lastDay: string | null; afterDays: number; dueDate: string;
  late: (typeof RELEASE_LATE_RULES)[number];
  /** Its process's in-process QC (step 9): what it asks and its form's name; null: it asks none */
  qc?: { asks: string; template: string | null } | null;
}

/** waiting: not worked out yet (the due date before every operation is placed) */
export interface ReleaseCheck { key: string; label: string; ok: boolean; says: string; blocks: boolean; waiting?: boolean }

/**
 * One operation's release checklist (PDF page 8, Release checks; owner 2026-12-24: released operation by operation):
 * the artwork locked and the calculation complete, its own material reserved, its own tools ready (the kinds a setting
 * names; the others before it starts), its own slot placed (not every operation's: owner 2026-12-24), the ones before
 * it released (route order), no hold, and the finish against the due date once every operation is placed. Each check says what it found; a failed blocking check keeps
 * the release back
 */
export const releaseChecks = (f: ReleaseFacts): ReleaseCheck[] => {
  const out: ReleaseCheck[] = [];
  const add = (key: string, label: string, ok: boolean, says: string, blocks = true, waiting = false) => out.push({ key, label, ok, says, blocks: !ok && blocks, ...(waiting ? { waiting } : {}) });
  const changed = f.sheetRevision !== f.plannedRevision;
  add('artwork', 'Artwork and Job Sheet', !changed && !f.artworksNotApproved.length,
    changed ? `${f.jobSheetNumber} changed after its plan (revision ${f.sheetRevision}, planned ${f.plannedRevision}): plan it again`
      : f.artworksNotApproved.length ? `Not approved now: ${f.artworksNotApproved.join(', ')}` : `${f.jobSheetNumber} revision ${f.sheetRevision} as planned, every artwork approved`);
  add('calculation', 'Calculation', !f.incompleteLines.length, f.incompleteLines.length ? `Not worked out: ${f.incompleteLines.join(', ')}` : 'Every plan line worked out');
  add('material', 'Material', !f.materialWhy.length, f.materialWhy.length ? f.materialWhy.join('; ') : f.hasMaterial ? `Every MR line of ${f.step.label} fully reserved` : `${f.step.label} uses no material of the MR`);
  const now = f.tools.filter((t) => f.toolsAtRelease.includes(t.kind));
  const later = f.tools.filter((t) => !f.toolsAtRelease.includes(t.kind));
  const notReady = now.filter((t) => !t.ready);
  add('tools', 'Tools', !notReady.length,
    [notReady.length ? `Not ready: ${notReady.map((t) => `${t.label} (${t.says})`).join(', ')}` : now.length ? `${[...new Set(now.map((t) => t.label))].join(', ')} ready` : 'None needed at release',
      later.length ? `before their operation starts: ${[...new Set(later.map((t) => t.label))].join(', ')}` : ''].filter(Boolean).join('; '));
  const mine = f.operations.find((o) => o.seq === f.step.seq);
  const open = f.operations.filter((o) => !o.placed);
  add('schedule', 'Schedule', !!mine?.placed, !mine?.placed ? `${f.step.label} is not placed yet: place it on the board`
    : open.length ? `${f.step.label} placed; not placed yet: ${open.map((o) => `${o.seq} ${o.label}`).join(', ')}` : `All ${f.operations.length} operations placed`);
  const finishFirst = f.finishFirst ?? [];
  add('order', 'Route order', !f.before.length && !finishFirst.length, f.before.length ? `Release ${f.before.join(', ')} first: ${f.step.label} comes after it`
    : finishFirst.length ? waitsForWords(f.step.label, finishFirst, 'released') as string : 'Every operation before it released');
  const cancelled = f.cancelledOrders ?? [];
  // A cancelled order (the architecture flow, release: the sales order still approved): every one cancelled stops the
  // release; one of several only says so, the others are still made
  add('holds', 'Orders', !f.heldOrders.length && !cancelled.length,
    [f.heldOrders.length ? `On hold: ${f.heldOrders.join(', ')}` : '', cancelled.length ? `Cancelled: ${cancelled.join(', ')}${f.everyOrderCancelled ? ' (nothing is left to make it for: stop the job)' : ''}` : ''].filter(Boolean).join('; ') || 'No order on hold or cancelled',
    f.heldOrders.length > 0 || !!f.everyOrderCancelled);
  if (f.sampleWaits) add('sample', 'Sample', false, f.sampleWaits);
  if (f.qc) {
    add('qc', 'In-process QC', !!f.qc.template, f.qc.template ? `${f.qc.template} for the ${f.qc.asks}`
      : `${f.step.label} asks QC of the ${f.qc.asks} but has no QC template: set one on the Process Master or make an in-process check list for it (Master › QC Check Lists)`);
  }
  if (f.lastDay) {
    const ready = addDays(f.lastDay, f.afterDays);
    const lateBy = Math.round((asDay(ready) - asDay(f.dueDate)) / DAY);
    add('due', 'Due date', lateBy <= 0,
      `Last operation ${f.lastDay} + ${f.afterDays} day${f.afterDays === 1 ? '' : 's'} final inspection and dispatch = ${ready}; due ${f.dueDate}${lateBy > 0 ? `: ${lateBy} day${lateBy === 1 ? '' : 's'} late (raise its priority or agree a new date with sales)` : ''}`,
      f.late === 'stop');
  } else {
    add('due', 'Due date', false, 'Worked out once every operation is placed', false, true);
  }
  return out;
};
