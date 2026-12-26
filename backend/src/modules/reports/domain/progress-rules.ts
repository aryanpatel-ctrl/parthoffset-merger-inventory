/**
 * Product-Wise Progress rules (domain: no database), as the current app's report and its product detail page have
 * them, with the owner's plan of 2026-10-30 (built from the document flow, no copies):
 *  - six stages: Order Received, SOB, ArtWork, Job Sheet, Work Order, Dispatch; an order is at the first one not done
 *      1 its order is pending                     2 no SOB live, or its SOB is not complete
 *      3 no ArtWork live, or it is not approved   4 something is still to plan, no Job Sheet, or one is not complete
 *      5 a complete sheet has no Work Order live, or one is not completed     6 every one completed, or the order is closed (fully dispatched): Dispatch
 *    (a stage starts when the one before it ended: the SOB made, completed, the ArtWork approved, the last sheet
 *    completed, the last Work Order completed)
 *  - days are calendar days in the company's time zone, the first day counting as 1 (the current app's ceil, min 1)
 *  - due date = order date + ETC days (15 when none); order age = days since the order date; Overdue when the age
 *    is above the ETC, At Risk when 2 days or fewer are left (ETC − age), else On Track (the current app's thresholds)
 *  - Dispatch is not built yet: an order with every card complete waits there (Pending Dispatch) until a dispatch
 *    document type (DSP) exists; once one is, a closed dispatch of the order makes it Done
 */
export const STAGES = [
  { step: 1, key: 'order_received', name: 'Order Received', targetDays: '1 day' },
  { step: 2, key: 'sob', name: 'SOB', targetDays: '2 days' },
  { step: 3, key: 'artwork', name: 'ArtWork', targetDays: '2–3 days' },
  { step: 4, key: 'job_sheet', name: 'Job Sheet', targetDays: '1 day' },
  { step: 5, key: 'work_order', name: 'Work Order', targetDays: '1–2 days' },
  { step: 6, key: 'dispatch', name: 'Dispatch', targetDays: '1 day' },
] as const;
export type StageStep = 1 | 2 | 3 | 4 | 5 | 6;
export const DEFAULT_ETC_DAYS = 15;
/** The dispatch document type the Dispatch stage reads, once it is built */
export const DISPATCH_TYPE = 'DSP';
export const DISPATCH_NOT_BUILT = 'Dispatch is not built yet: the order waits here until a dispatch document (DSP) exists';
export const AT_RISK_DAYS = 2;
/** The setting (owner 2026-11-22: was the typed 2): an order this many days or fewer from its due date is At Risk */
export const AT_RISK_SETTING = 'reports.at_risk_days';
export type ProgressStatus = 'On Track' | 'At Risk' | 'Overdue' | 'Done';

const DAY = 864e5;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const addDays = (date: string, days: number): string => new Date(at(date) + days * DAY).toISOString().slice(0, 10);
/** Whole days from one date to another ('YYYY-MM-DD') */
export const daysBetween = (from: string, to: string): number => Math.round((at(to) - at(from)) / DAY);
/** Days counted from a date to another, the first day being day 1 (never less than 1) */
export const daysCounted = (from: string, to: string): number => Math.max(1, daysBetween(from, to) + 1);

/** A stage by its step, or by its name or key in any case ('Work Order', 'work_order', 'artwork', 5); null: not one */
export const stageOfInput = (value: unknown): StageStep | null => {
  const v = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const found = STAGES.find((s) => String(s.step) === v || s.key === v || s.name.toLowerCase().replace(/\s+/g, '_') === v);
  return found ? (found.step as StageStep) : null;
};

/** The order's timing: its age, due date, days left to it (0: due today) and status */
export const timingOf = (
  f: { orderDate: string; etcDays: number | null | undefined; today: string; doneOn?: string | null },
  // The factory's: an order's days to deliver when it has none (orders.default_days_to_deliver), the At Risk days
  rules: { etcDays?: number; atRiskDays?: number } = {},
) => {
  const atRisk = rules.atRiskDays ?? AT_RISK_DAYS;
  const etcDays = f.etcDays && f.etcDays > 0 ? f.etcDays : rules.etcDays ?? DEFAULT_ETC_DAYS;
  const ageDays = daysCounted(f.orderDate, f.doneOn ?? f.today);
  const dueDate = addDays(f.orderDate, etcDays);
  let status: ProgressStatus;
  if (f.doneOn) status = 'Done';
  else if (ageDays > etcDays) status = 'Overdue';
  else if (etcDays - ageDays <= atRisk) status = 'At Risk';
  else status = 'On Track';
  return { etcDays, ageDays, dueDate, daysLeft: daysBetween(f.today, dueDate), status };
};

export interface TrailDoc { id: string; number: string | null; status: string; createdAt: Date; updatedAt: Date }

/** What the document flow says of one order, now */
export interface Trail {
  orderStatus: string;
  orderDate: string;
  orderCreatedAt: Date;
  /** Its SOB: the live one, else the latest cancelled one */
  sob: (TrailDoc & { completedAt: Date | null }) | null;
  /** The SOB's ArtWork: the live one, else the latest cancelled one */
  artwork: (TrailDoc & { approvedAt: Date | null }) | null;
  /** The Job Sheets planning it, not cancelled */
  sheets: (TrailDoc & { completedAt: Date | null })[];
  /** The Work Orders of those sheets, not cancelled */
  cards: (TrailDoc & { completedAt: Date | null; sheetId: string })[];
  /** Pieces on no Job Sheet yet (and not closed by hand) */
  stillToPlan: number;
  /** Dispatch: built (a DSP document type exists) and, if so, when the order's dispatch was closed */
  dispatch: {
    built: boolean; doneAt: Date | null; docs: TrailDoc[];
    /** The challans that went, and (partly gone) what is still to go by batch (an order not in batches: one row, no batch) */
    challans?: string[]; pending?: { batchNo: string; ordered: number; qty: number }[];
  };
}

const latest = (dates: (Date | null)[]): Date | null => dates.reduce<Date | null>((m, d) => (d && (!m || d > m) ? d : m), null);
const live = <T extends { status: string }>(d: T | null): T | null => (d && d.status !== 'cancelled' ? d : null);

/** Where the order is: its stage and when it entered it (an instant, or the order date for the first stage) */
export const stageOf = (t: Trail): { step: StageStep; since: Date | null; sinceDate: string | null } => {
  if (t.orderStatus === 'pending') return { step: 1, since: null, sinceDate: t.orderDate };
  // Fully dispatched: at its last stage whatever is open or missing behind it (an order brought from the old app has no Work Order)
  if (t.orderStatus === 'closed') return { step: 6, since: latest(t.cards.map((c) => c.completedAt)) ?? t.dispatch.doneAt, sinceDate: null };
  const sob = live(t.sob);
  if (!sob) return { step: 2, since: t.sob?.updatedAt ?? t.orderCreatedAt, sinceDate: null };
  if (sob.status !== 'complete') return { step: 2, since: sob.createdAt, sinceDate: null };
  const aw = live(t.artwork);
  if (!aw) return { step: 3, since: t.artwork?.updatedAt ?? sob.completedAt ?? sob.createdAt, sinceDate: null };
  if (aw.status !== 'approved') return { step: 3, since: aw.createdAt, sinceDate: null };
  if (!t.sheets.length || t.stillToPlan > 0 || t.sheets.some((s) => s.status !== 'complete')) return { step: 4, since: aw.approvedAt ?? aw.createdAt, sinceDate: null };
  const sheetsDone = latest(t.sheets.map((s) => s.completedAt));
  if (t.sheets.some((s) => !t.cards.some((c) => c.sheetId === s.id)) || t.cards.some((c) => !['completed', 'closed'].includes(c.status))) return { step: 5, since: sheetsDone, sinceDate: null };
  return { step: 6, since: latest(t.cards.map((c) => c.completedAt)), sinceDate: null };
};

const docOf = (d: TrailDoc | null) => (d ? { id: d.id, number: d.number, status: d.status } : null);

/**
 * The detail page's six stages: each one's status, when it started and ended (as dates in the company's zone), the
 * days it took (or has taken so far), the current app's target, and its documents. `localDate`: an instant's date there
 */
export const stagesOf = (t: Trail, today: string, localDate: (d: Date) => string) => {
  const current = stageOf(t);
  const done = !!t.dispatch.doneAt;
  const sob = live(t.sob);
  const aw = live(t.artwork);
  const sheetsDone = current.step > 4 ? latest(t.sheets.map((s) => s.completedAt)) : null;
  const cardsDone = current.step > 5 ? latest(t.cards.map((c) => c.completedAt)) : null;
  const span: Record<StageStep, { start: Date | string | null; end: Date | string | null }> = {
    1: { start: t.orderDate, end: t.orderStatus !== 'pending' ? (t.sob?.createdAt ?? null) : null },
    2: { start: current.step >= 2 ? (t.sob?.createdAt ?? null) : null, end: sob?.status === 'complete' ? sob.completedAt : null },
    3: { start: current.step >= 3 ? (t.artwork?.createdAt ?? null) : null, end: aw?.status === 'approved' ? aw.approvedAt : null },
    4: { start: current.step >= 4 ? (aw?.approvedAt ?? null) : null, end: sheetsDone },
    5: { start: sheetsDone, end: cardsDone },
    6: { start: cardsDone, end: t.dispatch.doneAt },
  };
  const dateOf = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v : localDate(v));
  const documents: Record<StageStep, ({ id: string; number: string | null; status: string } | null)[]> = {
    1: [], 2: [docOf(t.sob)], 3: [docOf(t.artwork)], 4: t.sheets.map(docOf), 5: t.cards.map(docOf), 6: t.dispatch.docs.map(docOf),
  };
  return STAGES.map((s) => {
    const step = s.step as StageStep;
    const startedOn = dateOf(span[step].start);
    const endedOn = dateOf(span[step].end);
    let status: string;
    if (step < current.step || (step === 6 && done)) status = 'Completed';
    else if (step > current.step) status = 'Pending';
    else if (step === 4 && !t.sheets.length) status = 'Not Generated';
    else if (step === 5 && t.sheets.some((x) => !t.cards.some((c) => c.sheetId === x.id))) status = 'Not Generated';
    else if (step === 6) status = t.dispatch.docs.some((d) => d.status === 'dispatched') ? 'Partial' : 'Pending Dispatch';
    else status = 'In Progress';
    const days = startedOn ? (endedOn ? daysCounted(startedOn, endedOn) : step === current.step && !done ? daysCounted(startedOn, today) : null) : null;
    return {
      step, key: s.key, name: s.name, targetDays: s.targetDays, status, startedOn, endedOn, days, live: step === current.step && !done && !endedOn, documents: documents[step].filter(Boolean),
      note: step === 6 && !t.dispatch.built ? DISPATCH_NOT_BUILT : null,
    };
  });
};

/** "300 GSM Art Card", or what there is of it (the current app's paper spec) */
export const paperSpecOf = (paperType: string | null, gsm: number | null): string | null => {
  const pt = paperType?.trim() || null;
  const g = gsm && gsm > 0 ? gsm : null;
  if (g && pt) return `${g} GSM ${pt}`;
  return pt ?? (g ? `${g} GSM` : null);
};
