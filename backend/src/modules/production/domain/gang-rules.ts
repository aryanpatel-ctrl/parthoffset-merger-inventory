import type { GangCheck as StoredCheck } from '../../../db/schema/production';
import { OPERATION_KINDS, OperationCatalogue, OperationKind } from '../../masters/domain/operations';
import { InkPlate, InkSide, plateWarnings, platesAgainstCard } from './ink-rules';
import { ProcessColour } from './production-rules';
import { pageAgainstSheet, Separated, separatedAgainstSheet, SheetSize } from './sheet-checks';

/**
 * A Gang Job: products printed together on one sheet, shared printing then separated into a stream each. Its checks are
 * the seven of the final flow, each OK, Warn or Fail (no database). A Fail is physically wrong or a fact is missing, and
 * stops it going for approval; a Warn is for a person to look at, and is kept with it.
 */
export const GJ = 'GJ';
export const GANG_APPROVE = 'gangJob_approve';
/** A product's Job Card under a ganged card (the shared print run), which its table names; linked to its Gang Job and SOB */
export const PJC = 'PJC';
export const PRODUCT_CARD_OF = 'product_card';
/** The link sheet → Gang Job, while it waits for approval or stands approved: the sheet can't change under it */
export const GANGED_AS = 'ganged_as';

export const GANG_CHECKS = {
  substrate: 'Substrate compatibility',
  sheet: 'Parent-sheet dimensions',
  press: 'Press compatibility',
  colours: 'Colour configuration',
  artwork: 'Artwork and imposition',
  layout: 'Sheet layout',
  separation: 'Product separation feasibility',
} as const;
export type GangCheckKey = keyof typeof GANG_CHECKS;
export interface GangCheck extends StoredCheck { key: GangCheckKey }

export interface GangRow extends Separated {
  orderNumber: string; productName: string; artworkNumber: string; artworkApproved: boolean; revisionMoved: boolean;
  gsm: number | null; paperType: string | null; ups: number; productionQty: number;
  sides: InkSide[]; colours: Partial<Record<InkSide, Partial<Record<ProcessColour, boolean>>>>; spots: number;
}
export interface GangSide { side: InkSide; plates: InkPlate[]; page: SheetSize | null; warnings: string[] }
export interface GangFacts {
  paperName: string; size: SheetSize | null; gsm: number | null; paperCut: number; sheetQuantity: number;
  machine: { name: string; maxColours: number | null; maxLengthIn: number | null; maxWidthIn: number | null; minLengthIn: number | null; minWidthIn: number | null } | null;
  sides: GangSide[]; rows: GangRow[];
  /** One sheet takes one finish: what the rows ask differently (the process rules' words) */
  clashes: string[];
}

const stateOf = (fail: string[], warn: string[]) => (fail.length ? 'fail' : warn.length ? 'warn' : 'ok') as GangCheck['state'];
const check = (key: GangCheckKey, fail: string[], warn: string[] = []): GangCheck => ({ key, label: GANG_CHECKS[key], state: stateOf(fail, warn), notes: [...fail, ...warn] });
const unique = <T>(list: T[]) => [...new Set(list)];

/** What the sheet prints of each product: it comes off with the whole sheet, so a product may run over what it needs */
export const outputOf = (sheetQuantity: number, ups: number) => sheetQuantity * ups;

const substrate = (f: GangFacts) => {
  const fail: string[] = [];
  const warn: string[] = [];
  const types = unique(f.rows.flatMap((r) => (r.paperType ? [r.paperType] : [])));
  if (types.length > 1) fail.push(`The products ask different paper types: ${types.join(', ')}. One sheet has one paper`);
  for (const r of f.rows) {
    if (f.gsm !== null && r.gsm !== null && r.gsm !== f.gsm) fail.push(`${r.orderNumber} asks ${r.gsm} GSM, and ${f.paperName} is ${f.gsm} GSM`);
    if (!r.paperType) warn.push(`${r.orderNumber} has no paper type on its Order`);
  }
  return check('substrate', fail, warn);
};

const sheet = (f: GangFacts) => {
  if (!f.size) return check('sheet', [`${f.paperName} has no width and length in its master: add them, so the layout can be checked`]);
  return check('sheet', [], f.sides.flatMap((s) => pageAgainstSheet(s.side, s.page, f.size, f.paperCut)));
};

const press = (f: GangFacts) => {
  if (!f.machine) return check('press', ['No press is chosen on the Job Sheet']);
  const m = f.machine;
  const fail: string[] = [];
  const warn: string[] = [];
  if (f.size && f.paperCut === 1) {
    // The master keeps a press's sides either way round (Art Effect 20 by 28): long side against long side
    const sides = (x: number | null, y: number | null) => [x, y].filter((v): v is number => v !== null).sort((p, q) => q - p);
    const [long, short] = sides(f.size.widthIn, f.size.lengthIn);
    const [maxLong, maxShort] = sides(m.maxLengthIn, m.maxWidthIn);
    const [minLong, minShort] = sides(m.minLengthIn, m.minWidthIn);
    if (long > (maxLong ?? Infinity) || short > (maxShort ?? Infinity)) fail.push(`${m.name} takes at most ${maxLong} × ${maxShort ?? '?'}, and the sheet is ${long} × ${short}`);
    if (long < (minLong ?? 0) || short < (minShort ?? 0)) fail.push(`${m.name} takes at least ${minLong} × ${minShort ?? '?'}, and the sheet is ${long} × ${short}`);
  } else if (f.paperCut > 1) warn.push(`The sheet is cut ${f.paperCut} ways, so its size on ${m.name} can't be checked`);
  if (m.maxLengthIn === null && m.maxWidthIn === null) warn.push(`${m.name} has no sheet sizes in its master`);
  const onSheet = (side: InkSide) => unique(f.rows.flatMap((r) => Object.entries(r.colours[side] ?? {}).filter(([, on]) => on).map(([c]) => c))).length + Math.max(0, ...f.rows.map((r) => r.spots));
  const most = Math.max(...(['front', 'back'] as InkSide[]).map(onSheet));
  if (m.maxColours !== null && most > m.maxColours) warn.push(`The job prints ${most} colours on a side and ${m.name} takes ${m.maxColours} in one pass: it needs a second pass`);
  return check('press', fail, warn);
};

const colours = (f: GangFacts) => {
  const fail: string[] = [];
  const warn: string[] = [];
  for (const s of f.sides) {
    const asked: Partial<Record<ProcessColour, boolean>> = {};
    for (const r of f.rows) Object.assign(asked, Object.fromEntries(Object.entries(r.colours[s.side] ?? {}).filter(([, on]) => on)));
    for (const said of platesAgainstCard(s.side, s.plates, asked)) (said.includes('prints') && said.startsWith('The Job Card') ? fail : warn).push(said.replace('The Job Card', 'The job').replace("the Job Card doesn't", "the job doesn't"));
    warn.push(...plateWarnings(s.side, s.plates), ...s.warnings);
  }
  return check('colours', fail, warn);
};

const artwork = (f: GangFacts) => {
  const fail: string[] = [];
  for (const r of f.rows) {
    if (!r.artworkApproved) fail.push(`${r.artworkNumber} of ${r.orderNumber} is not approved`);
    if (r.revisionMoved) fail.push(`${r.artworkNumber} of ${r.orderNumber} moved to another revision: reopen the sheet and complete it again`);
  }
  for (const side of unique(f.rows.flatMap((r) => r.sides))) if (!f.sides.some((s) => s.side === side)) fail.push(`There is no imposed PDF for the ${side}: the shared ink is worked out from it`);
  return check('artwork', fail);
};

const layout = (f: GangFacts) => {
  const warn = f.rows.flatMap((r) => {
    const out = outputOf(f.sheetQuantity, r.ups);
    return out - r.productionQty >= r.ups ? [`${r.orderNumber} comes off at ${out.toLocaleString('en-IN')} for ${r.productionQty.toLocaleString('en-IN')} planned: another product sets the sheets`] : [];
  });
  return check('layout', [], warn);
};

const separation = (f: GangFacts) => {
  const fail: string[] = [];
  const warn: string[] = [];
  const missing = f.rows.filter((r) => r.separatedWidthIn === null);
  for (const r of missing) fail.push(`${r.orderNumber} has no separated sheet size on the Job Sheet`);
  for (const r of f.rows) fail.push(...separatedAgainstSheet(r.orderNumber, r, f.size, f.paperCut));
  const area = f.rows.reduce((t, r) => t + (r.separatedWidthIn ?? 0) * (r.separatedLengthIn ?? 0) * (r.separatedSheetsPerParent ?? 0), 0);
  if (f.size && !missing.length && area > (f.size.widthIn * f.size.lengthIn) / f.paperCut) fail.push(`The separated sheets together take ${Math.round(area * 100) / 100} sq in, more than the printed sheet holds`);
  // Coating runs on the press, before the sheet is ever separated: the rest happens in each stream
  for (const c of f.clashes) (c.startsWith(OPERATION_KINDS.coating.label) ? fail : warn).push(c.replace(' (one sheet takes one finish)', ''));
  return check('separation', fail, warn);
};

export const gangChecks = (f: GangFacts): GangCheck[] => [substrate(f), sheet(f), press(f), colours(f), artwork(f), layout(f), separation(f)];
export const gangFailures = (checks: GangCheck[]) => checks.filter((c) => c.state === 'fail').flatMap((c) => c.notes.map((n) => `${c.label}: ${n}`));

/** A product's way after shared printing, in words: its own steps, in the operations' order */
export const streamOf = (asked: OperationKind[], kinds: OperationCatalogue) => {
  const own = kinds.codes().filter((k) => asked.includes(k) && !['printing', 'sheeting', 'gang_separation'].includes(k));
  return ['Printing', OPERATION_KINDS.gang_separation.label, ...own.map((k) => kinds.label(k))];
};
