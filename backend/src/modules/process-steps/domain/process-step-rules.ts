import { displayWord } from '../../../common/display-words';
import { DomainError } from '../../../core/domain-error';
import { reuseBlockedWhy } from '../../masters/domain/tool-cycle';
import type { PrintSide } from '../../../db/schema/sales';
import type { CoatingPlateLine, DrawingType, ExtraCoatingPlates, ExtraPlate, FoilSide, PlateColour, StepDetails, StepMode } from '../../../db/schema/process-steps';
import { checkRevisions } from '../../artwork/domain/artwork-rules';
import { emailOf, urlOf } from '../../../common/fields';
import { TOOL_KINDS, ToolKind } from '../../masters/domain/production-masters';

/**
 * Process step rules (domain: no database), as the current app's five Process Approval screens have them, with the
 * owner's decisions of 2026-10-30: one document type for the five; the vendor answers on the tracking page (no
 * inbox reading); a link is the token, its expiry and its withdrawal (no device lock); the step is sent only when
 * someone it goes to has an email and the file is given; reusable tools for repeat orders.
 */
export const STEP_KINDS = {
  // Plates are tools too (owner 2026-11-19, the Tool master): a repeat order reuses the plate kept for it
  printing_plate: { label: 'Printing Plate', right: 'printingPlate', perArtwork: false, tool: 'printing_plate', cdrOrPdf: true },
  coating_plate: { label: 'Coating Plate', right: 'coatingPlate', perArtwork: false, tool: 'coating_plate', cdrOrPdf: true },
  die_drawing: { label: 'Die Drawing', right: 'dieDrawing', perArtwork: false, tool: 'offset_die', cdrOrPdf: true },
  foils: { label: 'Foils', right: 'foils', perArtwork: true, tool: 'foils_block', cdrOrPdf: false },
  emboss: { label: 'Emboss', right: 'emboss', perArtwork: true, tool: 'emboss_block', cdrOrPdf: false },
} as const satisfies Record<string, { label: string; right: string; perArtwork: boolean; tool: ToolKind | null; cdrOrPdf: boolean }>;
export type StepKind = keyof typeof STEP_KINDS;

/** Statuses in which a step is finished (it no longer counts as the open step of its sheet, kind and ArtWork) */
export const CLOSED_STATUSES = ['done', 'approved', 'reused', 'cancelled'] as const;
/** Statuses a step may be cancelled from (every open one) */
export const OPEN_STATUSES = ['pending', 'draft', 'sent', 'viewed', 'responded', 'correction_required', 'rejected', 'drawing_approved'] as const;
/**
 * The kinds cancelled only before they are sent (the old team's "Completed or sent Foils records cannot be cancelled"):
 * a block on its way is taken back with the vendor, not by cancelling the step. A Job Sheet cancelled still cancels them
 */
export const CANCEL_BEFORE_SENT: readonly StepKind[] = ['foils', 'emboss'];
/** Statuses before a step is first sent: the team still sets it up (its mode) */
export const NOT_SENT = ['pending', 'draft'] as const;
/**
 * The kinds the team saves as a draft without sending (the current app's Foils and Emboss "Draft" status; owner
 * decision 2026-10-31): status draft until it is sent, reused or cancelled
 */
export const DRAFT_KINDS: readonly StepKind[] = ['foils', 'emboss'];

/** A step kind, in our words or the current app's (printing-plate, dieDrawing …) */
export const stepKindOf = (value: unknown): StepKind => {
  const v = typeof value === 'string' ? value.trim().replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase() : '';
  if (!(v in STEP_KINDS)) throw new DomainError(`The process is one of: ${Object.keys(STEP_KINDS).join(', ')}`, 422);
  return v as StepKind;
};

/** The right of a kind for an action: the current app's own (printingPlate_create, dieDrawing_update, foils_delete …) */
export const stepRight = (kind: StepKind, action: 'create' | 'read' | 'update' | 'delete') => `${STEP_KINDS[kind].right}_${action}`;

/** The rights that read a process step: each kind's own read right (a step is read with its kind's: printingPlate_read …) */
export const STEP_READ_RIGHTS = (Object.keys(STEP_KINDS) as StepKind[]).map((k) => stepRight(k, 'read'));

/** The current app's plate status words, from a step's status (the one display-words map, common/display-words.ts) */
export const plateStatusOf = (status: string): string => displayWord('processStep', status) || status;

/** What an artwork on the sheet asks of the process steps: its SOB's process, and whether a coating of it needs a plate */
export interface RowProcess {
  front: PrintSide;
  back: PrintSide;
  dieCut: boolean;
  emboss: boolean;
  dieCutEmboss: boolean;
  /** A coating on the side needs its own plate (process_options.needs_plate; the current app: "Drip Off") */
  plateCoating: { front: boolean; back: boolean };
  /** The coatings (either side) that need their own plate, by name */
  plateCoatings?: { id: string; name: string }[];
}

const printsAny = (s: PrintSide) => Object.values(s.colors).some(Boolean);

/**
 * Does this artwork need a step of this kind: a printing plate when it prints any colour; a coating plate when a
 * coating of it needs a plate; a die drawing when it is die cut (also with emboss); foils when a side has foils;
 * emboss when it is embossed (also with die cut)
 */
export const needs = (kind: StepKind, r: RowProcess): boolean => {
  switch (kind) {
    case 'printing_plate': return printsAny(r.front) || printsAny(r.back);
    case 'coating_plate': return r.plateCoating.front || r.plateCoating.back;
    case 'die_drawing': return r.dieCut || r.dieCutEmboss;
    case 'foils': return r.front.foils || r.back.foils;
    case 'emboss': return r.emboss || r.dieCutEmboss;
  }
};

/** Why a sheet needs no step of this kind (the refusal when none of its artworks needs one) */
export const needsNone = (kind: StepKind, sheet: string): string => ({
  printing_plate: `No artwork on ${sheet} prints a colour: it needs no printing plate`,
  coating_plate: `No artwork on ${sheet} has a coating that needs its own plate (as Drip Off)`,
  die_drawing: `No artwork on ${sheet} is die cut: it needs no die drawing`,
  foils: `No artwork on ${sheet} has foils`,
  emboss: `No artwork on ${sheet} is embossed`,
})[kind];

export interface SideColours { c: boolean; m: boolean; y: boolean; k: boolean; pantoneInkIds: string[] }
const sideOf = (sides: PrintSide[]): SideColours => ({
  c: sides.some((s) => s.colors.c), m: sides.some((s) => s.colors.m), y: sides.some((s) => s.colors.y), k: sides.some((s) => s.colors.k),
  pantoneInkIds: [...new Set(sides.flatMap((s) => s.pantoneInkIds))],
});

/** The colours printed on each side of the sheet: any artwork's, every Pantone ink once (the current app's aggregation) */
export const sidesOf = (rows: Pick<RowProcess, 'front' | 'back'>[]) => ({ front: sideOf(rows.map((r) => r.front)), back: sideOf(rows.map((r) => r.back)) });

/** One plate per process colour printed and per Pantone ink */
export const platesOf = (s: SideColours): number => [s.c, s.m, s.y, s.k].filter(Boolean).length + s.pantoneInkIds.length;

export const MODES = ['new', 'repeat'] as const;
/** A foils side's or an emboss step's mode: new (a block is made) or repeat (one made before is reused) */
export const modeOf = (value: unknown, what: string): StepMode => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!(MODES as readonly string[]).includes(v)) throw new DomainError(`${what} is new or repeat`, 422);
  return v as StepMode;
};

/**
 * An emboss step's kinds (what is embossed: Brand Name, Brail …), each once, in the master's order, the master's
 * spelling: Master › Process Options › Emboss type (owner 2026-11-21; Het's 2026-11-21 list was typed); none is allowed
 * (a step made from a Job Sheet has none yet). `allowed`: the active names, with those the step already has
 */
export const embossTypesOf = (value: unknown, allowed: readonly string[]): string[] => {
  const list = Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
  const picked = list.map((v) => String(v).trim().toLowerCase()).filter(Boolean);
  const unknown = picked.find((v) => !allowed.some((a) => a.toLowerCase() === v));
  if (unknown) throw new DomainError(allowed.length ? `The emboss type is one of: ${allowed.join(', ')}` : 'Add the emboss types in Master › Process Options › Emboss type first', 422);
  return allowed.filter((t) => picked.includes(t.toLowerCase()));
};

export const DRAWING_TYPES = ['auto', 'manual', 'repeat'] as const;
/**
 * A die drawing's type: auto or manual (new), as the current app's die drawing (auto when made from the Job Sheet), or
 * repeat: the die of an earlier job is used again (its reference), nothing is drawn or sent
 */
export const drawingTypeOf = (value: unknown): DrawingType => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!(DRAWING_TYPES as readonly string[]).includes(v)) throw new DomainError('The die drawing\'s type is auto, manual or repeat', 422);
  return v as DrawingType;
};

/**
 * A new step's own details: the plate counts from the sheet's colours, a coating plate per side that needs one, the foils
 * of the SOB; a die drawing auto unless said; foils sides and emboss new (a reused tool makes them repeat)
 */
export const defaultDetails = (kind: StepKind, rows: RowProcess[], options: { drawingType?: DrawingType; coatingPlates?: Record<string, number>; coatingId?: string } = {}): StepDetails => {
  switch (kind) {
    case 'printing_plate': {
      const s = sidesOf(rows);
      return { kind, frontPlates: platesOf(s.front), backPlates: platesOf(s.back), extras: [] };
    }
    case 'coating_plate': {
      // One line per coating that needs a plate (the old team's Drip Off / UV Matte plates): the plates asked (1-9), else 1
      const seen = new Map<string, string>();
      // A step per coating (0329): only its own coating
      for (const r of rows) for (const c of r.plateCoatings ?? []) if (!options.coatingId || c.id === options.coatingId) seen.set(c.id, c.name);
      const coatings = [...seen].map(([id, name]) => ({ id, name, plates: options.coatingPlates?.[id] ?? 1 }));
      const bySide = (rows.some((r) => r.plateCoating.front) ? 1 : 0) + (rows.some((r) => r.plateCoating.back) ? 1 : 0);
      return { kind, plates: coatings.length ? coatings.reduce((t, c) => t + c.plates, 0) : bySide, colourCode: null, extras: [], coatings };
    }
    case 'die_drawing':
      return { kind, reference: null, revisions: [], drawingType: options.drawingType ?? 'auto' };
    case 'foils': {
      const side = (s: PrintSide): FoilSide => ({ on: s.foils, colours: [...s.foilsDetails], description: null, mode: 'new' });
      return { kind, front: side(rows[0].front), back: side(rows[0].back) };
    }
    case 'emboss':
      return { kind, description: null, mode: 'new' };
  }
};

/** A step's details with what a step saved before the modes and the die drawing's type existed lacks: new, auto */
export const normalDetails = (d: StepDetails): StepDetails => {
  switch (d.kind) {
    case 'die_drawing': return { ...d, drawingType: d.drawingType ?? 'auto' };
    case 'foils': return { ...d, front: { ...d.front, mode: d.front.mode ?? 'new' }, back: { ...d.back, mode: d.back.mode ?? 'new' } };
    case 'emboss': return { ...d, mode: d.mode ?? 'new' };
    default: return d;
  }
};

/** The modes a step has (foils: each side's; emboss: its own; other kinds none), to compare an edit */
export const modesOf = (d: StepDetails): string => (d.kind === 'foils' ? `${d.front.mode}/${d.back.mode}` : d.kind === 'emboss' ? d.mode : '');

/**
 * The step reuses a block made before: every foils side with foils is repeat (a side made new still needs its block
 * made), an emboss step repeat
 */
export const isRepeat = (d: StepDetails): boolean => {
  if (d.kind === 'die_drawing') return d.drawingType === 'repeat';
  if (d.kind === 'foils') {
    const on = [d.front, d.back].filter((s) => s.on);
    return on.length > 0 && on.every((s) => s.mode === 'repeat');
  }
  return d.kind === 'emboss' && d.mode === 'repeat';
};

/** The details in a mode: a tool reused makes the step repeat (each foils side with foils), a new one after all new */
export const withMode = (d: StepDetails, mode: StepMode): StepDetails => {
  if (d.kind === 'foils') return { ...d, front: { ...d.front, mode: d.front.on ? mode : 'new' }, back: { ...d.back, mode: d.back.on ? mode : 'new' } };
  if (d.kind === 'emboss') return { ...d, mode };
  return d;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLOURS: PlateColour[] = ['c', 'm', 'y', 'k', 'pantone'];

const text = (value: unknown, what: string, max: number): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new DomainError(`${what} must be text`, 422);
  const t = value.trim();
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};
const count = (value: unknown, what: string, min = 0): number => {
  if (!(typeof value === 'number' && Number.isInteger(value) && value >= min && value <= 99)) throw new DomainError(`${what} is a whole number from ${min} to 99`, 422);
  return value;
};
const dateOf = (value: unknown, what: string): string => {
  const d = typeof value === 'string' ? value.trim() : '';
  if (!DATE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new DomainError(`${what}: the date is a date like 2026-10-30`, 422);
  return d;
};
const designerOf = (value: unknown, what: string): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !UUID.test(value)) throw new DomainError(`${what}: not a valid designer id`, 422);
  return value.toLowerCase();
};
const list = (value: unknown, what: string, max: number): unknown[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new DomainError(`${what} are a list`, 422);
  if (value.length > max) throw new DomainError(`At most ${max} ${what.toLowerCase()}`, 422);
  return value;
};

/** Extra printing plates: each on a side, for a colour, with why (the current app's per-colour reasons) */
const extraPlatesOf = (value: unknown): ExtraPlate[] => list(value, 'Extra plates', 100).map((raw, i) => {
  const e = (raw ?? {}) as Record<string, unknown>;
  const at = `Extra plate ${i + 1}`;
  if (e.side !== 'front' && e.side !== 'back') throw new DomainError(`${at}: the side is front or back`, 422);
  if (!COLOURS.includes(e.colour as PlateColour)) throw new DomainError(`${at}: the colour is one of ${COLOURS.join(', ')}`, 422);
  const reason = text(e.reason, `${at}: the reason`, 500);
  if (!reason) throw new DomainError(`${at}: say why it is needed (the reason)`, 422);
  const inkIds = e.colour === 'pantone' ? list(e.inkIds, `${at}: the Pantone inks`, 20).map((x) => {
    if (typeof x !== 'string' || !UUID.test(x)) throw new DomainError(`${at}: not a valid Pantone ink id`, 422);
    return x.toLowerCase();
  }) : [];
  const qty = e.qty === undefined || e.qty === null ? undefined : count(e.qty, `${at}: the plates`, 1);
  return {
    date: dateOf(e.date, at), designerId: designerOf(e.designerId, at), side: e.side, colour: e.colour as PlateColour,
    ...(qty !== undefined ? { qty } : {}), ...(inkIds.length ? { inkIds: [...new Set(inkIds)] } : {}),
    detail: text(e.detail, `${at}: the detail`, 200), reason,
  };
});

/**
 * The extra plates a line makes (the old team's Extra Plate Qty): its typed quantity; a Pantone line one per ink chosen;
 * else 1. A line moved from the current app keeps its quantity as its detail ("2")
 */
export const extraPlatesIn = (e: Pick<ExtraPlate, 'colour' | 'qty' | 'inkIds' | 'detail'>): number => {
  if (e.qty) return e.qty;
  if (e.colour === 'pantone' && e.inkIds?.length) return e.inkIds.length;
  const typed = Number(String(e.detail ?? '').trim());
  return Number.isInteger(typed) && typed >= 1 && typed <= 99 ? typed : 1;
};
/** A printing plate step's extra plates, every line's */
export const extraPlatesOfStep = (extras: ExtraPlate[]): number => extras.reduce((t, e) => t + extraPlatesIn(e), 0);

/** Plates per coating of a Coating Plate step, 1-9 each (the old team's popup): each one of the step's own coatings */
export const PLATES_PER_COATING_MAX = 9;
export const platesForCoating = (value: unknown, name: string): number => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!(typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= PLATES_PER_COATING_MAX)) throw new DomainError(`${name}: the plates are a whole number from 1 to ${PLATES_PER_COATING_MAX}`, 422);
  return n;
};
const coatingLinesOf = (value: unknown, before: CoatingPlateLine[]): CoatingPlateLine[] => {
  const asked = list(value, 'Coatings', 50) as Record<string, unknown>[];
  return before.map((c) => {
    // By its id (or the screens' 24-hex id of it)
    const mine = asked.find((a) => {
      const key = String(a?.id ?? a?._id ?? '').toLowerCase().replace(/-/g, '');
      return key.length >= 24 && c.id.replace(/-/g, '').startsWith(key);
    });
    return mine ? { ...c, plates: platesForCoating(mine.plates, c.name) } : c;
  });
};

const extraCoatingOf = (value: unknown): ExtraCoatingPlates[] => list(value, 'Extra plates', 100).map((raw, i) => {
  const e = (raw ?? {}) as Record<string, unknown>;
  const at = `Extra coating plates ${i + 1}`;
  const reason = text(e.reason, `${at}: the reason`, 500);
  if (!reason) throw new DomainError(`${at}: say why they are needed (the reason)`, 422);
  return { date: dateOf(e.date, at), designerId: designerOf(e.designerId, at), count: count(e.count, `${at}: the count`, 1), reason };
});

const foilSideOf = (value: unknown, before: FoilSide, side: string): FoilSide => {
  if (value === undefined) return before;
  const s = (value ?? {}) as Record<string, unknown>;
  const on = s.on === undefined ? before.on : s.on;
  if (typeof on !== 'boolean') throw new DomainError(`The ${side} foils: on is true or false`, 422);
  const colours = s.colours === undefined ? before.colours : list(s.colours, `The ${side} foil colours`, 20).map((c, i) => {
    const t = text(c, `The ${side} foil colour ${i + 1}`, 50);
    if (!t) throw new DomainError(`The ${side} foil colour ${i + 1} is empty`, 422);
    return t;
  });
  if (on && !colours.length) throw new DomainError(`The ${side} side has foils: say which (its colours)`, 422);
  // A side without foils has no block to make or reuse: its mode is new
  const mode = s.mode === undefined ? before.mode : modeOf(s.mode, `The ${side} foils mode`);
  if (!on && s.mode !== undefined && mode === 'repeat') throw new DomainError(`The ${side} side has no foils: only a side with foils is new or repeat`, 422);
  return {
    on, colours: on ? [...new Set(colours)] : [], description: s.description === undefined ? before.description : text(s.description, `The ${side} foils description`, 500),
    mode: on ? mode : 'new',
  };
};

/** A step's own details edited: only what its kind has, checked; what is not given stays */
export const checkDetails = (before: StepDetails, input: Record<string, unknown>, embossTypes: readonly string[] = []): StepDetails => {
  const has = (k: string) => input[k] !== undefined;
  switch (before.kind) {
    case 'printing_plate':
      return {
        kind: before.kind,
        frontPlates: has('frontPlates') ? count(input.frontPlates, 'The front plates') : before.frontPlates,
        backPlates: has('backPlates') ? count(input.backPlates, 'The back plates') : before.backPlates,
        extras: has('extras') ? extraPlatesOf(input.extras) : before.extras,
      };
    case 'coating_plate': {
      // A coating's plates edited (1-9 each): the step's plates are their sum
      const coatings = has('coatings') ? coatingLinesOf(input.coatings, before.coatings ?? []) : before.coatings;
      const plates = has('coatings') && coatings?.length ? coatings.reduce((t, c) => t + c.plates, 0) : has('plates') ? count(input.plates, 'The coating plates') : before.plates;
      return {
        kind: before.kind,
        plates,
        ...(coatings ? { coatings } : {}),
        colourCode: has('colourCode') ? text(input.colourCode, 'The colour code', 50) : before.colourCode,
        extras: has('extras') ? extraCoatingOf(input.extras) : before.extras,
      };
    }
    case 'die_drawing': {
      const d = {
        kind: before.kind,
        reference: has('reference') ? text(input.reference, 'The reference', 100) : before.reference,
        revisions: has('revisions') ? checkRevisions(input.revisions) : before.revisions,
        drawingType: has('drawingType') ? drawingTypeOf(input.drawingType) : before.drawingType,
      };
      // A repeat names the earlier job whose die is used (the old team's Reference)
      if (d.drawingType === 'repeat' && before.drawingType !== 'repeat' && !d.reference) throw new DomainError('A repeat die drawing names the earlier job its die is from (the reference)', 422);
      return d;
    }
    case 'foils': {
      const d = {
        kind: before.kind, front: foilSideOf(input.front, before.front, 'front'), back: foilSideOf(input.back, before.back, 'back'),
        ...(has('reference') ? { reference: text(input.reference, 'The reference', 100) } : before.reference !== undefined ? { reference: before.reference } : {}),
      };
      if (!d.front.on && !d.back.on) throw new DomainError('A foils step has foils on the front, the back or both', 422);
      return d;
    }
    case 'emboss':
      return {
        kind: before.kind, description: has('description') ? text(input.description, 'The description', 500) : before.description,
        mode: has('mode') ? modeOf(input.mode, 'The emboss mode') : before.mode,
        // The kinds are kept only once chosen (a step made from a Job Sheet has none: its details are as they were)
        ...(has('types') ? { types: embossTypesOf(input.types, [...embossTypes, ...(before.types ?? []).filter((t) => !embossTypes.some((a) => a.toLowerCase() === t.toLowerCase()))]) } : before.types ? { types: before.types } : {}),
        ...(has('reference') ? { reference: text(input.reference, 'The reference', 100) } : before.reference !== undefined ? { reference: before.reference } : {}),
      };
  }
};

/** Typed emails: a list, or one text with several (comma, semicolon or space between), each checked, each once */
export const emailsOf = (value: unknown): string[] => {
  if (value === undefined || value === null || value === '') return [];
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\s]+/) : null;
  if (!parts) throw new DomainError('The manual emails are a list of emails', 422);
  return [...new Set(parts.map((p, i) => emailOf(typeof p === 'string' ? p : String(p), `manual email ${i + 1}`)).filter((e): e is string => !!e))];
};

export const MAX_RECIPIENTS = 10;
export type RecipientKind = 'vendor' | 'manual';

/**
 * Who a step goes to: the vendor (a supplier with the tooling role, its email) and / or typed emails, as ticked
 * (the current app's sendToVendor / sendToManual). Every one ticked must have an email. None ticked: sent with no
 * email and no reply link, the vendor told by phone or WhatsApp (owner 2026-12-25: the plate page has no "Goes to";
 * it ticks the vendor only when the vendor has an email)
 */
export const recipientsOf = (f: { sendToVendor: boolean; vendor: { name: string; email: string | null } | null; sendToManual: boolean; manualEmails: string[] }) => {
  if (!f.sendToVendor && !f.sendToManual && !f.vendor) throw new DomainError('Choose the vendor (a supplier with the tooling role)', 422);
  const out: { email: string; kind: RecipientKind }[] = [];
  if (f.sendToVendor) {
    if (!f.vendor) throw new DomainError('Choose the vendor (a supplier with the tooling role)', 422);
    if (!f.vendor.email) throw new DomainError(`${f.vendor.name} has no email: add it on the supplier, or send to a manual email instead`, 422);
    out.push({ email: f.vendor.email.toLowerCase(), kind: 'vendor' });
  }
  if (f.sendToManual) {
    if (!f.manualEmails.length) throw new DomainError('Give the manual email (or untick it)', 422);
    for (const e of f.manualEmails) if (!out.some((r) => r.email === e)) out.push({ email: e, kind: 'manual' });
  }
  if (out.length > MAX_RECIPIENTS) throw new DomainError(`At most ${MAX_RECIPIENTS} recipients`, 422);
  return out;
};

const CDR_PDF = /\.(cdr|pdf)$/i;
const DRIVE_FILE = /^https?:\/\/(drive|docs)\.google\.com\//i;

/**
 * The file sent: a web address. A plate's or die drawing's is a CDR or PDF file: its address ends in .cdr / .pdf,
 * or it is a Google Drive link with the file's name given (the platform never opens the link to read it; the
 * current app read the Drive page's title, and let the file pass when it could not)
 */
export const checkFile = (kind: StepKind, url: unknown, fileName: unknown) => {
  const fileUrl = urlOf(url, 'The file link');
  if (!fileUrl) throw new DomainError('Give the file: its Google Drive link', 422);
  const name = text(fileName, 'The file name', 200);
  if (!STEP_KINDS[kind].cdrOrPdf) return { fileUrl, fileName: name };
  const what = `A ${STEP_KINDS[kind].label.toLowerCase()} file is a CDR (.cdr) or PDF (.pdf)`;
  if (name) {
    if (!CDR_PDF.test(name)) throw new DomainError(`${what}: ${name} is not one`, 422);
    return { fileUrl, fileName: name };
  }
  let path = '';
  try {
    path = decodeURIComponent(new URL(fileUrl).pathname);
  } catch {
    path = new URL(fileUrl).pathname;
  }
  if (CDR_PDF.test(path)) return { fileUrl, fileName: null };
  throw new DomainError(DRIVE_FILE.test(fileUrl) ? `${what}: give the file's name with its Google Drive link` : `${what}: link to one`, 422);
};

export const ANSWERS = ['ready', 'needs_change'] as const;
export type Answer = (typeof ANSWERS)[number];

/** The vendor's answer: it is ready, or it needs a change */
export const answerOf = (value: unknown): Answer => {
  const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  if (['ready', 'done'].includes(v)) return 'ready';
  if (['needs_change', 'need_change', 'needs_changes', 'change'].includes(v)) return 'needs_change';
  throw new DomainError('The answer is ready or needs change', 422);
};

export const MAX_RESPONSES = 20;

/** The vendor's response: an answer, a message (what is ready, or what has to change), one attachment link */
export const checkResponse = (input: { answer?: unknown; message?: unknown; attachmentUrl?: unknown }) => {
  const answer = answerOf(input.answer);
  const message = text(input.message, 'The message', 2000);
  if (!message) throw new DomainError('Write a message: what is ready, or what has to change', 422);
  return { answer, message, attachmentUrl: urlOf(input.attachmentUrl, 'The attachment') };
};

/** Why the vendor may not respond now (null: they may): only while the step waits for them */
export const whyNotRespond = (status: string, label: string): string | null => {
  if (['sent', 'viewed', 'responded'].includes(status)) return null;
  if (status === 'correction_required') return `The designer asked for corrections on ${label}: the corrected request comes with a new link`;
  if (status === 'rejected') return `${label} was rejected: a new request comes with a new link`;
  if (status === 'done' || status === 'approved') return `${label} is ${status}: no more responses`;
  if (status === 'drawing_approved') return `${label} is approved: no more responses`;
  return 'This link is no longer active';
};

export const REVIEW_DECISIONS = ['approved', 'correction_required', 'rejected'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];
/** The lifecycle action of each designer decision */
export const REVIEW_ACTION: Record<ReviewDecision, string> = { approved: 'approve', correction_required: 'request_correction', rejected: 'reject' };

/** The designer's decision on a die drawing, in the current app's words (Approved, Need Corrections, Rejected) or ours */
export const reviewOf = (value: unknown): ReviewDecision => {
  const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  if (['approve', 'approved'].includes(v)) return 'approved';
  if (['need_corrections', 'needs_corrections', 'need_correction', 'needs_correction', 'correction', 'correction_required', 'request_correction'].includes(v)) return 'correction_required';
  if (['reject', 'rejected'].includes(v)) return 'rejected';
  throw new DomainError('The designer\'s action is Approved, Need Corrections or Rejected', 422);
};

/** What the kind allows of an action (the one lifecycle serves the five kinds): refused, saying why */
export const assertKindAllows = (kind: StepKind, action: 'review' | 'tool', label: string) => {
  if (action === 'review' && kind !== 'die_drawing') throw new DomainError(`Only a die drawing is approved by the designer: mark ${label} done instead`, 422);
  const def: { label: string; tool: ToolKind | null } = STEP_KINDS[kind];
  if (action === 'tool' && !def.tool) throw new DomainError(`A ${def.label.toLowerCase()} has no reusable tool (${label})`, 422);
};

export interface ToolCandidate { id: string; code: string; productId: string | null; artworkNumber: string | null; ups: number | null; condition?: string }
export interface ReuseRow { productId: string; productName: string; designNumber: string | null; repeat: boolean }

/** A tool made for this row: its product, or its design number */
const fits = (t: ToolCandidate, r: ReuseRow) => t.productId === r.productId || (!!t.artworkNumber && !!r.designNumber && t.artworkNumber.toLowerCase() === r.designNumber.toLowerCase());

/**
 * The tool a repeat order's step reuses: when every order of it is a repeat, the newest active tool of the kind made
 * for every one of them (its product, or its design number), whose UPS (when known) is what the step prints at a time.
 * Otherwise none, and why (null: not a repeat order, nothing to say)
 */
export const reusableTool = (kind: ToolKind, candidates: ToolCandidate[], rows: ReuseRow[], ups: number): { tool: ToolCandidate | null; why: string | null } => {
  if (!rows.length || rows.some((r) => !r.repeat)) return { tool: null, why: null };
  const label = TOOL_KINDS[kind].label.toLowerCase();
  const made = candidates.filter((t) => rows.every((r) => fits(t, r)));
  const products = [...new Set(rows.map((r) => r.productName))].join(', ');
  if (!made.length) return { tool: null, why: `Repeat order, but no active ${label} is made for ${products} yet: a new one is needed` };
  const atUps = made.filter((t) => t.ups === null || t.ups === ups);
  if (!atUps.length) return { tool: null, why: `Repeat order, but ${made[0].code} has ${made[0].ups} UPS and this prints ${ups}: a new ${label} is needed` };
  // The tool cycle (0330): a damaged tool is blocked until repaired and inspected again
  const tool = atUps.find((t) => !reuseBlockedWhy(t.code, t.condition ?? 'ready'));
  if (!tool) return { tool: null, why: `Repeat order, but ${reuseBlockedWhy(atUps[0].code, atUps[0].condition ?? 'ready')}` };
  return { tool, why: null };
};

/**
 * The block a foils or emboss step the team set to repeat would reuse (owner decision 2026-10-31: repeat is the tool
 * made before being reused, when one exists): the newest active one of its kind made for every one of its products (or
 * design numbers) at its UPS, as a repeat order's; otherwise none, and why. A hint to choose it (reuse); nothing changes
 */
export const toolForRepeat = (kind: ToolKind, candidates: ToolCandidate[], rows: ReuseRow[], ups: number): { tool: ToolCandidate | null; why: string | null } => {
  const { tool, why } = reusableTool(kind, candidates, rows.map((r) => ({ ...r, repeat: true })), ups);
  if (tool || !why) return { tool, why };
  const label = TOOL_KINDS[kind].label.toLowerCase();
  const products = [...new Set(rows.map((r) => r.productName))].join(', ');
  const made = candidates.find((t) => rows.every((r) => fits(t, r)));
  return {
    tool: null,
    why: made
      ? `${made.code} has ${made.ups} UPS and this prints ${ups}: register the ${label} at ${ups} UPS, or set the mode to new`
      : `No active ${label} is registered for ${products}: register the one made before (tool master), or set the mode to new`,
  };
};

/** A step's details as the vendor's page shows them: who of ours made each extra plate or revision stays ours */
export const vendorDetails = (d: StepDetails): StepDetails => {
  switch (d.kind) {
    case 'printing_plate': return { ...d, extras: d.extras.map((e) => ({ ...e, designerId: null })) };
    case 'coating_plate': return { ...d, extras: d.extras.map((e) => ({ ...e, designerId: null })) };
    case 'die_drawing': return { ...d, revisions: d.revisions.map((r) => ({ ...r, designerId: null })) };
    default: return d;
  }
};

/** The designers named in a step's details (extra plates, die drawing revisions), to check they are users */
export const designersIn = (d: StepDetails): (string | null)[] => {
  if (d.kind === 'printing_plate' || d.kind === 'coating_plate') return d.extras.map((e) => e.designerId);
  if (d.kind === 'die_drawing') return d.revisions.map((r) => r.designerId);
  return [];
};

/** Each kind's report download in the current app (reports/domain/export-columns.ts) */
export const EXPORT_SHEET_OF_KIND = { printing_plate: 'printingPlate', coating_plate: 'coatingPlate', die_drawing: 'dieDrawing', foils: 'foils', emboss: 'emboss' } as const satisfies Record<StepKind, string>;

// ---------------------------------------------------------------------------------------------------------------
// QC after Received and our stock at the vendor (owner 2026-12-26)

/** What our stock of each kind at a tooling vendor is: the blanks its pieces are made of */
export const VENDOR_STOCK = {
  printing_plate: { label: 'Blank printing plates', piece: 'plate' },
  coating_plate: { label: 'Blank coating plates', piece: 'plate' },
  die_drawing: { label: 'Die boards', piece: 'die' },
  foils: { label: 'Foil block blanks', piece: 'block' },
  emboss: { label: 'Emboss block blanks', piece: 'block' },
} as const satisfies Record<StepKind, { label: string; piece: string }>;

/** Which stock of ours at a vendor, checked */
export const vendorStockKindOf = (v: unknown): StepKind => {
  if (typeof v !== 'string' || !Object.hasOwn(VENDOR_STOCK, v)) throw new DomainError(`Choose what it is: ${Object.values(VENDOR_STOCK).map((k) => k.label.toLowerCase()).join(', ')}`, 422);
  return v as StepKind;
};

export const QC_FAULTS = { vendor: 'The vendor\'s mistake', ours: 'Our mistake' } as const;
export type QcFault = keyof typeof QC_FAULTS;

/**
 * The pieces a step has the vendor make: a printing plate's front and back plates, a coating plate's plates, one die,
 * a foils block for each side it is on, one emboss block. Extra plates are counted on their own (extraPiecesOf)
 */
export const piecesOf = (d: StepDetails): number => {
  switch (d.kind) {
    case 'printing_plate': return Math.max(0, Number(d.frontPlates) || 0) + Math.max(0, Number(d.backPlates) || 0);
    case 'coating_plate': return Math.max(0, Number(d.plates) || 0);
    case 'foils': return Math.max(1, (d.front?.on ? 1 : 0) + (d.back?.on ? 1 : 0));
    default: return 1;
  }
};

/**
 * Extra plates made out of our stock: every extra line except one the vendor got wrong (its reason VENDOR_MISTAKE: the
 * vendor makes it again from its own), and one asked before ours were there (`oursThen`: whether they were, on its day)
 */
export const extraPiecesOf = (d: StepDetails, oursThen: (day: string | null) => boolean = () => true): number => {
  const ours = (e: { reason?: string | null; date?: string | null }) => !/^vendor[_ ]mistake\b/i.test(String(e.reason ?? '').trim()) && oursThen(e.date ?? null);
  if (d.kind === 'printing_plate') return (d.extras ?? []).filter(ours).reduce((t, e) => t + Math.max(1, Number(e.qty) || 1), 0);
  if (d.kind === 'coating_plate') return (d.extras ?? []).filter(ours).reduce((t, e) => t + Math.max(0, Number(e.count) || 0), 0);
  return 0;
};

/** A QC's figures, checked: the pieces passed and rejected add up; a rejection says whose mistake and why */
export const qcOf = (pieces: number, input: { passed?: unknown; rejected?: unknown; fault?: unknown; note?: unknown }) => {
  const whole = (v: unknown, what: string) => {
    const n = v === undefined || v === null || v === '' ? 0 : Number(v);
    if (!Number.isInteger(n) || n < 0) throw new DomainError(`${what} is a whole number, 0 or more`, 422);
    return n;
  };
  const rejected = whole(input.rejected, 'Rejected');
  const passed = input.passed === undefined || input.passed === null || input.passed === '' ? pieces - rejected : whole(input.passed, 'Passed');
  if (passed + rejected !== pieces) throw new DomainError(`Passed and rejected add up to the ${pieces} piece${pieces === 1 ? '' : 's'} received (${passed} + ${rejected})`, 422);
  const note = typeof input.note === 'string' ? input.note.trim() || null : null;
  if (note && note.length > 500) throw new DomainError('The note is at most 500 characters', 422);
  if (!rejected) return { passed, rejected, fault: null, note };
  if (input.fault !== 'vendor' && input.fault !== 'ours') throw new DomainError('Whose mistake is it: the vendor\'s (it remakes from its own) or ours (the remake uses our stock at the vendor)?', 422);
  if (!note || note.length < 5) throw new DomainError('What is wrong with the rejected pieces? Say it (at least 5 characters)', 422);
  return { passed, rejected, fault: input.fault as QcFault, note };
};

/**
 * Where a step stands on the one flow of the five kinds (owner 2026-12-26): 1 Details (not sent), 2 Sent (with the
 * vendor, a remake too), 3 Received (to check: QC), 6 every step done (Ready; a tool reused, a step received before QC
 * came); 0 cancelled. A die drawing stays Sent through the vendor's answer and the designer's decision (drawing_approved:
 * the die itself is still to come); approved is a die finished before its Received and QC came
 */
export const stageOf = (status: string, qcState: string | null): number => {
  if (status === 'cancelled') return 0;
  if (status === 'pending' || status === 'draft') return 1;
  if (status === 'done') return qcState === 'waiting' ? 3 : 6;
  if (status === 'approved' || status === 'reused') return 6;
  return 2;
};
