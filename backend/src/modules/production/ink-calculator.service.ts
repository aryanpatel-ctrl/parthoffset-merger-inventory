import { Injectable } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { inkReadings, items } from '../../db/schema';
import { InkPlate, inkOfPlates, InkSide, InkRates, INK_SIDES, averageCoverage, CoverageSource, estimatedNote, FACTORY_READINGS_MIN, isUncoated, kgOfGrams, pantoneNameOf, pantoneNamesOf, PANTONE_NAME_SQL } from './domain/ink-rules';
import { InkReaderService, PlateReading } from './ink-reader.service';
import { INK_COVERAGE_FROM_PDFS, INK_COVERAGE_UNREAD, INK_RATES, PROCESS_INKS } from './production-types';
import { inkLinesOf, type ProcessColour } from './domain/production-rules';

export interface InkPlanInput {
  plantId?: string | null;
  /** Printing sheets with their wastage */
  sheets: number;
  paperQuality?: string | null;
  /** The paper item: its Paper Type's Uncoated tick decides (owner 2026-11-22); none (or a paper without a type): its quality's name */
  paperItemId?: string | null;
  readings: Partial<Record<InkSide, string | null>>;
  /** The Pantone inks the job names (its SOBs'): a spot plate with a designer's own name is matched to the one left */
  namedPantones?: string[];
  /** The duct is already filled (more sheets of a job already running): no press minimum */
  noPressMinimum?: boolean;
}

const view = (r: typeof inkReadings.$inferSelect) => ({
  id: r.id, fileName: r.fileName, sha256: r.sha256, sizeBytes: r.sizeBytes, pageAreaSqm: Number(r.pageAreaSqm), pageWidthIn: r.pageWidthIn === null ? null : Number(r.pageWidthIn), pageLengthIn: r.pageLengthIn === null ? null : Number(r.pageLengthIn), plates: r.plates, warnings: r.warnings, readBy: r.readBy, readAt: r.readAt,
});
type ItemRow = { id: string; name: string; status: number; itemType: string };

/**
 * The ink of a job from its PDFs: a PDF is read once when uploaded and its plates kept (never the file: a job PDF runs
 * to tens of MB and prepress keeps it; its name and SHA-256 say which file gave the figures), then the Kg is worked out
 * from them, the job's sheets and the plant's g/m² (setting production.ink_rates) wherever it is asked.
 */
@Injectable()
export class InkCalculatorService {
  constructor(private readonly reader: InkReaderService, private readonly settings: SettingsService) {}

  /** The upload read, outside any transaction */
  async measure(file: { originalname?: string; buffer?: Buffer } | undefined): Promise<PlateReading> {
    if (!file?.buffer?.length) throw new DomainError('Which PDF? (no file was sent)', 422);
    return this.reader.read(file.buffer);
  }

  async keep(ctx: Ctx, fileName: string | undefined, reading: PlateReading) {
    const [row] = await ctx.tx.insert(inkReadings).values({
      tenantId: ctx.tenantId, fileName: (fileName || 'job.pdf').slice(0, 300), sha256: reading.sha256, sizeBytes: reading.sizeBytes, pageAreaSqm: String(reading.pageAreaSqm), pageWidthIn: String(reading.pageWidthIn), pageLengthIn: String(reading.pageLengthIn),
      plates: reading.plates, warnings: reading.warnings, readBy: ctx.userId,
    }).returning();
    return view(row);
  }

  async reading(ctx: Ctx, id: string | null | undefined) {
    if (!id) return null;
    const [row] = await ctx.tx.select().from(inkReadings).where(eq(inkReadings.id, id)).limit(1);
    if (!row) throw new DomainError('That PDF reading was not found: upload the PDF again', 404);
    return view(row);
  }

  private async itemsWhere(ctx: Ctx, where: ReturnType<typeof sql>): Promise<ItemRow[]> {
    return ctx.tx.select({ id: items.id, name: items.name, status: items.status, itemType: items.itemType }).from(items).where(where);
  }

  /**
   * Each plate's ink: process plates by the plant's process inks; a spot by its name in the ink master, a Pantone by its
   * code however either is written (owner 2026-12-12: "PANTONE 485 C", "PMS 485C" and an ink named "Pantone 485 C" or
   * "P 485 C" are the same ink; an uncoated U plate takes its C ink when the master has no U)
   */
  private async inksOf(ctx: Ctx, plates: InkPlate[], input: InkPlanInput) {
    const processInks = (await this.settings.get<Partial<Record<ProcessColour, string | null>>>(ctx, PROCESS_INKS, { plantId: input.plantId })).value;
    const processIds = Object.values(processInks).filter((x): x is string => !!x);
    const spots = plates.filter((p) => p.kind === 'spot');
    const wanted = [...new Set(spots.map((p) => p.name.toLowerCase()))];
    const named = input.namedPantones ?? [];
    const rows = [
      ...(processIds.length || named.length ? await this.itemsWhere(ctx, sql`${inArray(items.id, [...processIds, ...named])}`) : []),
      // The inks named as the plate, and every ink whose name reads as a Pantone (its code compared below)
      ...(spots.length ? await this.itemsWhere(ctx, sql`${items.itemType} = 'ink' and (lower(${items.name}) in ${wanted.length ? wanted : ['']} or ${items.name} ~* ${PANTONE_NAME_SQL})`) : []),
    ];
    const codeOf = new Map(rows.map((r) => [r.id, pantoneNameOf(r.name)]));
    /** The inks a plate is: by its own name, else the first of its Pantone codes the master has (its U, then its C) */
    const sameAs = (p: InkPlate): ItemRow[] => {
      const inks = [...new Map(rows.filter((r) => r.itemType === 'ink').map((r) => [r.id, r])).values()];
      const byName = inks.filter((r) => r.name.toLowerCase() === p.name.toLowerCase());
      if (byName.length) return byName;
      for (const code of pantoneNamesOf(p.name)) {
        const same = inks.filter((r) => codeOf.get(r.id) === code);
        if (same.length) return same;
      }
      return [];
    };
    const byName = (p: InkPlate) => {
      const same = sameAs(p);
      return same.find((r) => r.status === 1) ?? same[0];
    };
    // One spot plate with a designer's own name, one Pantone the job names and no plate took: they are the same ink
    const unmatched = [...new Map(spots.filter((p) => !byName(p)).map((p) => [p.name, p])).values()];
    const left = named.filter((id) => !spots.some((p) => byName(p)?.id === id));
    const stands = unmatched.length === 1 && left.length === 1 ? rows.find((r) => r.id === left[0]) : undefined;
    const notes = stands ? [`${unmatched[0].name} is taken as ${stands.name}, the Pantone the job names`] : [];
    const inkOf = (p: InkPlate): { id: string; name: string } | string => {
      if (p.colour) {
        const label = `${p.name} (${p.colour.toUpperCase()})`;
        const id = processInks[p.colour];
        const item = rows.find((r) => r.id === id);
        if (!id) return `${label}: no ink is set for it (Settings, Process Inks)`;
        if (!item || item.itemType !== 'ink') return `${label}: the item set for it is not an ink`;
        return item.status === 1 ? item : `${label}: ${item.name} is inactive`;
      }
      const twins = sameAs(p).filter((r) => r.status === 1);
      if (twins.length > 1) return `${p.name}: ${twins.map((r) => r.name).join(' and ')} are the same ink in the ink master: keep one active (Master › Master Data Check)`;
      const item = byName(p) ?? (stands && p.name === unmatched[0].name ? stands : undefined);
      if (!item) return `${p.name} is not in the ink master: add it, or name it on the SOB`;
      return item.status === 1 ? item : `${p.name}: ${item.name} is inactive`;
    };
    return { inkOf, notes };
  }

  /** Whether the paper is uncoated by its Paper Type (null: no paper given, or it has no type) */
  private async uncoatedOf(ctx: Ctx, paperItemId: string | null | undefined): Promise<boolean | null> {
    if (!paperItemId) return null;
    const [r] = (await ctx.tx.execute<{ uncoated: boolean | null }>(sql`
      select pt.uncoated from items i join paper_types pt on pt.id = i.paper_type_id where i.id = ${paperItemId}`)).rows;
    return r ? !!r.uncoated : null;
  }

  /** Whether a job's paper counts as uncoated, as the ink is worked out: its Paper Type, else its quality (setting production.ink_rates) */
  async paperUncoated(ctx: Ctx, plantId: string | null | undefined, paperItemId: string | null | undefined, quality: string | null | undefined): Promise<boolean> {
    const rates = (await this.settings.get<InkRates>(ctx, INK_RATES, { plantId })).value;
    return (await this.uncoatedOf(ctx, paperItemId)) ?? isUncoated(quality, rates);
  }

  /** What a job's read sides need: the rows to show, the lines an MR asks, and what could not be asked, in words */
  /**
   * A printed side with no PDF read (owner 2026-12-12: not a fixed Kg, and said): its ink estimated from its sheets,
   * never measured: sheets × printing sheet m² × the assumed coverage of each colour (production.ink_coverage_unread)
   * × the paper's g/m², a line for each colour and Pantone it prints, with the working in words
   */
  /**
   * The coverage a side with no PDF is estimated at (owner 2026-12-13: from what was measured, not a guess): the
   * average of the ink plates on the same product's last 5 PDFs, else the factory's last 50 (5 at least), else the
   * setting production.ink_coverage_unread; production.ink_coverage_from_pdfs off: the setting always
   */
  async coverageFor(ctx: Ctx, plantId: string | null, orderIds: string[] = []): Promise<CoverageSource> {
    const setting: CoverageSource = { pct: (await this.settings.get<number>(ctx, INK_COVERAGE_UNREAD, { plantId })).value, from: 'setting', readings: 0 };
    if ((await this.settings.get<boolean>(ctx, INK_COVERAGE_FROM_PDFS, { plantId })).value === false) return setting;
    const read = async (limit: number, products: boolean) => (await ctx.tx.execute<{ plates: { kind: string; coveragePct: number }[] }>(sql`
      select r.plates from ink_readings r where exists (
        select 1 from job_sheets js join documents d on d.id = js.id where (js.front_ink_reading_id = r.id or js.back_ink_reading_id = r.id) and d.status <> 'cancelled'
        ${products ? sql`and exists (select 1 from job_sheet_rows jr join orders_received o on o.id = jr.order_id join orders_received mine on mine.product_id = o.product_id
          where jr.sheet_id = js.id and mine.id in (${sql.join(orderIds.map((o) => sql`${o}`), sql`, `)}))` : sql``})
      order by r.read_at desc limit ${limit}`)).rows;
    if (orderIds.length) {
      const own = await read(5, true);
      const pct = averageCoverage(own);
      if (pct !== null) return { pct, from: 'product', readings: own.length };
    }
    const factory = await read(50, false);
    const pct = factory.length >= FACTORY_READINGS_MIN ? averageCoverage(factory) : null;
    return pct !== null ? { pct, from: 'factory', readings: factory.length } : setting;
  }

  async estimate(ctx: Ctx, input: { plantId: string | null; side: InkSide; sheets: number; paperItemId: string; cut: number; colours: { c: boolean; m: boolean; y: boolean; k: boolean; pantoneInkIds: string[] }; orderIds?: string[] }) {
    const upload = `Upload the ${input.side} PDF to work it out`;
    const [paper] = await ctx.tx.select({ name: items.name, attributes: items.attributes }).from(items).where(eq(items.id, input.paperItemId)).limit(1);
    const a = (paper?.attributes ?? {}) as { widthIn?: number | string; lengthIn?: number | string; quality?: string };
    const widthIn = Number(a.widthIn);
    const lengthIn = Number(a.lengthIn);
    if (!(widthIn > 0 && lengthIn > 0)) return { lines: [], skipped: [`The ${input.side} has no PDF read and ${paper?.name ?? 'its paper'} has no width and length in the Item master: its ink can't be estimated. ${upload}`] };
    const coverage = await this.coverageFor(ctx, input.plantId, input.orderIds);
    const pct = coverage.pct;
    const rates = (await this.settings.get<InkRates>(ctx, INK_RATES, { plantId: input.plantId })).value;
    const uncoated = await this.paperUncoated(ctx, input.plantId, input.paperItemId, a.quality);
    const gsm = uncoated ? rates.uncoatedGsm : rates.coatedGsm;
    const sqm = (widthIn * lengthIn * 0.00064516) / Math.max(1, input.cut);
    const kg = kgOfGrams(input.sheets * sqm * (pct / 100) * gsm);
    const processInks = (await this.settings.get<Partial<Record<ProcessColour, string | null>>>(ctx, PROCESS_INKS, { plantId: input.plantId })).value;
    const plan = inkLinesOf(input.colours, processInks, kg);
    const how = `Estimated, no ${input.side} PDF: ${input.sheets.toLocaleString('en-IN')} sheets × ${Math.round(sqm * 10000) / 10000} m² × ${pct}% coverage × ${gsm} g/m² (${uncoated ? 'uncoated' : 'coated'}) ÷ 1000 = ${kg} Kg a colour`;
    const found = plan.lines.length ? await this.itemsWhere(ctx, sql`${inArray(items.id, plan.lines.map((l) => l.itemId))}`) : [];
    const lines = [];
    const skipped = [estimatedNote(input.side, coverage), ...plan.skipped];
    for (const l of plan.lines) {
      const item = found.find((f) => f.id === l.itemId);
      if (!item || item.itemType !== 'ink') skipped.push(`${l.for.join(', ')}: the item set for it is not an ink`);
      else if (item.status !== 1) skipped.push(`${l.for.join(', ')}: ${item.name} is inactive`);
      else lines.push({ ...l, specification: how, estimated: true as const });
    }
    return { lines, skipped };
  }

  async plan(ctx: Ctx, input: InkPlanInput) {
    const rates = (await this.settings.get<InkRates>(ctx, INK_RATES, { plantId: input.plantId })).value;
    const sides: { side: InkSide; plates: InkPlate[] }[] = [];
    const warnings: string[] = [];
    for (const side of INK_SIDES) {
      const reading = await this.reading(ctx, input.readings[side]);
      if (!reading) continue;
      sides.push({ side, plates: reading.plates as InkPlate[] });
      warnings.push(...(reading.warnings as string[]));
    }
    const { inkOf, notes } = await this.inksOf(ctx, sides.flatMap((s) => s.plates), input);
    const uncoated = await this.uncoatedOf(ctx, input.paperItemId) ?? isUncoated(input.paperQuality, rates);
    const gsm = uncoated ? rates.uncoatedGsm : rates.coatedGsm;
    const done = inkOfPlates({ sheets: input.sheets, gsm, spotMinimumKg: input.noPressMinimum ? 0 : rates.spotMinimumKg, sides, inkOf });
    return {
      sheets: input.sheets, gsm, paper: uncoated ? 'uncoated' as const : 'coated' as const, spotMinimumKg: rates.spotMinimumKg, sidesRead: sides.map((s) => s.side),
      rows: done.rows, lines: done.lines, skipped: [...warnings, ...notes, ...done.skipped], totalKg: done.lines.reduce((t, l) => Math.round((t + l.quantity) * 1000) / 1000, 0),
    };
  }
}
