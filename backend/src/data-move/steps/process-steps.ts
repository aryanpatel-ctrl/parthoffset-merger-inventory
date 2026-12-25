import { sql } from 'drizzle-orm';
import { processStepReviews, processStepRounds, processSteps } from '../../db/schema';
import type { CorrectionRevision } from '../../db/schema/artwork';
import type { DrawingType, ExtraCoatingPlates, ExtraPlate, FoilSide, PlateColour, RoundSnapshot, StepDetails, StepMode } from '../../db/schema/process-steps';
import { CLOSED_STATUSES, StepKind, extraPlatesIn } from '../../modules/process-steps/domain/process-step-rules';
import { Doc, dateOf, localDay, num, refId, text } from '../core';
import { Move, Step } from '../context';
import { supplierOfVendor } from './items-suppliers';
import { auditIndex, cancelReasonOf, machinesNamed, numbered } from './shared';

/** The platform's process step document type and the flow relation Job Sheet → step (process-steps.service.ts) */
export const PS = 'PS';
export const PROCESSED_AS = 'processed_as';

/**
 * The current app's five Process Approval collections, each a kind of the one platform document (rule
 * process_steps.kinds): its own status field, and its model name in the audit log
 */
export const STEP_SOURCES: { collection: string; kind: StepKind; statusField: string; module: string }[] = [
  { collection: 'printingplates', kind: 'printing_plate', statusField: 'printingPlateStatus', module: 'PrintingPlate' },
  { collection: 'coatingplates', kind: 'coating_plate', statusField: 'coatingPlateStatus', module: 'CoatingPlate' },
  { collection: 'diedrawings', kind: 'die_drawing', statusField: 'dieDrawingStatus', module: 'DieDrawing' },
  { collection: 'foils', kind: 'foils', statusField: 'foilsStatus', module: 'Foils' },
  { collection: 'embosses', kind: 'emboss', statusField: 'embossStatus', module: 'Emboss' },
];

const low = (v: unknown) => String(v ?? '').trim().toLowerCase();
const HEX24 = /^[0-9a-f]{24}$/i;

/** The vendor flow's words (plateStatus) → the platform's statuses (rule process_steps.status) */
export const PLATE_STATUS: Record<string, string> = {
  'not sent': 'pending', '': 'pending', 'sent to vendor': 'sent', viewed: 'viewed', 'vendor response received': 'responded',
  'need corrections': 'correction_required', rejected: 'rejected', approved: 'approved',
};
/** The designer's words: only a die drawing has them */
const DESIGNER_ONLY = ['correction_required', 'rejected', 'approved'];
/** A send in the current app's log (the count it shows as Sent n) */
export const isSendLog = (l: Doc) => !!l?.action && (/sent\s+to\s+vendor/i.test(String(l.action)) || /^Sent\s+\d+$/i.test(String(l.action)));
const DESIGNER_DECISION: Record<string, 'approved' | 'correction_required' | 'rejected'> = { approved: 'approved', 'need corrections': 'correction_required', rejected: 'rejected' };

/**
 * A record's platform status (rule process_steps.status): status 2 (deleted) and 3 (cancelled) are cancelled; an active
 * one by its kind's own status and the vendor flow's (plateStatus). Null (and a stop) when no rule covers them
 */
export const stepStatusOf = (m: Move, kind: StepKind, d: Doc, statusField: string, what: string): string | null => {
  if (d.status === 2 || d.status === 3) return 'cancelled';
  // No record status kept (undefined): active, as the current app's lists show it (lead decision 2026-11-03)
  if (d.status !== 1 && d.status !== undefined && d.status !== null) { m.problems.stop('process_steps.status', `${what}: record status ${JSON.stringify(d.status)} (only 1 active, 2 deleted, 3 cancelled are known)`); return null; }
  const own = low(d[statusField]);
  const plate = low(d.plateStatus);
  const flow = PLATE_STATUS[plate];
  const fromFlow = (allowDesigner: boolean): string | null => {
    if (flow === undefined || (!allowDesigner && DESIGNER_ONLY.includes(flow))) {
      m.problems.stop('process_steps.status', `${what}: plate status "${d.plateStatus}" with ${statusField} "${d[statusField] ?? ''}" (no rule maps it${DESIGNER_ONLY.includes(flow ?? '') ? ': only a die drawing is decided by the designer' : ''})`);
      return null;
    }
    return flow;
  };
  switch (kind) {
    case 'printing_plate':
    case 'coating_plate':
      if (['complete', 'done'].includes(own)) return 'done';
      if (own === '' || own === 'pending' || own === 'sent' || /^sent \d+$/.test(own)) return fromFlow(false);
      break;
    case 'die_drawing':
      if (['complete', 'done'].includes(own)) return plate === 'approved' ? 'approved' : 'done';
      if (own === '' || own === 'pending') return fromFlow(true);
      break;
    case 'foils':
    case 'emboss':
      if (['complete', 'completed', 'complete_child', 'sent', 'sent_child'].includes(own)) return 'done';
      if (own === 'draft' || own === 'draft_child') return flow === 'pending' ? 'draft' : fromFlow(false);
      if (own === '' || own === 'pending') return fromFlow(false);
      break;
  }
  m.problems.stop('process_steps.status', `${what}: ${statusField} "${d[statusField]}" (no rule maps it)`);
  return null;
};

/** The users by name (and user name), for the fields that keep a designer's name as text */
const usersByName = new WeakMap<Move, Map<string, string[]>>();
const nameIndex = (m: Move) => {
  let idx = usersByName.get(m);
  if (!idx) {
    idx = new Map();
    for (const u of m.src.all('users')) {
      for (const k of new Set([low(u.name), low(u.userName)].filter(Boolean))) idx.set(k, [...(idx.get(k) ?? []), String(u._id)]);
    }
    usersByName.set(m, idx);
  }
  return idx;
};

/**
 * A coating plate's coating (the old team's plate type "Coating Plate - Drip Off"): the moved coating of that name
 * (Master › Process Options, spaces and dashes aside); the plain "Coating Plate", or one no coating matches: none
 */
export const coatingOfPlateType = (m: Move, plateType: unknown): string | null => {
  const key = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const t = key(String(plateType ?? '').replace(/^\s*coating\s*plate\s*-?/i, ''));
  if (!t) return null;
  const found = m.src.all('coatings').filter((c) => key(c.coatingName ?? c.name) === t);
  return found.length === 1 ? m.id('coatings', found[0]._id) : null;
};

/** One foils or emboss entry of the old team's app: its first step (the main) and the steps saved with it */
export interface OldEntry { mainId: string; memberIds: string[]; at: number }
/**
 * The entries' groups (rule process_steps.entries): a step joins its entry's main when both are moved and stand the
 * same way (both pending, both draft or both done); the latest entry wins a step saved in several, and a main stays
 * its own entry's. Answers each grouped step's main (the main itself too) and what was left out, said
 */
export const entryGroupsOf = (entries: OldEntry[], statusOf: (id: string) => string | undefined, label: (id: string) => string): { groupOf: Map<string, string>; notes: string[] } => {
  const groupOf = new Map<string, string>();
  const notes: string[] = [];
  const mains = new Set(entries.filter((e) => e.memberIds.length).map((e) => e.mainId));
  for (const e of [...entries].sort((a, b) => b.at - a.at)) {
    const main = statusOf(e.mainId);
    if (!main || main === 'cancelled') continue;
    const joined: string[] = [];
    for (const id of e.memberIds) {
      if (id === e.mainId) continue;
      const st = statusOf(id);
      if (!st) continue;
      if (mains.has(id)) { notes.push(`${label(id)} is the first step of its own entry and is also saved in ${label(e.mainId)}'s: kept in its own`); continue; }
      if (groupOf.has(id)) { notes.push(`${label(id)} is saved in several entries: kept in the latest, ${label(groupOf.get(id)!)}'s`); continue; }
      if (st !== main) { notes.push(`${label(id)} is ${st.replace(/_/g, ' ')} and its entry's first step ${label(e.mainId)} is ${main.replace(/_/g, ' ')}: moved on its own`); continue; }
      joined.push(id);
    }
    if (!joined.length) continue;
    groupOf.set(e.mainId, e.mainId);
    for (const id of joined) groupOf.set(id, e.mainId);
  }
  return { groupOf, notes };
};

/**
 * A designer kept as a user id or as a name (rule process_steps.designer): an id is the moved user (one the current
 * app no longer has stops, as every who-did-what); a name is the one user of that name or user name (case aside);
 * none or several: no designer, said in the report
 */
export const designerOf = (m: Move, v: unknown, what: string, notes: string[]): string | null => {
  const id = refId(v);
  if (!id) return null;
  if (HEX24.test(id)) return m.user(id, what);
  const found = [...new Set(nameIndex(m).get(low(id)) ?? [])];
  if (found.length === 1) return m.id('users', found[0]);
  notes.push(`${what}: designer "${id}" is ${found.length ? 'the name of several users' : 'not a user'}: moved without a designer`);
  return null;
};

/** A machine kept by its name (rule process_steps.machine): the one machine of that name or identifier; else none, said */
export const machineOf = (m: Move, v: unknown, what: string, notes: string[]): string | null => {
  const name = text(v);
  if (!name) return null;
  const found = machinesNamed(m, name);
  if (found.length === 1) return m.id('machines', found[0]._id);
  notes.push(`${what}: machine "${name}" is ${found.length ? 'the name of several machines' : 'not in the Machine master'}: moved without a machine`);
  return null;
};

/** The step's vendor (rule process_steps.vendor): a Vendor by id, or by its name (one vendor); else the move stops */
const vendorOf = (m: Move, v: unknown, what: string): string | null => {
  const id = refId(v);
  if (!id) return null;
  if (HEX24.test(id)) return supplierOfVendor(m, id, what);
  const found = m.src.all('vendors').filter((x) => low(x.vendorName) === low(id));
  if (found.length === 1) return supplierOfVendor(m, found[0]._id, what);
  m.problems.stop('process_steps.vendor', `${what}: vendor "${id}" is ${found.length ? 'the name of several vendors' : 'not a vendor id or name'}`);
  return null;
};
const vendorField = (kind: StepKind, d: Doc) => (kind === 'emboss' ? d.vendorId ?? d.vendorName : d.vendorName);

/** The vendor's name on a round (the name it went to) */
const vendorName = (m: Move, v: unknown): string | null => {
  const id = refId(v);
  if (!id) return null;
  const vendor = HEX24.test(id) ? m.src.byId('vendors', id) : m.src.all('vendors').find((x) => low(x.vendorName) === low(id));
  return text(vendor?.vendorName);
};

const countOf = (m: Move, v: unknown, what: string, min = 0): number | null => {
  const n = v === null || v === undefined || v === '' ? 0 : Number(v);
  if (!(Number.isInteger(n) && n >= min && n <= 99)) { m.problems.stop('process_steps.details', `${what} is ${JSON.stringify(v)}: the platform keeps a whole number from ${min} to 99`); return null; }
  return n;
};
const bounded = (m: Move, v: unknown, max: number, what: string): string | null => {
  const t = text(v);
  if (t && t.length > max) { m.problems.stop('process_steps.details', `${what} is ${t.length} characters: the platform keeps at most ${max}`); return null; }
  return t;
};
const COLOURS: PlateColour[] = ['c', 'm', 'y', 'k', 'pantone'];
/** A Pantone extra plate's inks (the current app's pantoneInkCodes): the moved ink items; one not moved is left out, said */
const inksOf = (m: Move, v: unknown, at: string, notes: string[]): string[] => {
  const out: string[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    const id = refId(raw);
    if (!id || !HEX24.test(id)) continue;
    if (m.src.byId('inkandchemicals', id)) out.push(m.id('inkandchemicals', id));
    else notes.push(`${at}: Pantone ink ${id} is not in the current app's inks: left out`);
  }
  return [...new Set(out)];
};
/** A colour's typed plates (the current app's extraPlateDetails "2"): the quantity; text stays the detail */
const typedQty = (v: unknown): number | null => {
  const t = String(v ?? '').trim();
  return /^\d{1,2}$/.test(t) && Number(t) >= 1 ? Number(t) : null;
};
const reasonOf = (colourReason: unknown, d: Doc) => text(colourReason) ?? (low(d.extraPlateReason) === 'other' ? text(d.otherReason) : text(d.extraPlateReason)) ?? text(d.otherReason);
const dayOf = (m: Move, ...vs: unknown[]) => localDay(vs.map(dateOf).find((x) => x) ?? m.cfg.goLive, m.cfg.timeZone) as string;

/**
 * Extra printing plates (rule process_steps.extra_plates): one per side and colour ticked on each extra entry, with its
 * own reason (else the record's reason; none stops), its detail, date and designer; a record from before the entries
 * (extraPlate with its two sides) the same from its own fields
 */
const extraPlatesOf = (m: Move, d: Doc, what: string, notes: string[]): ExtraPlate[] => {
  const entries: Doc[] = (d.extraPlateEntries ?? []).length ? d.extraPlateEntries
    : d.extraPlate ? [{ entryDate: d.extraPlateDate, extraFrontSide: d.extraFrontSide, extraBackSide: d.extraBackSide, extraPlateDetails: {}, extraPlateColorReasons: {} }] : [];
  const out: ExtraPlate[] = [];
  entries.forEach((e, i) => {
    for (const side of ['front', 'back'] as const) {
      const sideDoc = (side === 'front' ? e.extraFrontSide : e.extraBackSide) ?? {};
      const colours = sideDoc.colors ?? {};
      for (const colour of COLOURS) {
        if (!colours[colour]) continue;
        const at = `${what}: extra plate ${i + 1} (${side} ${colour.toUpperCase()})`;
        // No reason kept (older plates; lead decision 2026-11-03 on the UAT data): "Not recorded", noted
        const reason = reasonOf(e.extraPlateColorReasons?.[side]?.[colour], d) ?? (notes.push(`${at}: no reason kept: "Not recorded"`), 'Not recorded');
        // A Pantone line is one plate per ink chosen (the old team's count); a colour's typed number is its quantity
        const inkIds = colour === 'pantone' ? inksOf(m, sideDoc.pantoneInkCodes, at, notes) : [];
        const typed = colour === 'pantone' ? null : e.extraPlateDetails?.[side]?.[colour];
        const qty = typedQty(typed);
        out.push({
          date: dayOf(m, e.entryDate, e.createdAt, d.extraPlateDate, d.updatedAt), designerId: designerOf(m, e.entryDesignerName, `${at}'s designer`, notes), side, colour,
          ...(qty ? { qty } : {}), ...(inkIds.length ? { inkIds } : {}),
          detail: qty ? null : bounded(m, typed, 200, `${at}: its detail`), reason: bounded(m, reason, 500, `${at}: its reason`) ?? reason,
        });
      }
    }
  });
  const said = Number(d.noOfExtraPlates ?? 0);
  const made = out.reduce((n, e) => n + extraPlatesIn(e), 0);
  if (said && said !== made) notes.push(`${what}: says ${said} extra plate${said === 1 ? '' : 's'}, its entries make ${made} (colours ticked, one a Pantone ink): the platform counts ${made}`);
  return out;
};

const modeOf = (m: Move, v: unknown, what: string): StepMode | null => {
  const s = low(v);
  if (s === '' || s === 'new') return 'new';
  if (s === 'repeat') return 'repeat';
  m.problems.stop('process_steps.mode', `${what}: mode "${v}" (new or repeat)`);
  return null;
};
const foilSideOf = (m: Move, on: unknown, colours: unknown, description: unknown, mode: unknown, what: string): FoilSide | null => {
  const isOn = ['yes', 'true', '1'].includes(low(on));
  const md = modeOf(m, mode, what);
  if (md === null) return null;
  return {
    on: isOn, colours: isOn ? [...new Set(String(colours ?? '').split(',').map((x) => x.trim()).filter(Boolean))] : [],
    description: bounded(m, description, 500, `${what}: its description`), mode: isOn ? md : 'new',
  };
};

/**
 * A die drawing's type from its mode (rule process_steps.die_type): a repeat names the earlier job its die is from (its
 * reference), as the old team's; a repeat with no reference is moved as auto, said
 */
const drawingTypeOf = (m: Move, v: unknown, reference: string | null, what: string): DrawingType | null => {
  const s = low(v);
  if (s === '' || s === 'auto') return 'auto';
  if (s === 'manual' || s === 'new') return 'manual';
  if (s === 'repeat' && reference) return 'repeat';
  if (s === 'repeat') { m.problems.note(`${what}: a repeat die drawing that names no earlier job (reference): moved as auto`); return 'auto'; }
  m.problems.stop('process_steps.die_type', `${what}: mode "${v}" (auto, new / manual or repeat)`);
  return null;
};

/** A step's own details (rule process_steps.details), as the platform's kinds keep them */
export const detailsOf = (m: Move, kind: StepKind, d: Doc, what: string, notes: string[]): StepDetails | null => {
  switch (kind) {
    case 'printing_plate': {
      const frontPlates = countOf(m, d.noOfFrontPlate, `${what}: front plates`);
      const backPlates = countOf(m, d.noOfBackPlate, `${what}: back plates`);
      const extras = extraPlatesOf(m, d, what, notes);
      return frontPlates === null || backPlates === null ? null : { kind, frontPlates, backPlates, extras };
    }
    case 'coating_plate': {
      const plates = countOf(m, d.noOfPlate, `${what}: coating plates`);
      const extras: ExtraCoatingPlates[] = [];
      const n = Number(d.noOfExtraPlates ?? 0);
      if (n) {
        const count = countOf(m, d.noOfExtraPlates, `${what}: extra coating plates`, 1);
        const reason = reasonOf(null, d) ?? (notes.push(`${what}: ${n} extra coating plate${n === 1 ? '' : 's'} with no reason kept: "Not recorded"`), 'Not recorded');
        // The current app keeps no designer of the extra coating plates (only the step's): none
        if (count !== null) extras.push({ date: dayOf(m, d.extraPlateDate, d.updatedAt), designerId: null, count, reason: bounded(m, reason, 500, `${what}: the extra plates' reason`) ?? reason });
      } else if (d.extraPlate) notes.push(`${what}: extra plate ticked with none counted: no extra plates`);
      return plates === null ? null : { kind, plates, colourCode: bounded(m, d.colorCode, 50, `${what}: colour code`), extras };
    }
    case 'die_drawing': {
      const revisions: CorrectionRevision[] = [];
      (d.correctionInformation?.information ?? []).forEach((r: Doc, i: number) => {
        const at = `${what}: revision ${i + 1}`;
        const no = r.revisionNo === undefined || r.revisionNo === null ? null : Number(r.revisionNo);
        const date = dateOf(r.date);
        if (!date || no === null || !(Number.isInteger(no) && no >= 0 && no <= 999)) { m.problems.stop('process_steps.revisions', `${at} has no date or no whole revision number`); return; }
        revisions.push({
          date: localDay(date, m.cfg.timeZone) as string, designerId: m.user(r.designerName, `${at}'s designer`), revisionNo: no,
          reason: bounded(m, r.reason, 500, `${at}: reason`), otherReason: bounded(m, r.otherReason, 100, `${at}: other reason`),
        });
      });
      const reference = bounded(m, d.reference, 100, `${what}: reference`);
      const drawingType = drawingTypeOf(m, d.mode, reference, what);
      return drawingType === null ? null : { kind, reference, revisions, drawingType };
    }
    case 'foils': {
      const front = foilSideOf(m, d.foilsFront, d.foilsColorFront, d.foilsFrontDesc, d.modeFront ?? d.mode, `${what}: front`);
      const back = foilSideOf(m, d.foilsBack, d.foilsColorBack, d.foilsBackDesc, d.modeBack ?? d.mode, `${what}: back`);
      if (front && back && !front.on && !back.on) notes.push(`${what}: no foils on either side (as the current app keeps it)`);
      // The old team's one reference (the earlier job a repeat foil block is from): front's, else back's, else the record's
      const reference = bounded(m, d.referenceFront ?? d.referenceBack ?? d.reference, 100, `${what}: reference`);
      return front && back ? { kind, front, back, reference } : null;
    }
    case 'emboss': {
      const mode = modeOf(m, d.mode, what);
      return mode === null ? null : { kind, description: bounded(m, d.embossDesc, 500, `${what}: description`), mode, reference: bounded(m, d.reference, 100, `${what}: reference`) };
    }
  }
};

/**
 * What a moved round says was sent (rule process_steps.rounds): the current app keeps no copy, so the snapshot is its
 * Job Sheet and the step as they stand at the move, labelled so (movedNote); the round's file and requirements are
 * the send's own
 */
const snapshotOf = (kind: StepKind, sheet: Doc | undefined, artworkId: string | null, details: StepDetails): RoundSnapshot & { movedNote: string } => ({
  kind,
  sheetNumber: text(sheet?.jobCardNo) ?? '',
  jobSize: text(sheet?.jobPaperSize),
  paperName: [text(sheet?.quality), text(sheet?.gsm), text(sheet?.mill)].filter(Boolean).join(' '),
  sheetQuantity: Math.max(0, Math.round(num(sheet?.jobSheetQuantity))),
  machine: null,
  rows: (sheet?.artWorkDetails ?? []).filter((r: Doc) => !artworkId || refId(r.artWorkId) === artworkId)
    .map((r: Doc) => ({ artworkNumber: text(r.artWorkNo) ?? '', designNumber: null, sobNumber: text(r.sobNo) ?? '', productName: text(r.productName) ?? '', ups: Math.round(num(r.ups)) })),
  sides: null,
  details,
  movedNote: 'Moved from the current app, which keeps no copy of what was sent: the Job Sheet and the step as they stood at the move; the file and requirements are the send\'s own',
});

/** The words the current app logs for a send without requirements */
const DEFAULT_SEND_WORDS = /^plate details sent to recipient/i;

/**
 * Process steps (rules process_steps.*): the current app's printing plates, coating plates, die drawings, foils and
 * emboss as the platform's process steps (doc type PS), linked from their Job Sheet (processed_as); its sends as
 * rounds and a die drawing's designer decisions as reviews where they map one to one; every log line and vendor
 * response in the step's change log. Tracking links are not moved.
 */
export const processStepsStep: Step = {
  type: 'process_steps',
  label: 'Process steps (printing plates, coating plates, die drawings, foils, emboss)',
  plan: (m: Move) => {
    const b = m.builder('process_steps', 'Process steps (printing plates, coating plates, die drawings, foils, emboss)');
    const notes: string[] = [];
    const sourceOf = new Map<string, (typeof STEP_SOURCES)[number]>();
    for (const s of STEP_SOURCES) for (const d of m.src.all(s.collection)) sourceOf.set(`${s.collection}|${d._id}`, s);
    const records = STEP_SOURCES.flatMap((s) => m.src.all(s.collection).map((d) => ({ ...d, __collection: s.collection })));
    const audit = auditIndex(m);
    const open = new Map<string, string>();
    const rows: Record<string, unknown>[] = [];
    const rounds: Record<string, unknown>[] = [];
    const reviews: Record<string, unknown>[] = [];
    const counts: Record<string, Record<string, number>> = {};
    const statusById = new Map<string, string>();
    const labelOf = new Map<string, string>();
    const entries: OldEntry[] = [];
    for (const { d, number, createdAt } of numbered(m, records, 'PS')) {
      b.read += 1;
      const s = sourceOf.get(`${d.__collection}|${d._id}`)!;
      const what = `${s.module} ${d._id} (${number})`;
      const id = m.id(s.collection, d._id);
      // Its Job Sheet no longer in the current app, or not moved: the step is not moved (lead decision 2026-11-03)
      if (m.orphan('jobsheetpreparations', d.jobCardNo) || m.isSkipped('jobsheetpreparations', d.jobCardNo)) {
        m.skip(s.collection, d._id, `${what}: its Job Sheet ${refId(d.jobCardNo)} ${m.isSkipped('jobsheetpreparations', d.jobCardNo) ? 'is not moved' : 'is no longer in the current app'}`);
        continue;
      }
      const status = stepStatusOf(m, s.kind, d, s.statusField, what);
      const details = detailsOf(m, s.kind, d, what, notes);
      const sheetId = m.ref('jobsheetpreparations', d.jobCardNo, `${what}: its Job Sheet`);
      const perArtwork = s.kind === 'foils' || s.kind === 'emboss';
      let artworkId: string | null = null; let sobId: string | null = null; let orderId: string | null = null;
      if (perArtwork) {
        // Foils and emboss are for one ArtWork, with its SOB and order (as the platform's)
        // Its ArtWork no longer in the current app, or not moved: none, noted
        if (m.orphan('artworks', d.artWorkId) || m.isSkipped('artworks', d.artWorkId)) notes.push(`${what}: its ArtWork ${refId(d.artWorkId)} is not moved: none`);
        else artworkId = m.ref('artworks', d.artWorkId, `${what}: its ArtWork`);
        const aw = m.src.byId('artworks', d.artWorkId);
        const sob = aw && refId(aw.salesOrderBookingId) ? m.src.byId('salesorderbookings', aw.salesOrderBookingId) : undefined;
        if (sob) { sobId = m.id('salesorderbookings', sob._id); orderId = m.ref('orderreceiveds', sob.orderReceivedId, `${what}: its ArtWork's order`, false); }
      }
      const supplierId = vendorOf(m, vendorField(s.kind, d), `${what}: its vendor`);
      const machineId = s.kind === 'printing_plate' ? machineOf(m, d.printingPlateMachine, what, notes) : s.kind === 'coating_plate' ? machineOf(m, d.coatingPlateMachine, what, notes) : null;
      const designerId = s.kind === 'die_drawing' ? m.user(d.designer, `${what}: its designer`)
        : s.kind === 'emboss' && refId(d.designerId) ? m.user(d.designerId, `${what}: its designer`)
          : designerOf(m, d.designerName, `${what}: its designer`, notes);
      const createdBy = m.user(d.createdBy, `${what}: who made it`);
      if (!status || !details || !sheetId || (perArtwork && !artworkId)) continue;

      // One open step per sheet, kind and ArtWork (rule process_steps.one_open); the current app's coating plates are
      // one a plate type (Drip Off, UV Matte): a sheet with both keeps both open
      if (!(CLOSED_STATUSES as readonly string[]).includes(status)) {
        const plateType = s.kind === 'coating_plate' ? String(d.plateType ?? '').trim().toLowerCase() : '';
        const key = `${sheetId}|${s.kind}|${artworkId ?? ''}|${plateType}`;
        if (plateType && [...open.keys()].some((k) => k.startsWith(`${sheetId}|${s.kind}|${artworkId ?? ''}|`) && k !== key)) notes.push(`${what} (${d.plateType}) is open beside another coating plate type of the same Job Sheet: both kept`);
        if (open.has(key)) m.problems.stop('process_steps.one_open', `${what} and ${open.get(key)} are both open for the same Job Sheet${artworkId ? ' and ArtWork' : ''}: the platform keeps one open step of a kind`);
        else open.set(key, what);
      }
      const logs: Doc[] = (d.plateLogs ?? []).filter((l: Doc) => l && l.action);
      const sends = logs.filter(isSendLog);
      const cancelReason = status === 'cancelled' ? cancelReasonOf(d, audit.get(`${s.module}|${d._id}`) ?? []) : null;
      const updatedAt = dateOf(d.updatedAt) ?? createdAt;
      statusById.set(id, status);
      labelOf.set(id, what);
      if (perArtwork) {
        const selected: unknown[] = (s.kind === 'emboss' ? d.selectedEmbossIds : d.selectedFoilIds) ?? [];
        const ids = selected.map(refId).filter((x): x is string => !!x && HEX24.test(x));
        if (ids.length > 1 && ids[0] === String(d._id)) entries.push({ mainId: id, memberIds: ids.slice(1).map((x) => m.id(s.collection, x)), at: (dateOf(d.updatedAt) ?? createdAt).getTime() });
      }
      const coatingId = s.kind === 'coating_plate' ? coatingOfPlateType(m, d.plateType) : null;
      if (s.kind === 'coating_plate' && coatingId === null && /-/.test(String(d.plateType ?? ''))) notes.push(`${what}: plate type "${d.plateType}" is no coating of the master: moved without its coating`);
      rows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, kind: s.kind, sheetId, artworkId, sobId, orderId, supplierId, machineId, designerId, details, coatingId,
        toolId: null, fileUrl: text(d.plateFileUrl), fileName: null, requirements: bounded(m, d.plateRequirements, 2000, `${what}: requirements`), currentRound: sends.length,
        cancelReason, createdBy, createdAt, updatedAt,
      });
      b.doc({
        id, docType: PS, number, status, createdBy, createdAt, updatedAt,
        source: { collection: s.collection, id: String(d._id), status: `status ${d.status}; ${s.statusField} ${d[s.statusField] ?? 'none'}; plateStatus ${d.plateStatus ?? 'none'}` },
        from: [{ id: sheetId, relation: PROCESSED_AS }],
      });
      const byKind = (counts[s.kind] ??= {});
      byKind[status] = (byKind[status] ?? 0) + 1;

      // Rounds: each send of the log, with its own file (rule process_steps.rounds); a send without its file: none
      const roundIds: { id: string; no: number; at: Date }[] = [];
      if (sends.length && sends.every((l) => text(l.fileUrl))) {
        const sheet = m.src.byId('jobsheetpreparations', d.jobCardNo);
        sends.forEach((l, i) => {
          const no = i + 1;
          const rid = m.id(`${s.collection}.rounds`, `${d._id}:${no}`);
          const last = no === sends.length;
          const at = dateOf(l.timestamp) ?? createdAt;
          rounds.push({
            id: rid, tenantId: m.tenantId, stepId: id, roundNo: no, supplierId: last ? supplierId : null, supplierName: last && supplierId ? vendorName(m, vendorField(s.kind, d)) : null,
            fileUrl: text(l.fileUrl), fileName: null, requirements: DEFAULT_SEND_WORDS.test(String(l.comments ?? '')) ? null : bounded(m, l.comments, 2000, `${what}: send ${no}'s requirements`),
            snapshot: snapshotOf(s.kind, sheet, refId(d.artWorkId), details), sentBy: m.user(l.performedBy, `${what}: who sent it (send ${no})`), sentAt: at,
          });
          roundIds.push({ id: rid, no, at });
        });
      } else if (sends.length) notes.push(`${what}: a send of its log has no file: its ${sends.length} send${sends.length === 1 ? '' : 's'} are in its change log only (no rounds)`);

      // A die drawing's designer decisions as reviews, one per round (rule process_steps.reviews)
      if (s.kind === 'die_drawing' && roundIds.length) {
        const decisions = logs.filter((l) => DESIGNER_DECISION[low(l.action)]);
        const placed = decisions.map((l) => ({ l, round: [...roundIds].reverse().find((r) => r.at.getTime() <= (dateOf(l.timestamp) ?? createdAt).getTime()) }));
        const roundsHit = placed.map((x) => x.round?.id);
        if (placed.some((x) => !x.round) || new Set(roundsHit).size !== roundsHit.length) {
          notes.push(`${what}: its ${decisions.length} designer decisions are not one per send: in its change log only`);
        } else {
          for (const { l, round } of placed) {
            reviews.push({
              id: m.id('diedrawings.reviews', `${d._id}:${round!.no}`), tenantId: m.tenantId, stepId: id, roundId: round!.id, decision: DESIGNER_DECISION[low(l.action)],
              comments: bounded(m, l.comments, 2000, `${what}: the designer's comments`), fileUrl: null, decidedBy: m.user(l.performedBy, `${what}: the designer's decision`), decidedAt: dateOf(l.timestamp) ?? createdAt,
            });
          }
        }
      } else if (s.kind === 'die_drawing' && logs.some((l) => DESIGNER_DECISION[low(l.action)])) notes.push(`${what}: designer decisions without a moved send: in its change log only`);

      // The history: every log line and vendor response, as the current app recorded them
      for (const l of logs) {
        b.change({
          docType: PS, docId: id, action: 'update', userId: m.user(l.performedBy, `${what}: its log "${l.action}"`), at: dateOf(l.timestamp) ?? createdAt,
          changes: [{ field: 'currentAppLog', from: null, to: { action: l.action, by: text(l.performedByName), role: text(l.performedByRole), fileUrl: text(l.fileUrl) } }],
          reason: `Current app: ${l.action}${text(l.comments) ? ` (${text(l.comments)})` : ''}`,
        });
      }
      for (const r of d.vendorResponses ?? []) {
        b.change({
          docType: PS, docId: id, action: 'update', userId: null, at: dateOf(r.receivedAt) ?? createdAt,
          changes: [{ field: 'vendorResponse', from: null, to: { from: text(r.emailFrom), fileUrl: text(r.fileUrl), comments: text(r.comments) } }],
          reason: `Current app: the vendor's emailed response${text(r.emailFrom) ? ` from ${text(r.emailFrom)}` : ''}`,
        });
      }
      if (status === 'cancelled') {
        b.change({ docType: PS, docId: id, action: 'cancel', userId: m.user(d.updatedBy, `${what}: who cancelled it`), at: updatedAt, changes: [{ field: 'status', from: null, to: 'cancelled' }], reason: cancelReason });
      }
      if (text(d.plateToken) && !(CLOSED_STATUSES as readonly string[]).includes(status)) notes.push(`${what}: its vendor's tracking link is not moved: sent again from the platform when needed`);
      b.map(s.collection, d._id, 'process_steps', id);
    }
    b.rows(processSteps, rows);
    // The old team's foils and emboss entries: after every step is in (an entry spans Job Sheets)
    const { groupOf, notes: entryNotes } = entryGroupsOf(entries, (x) => statusById.get(x), (x) => labelOf.get(x) ?? x);
    notes.push(...entryNotes);
    if (groupOf.size) {
      const byMain = new Map<string, string[]>();
      for (const [step, main] of groupOf) byMain.set(main, [...(byMain.get(main) ?? []), step]);
      b.note(`${byMain.size} foils / emboss entries of ${groupOf.size} steps`);
      b.run('process steps: the foils and emboss entries', async (tx, tenantId) => {
        for (const [main, steps] of byMain) await tx.execute(sql`update process_steps set group_id = ${main}::uuid where tenant_id = ${tenantId}::uuid and id = any(${`{${steps.join(',')}}`}::uuid[])`);
      });
    }
    b.rows(processStepRounds, rounds);
    b.rows(processStepReviews, reviews);
    for (const [kind, by] of Object.entries(counts)) b.note(`${kind.replace(/_/g, ' ')}: ${Object.entries(by).map(([st, c]) => `${c} ${st.replace(/_/g, ' ')}`).join(', ')}`);
    b.note(`${rows.length} process steps, ${rounds.length} rounds, ${reviews.length} designer reviews; tracking links not moved`);
    for (const x of notes) b.note(x);
    return b.build();
  },
};

export const processStepsSteps: Step[] = [processStepsStep];
