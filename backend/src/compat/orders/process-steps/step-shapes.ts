import { DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import type { StepDetails } from '../../../db/schema/process-steps';
import { extraPlatesIn, type StepKind } from '../../../modules/process-steps/domain/process-step-rules';
import { oldWord } from '../../compat-shapes';
import { recordStatus } from '../orders-shared';

/**
 * The current app's five process approval documents (main:backend/modules/process_approval/models: PrintingPlate,
 * CoatingPlate, DieDrawing, Foils, Emboss) from the platform's one process step (pure: no database). One small
 * function per direction: a step in → the old document out (oldStep), the screens' list filter in → the platform's
 * statuses (statusesFor), a form's body in → the platform's edit (oldEdit). The values the forms read are the current
 * model's names; what the platform does not keep is left out or said in a comment.
 */

/** Each kind as the current app names it: its path, its model (messages, the vendor attachment link) and its status field */
export const OLD_KINDS = {
  printing_plate: { path: 'printing-plate', model: 'PrintingPlate', words: 'Printing Plate', statusField: 'printingPlateStatus', machineField: 'printingPlateMachine', listWord: 'PrintingPlates' },
  coating_plate: { path: 'coating-plate', model: 'CoatingPlate', words: 'Coating Plate', statusField: 'coatingPlateStatus', machineField: 'coatingPlateMachine', listWord: 'CoatingPlates' },
  die_drawing: { path: 'die-drawing', model: 'DieDrawing', words: 'Die Drawing', statusField: 'dieDrawingStatus', machineField: null, listWord: 'DieDrawings' },
  foils: { path: 'foils', model: 'Foils', words: 'Foils', statusField: 'foilsStatus', machineField: null, listWord: 'Foils' },
  emboss: { path: 'emboss', model: 'Emboss', words: 'Emboss', statusField: 'embossStatus', machineField: null, listWord: 'Emboss records' },
} as const satisfies Record<StepKind, { path: string; model: string; words: string; statusField: string; machineField: string | null; listWord: string }>;

/** The kind of a current model name in a link (/download-vendor-attachment/DieDrawing/…); unknown: a die drawing, as the current app */
export const kindOfModel = (model: unknown): StepKind =>
  (Object.keys(OLD_KINDS) as StepKind[]).find((k) => OLD_KINDS[k].model === model) ?? 'die_drawing';

/** Every status a step has (the list tabs' and draft) */
export const STEP_STATUSES = ['pending', 'draft', 'sent', 'viewed', 'responded', 'correction_required', 'rejected', 'drawing_approved', 'approved', 'done', 'reused', 'cancelled'] as const;
const OUT = ['sent', 'viewed', 'responded', 'correction_required', 'rejected', 'drawing_approved'];
const FINISHED = ['done', 'approved', 'reused'];

/**
 * The kind's own status field as the current app stores it: a plate "pending", "Sent <n>" (its n-th sending) and
 * "complete"; a die drawing "pending" until its die is received ("complete"); foils and emboss "pending", "draft" (saved, and while
 * with the vendor: the old team's send changes only the plate status) and "complete" once done; an entry's other steps
 * "draft_child" / "complete_child"; "cancelled" (its record status 3)
 */
export const kindStatusOf = (kind: StepKind, status: string, round: number, member = false): string => {
  if (status === 'cancelled') return 'cancelled';
  switch (kind) {
    case 'printing_plate':
    case 'coating_plate':
      if (FINISHED.includes(status)) return 'complete';
      return OUT.includes(status) && round > 0 ? `Sent ${round}` : 'pending';
    case 'die_drawing':
      return FINISHED.includes(status) ? 'complete' : 'pending';
    case 'foils':
    case 'emboss': {
      if (status === 'pending') return 'pending';
      const word = FINISHED.includes(status) ? 'complete' : 'draft';
      return member ? `${word}_child` : word;
    }
  }
};

// ---------------------------------------------------------------------------------------------------------------
// The screens' list filter (a MongoDB-style filter, read here, never run)

type Doc = Record<string, unknown>;
const isObj = (v: unknown): v is Doc => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);

const regexOf = (pattern: unknown, options: unknown): RegExp | null => {
  try { return new RegExp(String(pattern), typeof options === 'string' ? options.replace(/[^gimsuy]/g, '') : ''); } catch { return null; }
};

/** One field's condition on a value: a plain value (equality, null also for a missing field) or $eq/$ne/$in/$nin/$regex/$not/$exists */
const fieldMatches = (cond: unknown, value: unknown): boolean => {
  const same = (a: unknown, b: unknown) => (a === null || a === undefined ? b === null || b === undefined : String(a) === String(b));
  if (!isObj(cond) || !Object.keys(cond).some((k) => k.startsWith('$'))) return Array.isArray(cond) ? false : same(cond, value);
  return Object.entries(cond).every(([op, arg]) => {
    switch (op) {
      case '$eq': return same(arg, value);
      case '$ne': return !same(arg, value);
      case '$in': return (Array.isArray(arg) ? arg : [arg]).some((a) => same(a, value));
      case '$nin': return !(Array.isArray(arg) ? arg : [arg]).some((a) => same(a, value));
      case '$exists': return arg ? value !== undefined : value === undefined;
      case '$regex': { const re = regexOf(arg, cond.$options); return re ? typeof value === 'string' && re.test(value) : true; }
      case '$options': return true;
      case '$not': return !fieldMatches(arg instanceof RegExp ? { $regex: arg.source } : arg, value);
      // Comparisons on a status are not made by the screens: not read
      default: return true;
    }
  });
};

/**
 * Does the old document match the filter, on the fields it has (a condition on any other field is not read here:
 * true)? $and, $or, $nor and the fields' conditions, as MongoDB
 */
export const filterMatches = (filter: unknown, doc: Doc): boolean => {
  if (!isObj(filter)) return true;
  return Object.entries(filter).every(([k, v]) => {
    if (k === '$and') return (Array.isArray(v) ? v : []).every((f) => filterMatches(f, doc));
    if (k === '$or') {
      const branches = (Array.isArray(v) ? v : []).filter((f) => isObj(f) && Object.keys(f).some((key) => key in doc || key.startsWith('$')));
      return !branches.length || branches.some((f) => filterMatches(f, doc));
    }
    if (k === '$nor') return !(Array.isArray(v) ? v : []).some((f) => isObj(f) && Object.keys(f).some((key) => key in doc) && filterMatches(f, doc));
    if (!(k in doc)) return true;
    return fieldMatches(v, doc[k]);
  });
};

/**
 * The platform statuses a screen's list asks for: its `status` (1 live, 3 / 2 / deleted the Cancelled Records', all
 * every one; none: not the cancelled ones, as the current lists) and its filter on the record status, the kind's
 * status field and the plate status. null: every status (no filter); []: none.
 */
/** The record status 2 (deleted) the reports' Deleted tab asks for is the platform's cancelled, as 3 */
const deletedAsCancelled = (filter: unknown): unknown => {
  if (Array.isArray(filter)) return filter.map(deletedAsCancelled);
  if (!isObj(filter)) return filter;
  return Object.fromEntries(Object.entries(filter).map(([k, v]) => [k, k === 'status' ? (v === 2 || v === '2' ? 3 : isObj(v) || Array.isArray(v) ? JSON.parse(JSON.stringify(v).replace(/(^|[^0-9])2([^0-9]|$)/g, '$13$2')) : v) : deletedAsCancelled(v)]));
};

const wantedStatuses = (kind: StepKind, statusParam: string | undefined, filter: unknown, member: boolean): string[] => {
  const param = (statusParam ?? '').trim().toLowerCase();
  const field = OLD_KINDS[kind].statusField;
  const f = deletedAsCancelled(filter);
  return STEP_STATUSES.filter((s) => {
    const rec = recordStatus(s);
    if (param === 'all') { /* every status */ } else if (param === '1') { if (rec !== 1) return false; } else if (param === '2' || param === '3' || param === 'deleted') { if (rec === 1) return false; } else if (param === '0') return false;
    else if (rec !== 1) return false;
    return filterMatches(f, { status: rec, [field]: kindStatusOf(kind, s, 1, member), plateStatus: oldWord('processStep', s), sendPlate: OUT.includes(s) || FINISHED.includes(s) ? 'Yes' : 'No' });
  });
};

export const statusesFor = (kind: StepKind, statusParam: string | undefined, filter: unknown): string[] | null => {
  const wanted = wantedStatuses(kind, statusParam, filter, false);
  return wanted.length === STEP_STATUSES.length ? null : wanted;
};

/**
 * The statuses a foils or emboss entry's other steps are listed in: those whose draft_child / complete_child the
 * filter takes (the old team's tabs take none: they show only an entry's first step); other kinds have no entries
 */
export const memberStatusesFor = (kind: StepKind, statusParam: string | undefined, filter: unknown): string[] | undefined =>
  kind === 'foils' || kind === 'emboss' ? wantedStatuses(kind, statusParam, filter, true).filter((s) => s !== 'pending') : undefined;

// ---------------------------------------------------------------------------------------------------------------
// A step in the current app's shape

/** An artwork on the step's sheet, as the current Job Sheet's artWorkDetails (a list row has less) */
export interface SheetRowView {
  artworkId: string;
  artworkNumber: string;
  sobId?: string | null;
  sobNumber: string;
  referenceId?: string | null;
  productId?: string | null;
  productName?: string | null;
  clientName?: string | null;
  ups?: number | null;
  orderQuantity?: number | null;
  productionQty?: number | null;
  /** The SOB's process (a page only) */
  front?: { colors: Record<string, boolean>; pantoneInkIds: string[]; foils?: boolean; foilsDetails?: string[] } | null;
  back?: { colors: Record<string, boolean>; pantoneInkIds: string[]; foils?: boolean; foilsDetails?: string[] } | null;
  dieCut?: boolean;
  emboss?: boolean;
}

export interface RoundView {
  roundNo: number;
  sentAt: Date | string;
  sentBy: string | null;
  supplierName: string | null;
  fileUrl: string;
  requirements: string | null;
  links: { kind: string; email: string; openedAt: Date | string | null }[];
  responses: { id: string; email: string; answer: string; message: string; attachmentUrl: string | null; receivedAt: Date | string }[];
  review: { decision: string; comments: string | null; fileUrl: string | null; decidedBy: string | null; decidedAt: Date | string } | null;
}

/** What the old document is made of: a step's page (rounds, the sheet's rows with their process) or a list row (less) */
export interface StepView {
  id: string;
  number: string;
  kind: StepKind;
  status: string;
  currentRound: number;
  cancelReason: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  createdBy?: string | null;
  sheet: { id: string; number: string; jobSize: string | null; status?: string | null };
  rows: SheetRowView[];
  artwork: { id: string; number: string } | null;
  supplier: { id: string; name: string; email?: string | null } | null;
  machineName: string | null;
  /** Its machine's id (owner 2026-11-21: the plate forms choose the machine by id, never by its name) */
  machineId?: string | null;
  designer: { id: string; name: string } | null;
  details: StepDetails;
  fileUrl: string | null;
  /** The file's name as typed at the send (a Drive link has none of its own) */
  fileName?: string | null;
  requirements: string | null;
  rounds: RoundView[] | null;
  tool: { id: string; code: string } | null;
  /** The one flow (owner 2026-12-26): 1 Details, 2 Sent, 3 Received (to check), 6 Ready; 0 cancelled */
  stage?: number;
  /** Its QC after Received: waiting / passed, the pieces to check, every check made */
  qc?: unknown;
  /** Our stock at its vendor for its kind */
  vendorStock?: unknown;
  /** Names of the users the details name (extras, revisions), by id */
  userNames: Record<string, string>;
  /** Pantone inks by id: { _id, materialName } */
  inks: Record<string, { id: string; name: string }>;
  /** A foils / emboss entry: its first step and every step of it (the first first) */
  groupId?: string | null;
  entry?: { mainId: string; isMain: boolean; steps: EntryStepView[] } | null;
  /** A coating plate step's coating (one step per coating) */
  coatingName?: string | null;
  /** A moved step's plate logs and emailed vendor responses from the current app */
  history?: { type: 'log' | 'response'; at: Date | string; userId: string | null; action: string; by: string | null; role: string | null; fileUrl: string | null; comments: string | null }[];
}

export interface EntryStepView {
  id: string; number: string; status: string; sheetId: string; sheetNumber: string; artworkId: string | null; artworkNumber: string | null; sobId: string | null; sobNumber: string | null;
  productId: string | null; productName: string | null; ups: number | null; reference: string | null; types: string[];
}

const ink = (v: StepView, id: string) => (v.inks[id] ? { _id: v.inks[id].id, materialName: v.inks[id].name } : id);
const side = (v: StepView, s: { colors: Record<string, boolean>; pantoneInkIds: string[] } | null | undefined) => ({
  colors: { c: !!s?.colors.c, m: !!s?.colors.m, y: !!s?.colors.y, k: !!s?.colors.k, pantone: !!s?.colors.pantone || !!s?.pantoneInkIds.length },
  pantoneInkCodes: (s?.pantoneInkIds ?? []).map((id) => ink(v, id)),
});
const yes = (b: boolean | undefined) => (b ? 'yes' : 'no');
const userOf = (v: StepView, id: string | null) => (id ? { _id: id, name: v.userNames[id] ?? '' } : null);

/** The sheet as the current documents populate jobCardNo (the Job Sheet: its number, size and artworks) */
const jobSheetOf = (v: StepView) => ({
  _id: v.sheet.id,
  jobCardNo: v.sheet.number,
  jobPaperSize: v.sheet.jobSize,
  status: v.sheet.status ? recordStatus(v.sheet.status) : 1,
  artWorkDetails: v.rows.map((r) => ({
    artWorkId: r.artworkId, artWorkNo: r.artworkNumber, artWorkNumber: r.artworkNumber, sobNo: r.sobNumber, salesOrderBookingId: r.sobId ?? null, referenceId: r.referenceId ?? null,
    productId: r.productId ?? null, productName: r.productName ?? null, clientName: r.clientName ?? null, ups: r.ups ?? null, orderQuantity: r.orderQuantity ?? null,
    productionQty: r.productionQty ?? null,
    ...(r.front !== undefined ? {
      printingFrontSide: side(v, r.front), printingBackSide: side(v, r.back), frontPantoneInkCode: (r.front?.pantoneInkIds ?? []).map((id) => ink(v, id)),
      backPantoneInkCode: (r.back?.pantoneInkIds ?? []).map((id) => ink(v, id)), dieCut: yes(r.dieCut), emboss: yes(r.emboss),
      foilsFrontSide: yes(r.front?.foils), foilsBackSide: yes(r.back?.foils),
    } : {}),
  })),
});

/** The plate logs the current screens count and show: each sending ("Sent to Vendor (Sent n)"), each first view, response, decision, the cancel */
const logsOf = (v: StepView) => {
  if (!v.rounds) {
    // A list row: its sendings only (the plate lists count them for their "Sent n" badges)
    return Array.from({ length: v.currentRound }, (_, i) => ({ action: `Sent to Vendor (Sent ${i + 1})` }));
  }
  const out: { action: string; timestamp: Date | string; performedBy?: string | null; performedByName?: string; performedByRole?: string; comments?: string | null; fileUrl?: string | null }[] = [];
  // A moved step's own logs from the current app (its sends there are its rounds here: not twice)
  for (const h of v.history ?? []) {
    if (h.type !== 'log' || (v.rounds.length && /sent\s+to\s+vendor|^sent\s+\d+$/i.test(h.action))) continue;
    out.push({ action: h.action, timestamp: h.at, performedBy: h.userId, performedByName: h.by ?? (h.userId ? v.userNames[h.userId] : undefined), performedByRole: h.role ?? undefined, comments: h.comments, fileUrl: h.fileUrl });
  }
  for (const r of v.rounds) {
    out.push({ action: `Sent to Vendor (Sent ${r.roundNo})`, timestamp: r.sentAt, performedBy: r.sentBy, performedByName: r.sentBy ? v.userNames[r.sentBy] : undefined, performedByRole: 'Designer', comments: r.requirements || `Plate details sent to recipient(s) (Sent ${r.roundNo})`, fileUrl: r.fileUrl });
    for (const l of r.links) if (l.openedAt) out.push({ action: 'Viewed by Vendor', timestamp: l.openedAt, performedByName: 'Vendor', performedByRole: 'Vendor', comments: l.email });
    for (const p of r.responses) out.push({ action: 'Vendor Response Received', timestamp: p.receivedAt, performedByName: p.email, performedByRole: 'Vendor', comments: p.message, fileUrl: p.attachmentUrl });
    if (r.review) {
      const action = oldWord('processStep', r.review.decision);
      out.push({ action, timestamp: r.review.decidedAt, performedBy: r.review.decidedBy, performedByName: r.review.decidedBy ? v.userNames[r.review.decidedBy] : undefined, performedByRole: 'Designer', comments: r.review.comments, fileUrl: r.review.fileUrl });
    }
  }
  return out.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
};

const latestRound = (v: StepView) => (v.rounds?.length ? v.rounds[v.rounds.length - 1] : null);

/** Who the last sending went to, as the form's tick boxes */
const recipientsOf = (v: StepView) => {
  const r = latestRound(v);
  const manual = (r?.links ?? []).filter((l) => l.kind === 'manual').map((l) => l.email);
  return { sendToVendor: (r?.links ?? []).some((l) => l.kind === 'vendor'), sendToManual: manual.length > 0, manualEmail: manual.join(', ') };
};

const vendorResponsesOf = (v: StepView) => [
  // A moved step's responses the vendor emailed to the current app
  ...(v.history ?? []).filter((h) => h.type === 'response').map((h, i) => ({ _id: `moved-${i}`, fileUrl: h.fileUrl, comments: h.comments ?? '', answer: null, emailFrom: h.by, receivedAt: h.at })),
  ...(v.rounds ?? []).flatMap((r) => r.responses.map((p) => ({
    _id: p.id, fileUrl: p.attachmentUrl, comments: p.message, answer: p.answer, emailFrom: p.email, receivedAt: p.receivedAt,
  }))),
];

/** A stamp of the first time something happened (the die drawing's plateTimestamps) */
const firstAt = (dates: (Date | string | null | undefined)[]) => dates.filter(Boolean).sort((a, b) => new Date(a as Date).getTime() - new Date(b as Date).getTime())[0] ?? null;

/**
 * An entry's steps as the old team's selectedEmbossIds / selectedFoilIds (populated: each step with its sheet, ArtWork,
 * product and SOB), secondary*Ids (all but the first) and jobCardNos (their sheets); a step on its own: none
 */
const entryFields = (v: StepView, word: 'Foil' | 'Emboss'): Doc => {
  const steps = v.entry?.isMain ? v.entry.steps : [];
  const asOld = steps.map((s) => ({
    _id: s.id, number: s.number, jobCardNo: { _id: s.sheetId, jobCardNo: s.sheetNumber },
    artWorkId: s.artworkId ? { _id: s.artworkId, artWorkNo: s.artworkNumber, artWorkNumber: s.artworkNumber, sobNo: s.sobNumber, product: { productName: s.productName }, salesOrderBookingId: { _id: s.sobId, sobNo: s.sobNumber } } : null,
    productId: s.productId ? { _id: s.productId, productName: s.productName } : null, productName: s.productName, sobNo: s.sobNumber, ups: s.ups === null ? '' : String(s.ups),
    reference: s.reference ?? '', embossType: s.types,
  }));
  return {
    [`selected${word}Ids`]: asOld, [`secondary${word}Ids`]: asOld.slice(1), jobCardNos: [...new Map(steps.map((s) => [s.sheetId, { _id: s.sheetId, jobCardNo: s.sheetNumber }])).values()],
    groupId: v.groupId ?? null, isEntryMember: !!v.entry && !v.entry.isMain,
    // A member's entry is received from its first step: the form names it and opens it
    entryMainId: v.entry && !v.entry.isMain ? v.entry.mainId : null, entryMainNumber: v.entry && !v.entry.isMain ? v.entry.steps.find((s) => s.id === v.entry?.mainId)?.number ?? null : null,
  };
};

const kindFields = (v: StepView): Doc => {
  const d = v.details;
  const row0 = v.rows[0];
  const artWorkId = v.artwork ? {
    _id: v.artwork.id, artWorkNo: v.artwork.number, artWorkNumber: v.artwork.number, sobNo: row0?.sobNumber ?? null, productName: row0?.productName ?? null,
    product: { productName: row0?.productName ?? null }, salesOrderBookingId: { _id: row0?.sobId ?? null, sobNo: row0?.sobNumber ?? null, referenceId: row0?.referenceId ?? null },
  } : null;
  const product = row0 ? { _id: row0.productId ?? null, productName: row0.productName ?? null } : null;
  const sob = row0 ? { _id: row0.sobId ?? null, sobNo: row0.sobNumber, referenceId: row0.referenceId ?? null } : null;
  const ups = v.rows.reduce((t, r) => t + (Number(r.ups) || 0), 0) || null;
  switch (d.kind) {
    case 'printing_plate': {
      // Each day's extra plates by one designer is one entry of the form (its colours per side, each colour's reason)
      const entries = new Map<string, Doc & { extraFrontSide: { colors: Record<string, boolean> }; extraBackSide: { colors: Record<string, boolean> } }>();
      for (const e of d.extras) {
        const key = `${e.date}|${e.designerId ?? ''}`;
        const blank = () => ({ c: false, m: false, y: false, k: false, pantone: false });
        if (!entries.has(key)) {
          entries.set(key, {
            entryDate: e.date, entryDesignerName: e.designerId ? v.userNames[e.designerId] ?? '' : '', entryDesignerId: e.designerId,
            extraFrontSide: { colors: blank(), pantoneInkCodes: [] } as never, extraBackSide: { colors: blank(), pantoneInkCodes: [] } as never,
            extraPlateDetails: { front: {}, back: {} }, extraPlateColorReasons: { front: {}, back: {} },
          });
        }
        const entry = entries.get(key) as Doc & Record<string, Record<string, Record<string, unknown>>>;
        const sideOf = entry[e.side === 'front' ? 'extraFrontSide' : 'extraBackSide'] as unknown as { colors: Record<string, boolean>; pantoneInkCodes: unknown[] };
        sideOf.colors[e.colour] = true;
        if (e.colour === 'pantone') sideOf.pantoneInkCodes.push(...(e.inkIds ?? []).map((i) => ink(v, i)));
        // The old team's Extra Plate Qty per colour: the quantity typed (a moved line's detail is it)
        entry.extraPlateDetails[e.side][e.colour] = e.qty ? String(e.qty) : e.detail ?? '';
        entry.extraPlateColorReasons[e.side][e.colour] = e.reason;
      }
      const list = [...entries.values()];
      const union = (s: 'extraFrontSide' | 'extraBackSide') => ({
        colors: Object.fromEntries(['c', 'm', 'y', 'k', 'pantone'].map((c) => [c, list.some((x) => x[s].colors[c])])),
        // every entry's Pantone inks, each once (the old record's own side kept them)
        pantoneInkCodes: [...new Map(list.flatMap((x) => (x[s] as unknown as { pantoneInkCodes: Doc[] }).pantoneInkCodes).map((i) => [String(i?._id ?? i), i])).values()],
      });
      const sides = v.rows.length && v.rows[0].front !== undefined ? {
        printingFrontSide: side(v, { colors: Object.fromEntries(['c', 'm', 'y', 'k', 'pantone'].map((c) => [c, v.rows.some((r) => r.front?.colors[c])])), pantoneInkIds: [...new Set(v.rows.flatMap((r) => r.front?.pantoneInkIds ?? []))] }),
        printingBackSide: side(v, { colors: Object.fromEntries(['c', 'm', 'y', 'k', 'pantone'].map((c) => [c, v.rows.some((r) => r.back?.colors[c])])), pantoneInkIds: [...new Set(v.rows.flatMap((r) => r.back?.pantoneInkIds ?? []))] }),
      } : {};
      return {
        noOfFrontPlate: d.frontPlates, noOfBackPlate: d.backPlates, extraPlate: d.extras.length > 0, noOfExtraPlates: d.extras.reduce((t, e) => t + extraPlatesIn(e), 0),
        extraPlateEntries: list, extraFrontSide: union('extraFrontSide'), extraBackSide: union('extraBackSide'), printingPlateMachine: v.machineName ?? '', printingPlateMachineId: v.machineId ?? null, ...sides,
        // The plate page (owner 2026-12-25): each extra plate line as it is kept, saved back as `extras`
        extraRows: d.extras.map((e) => ({
          date: e.date, designerId: e.designerId, designerName: e.designerId ? v.userNames[e.designerId] ?? '' : '', side: e.side, colour: e.colour,
          qty: extraPlatesIn(e), inkIds: e.inkIds ?? [], inkNames: (e.inkIds ?? []).map((i) => v.inks[i]?.name ?? ''), reason: e.reason,
        })),
      };
    }
    case 'coating_plate': {
      const last = d.extras.at(-1);
      return {
        noOfPlate: d.plates, colorCode: d.colourCode, extraPlate: d.extras.length > 0, noOfExtraPlates: d.extras.reduce((t, e) => t + e.count, 0),
        // Each coating that needs a plate and its plates (the old team's "Coating Plate - Drip Off" / "- UV Matte")
        plateType: v.coatingName ? `Coating Plate - ${v.coatingName}` : d.coatings?.length ? `Coating Plate - ${d.coatings.map((c) => c.name).join(', ')}` : 'Coating Plate',
        coatingName: v.coatingName ?? null,
        coatingPlates: (d.coatings ?? []).map((c) => ({ _id: c.id, name: c.name, noOfPlate: c.plates })),
        extraPlateReason: last?.reason ?? '', extraPlateDate: last?.date ?? null, extraPlates: d.extras, coatingPlateMachine: v.machineName ?? '', coatingPlateMachineId: v.machineId ?? null,
        extraRows: d.extras.map((e) => ({ date: e.date, designerId: e.designerId, designerName: e.designerId ? v.userNames[e.designerId] ?? '' : '', count: e.count, reason: e.reason })),
      };
    }
    case 'die_drawing': {
      const reviews = (v.rounds ?? []).flatMap((r) => (r.review ? [r.review] : []));
      const correction = reviews.filter((r) => r.decision === 'correction_required').at(-1);
      const decided = reviews.filter((r) => r.decision !== 'correction_required').at(-1);
      return {
        reference: d.reference ?? '',
        // The current die drawing's mode: auto (made from the Job Sheet), new (made by hand), repeat (a die reused)
        mode: v.status === 'reused' || d.drawingType === 'repeat' ? 'repeat' : d.drawingType === 'manual' ? 'new' : 'auto',
        drawingType: d.drawingType,
        designer: userOf(v, v.designer?.id ?? null) && v.designer ? { _id: v.designer.id, name: v.designer.name } : null,
        // The day it was first sent, or made when not sent yet (the report's date filter reads the same)
        sendingDate: firstAt((v.rounds ?? []).map((r) => r.sentAt)) ?? v.createdAt,
        correctionInformation: {
          correctionRequire: d.revisions.length ? 'yes' : 'no',
          information: d.revisions.map((r) => ({ date: r.date, designerName: userOf(v, r.designerId), revisionNo: r.revisionNo, reason: r.reason ?? '', otherReason: r.otherReason ?? '' })),
          markAsFinalRevision: false,
        },
        designerCorrectionComments: correction?.comments ?? '',
        plateTimestamps: {
          sentDate: firstAt((v.rounds ?? []).map((r) => r.sentAt)),
          viewedDate: firstAt((v.rounds ?? []).flatMap((r) => r.links.map((l) => l.openedAt))),
          vendorResponseDate: firstAt((v.rounds ?? []).flatMap((r) => r.responses.map((p) => p.receivedAt))),
          correctionDate: correction?.decidedAt ?? null,
          approvalRejectionDate: decided?.decidedAt ?? null,
        },
      };
    }
    case 'foils': {
      const f = d.front;
      const b = d.back;
      const yesNo = (on: boolean) => (on ? 'Yes' : '');
      return {
        artWorkId, productId: product, salesOrderBookingId: sob, sobNo: row0?.sobNumber ?? null, productName: row0?.productName ?? null,
        foilsFront: yesNo(f.on), foilsBack: yesNo(b.on), foilsColorFront: f.colours.join(', '), foilsColorBack: b.colours.join(', '),
        foilsFrontDesc: f.description ?? '', foilsBackDesc: b.description ?? '', modeFront: f.mode, modeBack: b.mode, mode: f.on ? f.mode : b.mode,
        ups: ups === null ? '' : String(ups), upsFoilsFront: f.on && ups !== null ? String(ups) : '', upsFoilsBack: b.on && ups !== null ? String(ups) : '',
        foilType: [...new Set([...f.colours, ...b.colours])],
        items: [{
          artWorkId: v.artwork?.id ?? null, jobCardNo: v.sheet.id, productId: row0?.productId ?? null, productName: row0?.productName ?? null, sobNo: row0?.sobNumber ?? null,
          ups: ups === null ? '' : String(ups), foilsFront: yesNo(f.on), foilsBack: yesNo(b.on), foilType: [...new Set([...f.colours, ...b.colours])],
        }],
        reference: d.reference ?? '', ...entryFields(v, 'Foil'), vendorId: v.supplier?.id ?? null,
      };
    }
    case 'emboss':
      return {
        artWorkId, productId: product, salesOrderBookingId: sob, sobNo: row0?.sobNumber ?? null, productName: row0?.productName ?? null,
        emboss: 'Yes', embossDesc: d.description ?? '', mode: d.mode, upsEmboss: ups === null ? '' : String(ups), embossType: d.types ?? [],
        items: [{ artWorkId: v.artwork?.id ?? null, jobCardNo: v.sheet.id, productId: row0?.productId ?? null, productName: row0?.productName ?? null, sobNo: row0?.sobNumber ?? null, ups: ups === null ? '' : String(ups) }],
        reference: d.reference ?? '', referenceId: d.reference ?? '', ...entryFields(v, 'Emboss'), vendorId: v.supplier?.id ?? null, designerId: v.designer?.id ?? null,
      };
  }
};

/**
 * A step as the current app's document of its kind: the populated Job Sheet (jobCardNo), the vendor (vendorName:
 * { _id, vendorName, email }), the kind's own status field, plate status, the sendings as plate logs and the vendor's
 * responses; record status 1, or 3 once cancelled. Ids as the platform's (mongoIds makes them legacy ids)
 */
export const oldStep = (v: StepView): Doc => {
  const k = OLD_KINDS[v.kind];
  const round = latestRound(v);
  return {
    id: v.id,
    number: v.number,
    jobCardNo: jobSheetOf(v),
    vendorName: v.supplier ? { _id: v.supplier.id, vendorName: v.supplier.name, name: v.supplier.name, email: v.supplier.email ?? null } : null,
    designerName: v.designer?.name ?? '',
    // The plate page chooses the designer by id
    designerId: v.designer?.id ?? null,
    date: v.createdAt,
    [k.statusField]: kindStatusOf(v.kind, v.status, v.currentRound, !!v.groupId && v.groupId !== v.id),
    previousStatus: v.status === 'cancelled' ? 'pending' : undefined,
    plateStatus: oldWord('processStep', v.status),
    sendPlate: v.currentRound > 0 ? 'Yes' : 'No',
    plateFileUrl: round?.fileUrl ?? v.fileUrl ?? '',
    plateFileName: v.fileName ?? '',
    plateRequirements: round?.requirements ?? v.requirements ?? '',
    emailRecipients: recipientsOf(v),
    plateLogs: logsOf(v),
    vendorResponses: vendorResponsesOf(v),
    ...kindFields(v),
    tool: v.tool,
    stage: v.stage ?? null,
    qc: v.qc ?? null,
    vendorStock: v.vendorStock ?? null,
    status: recordStatus(v.status),
    cancelReason: v.cancelReason,
    // Who made the step, with their name (the form's Created By)
    createdBy: userOf(v, v.createdBy ?? null),
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
};

// ---------------------------------------------------------------------------------------------------------------
// A form's body as the platform's edit

/** An id sent as a value or as its populated object ({ _id }) */
export const idIn = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (isObj(v)) return idIn(v._id ?? v.id);
  return typeof v === 'string' ? v.trim() || null : null;
};

/** The edit reason the forms send under one of their names (a list: joined) */
export const reasonIn = (body: Doc): string | undefined => {
  for (const key of ['_editReasons', 'editReasons', 'reasonForEdit', 'reasonForEditing', 'editReason', 'cancelReason', 'reason']) {
    const v = body[key];
    if (Array.isArray(v) && v.length) return v.map(String).join(', ');
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
};

/** A day sent by the forms ('2026-10-31', '2026-10-31T…' or a Date) as 'YYYY-MM-DD' in Indian time, null when none */
export const dayIn = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return v.trim();
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA', { timeZone: DEFAULT_TIME_ZONE });
};

const has = (body: Doc, k: string) => body[k] !== undefined;
const truthy = (v: unknown) => v === true || (typeof v === 'string' && ['yes', 'true', '1'].includes(v.trim().toLowerCase()));
const coloursIn = (v: unknown): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  const parts = Array.isArray(v) ? v.map(String) : String(v).split(',');
  return [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
};
const COLOURS = ['c', 'm', 'y', 'k', 'pantone'] as const;
/** A foils / emboss step's reference (the earlier job a repeat block is from): the form's, or its first row's */
const referenceIn = (body: Doc): string | null | undefined => {
  const first = Array.isArray(body.items) && isObj(body.items[0]) ? (body.items[0] as Doc) : null;
  const v = body.reference ?? body.referenceId ?? first?.reference ?? first?.referenceId;
  if (v === undefined) return undefined;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/**
 * The kind's own details from the form's fields (only those sent): a plate's counts and its extra plates (each entry's
 * colours with their reasons), a coating plate's count, colour and extra plates, a die drawing's reference, revisions
 * and type, a foils side's foils, colours, description and mode, an emboss step's description and mode. `designer`
 * finds a user's id from the name the form keeps (an extra plate's designer)
 */
export const detailsIn = (kind: StepKind, body: Doc, designer: (name: unknown) => string | null, inkOf: (ref: unknown) => string | null = () => null): Record<string, unknown> | undefined => {
  const out: Record<string, unknown> = {};
  switch (kind) {
    case 'printing_plate':
      if (has(body, 'noOfFrontPlate')) out.frontPlates = Number(body.noOfFrontPlate) || 0;
      if (has(body, 'noOfBackPlate')) out.backPlates = Number(body.noOfBackPlate) || 0;
      // The plate page's lines, as kept (extraRows read back): one line a side and colour, its plates and why
      if (Array.isArray(body.extras)) {
        out.extras = (body.extras as Doc[]).map((raw) => {
          const e = isObj(raw) ? raw : {};
          const inkIds = Array.isArray(e.inkIds) ? e.inkIds.map((x) => inkOf(x)).filter((x): x is string => !!x) : [];
          return {
            date: dayIn(e.date), designerId: designer(e.designerId) ?? (typeof e.designerId === 'string' && e.designerId ? e.designerId : null), side: e.side, colour: e.colour,
            ...(e.qty !== undefined && e.qty !== null && e.qty !== '' ? { qty: Number(e.qty) } : {}), ...(inkIds.length ? { inkIds } : {}), detail: null, reason: typeof e.reason === 'string' ? e.reason : null,
          };
        });
      } else if (Array.isArray(body.extraPlateEntries) || body.extraPlate === false) {
        const entries = body.extraPlate === false ? [] : (body.extraPlateEntries as Doc[]);
        out.extras = entries.flatMap((raw) => {
          const e = isObj(raw) ? raw : {};
          const reasons = (isObj(e.extraPlateColorReasons) ? e.extraPlateColorReasons : {}) as Record<string, Record<string, unknown>>;
          const details = (isObj(e.extraPlateDetails) ? e.extraPlateDetails : {}) as Record<string, Record<string, unknown>>;
          return (['front', 'back'] as const).flatMap((s) => {
            const sideColours = ((e[s === 'front' ? 'extraFrontSide' : 'extraBackSide'] as Doc | undefined)?.colors ?? {}) as Record<string, unknown>;
            const inks = ((e[s === 'front' ? 'extraFrontSide' : 'extraBackSide'] as Doc | undefined)?.pantoneInkCodes ?? []) as unknown[];
            return COLOURS.filter((c) => sideColours[c] === true).map((c) => {
              // The old team's Extra Plate Qty per colour (a number typed); other text is the line's detail
              const typed = details[s]?.[c];
              const n = typeof typed === 'number' ? typed : typeof typed === 'string' && /^\s*\d{1,2}\s*$/.test(typed) ? Number(typed) : null;
              const inkIds = c === 'pantone' ? (Array.isArray(inks) ? inks : []).map((x) => inkOf(isObj(x) ? x._id ?? x.id : x)).filter((x): x is string => !!x) : [];
              return {
                date: dayIn(e.entryDate ?? e.createdAt), designerId: designer(e.entryDesignerId) ?? designer(e.entryDesignerName) ?? (typeof e.entryDesignerId === 'string' && e.entryDesignerId ? e.entryDesignerId : null),
                side: s, colour: c, ...(n && n >= 1 ? { qty: n } : {}), ...(inkIds.length ? { inkIds } : {}),
                detail: n === null && typeof typed === 'string' && typed.trim() ? typed : null,
                reason: typeof reasons[s]?.[c] === 'string' ? reasons[s][c] : null,
              };
            });
          });
        });
      }
      break;
    case 'coating_plate':
      if (has(body, 'noOfPlate')) out.plates = Number(body.noOfPlate) || 0;
      if (Array.isArray(body.coatingPlates)) out.coatings = (body.coatingPlates as Doc[]).map((c) => ({ id: c?._id ?? c?.id, plates: c?.noOfPlate ?? c?.plates }));
      if (has(body, 'colorCode')) out.colourCode = typeof body.colorCode === 'string' ? body.colorCode : null;
      if (Array.isArray(body.extras)) {
        out.extras = (body.extras as Doc[]).map((raw) => {
          const e = isObj(raw) ? raw : {};
          return { date: dayIn(e.date), designerId: designer(e.designerId) ?? (typeof e.designerId === 'string' && e.designerId ? e.designerId : null), count: e.count === '' ? null : Number(e.count), reason: typeof e.reason === 'string' ? e.reason : null };
        });
      } else if (has(body, 'extraPlate') || has(body, 'noOfExtraPlates')) {
        const n = Number(body.noOfExtraPlates) || 0;
        // The reasons chosen (Master › Reasons › Extra plate) and the note typed for the one that needs it (owner 2026-11-22:
        // kept whatever the reason is called; only "Other" kept its note, and only when it was the only reason)
        const note = typeof body.otherReason === 'string' && body.otherReason.trim() ? body.otherReason.trim() : null;
        const chosen = typeof body.extraPlateReason === 'string' && body.extraPlateReason.trim() ? body.extraPlateReason.trim() : null;
        const reason = chosen && note ? `${chosen}: ${note}` : chosen ?? note;
        out.extras = truthy(body.extraPlate) && n > 0 ? [{ date: dayIn(body.extraPlateDate), designerId: null, count: n, reason: typeof reason === 'string' ? reason : null }] : [];
      }
      break;
    case 'die_drawing':
      if (has(body, 'reference')) out.reference = typeof body.reference === 'string' ? body.reference : null;
      // The current mode: auto (made from the Job Sheet), new (by hand: manual) or repeat (the die of an earlier job, its reference)
      if (body.mode === 'auto' || body.mode === 'new' || body.mode === 'repeat') out.drawingType = body.mode === 'new' ? 'manual' : body.mode;
      if (body.drawingType === 'auto' || body.drawingType === 'manual') out.drawingType = body.drawingType;
      if (isObj(body.correctionInformation) && Array.isArray(body.correctionInformation.information)) {
        out.revisions = (body.correctionInformation.information as Doc[]).filter(isObj).map((r) => ({
          date: dayIn(r.date), designerId: idIn(r.designerName), revisionNo: Number(r.revisionNo) || 0, reason: typeof r.reason === 'string' && r.reason ? r.reason : null,
          otherReason: typeof r.otherReason === 'string' && r.otherReason ? r.otherReason : null,
        }));
      }
      break;
    case 'foils':
      for (const [s, cap] of [['front', 'Front'], ['back', 'Back']] as const) {
        const sideOut: Record<string, unknown> = {};
        if (has(body, `foils${cap}`)) sideOut.on = truthy(body[`foils${cap}`]);
        const colours = coloursIn(body[`foilsColor${cap}`]);
        if (colours && colours.length) sideOut.colours = colours;
        if (has(body, `foils${cap}Desc`)) sideOut.description = typeof body[`foils${cap}Desc`] === 'string' ? body[`foils${cap}Desc`] : null;
        if (body[`mode${cap}`] === 'new' || body[`mode${cap}`] === 'repeat') sideOut.mode = body[`mode${cap}`];
        if (Object.keys(sideOut).length) out[s] = sideOut;
      }
      if (referenceIn(body) !== undefined) out.reference = referenceIn(body);
      break;
    case 'emboss':
      if (has(body, 'embossDesc')) out.description = typeof body.embossDesc === 'string' ? body.embossDesc : null;
      if (body.mode === 'new' || body.mode === 'repeat') out.mode = body.mode;
      // The kinds chosen (Brand Name, Brail, Picture): a list; the step's rules refuse any other word
      if (Array.isArray(body.embossType)) out.types = body.embossType;
      if (referenceIn(body) !== undefined) out.reference = referenceIn(body);
      break;
  }
  return Object.keys(out).length ? out : undefined;
};

/** Only what changed: a detail sent as it is now is left out (the forms send their whole state back) */
export const changedDetails = (before: StepDetails, sent: Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
  if (!sent) return undefined;
  const now = before as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sent)) {
    const cur = now[k];
    if (isObj(v) && isObj(cur)) {
      const merged = { ...cur, ...v };
      if (JSON.stringify(merged) !== JSON.stringify(cur)) out[k] = v;
    } else if (JSON.stringify(v) !== JSON.stringify(cur)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
};
