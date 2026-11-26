import type { SubmitCheckItem } from '../../../db/schema/manufacturing';

/**
 * Whether a Job Card may be submitted to production (backend/docs/manufacturing-erp-flow.md F2; ERPNext: a Work Order's
 * submit), from what is true of it now. Rules only, no database:
 * - its artworks approved;
 * - the plates printing needs made or reused (a tool only a later step needs warns: printing can start before it);
 * - its MR Stock Complete, everything on it held for the job (D2, setting manufacturing.submit_needs_stock_complete,
 *   default on: off, a shortage only warns, as ERPNext lets a Work Order start short);
 * - a material only a later step needs (owner 2026-11-19, setting manufacturing.start_each_operation): warns, as a
 *   tool after printing does: the first step starts on its own material, the later one when its material comes;
 * - its material demand answered for every process;
 * - nothing missing from its plan (a routing step, a machine for each step).
 */
export interface SubmitFacts {
  artworks: { number: string; status: string }[];
  /** laterStep: only steps after printing need it */
  tools: { label: string; ready: boolean; open: string[]; laterStep: boolean; notReady?: string }[];
  /** stockComplete: every approved MR of the job has all it asks held */
  mr: { number: string; status: string; stockComplete: boolean } | null;
  /** The job's MR is made by the Job Card's Create MR button: none yet */
  mrNotMadeYet: boolean;
  /** What is short of what the job needs (its paper included); causes: stock it held that was lost (owner 2026-11-17) */
  short: { name: string; short: number; uom: string; forStock: boolean; causes?: string[]; laterStep?: string | null }[];
  /** Each SOB's last step against the pieces its rows make: the allowed waste comes out of it */
  output: { sob: string; planned: number; asked: number }[];
  notes: string[];
  planBlocks: string[];
  /** Its Job Material Demand: a process with no material answer stops the job */
  demand: { number: string; completeness: string; unanswered: string[] } | null;
  /** The setting: short material stops the submit (on) or only warns (off) */
  stockMustBeComplete: boolean;
}

const MR_READY = ['approved', 'fulfilled', 'closed'];
const number = (n: number) => n.toLocaleString('en-IN');

export const submitCheckOf = (f: SubmitFacts): { items: SubmitCheckItem[]; blocks: string[]; warnings: string[] } => {
  const items: SubmitCheckItem[] = [];
  const add = (key: string, label: string, state: SubmitCheckItem['state'], detail: string) => items.push({ key, label, state, detail });
  const shortState = f.stockMustBeComplete ? 'block' : 'warn';

  const waiting = f.artworks.filter((a) => a.status !== 'approved');
  add('artworks', 'Artworks approved', waiting.length ? 'block' : 'ok', waiting.length ? `${waiting.map((a) => a.number).join(', ')} not approved yet` : `${f.artworks.length} approved`);

  for (const t of f.tools) {
    const missing = t.notReady ?? (t.open.length ? `Still open: ${t.open.join(', ')}` : 'Not made yet');
    add(`tool:${t.label}`, t.label, t.ready ? 'ok' : t.laterStep ? 'warn' : 'block', t.ready ? 'Ready' : t.laterStep ? `${missing}. Needed after printing` : missing);
  }

  if (!f.mr) add('mr', 'MR Stock Complete', 'block', f.mrNotMadeYet ? 'Its MR is not made yet: press Create MR on Production Planning' : 'No MR raised yet');
  else if (!MR_READY.includes(f.mr.status)) {
    const words = ({ pending_approval: 'is waiting for its review: approve it on the Review page', sent_back: 'was sent back at its review: correct it on Production Planning' } as Record<string, string>)[f.mr.status];
    add('mr', 'MR Stock Complete', 'block', `${f.mr.number} ${words ?? `is ${f.mr.status.replace(/_/g, ' ')}`}`);
  } else {
    // A shortage only a later step has: that step waits for it, the job goes (owner 2026-11-19)
    const now = f.short.filter((s) => !s.laterStep);
    const later = f.short.filter((s) => s.laterStep);
    const complete = (f.mr.stockComplete || (!now.length && later.length > 0)) && !now.length;
    const laterSteps = [...new Set(later.map((s) => s.laterStep))];
    add('mr', 'MR Stock Complete', complete ? (later.length ? 'warn' : 'ok') : shortState,
      complete ? (later.length ? `${f.mr.number}: the first steps have their stock; ${laterSteps.join(', ')} ${laterSteps.length === 1 ? 'waits for its material' : 'wait for theirs'}` : `${f.mr.number}: all stock held`)
        : `${f.mr.number}: stock not complete${f.stockMustBeComplete ? '' : ' (the plant lets a job start short)'}`);
  }

  const cause = (s: SubmitFacts['short'][number]) => (s.causes?.length ? ` (${s.causes.join('; ')})` : '');
  const now = f.short.filter((s) => !s.laterStep);
  const later = f.short.filter((s) => s.laterStep);
  if (now.length) {
    const stockOnes = now.filter((s) => s.forStock).map((s) => s.name);
    const where = stockOnes.length ? `. ${stockOnes.join(', ')}: bought for stock, on the Low stock list (MR page): create an MR for stock` : '';
    // A shortage caused by held stock lost says so: "Art Card 200 Sheets (200 Sheets lost: batch B12 expired on 15 Nov 2026)"
    add('materials', 'Material held', shortState, `Short: ${now.map((s) => `${s.name} ${number(s.short)} ${s.uom}${cause(s)}`).join(', ')}${where}`);
  } else add('materials', 'Material held', 'ok', later.length ? 'The first steps\' material is held' : 'Everything held for this job');
  if (later.length) {
    add('materials:later', 'Material for later steps', 'warn', `${later.map((s) => `${s.laterStep} waits for ${s.name} ${number(s.short)} ${s.uom}${cause(s)}`).join(', ')}: it starts when it comes`);
  }

  const under = f.output.filter((o) => o.planned < o.asked);
  add('output', 'Enough sheets for the order', under.length ? 'warn' : 'ok', under.length
    ? `${under.map((o) => `${o.sob}: the steps give ${number(o.planned)} of ${number(o.asked)} pieces`).join(', ')}. Add Extra Sheet on Production Planning, or go on knowing it will fall short`
    : 'The steps give at least what the job makes');
  // Each note once (the calculation may say one twice: a colour asked on both sides)
  for (const [i, note] of [...new Set(f.notes)].entries()) add(`note:${i}`, 'To check', 'warn', note);

  if (f.demand) add('demand', 'Material demand complete', f.demand.completeness === 'complete' ? 'ok' : 'block', f.demand.completeness === 'complete' ? `${f.demand.number}: every material answered` : `${f.demand.number}: ${f.demand.unanswered.join('. ')}`);
  if (f.planBlocks.length) for (const [i, b] of f.planBlocks.entries()) add(`plan:${i}`, 'Job steps', 'block', b);
  else add('plan', 'Job steps', 'ok', 'Every step has its machine');

  return {
    items,
    blocks: items.filter((i) => i.state === 'block').map((i) => `${i.label}: ${i.detail}`),
    warnings: items.filter((i) => i.state === 'warn').map((i) => `${i.label}: ${i.detail}`),
  };
};
