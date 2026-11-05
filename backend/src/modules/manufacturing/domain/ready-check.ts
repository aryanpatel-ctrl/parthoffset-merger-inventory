import type { ReadyItem } from '../../../db/schema/manufacturing';

/**
 * Whether a Job Card may go to the floor (manufacturing spec D1), from what is true of it now. Rules only, no database:
 * artworks approved; the plates printing needs made or reused, a tool only a later step needs warns (owner 2026-11-05:
 * printing can start before it is ready); its MR approved and its paper reserved in full (short paper always refuses:
 * owner); every other material held in full, or by the plant's setting only a warning (SAP: no release, or the user
 * decides); nothing missing from its plan (a routing, a machine). Short material alone can be overridden: `overridable`.
 */
export interface ReadyFacts {
  artworks: { number: string; status: string }[];
  /** laterStep: only steps after printing need it */
  tools: { label: string; ready: boolean; open: string[]; laterStep?: boolean }[];
  mr: { number: string; status: string } | null;
  paper: { name: string; needed: number; issued: number; reserved: number; uom: string } | null;
  /** What the plan gives of each SOB against what the job makes, its last step's figure: the allowed waste comes out of it */
  output: { sob: string; planned: number; asked: number }[];
  /** Materials beside the paper that are short */
  short: { name: string; short: number; uom: string }[];
  notes: string[];
  planBlocks: string[];
  /** Inks and other materials short: stop the release, or only warn (the plant's setting) */
  materialShort: 'block' | 'warn';
  /** Why it is on hold (client's payment pending): nothing goes to the floor until it is resumed */
  hold?: string | null;
}

export const MR_READY = ['approved', 'fulfilled', 'closed'];
const number = (n: number) => n.toLocaleString('en-IN');

export const readyCheckOf = (f: ReadyFacts): { items: ReadyItem[]; blocks: string[]; warnings: string[]; overridable: boolean } => {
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
  const materialStops = f.short.length > 0 && f.materialShort === 'block';
  const approved = !!f.mr && MR_READY.includes(f.mr.status);
  if (!f.mr) add('mr', 'MR Stock Complete', 'block', 'No MR raised yet');
  else if (!approved) add('mr', 'MR Stock Complete', 'block', `${f.mr.number} is ${f.mr.status.replace(/_/g, ' ')}`);
  else add('mr', 'MR Stock Complete', paperShort || materialStops ? 'block' : 'ok', paperShort || materialStops ? `${f.mr.number}: stock not complete` : `${f.mr.number}: all stock held`);

  if (f.paper) {
    const held = f.paper.issued + f.paper.reserved;
    const short = Math.max(0, f.paper.needed - held);
    add('paper', 'Paper reserved', short > 0 ? 'block' : 'ok', short > 0
      ? `${f.paper.name}: ${number(held)} of ${number(f.paper.needed)} ${f.paper.uom} held, ${number(short)} short`
      : `${number(f.paper.needed)} ${f.paper.uom} held`);
  }

  const shortWords = f.short.map((s) => `${s.name} ${number(s.short)} ${s.uom}`).join(', ');
  add('materials', 'Inks and other materials', f.short.length ? f.materialShort : 'ok', f.short.length ? `Short: ${shortWords}` : 'Held for this job');
  const under = f.output.filter((o) => o.planned < o.asked);
  add('output', 'Enough sheets for the order', under.length ? 'warn' : 'ok', under.length
    ? `${under.map((o) => `${o.sob}: the steps give ${number(o.planned)} of ${number(o.asked)} pieces`).join(', ')}. Add wastage on the Job Sheet, or go on knowing it will fall short`
    : 'The steps give at least what the job makes');
  for (const [i, note] of f.notes.entries()) add(`note:${i}`, 'To check', 'warn', note);

  if (f.planBlocks.length) for (const [i, b] of f.planBlocks.entries()) add(`plan:${i}`, 'Job steps', 'block', b);
  else add('plan', 'Job steps', 'ok', 'Every step has its machine');

  const stopped = items.filter((i) => i.state === 'block');
  return {
    items,
    overridable: stopped.length > 0 && stopped.every((i) => i.key === 'materials' || (i.key === 'mr' && approved && !paperShort)),
    blocks: stopped.map((i) => `${i.label}: ${i.detail}`),
    warnings: items.filter((i) => i.state === 'warn').map((i) => `${i.label}: ${i.detail}`),
  };
};
