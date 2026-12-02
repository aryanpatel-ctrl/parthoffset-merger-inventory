import { roundTo } from '../../../common/numbers';
import { DomainError } from '../../../core/domain-error';

/**
 * Units of measure (domain; ERPNext: UOM, SAP: T006). A company's units are Master › Units (table units): each one's code
 * (what a document and an item keep: Sheets, Kg), its words on the forms, the decimals a quantity of it keeps (0: whole
 * numbers only), the other spellings it is known by (kgs, sheet) and the item types whose forms offer it. Conversions
 * between an item's units are the item's own (item_uoms; ERPNext: the item's UOM Conversion Detail): 1 Ream of one
 * paper is 500 Sheets, 1 Kg of another is 6.24 Sheets; an item without its own reads the company's (Master › Unit
 * Conversions; ERPNext: UOM Conversion Factor): 1 g = 0.001 Kg. Any module reads a company's units with unitsOf
 * (unit-views.ts).
 */
export interface UnitView {
  code: string;
  label: string;
  decimals: number;
  /** Lower case */
  aliases: string[];
  itemTypes: string[];
  active: boolean;
}

/** A company's conversion between two units (Master › Unit Conversions): 1 from = factor × to */
export interface UnitConversion { from: string; to: string; factor: number }

/**
 * The units a company starts with (migration 0191 gave each company these, and since 0196 the trigger
 * tenants_starting_units gives them to a company as it is made: keep the two lists alike): the list, words, decimals
 * and other spellings the code had (old-enums UNIT_ALIASES and UNITS_BY_ITEM_TYPE, the data move's and the compat
 * layer's), so nothing changed on the day
 */
export const STARTING_UNITS: readonly Omit<UnitView, 'active'>[] = [
  { code: 'Sheets', label: 'Sheets', decimals: 0, aliases: ['sheet', 'sht', 'shts'], itemTypes: ['paper'] },
  { code: 'Ream', label: 'Ream', decimals: 3, aliases: ['reams'], itemTypes: ['paper'] },
  { code: 'Kg', label: 'Kg', decimals: 3, aliases: ['kgs', 'kilogram', 'kilograms'], itemTypes: ['paper', 'ink', 'packing'] },
  { code: 'g', label: 'g (gram)', decimals: 0, aliases: ['gm', 'gms', 'gram', 'grams'], itemTypes: ['ink'] },
  { code: 'Ltr', label: 'Ltr (litre)', decimals: 3, aliases: ['l', 'litre', 'liter', 'litres', 'liters'], itemTypes: ['ink'] },
  { code: 'ml', label: 'ml (millilitre)', decimals: 0, aliases: [], itemTypes: ['ink'] },
  { code: 'Nos', label: 'Nos', decimals: 0, aliases: ['no'], itemTypes: [] },
  { code: 'Pcs', label: 'Pcs', decimals: 0, aliases: ['pc', 'piece', 'pieces', 'unit', 'units', 'each'], itemTypes: ['ink', 'films', 'packing'] },
  { code: 'Box', label: 'Box', decimals: 0, aliases: ['boxes'], itemTypes: ['packing'] },
  { code: 'Pkt', label: 'Pkt', decimals: 0, aliases: ['packet'], itemTypes: [] },
  { code: 'Roll', label: 'Roll', decimals: 0, aliases: ['rolls'], itemTypes: ['films', 'packing'] },
  { code: 'Mtr', label: 'Mtr (metre)', decimals: 2, aliases: ['m', 'meter', 'metre', 'meters', 'metres'], itemTypes: ['films', 'packing'] },
  { code: 'Sqm', label: 'sq m', decimals: 3, aliases: [], itemTypes: ['films'] },
  { code: 'Set', label: 'Set', decimals: 0, aliases: [], itemTypes: [] },
];

/**
 * The units the platform's own figures are in (a sheet and a piece on the floor, a paper's Ream and Kg, an ink's Kg, an
 * item type's starting stock unit): always active, their code and decimals fixed
 */
export const STANDING_UNIT = { sheets: 'Sheets', ream: 'Ream', kg: 'Kg', nos: 'Nos', pcs: 'Pcs' } as const;
export const STANDING_UNITS: readonly string[] = Object.values(STANDING_UNIT);

/** What a floor step takes in and gives out: printed sheets, or pieces once they are cut apart */
export type FloorUnit = typeof STANDING_UNIT.sheets | typeof STANDING_UNIT.pcs;

const key = (value: unknown) => String(value ?? '').trim().toLowerCase();

/** A company's units, as the rules read them: one found by its code or another spelling (any case) */
export class UnitBook {
  private readonly byKey = new Map<string, UnitView>();

  constructor(readonly all: readonly UnitView[], readonly conversions: readonly UnitConversion[] = []) {
    for (const u of all) this.byKey.set(u.code.toLowerCase(), u);
    for (const u of all) for (const a of u.aliases) if (!this.byKey.has(a)) this.byKey.set(a, u);
  }

  /**
   * 1 `from` in `to` by the company's conversions (either way round: g → Kg 0.001 gives Kg → g 1000); null when it has
   * none. An item's own conversion comes first (ItemsService.toStockUnits)
   */
  factor(from: string, to: string): number | null {
    if (from === to) return 1;
    const there = this.conversions.find((c) => c.from === from && c.to === to);
    if (there) return there.factor;
    const back = this.conversions.find((c) => c.from === to && c.to === from);
    return back ? 1 / back.factor : null;
  }

  find(value: unknown): UnitView | undefined {
    return this.byKey.get(key(value));
  }

  /** The active units' codes, in the list's order */
  get codes(): string[] {
    return this.all.filter((u) => u.active).map((u) => u.code);
  }

  /** A unit as its code (kgs: Kg); an inactive one too (a document keeps the unit it was given); else a refusal */
  of(value: string): string {
    const found = this.find(value);
    if (!found) throw new DomainError(`Unknown unit "${value}" (use one of: ${this.codes.join(', ')}; or add it in Master › Units)`, 422);
    return found.code;
  }

  /** A unit chosen anew (an item's stock or purchase unit): an active one, or the one it already has */
  offered(value: string, kept?: string | null): string {
    const code = this.of(value);
    if (code === kept || this.find(code)?.active) return code;
    throw new DomainError(`The unit ${code} is inactive in Master › Units (use one of: ${this.codes.join(', ')})`, 422);
  }

  /** The decimals a quantity of the unit keeps (a unit not in the list: 3) */
  decimals(code: string | null | undefined): number {
    return this.find(code)?.decimals ?? 3;
  }

  /** A quantity converted into a unit, to the decimals that unit keeps (480.773 Kg of a paper: 3000 whole Sheets) */
  round(value: number, code: string | null | undefined): number {
    return roundTo(value, this.decimals(code));
  }

  /**
   * A quantity as typed has no more decimals than its unit keeps (SAP: the unit's decimal places): refused in words,
   * never rounded silently (2999.5 Sheets, 5.0005 Kg); the receiving rules' words (assertUnitQuantity)
   */
  assertQuantity(value: number, code: string, at: string): void {
    const decimals = this.decimals(code);
    if (roundTo(value, decimals) === value) return;
    throw new DomainError(`${at}: ${value} is not a quantity of ${code} (${decimals ? `at most ${decimals} decimals` : 'whole numbers only'})`, 422);
  }
}

/** The starting units as a book (a company with none of its own; the data move) */
export const STARTING_BOOK = new UnitBook(STARTING_UNITS.map((u) => ({ ...u, aliases: [...u.aliases], itemTypes: [...u.itemTypes], active: true })));

const CODE = /^[A-Za-z][A-Za-z0-9./-]{0,15}$/;
const ALIAS = /^[a-z0-9][a-z0-9 ./-]{0,29}$/;

export interface UnitInput { code?: unknown; label?: unknown; decimals?: unknown; aliases?: unknown; itemTypes?: unknown }

/**
 * A unit's fields as saved (Master › Units), checked against the company's other units: a code of letters, digits and
 * . / - (up to 16, starting with a letter; it never changes once made: documents keep it), words for the forms, 0 to 6
 * decimals, other spellings that are no other unit's code or spelling, and item types from the list. A standing unit
 * keeps its decimals
 */
export const checkUnit = (input: UnitInput, others: readonly UnitView[], itemTypes: readonly string[], before?: UnitView): Omit<UnitView, 'active'> => {
  const code = before ? before.code : String(input.code ?? '').trim();
  if (!before && !CODE.test(code)) throw new DomainError('A unit\'s code is 1 to 16 letters, digits, . / or -, starting with a letter (Kg, Sheets, Can)', 422);
  if (before && input.code !== undefined && String(input.code).trim() !== before.code) throw new DomainError(`A unit's code stays ${before.code}: documents keep it (add a new unit, and make this one inactive)`, 422);
  const label = input.label === undefined && before ? before.label : String(input.label ?? '').trim().replace(/\s+/g, ' ');
  if (!label) throw new DomainError(`The unit ${code} needs its words for the forms`, 422);
  if (label.length > 40) throw new DomainError('A unit\'s words are at most 40 characters', 422);
  const decimals = input.decimals === undefined || input.decimals === null || input.decimals === '' ? (before?.decimals ?? 0) : Number(input.decimals);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) throw new DomainError('A unit keeps 0 to 6 decimals (0: whole numbers only)', 422);
  if (before && STANDING_UNITS.includes(before.code) && decimals !== before.decimals) throw new DomainError(`${before.code} keeps ${before.decimals} decimals: the platform's own figures are in it`, 422);
  const listOf = (v: unknown, what: string): string[] => {
    if (v === undefined || v === null || v === '') return [];
    const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null;
    if (!list) throw new DomainError(`${what} is a list`, 422);
    return [...new Set(list.map((x) => key(x)).filter(Boolean))];
  };
  const aliases = input.aliases === undefined && before ? before.aliases : listOf(input.aliases, 'Other spellings').filter((a) => a !== code.toLowerCase());
  for (const a of aliases) {
    if (!ALIAS.test(a)) throw new DomainError(`"${a}" is not a spelling of a unit (letters, digits, spaces, . / -, up to 30)`, 422);
  }
  const taken = new Map<string, string>();
  for (const o of others) {
    if (before && o.code === before.code) continue;
    taken.set(o.code.toLowerCase(), o.code);
    for (const a of o.aliases) taken.set(a, o.code);
  }
  const clash = [code.toLowerCase(), ...aliases].find((k) => taken.has(k));
  if (clash) throw new DomainError(`${clash === code.toLowerCase() ? `The code ${code}` : `"${clash}"`} is already a spelling of the unit ${taken.get(clash)}`, 409);
  const types = input.itemTypes === undefined && before ? before.itemTypes : listOf(input.itemTypes, 'Item types');
  const wrong = types.find((t) => !itemTypes.includes(t));
  if (wrong) throw new DomainError(`Item type ${wrong} is not one of: ${itemTypes.join(', ')}`, 422);
  return { code, label, decimals, aliases, itemTypes: types };
};

export interface UnitConversionInput { from?: unknown; to?: unknown; factor?: unknown }

/**
 * A conversion as saved (Master › Unit Conversions): two units of the company (any spelling: their codes), not the
 * same, a factor above 0 with up to 6 decimals (1 from = factor × to), and no other conversion of the pair either way
 * round. `before`: the one being changed (its units stay: a new pair is a new conversion)
 */
export const checkConversion = (input: UnitConversionInput, book: UnitBook, before?: UnitConversion): UnitConversion => {
  const unit = (v: unknown, what: string, kept?: string) => {
    if (kept && (v === undefined || v === null || v === '')) return kept;
    const t = String(v ?? '').trim();
    if (!t) throw new DomainError(`Choose the ${what} unit`, 422);
    return book.of(t);
  };
  const from = unit(input.from, 'from', before?.from);
  const to = unit(input.to, 'to', before?.to);
  if (before && (from !== before.from || to !== before.to)) throw new DomainError(`This conversion stays ${before.from} to ${before.to} (add a new one for other units)`, 422);
  if (from === to) throw new DomainError('A conversion is between two different units', 422);
  const factor = input.factor === undefined && before ? before.factor : Number(input.factor);
  if (!Number.isFinite(factor) || factor <= 0) throw new DomainError(`How many ${to} make 1 ${from}? (a number above 0)`, 422);
  if (roundTo(factor, 6) !== factor) throw new DomainError('A conversion factor has at most 6 decimals', 422);
  const clash = book.conversions.find((c) => (c.from === from && c.to === to) || (c.from === to && c.to === from));
  if (clash && !(before && clash.from === before.from && clash.to === before.to)) {
    throw new DomainError(`${clash.from} to ${clash.to} is already converted (1 ${clash.from} = ${clash.factor} ${clash.to}): change that one`, 409);
  }
  return { from, to, factor };
};
