import { asc } from 'drizzle-orm';
import { Ctx, txState } from '../../db/db.service';
import { unitConversions, units } from '../../db/schema';
import { STARTING_UNITS, UnitBook } from './domain/units';

/**
 * The book read once per transaction (a document's lines read it many times); a write to Master › Units or Unit
 * Conversions forgets it
 */
const held = () => txState('masters.units', () => ({ book: null as Promise<UnitBook> | null }));

const load = async (ctx: Ctx): Promise<UnitBook> => {
  const rows = await ctx.tx.select({ code: units.code, label: units.label, decimals: units.decimals, aliases: units.aliases, itemTypes: units.itemTypes, status: units.status })
    .from(units).orderBy(asc(units.createdAt), asc(units.code));
  const conversions = await ctx.tx.select({ from: unitConversions.fromCode, to: unitConversions.toCode, factor: unitConversions.factor }).from(unitConversions);
  // In the starting list's order (the forms' own order), then the company's own in the order they were added
  const listed = STARTING_UNITS.map((u) => u.code);
  const place = (code: string) => (listed.includes(code) ? listed.indexOf(code) : listed.length);
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => place(a.r.code) - place(b.r.code) || a.i - b.i).map(({ r }) => r);
  return new UnitBook(
    sorted.map((r) => ({ code: r.code, label: r.label, decimals: r.decimals, aliases: r.aliases, itemTypes: r.itemTypes, active: r.status === 1 })),
    conversions.map((c) => ({ from: c.from, to: c.to, factor: Number(c.factor) })),
  );
};

/**
 * A company's units of measure (Master › Units), the inactive ones too (a document keeps the unit it was given), and
 * its conversions (Master › Unit Conversions). Every company has its own from the day it is made (0196). Any module
 * reads them here (no service to inject): unitsOf(ctx).of('kgs') is 'Kg', .round(q, 'Sheets') whole sheets,
 * .assertQuantity(q, uom, at) refuses 2999.5 Sheets
 */
export const unitsOf = (ctx: Ctx): Promise<UnitBook> => {
  const h = held();
  if (!h) return load(ctx);
  if (!h.book) h.book = load(ctx).catch((e: unknown) => { h.book = null; throw e; });
  return h.book;
};

/** After a write to Master › Units or Unit Conversions: the transaction reads them again */
export const forgetUnits = (): void => {
  const h = held();
  if (h) h.book = null;
};
