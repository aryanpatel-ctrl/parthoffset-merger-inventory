import { roundTo } from '../../../common/numbers';

/**
 * Job work and machine breakdowns (manufacturing steps 10 and 11; the 40-page PDF pages 13-14, tests 30, 34, 35), pure
 * so they are tested alone. An operation's input goes to a job worker on a job work order (JWO) for at most what is still
 * to run: its input ready, less what is outside already (PDF page 14: input − processed − sent outside). What is
 * outside is what was sent less the input its receipts accounted for (good and the job worker's waste). It closes once
 * nothing is outside and QC has taken every receipt
 */

export const JWO_STATUSES = ['draft', 'sent', 'closed', 'cancelled'] as const;
export type JwoStatus = (typeof JWO_STATUSES)[number];
export const JWO_WORDS: Record<JwoStatus, string> = { draft: 'Draft', sent: 'At the job worker', closed: 'Closed', cancelled: 'Cancelled' };
export const WASTE_BY = ['job_worker', 'us'] as const;

/** What of an operation's input is still to run in house or to send: ready less what is outside now */
export const stillToRun = (ready: number, outside: number): number => roundTo(Math.max(0, ready - outside), 3);

/** What a sent job work order still has outside: sent less the input its live receipts used */
export const outsideOf = (sent: number, received: number): number => roundTo(Math.max(0, sent - received), 3);

/** The facts a job work order is sent on (its challan) */
export interface SendFacts {
  status: string;
  woNumber: string;
  woStatus: string;
  label: string;
  quantity: number;
  /** What may go now: the input still to run (other drafts of this operation not counted: each is checked when it goes) */
  stillToRun: number;
  inUnit: string;
  source: 'plan' | 'downtime';
  /** The operation's run: none yet, or its way and status */
  run: { way: string; status: string } | null;
  /** From a breakdown: its status now */
  downtimeStatus: string | null;
  /** The operation's own output waiting for QC (PDF page 14 step 04: it passes before it leaves) */
  awaitingQc: number;
  /** Its tools: those it needs, each ready or not (the die before die cutting) */
  tools: { label: string; ready: boolean; says: string }[];
  /** The ones before it: done or not (when the next starts once those before are finished) and what they gave on */
  before: { seq: number; label: string; done: boolean; forward: number }[];
  nextStarts: 'finished' | 'output';
  hasTemplate: boolean;
  /** Its own store material (the board, a film): issued to the job or not. It goes with the job worker on the challan */
  storeLines?: { itemName: string; issuedQty: number }[];
  /** What goes with it, as chosen (each line's problem, if any: too much, no reason, not on the floor) */
  goesWith?: string[];
}

/** Why a job work order can't be sent now; none: it may */
export const sendWhy = (f: SendFacts): string[] => {
  if (f.status !== 'draft') return [`It is ${JWO_WORDS[f.status as JwoStatus]?.toLowerCase() ?? f.status} already`];
  if (!['released', 'running'].includes(f.woStatus)) return [`${f.woNumber} is ${f.woStatus.replace(/_/g, ' ')}: job work goes once the work order is released`];
  const out: string[] = [];
  if (f.run?.status === 'done') return [`${f.label} is finished`];
  if (f.source === 'plan' && f.run && f.run.way !== 'job_work') out.push(`${f.label} runs in house: send to a job worker from its machine's breakdown entry`);
  if (f.source === 'downtime' && f.downtimeStatus && !['open', 'under_repair'].includes(f.downtimeStatus)) out.push(`Its breakdown entry is ${f.downtimeStatus.replace(/_/g, ' ')}: job work is made while the machine is open or under repair`);
  if (f.source === 'downtime' && f.awaitingQc > 0) out.push(`${f.awaitingQc} of ${f.label}'s output wait for QC: it passes before it leaves`);
  for (const b of f.before) {
    if (f.nextStarts === 'finished' ? !b.done : !(b.forward > 0)) out.push(f.nextStarts === 'finished' ? `Waiting for ${b.seq} ${b.label}: it goes once ${b.label} is finished` : `Waiting for ${b.seq} ${b.label}: no good output from it yet`);
  }
  // Before its run: what it sends of its own material must be issued to the job (a film bought for the job worker's lamination)
  if (!f.run) for (const l of f.storeLines ?? []) if (!(l.issuedQty > 0)) out.push(`"${l.itemName}" is not issued yet: ask the store (Send for material issue, on its Shop Floor card), it goes with the challan`);
  for (const t of f.tools) if (!t.ready) out.push(`${t.label}: ${t.says}`);
  for (const w of f.goesWith ?? []) out.push(w);
  if (!f.hasTemplate) out.push(`What comes back is checked before it goes on: set a QC template for ${f.label} on the Process Master or make an in-process check list for it (Master › QC Check Lists)`);
  if (roundTo(f.quantity - f.stillToRun, 3) > 0) out.push(`Only ${f.stillToRun} ${f.inUnit} of ${f.label} ${f.stillToRun === 1 ? 'is' : 'are'} still to run: this sends ${f.quantity}`);
  return out;
};

/** The facts a job work order is closed on */
export interface CloseFacts {
  status: string;
  outside: number;
  inUnit: string;
  /** Its receipts' QC: still waiting, held or in rework */
  qcOpen: string | null;
  /** Its tools still at the job worker (not back, not handed over to the next job work order) */
  toolsOut?: string[];
  /** Its other things that must come back and are neither back in full nor kept with why */
  itemsOut?: string[];
}

/**
 * Why a job work order can't be closed now; none: it may (PDF page 13 step 05: nothing outside, its receipts through QC;
 * owner 2026-12-25: its tools back, and the things that must come back back or kept with why)
 */
export const closeWhy = (f: CloseFacts): string | null => {
  if (f.status !== 'sent') return f.status === 'draft' ? 'It is not sent yet: cancel the draft instead' : `It is ${JWO_WORDS[f.status as JwoStatus]?.toLowerCase() ?? f.status}`;
  if (f.outside > 0) return `${f.outside} ${f.inUnit} are still at the job worker: receive them (good, or the job worker's waste with its reason) first`;
  if (f.qcOpen) return f.qcOpen;
  if (f.toolsOut?.length) return `${f.toolsOut.join(', ')} ${f.toolsOut.length === 1 ? 'is' : 'are'} still at the job worker: mark ${f.toolsOut.length === 1 ? 'it' : 'them'} back (Tool back) first`;
  if (f.itemsOut?.length) return `${f.itemsOut.join(', ')} must come back: mark ${f.itemsOut.length === 1 ? 'it' : 'them'} back, or kept by the job worker with why, first`;
  return null;
};

// ------------------------------------------------------------------ what goes with it (owner 2026-12-25)

/** One of the operation's material lines on a draft: what goes (its share by default, or as chosen) */
export interface MaterialChoiceFacts {
  itemName: string;
  uom: string;
  /**
   * Store material in the job's work in process (issued to it before), store material straight from the store (the
   * operation placed at a job worker, nothing issued: owner 2026-12-25), or a floor item (on the production floor)
   */
  source: 'wip' | 'store' | 'floor';
  /** Its share of the operation's line for the quantity sent */
  share: number;
  /** In work in process, in the store, or on the floor (a floor item) now */
  there: number;
  send: boolean;
  quantity: number;
  reason: string | null;
}

/**
 * What is wrong with a material choice; none: it may go. Store material not sent, or less than its share, says why (the
 * job worker uses its own: the material count must still add up); never more than is there to go
 */
export const materialChoiceWhy = (m: MaterialChoiceFacts, minReason: number): string | null => {
  const why = (m.reason ?? '').trim();
  if (!m.send) {
    if (m.source !== 'floor' && m.share > 0 && why.length < minReason) return `"${m.itemName}" does not go: say why (at least ${minReason} characters), the job worker uses its own?`;
    return null;
  }
  if (!(m.quantity > 0)) return `"${m.itemName}": how much goes? More than 0, or untick it`;
  if (m.source !== 'floor' && m.quantity < m.share && why.length < minReason) return `"${m.itemName}": ${m.quantity} ${m.uom} is less than its share (${m.share} ${m.uom}): say why (at least ${minReason} characters)`;
  return null;
};

/** What is missing before a chosen material goes (checked at Send, said on its hover) */
export const materialSendWhy = (m: MaterialChoiceFacts & { issued: boolean; room?: number }): string | null => {
  if (!m.send) return null;
  // Straight from the store: never more than the job still has room for on its MR line, never more than the store has
  if (m.source === 'store') {
    if (m.room !== undefined && m.quantity > m.room) return `"${m.itemName}": only ${m.room} ${m.uom} more of it ${m.room === 1 ? 'is' : 'are'} planned for the job, ${m.quantity} to send: ask for extra (Extra material) or send less`;
    if (m.quantity > m.there) return `"${m.itemName}": the store has ${m.there} ${m.uom} of it for this job, ${m.quantity} to send: receive it first (its PO), or send less`;
    return null;
  }
  if (m.source === 'wip' && !m.issued) return `"${m.itemName}" is not issued yet: ask the store (Send for material issue, on its Shop Floor card), it goes with the challan`;
  // A floor item is counted on its MR line as the job worker uses it: never more than the line still has room for
  if (m.source === 'floor' && m.room !== undefined && m.quantity > m.room) return `"${m.itemName}": only ${m.room} ${m.uom} more of it ${m.room === 1 ? 'is' : 'are'} planned for the job, ${m.quantity} to send: ask for extra (Extra material) or send less`;
  if (m.quantity > m.there) {
    return m.source === 'wip'
      ? `"${m.itemName}": ${m.there} ${m.uom} ${m.there === 1 ? 'is' : 'are'} in the job's work in process, ${m.quantity} to send: ask for more (Extra material) or send less`
      : `"${m.itemName}": ${m.there} ${m.uom} on the floor, ${m.quantity} to send: bring it from the store first (Floor supply)`;
  }
  return null;
};

/** One of the operation's tools on a draft: it goes, or not with why (the job worker has its own) */
export const toolChoiceWhy = (t: { label: string; send: boolean; reason: string | null }, minReason: number): string | null =>
  !t.send && (t.reason ?? '').trim().length < minReason ? `${t.label} does not go: say why (at least ${minReason} characters), the job worker has its own?` : null;

/** An other thing on the challan (a sample, a proof): what it is, how many, whether it comes back */
export const otherLineWhy = (o: { description: string; quantity: number; unit: string }, n: number): string | null => {
  if (!o.description.trim()) return `Line ${n}: say what it is (a sample, a proof, a reference carton…)`;
  if (o.description.trim().length > 200) return `Line ${n}: what it is in at most 200 characters`;
  if (!(Number.isFinite(o.quantity) && o.quantity > 0)) return `Line ${n} (${o.description.trim()}): how many? More than 0`;
  if (!o.unit.trim()) return `Line ${n} (${o.description.trim()}): its unit (Nos, sheets, sets…)`;
  return null;
};

/** An other thing still to come back: what of it is not back, unless it is kept with why or need not come back */
export const otherStillOut = (o: { mustReturn: boolean; quantity: number; backQty: number; keptReason: string | null }): number =>
  !o.mustReturn || o.keptReason ? 0 : roundTo(Math.max(0, o.quantity - o.backQty), 3);

/** Machine down: what the operation made waits for QC, so QC is done before its job work is even made (owner 2026-12-27) */
export const qcFirstWhy = (f: { label: string; pending: number; outUnit: string }): string | null =>
  (f.pending > 0 ? `QC first: ${f.pending} ${f.outUnit} of ${f.label} wait for QC. Its job work is made once they are checked` : null);

/** A receipt from a job worker: at most what is outside on that order */
export const receiveWhy = (f: { status: string; outside: number; inUnit: string; uses: number }): string | null => {
  if (f.status !== 'sent') return f.status === 'draft' ? 'Send it first' : `It is ${JWO_WORDS[f.status as JwoStatus]?.toLowerCase() ?? f.status}: nothing more comes back on it`;
  if (!(f.outside > 0)) return 'Nothing is outside on it';
  if (roundTo(f.uses - f.outside, 3) > 0) return `Only ${f.outside} ${f.inUnit} are at the job worker on it: this receipt accounts for ${f.uses}`;
  return null;
};

/**
 * A machine breakdown's steps (PDF page 14 Downtime controls): Open > Under repair > Tested > Released > Closed, one
 * button each; a wrong entry cancelled while open. Job work may be made while it is open or under repair
 */
export const DOWNTIME_STATUSES = ['open', 'under_repair', 'tested', 'released', 'closed', 'cancelled'] as const;
export type DowntimeStatus = (typeof DOWNTIME_STATUSES)[number];
export const DOWNTIME_WORDS: Record<DowntimeStatus, string> = { open: 'Open', under_repair: 'Under repair', tested: 'Tested', released: 'Released', closed: 'Closed', cancelled: 'Cancelled' };
/** Each status's one next step: its action and the status it goes to */
export const DOWNTIME_NEXT: Partial<Record<DowntimeStatus, { action: 'repair' | 'test' | 'release' | 'close'; to: DowntimeStatus; label: string }>> = {
  open: { action: 'repair', to: 'under_repair', label: 'Start repair' },
  under_repair: { action: 'test', to: 'tested', label: 'Tested' },
  tested: { action: 'release', to: 'released', label: 'Release machine' },
  released: { action: 'close', to: 'closed', label: 'Close' },
};
/** The step back (PDF page 17: Failed test > Under repair): from Tested, with what failed */
export const DOWNTIME_BACK: Partial<Record<DowntimeStatus, { action: 'fail'; to: DowntimeStatus; label: string }>> = {
  tested: { action: 'fail', to: 'under_repair', label: 'Failed test' },
};
/** The machine is blocked (no new card, start or resume) while its breakdown is not released */
export const BLOCKS_MACHINE: readonly DowntimeStatus[] = ['open', 'under_repair', 'tested'];
export const JOB_WORK_WHILE: readonly DowntimeStatus[] = ['open', 'under_repair'];

/** Minutes between two moments (a breakdown's duration so far or to its release), whole */
export const minutesBetween = (from: Date, to: Date): number => Math.max(0, Math.round((to.getTime() - from.getTime()) / 60000));
