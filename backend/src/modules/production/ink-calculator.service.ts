import { Injectable } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { inkReadings, items } from '../../db/schema';
import { InkPlate, inkOfPlates, InkSide, InkRates, INK_SIDES, isUncoated, pantoneNameOf } from './domain/ink-rules';
import type { ProcessColour } from './domain/production-rules';
import { InkReaderService, PlateReading } from './ink-reader.service';
import { INK_RATES, PROCESS_INKS } from './production-types';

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

  /** Each plate's ink: process plates by the plant's process inks, Pantones by their name in the ink master */
  private async inksOf(ctx: Ctx, plates: InkPlate[], input: InkPlanInput) {
    const processInks = (await this.settings.get<Partial<Record<ProcessColour, string | null>>>(ctx, PROCESS_INKS, { plantId: input.plantId })).value;
    const processIds = Object.values(processInks).filter((x): x is string => !!x);
    const spots = plates.filter((p) => p.kind === 'spot');
    const namesOf = (p: InkPlate) => [p.name.toLowerCase(), ...(pantoneNameOf(p.name) ? [(pantoneNameOf(p.name) as string).toLowerCase()] : [])];
    const wanted = [...new Set(spots.flatMap(namesOf))];
    const named = input.namedPantones ?? [];
    const rows = [
      ...(processIds.length || named.length ? await this.itemsWhere(ctx, sql`${inArray(items.id, [...processIds, ...named])}`) : []),
      ...(wanted.length ? await this.itemsWhere(ctx, sql`${items.itemType} = 'ink' and lower(${items.name}) in ${wanted}`) : []),
    ];
    const byName = (p: InkPlate) => {
      const same = rows.filter((r) => r.itemType === 'ink' && namesOf(p).includes(r.name.toLowerCase()));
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
      select pt.uncoated from items i join paper_types pt on pt.id = (i.attributes->>'paperTypeId')::uuid where i.id = ${paperItemId}`)).rows;
    return r ? !!r.uncoated : null;
  }

  /** What a job's read sides need: the rows to show, the lines an MR asks, and what could not be asked, in words */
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
