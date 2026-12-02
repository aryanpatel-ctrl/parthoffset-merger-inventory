import { DomainError } from '../../../core/domain-error';

/**
 * Rules of the production masters (domain: no database): supplier roles, machines' measures and the kinds of
 * reusable tools, each kind under the current app's own rights (offsetDie_*, embossBlock_*, foilsBlock_*).
 */

/** What a supplier is asked for: material (RFQs and POs), tooling (plates, dies and blocks of the process steps), job work (operations done at its works: owner 2026-11-02, lamination, foil stamping, die-cut) */
export const SUPPLIER_ROLES = ['material', 'tooling', 'job_work'] as const;
export type SupplierRole = (typeof SUPPLIER_ROLES)[number];

/** A supplier's roles: at least one, each once, in the order of the list (none given: material, as every supplier before) */
export const rolesOf = (value: unknown): SupplierRole[] => {
  if (value === undefined || value === null) return ['material'];
  if (!Array.isArray(value)) throw new DomainError(`A supplier's roles are a list of: ${SUPPLIER_ROLES.join(', ')}`, 422);
  const list = value.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v));
  const wrong = list.find((v) => !(SUPPLIER_ROLES as readonly unknown[]).includes(v));
  if (wrong !== undefined) throw new DomainError(`A supplier's role is one of: ${SUPPLIER_ROLES.join(', ')} (not ${String(wrong)})`, 422);
  if (!list.length) throw new DomainError(`A supplier needs at least one role: ${SUPPLIER_ROLES.join(', ')}`, 422);
  return SUPPLIER_ROLES.filter((r) => list.includes(r));
};

/**
 * The kinds of tool (owner 2026-11-19, the Tool master: die, plate, emboss block …): the plates came with Production
 * Planning (a process needs its tools); each kind under the rights of the screens that already had it
 */
export const TOOL_KINDS = {
  printing_plate: { label: 'Printing Plate', right: 'printingPlate' },
  coating_plate: { label: 'Coating Plate', right: 'coatingPlate' },
  offset_die: { label: 'Offset Die', right: 'offsetDie' },
  emboss_block: { label: 'Emboss Block', right: 'embossBlock' },
  foils_block: { label: 'Foils Block', right: 'foilsBlock' },
  // Spot UV's film (owner 2026-11-26): kept like a die, under the Tool master's own rights (no screen had it before)
  spot_uv_film: { label: 'Spot UV Film', right: 'machine' },
} as const;
export type ToolKind = keyof typeof TOOL_KINDS;

/** Every tool kind's read right (printingPlate_read … foilsBlock_read), and the Tools page's (machine_read): the readers of tools */
export const TOOL_READ_RIGHTS: string[] = [...new Set([...Object.values(TOOL_KINDS).map((k) => `${k.right}_read`), 'machine_read'])];

/** A tool kind, in our words or the current app's (offsetDie, emboss-block …) */
export const toolKindOf = (value: unknown): ToolKind => {
  const v = typeof value === 'string' ? value.trim().replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase() : '';
  if (!(v in TOOL_KINDS)) throw new DomainError(`The tool kind is one of: ${Object.keys(TOOL_KINDS).join(', ')}`, 422);
  return v as ToolKind;
};

const MAX_MM = 10000;

/** A measure in mm (a number, or digits as text as the current app kept them): more than 0 (0 allowed when `zero`), at most 10 m, two decimals */
export const mmOf = (value: unknown, what: string, zero = false): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(n) || (zero ? n < 0 : n <= 0)) throw new DomainError(`${what} is a number of mm, ${zero ? '0 or more' : 'more than 0'}`, 422);
  if (n > MAX_MM) throw new DomainError(`${what} is at most ${MAX_MM} mm`, 422);
  if (Math.round(n * 100) !== n * 100) throw new DomainError(`${what} has at most two decimals`, 422);
  return n;
};

/** A plate size: length and width together, or neither */
export const plateSizeOf = (length: unknown, width: unknown) => {
  const l = mmOf(length, 'The plate length');
  const w = mmOf(width, 'The plate width');
  if ((l === null) !== (w === null)) throw new DomainError('Give the plate size as length and width, both', 422);
  return { plateLengthMm: l, plateWidthMm: w };
};

/**
 * A machine's work-centre figures (owner 2026-11-02: speed per hour, minutes, rupees per hour, sheet sizes in inches).
 * The current app's form kept them as text, so a figure is a number or the text people typed with its unit
 * ("8,000 sheets/hr", "30 min", "₹1,500", '28"', "28.00 (711.20 mm)"); anything else is refused (the data move keeps
 * it as typed instead)
 */
export const SPEED_UNITS = ['sheets', 'pieces'] as const;
export type SpeedUnit = (typeof SPEED_UNITS)[number];

const figureIn = (value: unknown, prefix: string, suffix: string): number => {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return Number.NaN;
  const m = new RegExp(`^\\s*(?:${prefix})?\\s*([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*(?:${suffix})?\\s*$`, 'i').exec(value);
  return m && !/,,|,$/.test(m[1]) ? Number(m[1].replace(/,/g, '')) : Number.NaN;
};
const blank = (value: unknown) => value === null || value === undefined || (typeof value === 'string' && !value.trim());
const twoDecimals = (n: number) => Math.round(n * 100) === n * 100;
const PER_HOUR = '(?:/|per)\\s*(?:hr|hour|h)';

/** Sheets or pieces an hour: a whole number from 1 to 1,00,000 */
export const speedOf = (value: unknown): number | null => {
  if (blank(value)) return null;
  const n = figureIn(value, '', `(?:sheets?|pcs|pieces?|boxes?|nos)?\\s*(?:${PER_HOUR})?|sph|pph`);
  if (!(Number.isInteger(n) && n > 0)) throw new DomainError('The speed is a whole number of sheets (or pieces) an hour, more than 0', 422);
  if (n > 100000) throw new DomainError('The speed is at most 1,00,000 an hour', 422);
  return n;
};

/** Minutes, 0 to 1,440 (a day), two decimals */
export const minutesOf = (value: unknown, what: string): number | null => {
  if (blank(value)) return null;
  const n = figureIn(value, '', 'm|min|mins|minutes?');
  if (!(Number.isFinite(n) && n >= 0)) throw new DomainError(`${what} is a number of minutes, 0 or more`, 422);
  if (n > 1440) throw new DomainError(`${what} is at most 1,440 minutes (a day)`, 422);
  if (!twoDecimals(n)) throw new DomainError(`${what} has at most two decimals`, 422);
  return n;
};

/** Rupees an hour, 0 or more, two decimals */
export const rupeesPerHourOf = (value: unknown, what: string): number | null => {
  if (blank(value)) return null;
  const n = figureIn(value, '₹|rs\\.?|inr', PER_HOUR);
  if (!(Number.isFinite(n) && n >= 0)) throw new DomainError(`${what} is a number of rupees, 0 or more`, 422);
  if (n > 999999999) throw new DomainError(`${what} is at most ₹99,99,99,999`, 422);
  if (!twoDecimals(n)) throw new DomainError(`${what} has at most two decimals`, 422);
  return n;
};
/** The machine's cost per hour */
export const costPerHourOf = (value: unknown): number | null => rupeesPerHourOf(value, 'The cost per hour');

/** A whole number from `min` to `max` (a count: colours, sheets, people) */
export const wholeOf = (value: unknown, what: string, min: number, max: number): number | null => {
  if (blank(value)) return null;
  const n = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (!(typeof n === 'number' && Number.isInteger(n) && n >= min)) throw new DomainError(`${what} is a whole number, ${min} or more`, 422);
  if (n > max) throw new DomainError(`${what} is at most ${max.toLocaleString('en-IN')}`, 422);
  return n;
};

/** A share in %, 0 to 100, two decimals */
export const percentOf = (value: unknown, what: string): number | null => {
  if (blank(value)) return null;
  const n = figureIn(value, '', '%');
  if (!(Number.isFinite(n) && n >= 0 && n <= 100)) throw new DomainError(`${what} is a share from 0 to 100 %`, 422);
  if (!twoDecimals(n)) throw new DomainError(`${what} has at most two decimals`, 422);
  return n;
};

/** Hours a day, more than 0 and at most 24, two decimals */
export const hoursPerDayOf = (value: unknown): number | null => {
  if (blank(value)) return null;
  const n = figureIn(value, '', 'h|hr|hrs|hours?');
  if (!(Number.isFinite(n) && n > 0 && n <= 24)) throw new DomainError('The capacity is a number of hours a day, more than 0 and at most 24', 422);
  if (!twoDecimals(n)) throw new DomainError('The capacity has at most two decimals', 422);
  return n;
};

/** A sheet length or width in inches: more than 0, at most 200 (as the paper master), two decimals */
export const sheetInchesOf = (value: unknown, what: string): number | null => {
  if (blank(value)) return null;
  // The current form shows the mm next to the inches: "28.00 (711.20 mm)"
  const text = typeof value === 'string' ? value.split('(')[0] : value;
  const n = figureIn(text, '', '"|in|inch|inches');
  if (!(Number.isFinite(n) && n > 0)) throw new DomainError(`${what} is a number of inches, more than 0`, 422);
  if (n > 200) throw new DomainError(`${what} is at most 200 inches`, 422);
  if (!twoDecimals(n)) throw new DomainError(`${what} has at most two decimals`, 422);
  return n;
};

/** The smallest and largest sheet a machine takes; the smallest is never above the largest */
export const sheetSizesOf = (v: { minSheetLengthIn?: unknown; minSheetWidthIn?: unknown; maxSheetLengthIn?: unknown; maxSheetWidthIn?: unknown }) => {
  const out = {
    minSheetLengthIn: sheetInchesOf(v.minSheetLengthIn, 'The smallest sheet length'),
    minSheetWidthIn: sheetInchesOf(v.minSheetWidthIn, 'The smallest sheet width'),
    maxSheetLengthIn: sheetInchesOf(v.maxSheetLengthIn, 'The largest sheet length'),
    maxSheetWidthIn: sheetInchesOf(v.maxSheetWidthIn, 'The largest sheet width'),
  };
  if (out.minSheetLengthIn !== null && out.maxSheetLengthIn !== null && out.minSheetLengthIn > out.maxSheetLengthIn) {
    throw new DomainError(`The smallest sheet length (${out.minSheetLengthIn} in) is above the largest (${out.maxSheetLengthIn} in)`, 422);
  }
  if (out.minSheetWidthIn !== null && out.maxSheetWidthIn !== null && out.minSheetWidthIn > out.maxSheetWidthIn) {
    throw new DomainError(`The smallest sheet width (${out.minSheetWidthIn} in) is above the largest (${out.maxSheetWidthIn} in)`, 422);
  }
  return out;
};

/**
 * Sheets or pieces: as given, else `fallback` (owner 2026-11-21: the machine's processes say it, never its typed type: a
 * machine whose processes take pieces, a pasting or folding one, counts pieces)
 */
export const speedUnitOf = (value: unknown, fallback: SpeedUnit): SpeedUnit => {
  if (!blank(value)) {
    const v = String(value).trim().toLowerCase();
    if (!(SPEED_UNITS as readonly string[]).includes(v)) throw new DomainError(`The speed is counted in ${SPEED_UNITS.join(' or ')}`, 422);
    return v as SpeedUnit;
  }
  return fallback;
};

/** A tool's UPS: a whole number from 1 (the current app: "Total Ups must be a positive whole number"), or none */
export const upsOf = (value: unknown, what = 'The UPS'): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (!(typeof n === 'number' && Number.isInteger(n) && n > 0)) throw new DomainError(`${what} is a whole number, more than 0`, 422);
  if (n > 99999) throw new DomainError(`${what} is at most 99999`, 422);
  return n;
};

export type ToolAction = 'create' | 'read' | 'update';

/** The right for one kind of tool: the current app's own (offsetDie_create, embossBlock_read, foilsBlock_update …) */
export const toolRight = (kind: ToolKind, action: ToolAction) => `${TOOL_KINDS[kind].right}_${action}`;
