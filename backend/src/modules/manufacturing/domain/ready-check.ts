import type { ReadyItem } from '../../../db/schema/manufacturing';

/**
 * Whether a Job Card may go to the floor (manufacturing spec D1), from what is true of it now. Rules only, no database:
 * artworks approved; the plates printing needs made or reused, a tool only a later step needs warns (owner 2026-11-05:
 * printing can start before it is ready); its MR Stock Complete, everything on it held for the job (owner 2026-11-05: no
 * one releases a job without its material, no right or setting passes it; SAP: no release if parts are missing); nothing
 * missing from its plan (a routing, a machine).
 */
export interface ReadyFacts {
  artworks: { number: string; status: string }[];
  /** laterStep: only steps after printing need it */
  tools: { label: string; ready: boolean; open: string[]; laterStep?: boolean }[];
  /** stockComplete: every approved MR of the job has all it asks held (isStockComplete) */
  mr: { number: string; status: string; stockComplete: boolean } | null;
  paper: { name: string; needed: number; issued: number; reserved: number; uom: string } | null;
  /** What the plan gives of each SOB against what the job makes, its last step's figure: the allowed waste comes out of it */
  output: { sob: string; planned: number; asked: number }[];
  /** Materials beside the paper that are short */
  short: { name: string; short: number; uom: string; forStock?: boolean }[];
  notes: string[];
  planBlocks: string[];
  /** Its Job Material Demand: a process with no material answer stops the job (owner 2026-11-06). None on a card made before it */
  demand?: { number: string; status?: string; completeness: string; unanswered: string[] } | null;
  /** Why it is on hold (client's payment pending): nothing goes to the floor until it is resumed */
  hold?: string | null;
  /** Materials of the job with no rate anywhere (its stock's value, a PO, the item); block: the setting says it stops the release */
  unpriced?: { names: string[]; block: boolean };
}

export const MR_READY = ['approved', 'fulfilled', 'closed'];
const number = (n: number) => n.toLocaleString('en-IN');

export const readyCheckOf = (f: ReadyFacts): { items: ReadyItem[]; blocks: string[]; warnings: string[] } => {
  const items: ReadyItem[] = [];
  const add = (key: string, label: string, state: ReadyItem['state'], detail: string) => items.push({ key, label, state, detail });

  if (f.hold) add('hold', 'Not on hold', 'block', `On hold: ${f.hold}. Resume it first`);

  const waiting = f.artworks.filter((a) => a.status !== 'approved');
  add('artworks', 'Artworks approved', waiting.length ? 'block' : 'ok', waiting.length ? `${waiting.map((a) => a.number).join(', ')} not approved yet` : `${f.artworks.length} approved`);

  for (const t of f.tools) {
    const missing = t.open.length ? `Still open: ${t.open.join(', ')}` : 'Not made yet';
    add(`tool:${t.label}`, t.label, t.ready ? 'ok' : t.laterStep ? 'warn' : 'block', t.ready ? 'Ready' : t.laterStep ? `${missing}. Needed after printing` : missing);
  }

  // Owner 2026-11-05: the job goes when its MR is Stock Complete, everything on it held. What is short shows below
  const paperShort = !!f.paper && f.paper.needed - f.paper.issued - f.paper.reserved > 0;
  const approved = !!f.mr && MR_READY.includes(f.mr.status);
  const incomplete = paperShort || f.short.length > 0 || (f.mr?.status === 'approved' && !f.mr.stockComplete);
  // Its MR is made by the Job Card's Create MR button (owner 2026-11-11): what is still to do, said in those words
  const notYet = ['draft', 'in_planning'].includes(f.demand?.status ?? '') ? 'Its MR is not made yet: press Create MR on the Job Card' : undefined;
  if (!f.mr) add('mr', 'MR Stock Complete', 'block', notYet ?? 'No MR raised yet');
  // A Job Card's MR is reviewed before its stock is held (owner 2026-11-11): said in those words
  else if (!approved) {
    const words = ({ pending_approval: 'is waiting for its review: approve it on the Review page', sent_back: 'was sent back at its review: correct the Job Card' } as Record<string, string>)[f.mr.status];
    add('mr', 'MR Stock Complete', 'block', `${f.mr.number} ${words ?? `is ${f.mr.status.replace(/_/g, ' ')}`}`);
  }
  else add('mr', 'MR Stock Complete', incomplete ? 'block' : 'ok', incomplete ? `${f.mr.number}: stock not complete` : `${f.mr.number}: all stock held`);

  if (f.paper) {
    const held = f.paper.issued + f.paper.reserved;
    const short = Math.max(0, f.paper.needed - held);
    add('paper', 'Paper reserved', short > 0 ? 'block' : 'ok', short > 0
      ? `${f.paper.name}: ${number(held)} of ${number(f.paper.needed)} ${f.paper.uom} held, ${number(short)} short`
      : `${number(f.paper.needed)} ${f.paper.uom} held`);
  }

  const shortWords = f.short.map((s) => `${s.name} ${number(s.short)} ${s.uom}`).join(', ');
  // An item bought for stock is not bought for the job: said where it is bought (owner 2026-11-11)
  const stockOnes = f.short.filter((s) => s.forStock).map((s) => s.name);
  const where = stockOnes.length ? `. ${stockOnes.join(', ')}: bought for stock, on the Low stock list (MR page): create an MR for stock` : '';
  add('materials', 'Inks and other materials', f.short.length ? 'block' : 'ok', f.short.length ? `Short: ${shortWords}${where}` : 'Held for this job');
  const under = f.output.filter((o) => o.planned < o.asked);
  add('output', 'Enough sheets for the order', under.length ? 'warn' : 'ok', under.length
    ? `${under.map((o) => `${o.sob}: the steps give ${number(o.planned)} of ${number(o.asked)} pieces`).join(', ')}. Add Extra Sheet on the Job Card, or go on knowing it will fall short`
    : 'The steps give at least what the job makes');
  for (const [i, note] of f.notes.entries()) add(`note:${i}`, 'To check', 'warn', note);

  if (f.demand) add('demand', 'Material demand complete', f.demand.completeness === 'complete' ? 'ok' : 'block', f.demand.completeness === 'complete' ? `${f.demand.number}: every material answered` : `${f.demand.number}: ${f.demand.unanswered.join('. ')}`);
  if (f.unpriced) add('rates', 'Material rates known', f.unpriced.names.length ? (f.unpriced.block ? 'block' : 'warn') : 'ok', f.unpriced.names.length
    ? `No rate for ${f.unpriced.names.join(', ')}: receive it on a PO or give the item its rate (its cost is never taken as 0)`
    : 'Every material has its rate');
  if (f.planBlocks.length) for (const [i, b] of f.planBlocks.entries()) add(`plan:${i}`, 'Job steps', 'block', b);
  else add('plan', 'Job steps', 'ok', 'Every step has its machine');

  const stopped = items.filter((i) => i.state === 'block');
  return {
    items,
    blocks: stopped.map((i) => `${i.label}: ${i.detail}`),
    warnings: items.filter((i) => i.state === 'warn').map((i) => `${i.label}: ${i.detail}`),
  };
};
