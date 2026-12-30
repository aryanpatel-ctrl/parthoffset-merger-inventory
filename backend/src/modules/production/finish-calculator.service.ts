import { Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { items } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { sidesOf } from '../masters/domain/operations';
import { withoutNoFinish } from '../masters/process-option-views';
import { FinishStandardsService } from '../masters/finish-standards.service';
import { ProcessOptionsService } from '../masters/process-options.service';
import { SettingsService } from '../../core/settings/settings.service';
import { DEFAULT_FILM_ROLL, FilmRollRule, FinishPass, finishOf, glossOf, SeparatedStack } from './domain/finish-rules';
import { printingSheetOf } from './domain/sheet-checks';

/** Film by roll width (the owner's master-table PDF): the margin over the sheet's feeding side, and which side feeds */
export const FILM_ROLL = 'production.film_roll';
import { INK_SIDES, InkSide } from './domain/ink-rules';
import { InkCalculatorService } from './ink-calculator.service';

interface SideChoice { coatingIds?: string[] | null; laminationIds?: string[] | null }
export interface FinishInput {
  plantId?: string | null;
  /** Printing sheets with their wastage (or the extra sheets) */
  sheets: number;
  paperItemId: string;
  cut: number;
  /** Each material's fixed Kg (false: more sheets of a job already set up) */
  withFixed: boolean;
  /** The job's SOBs, as its process keeps them: which sides, and each side's coatings and laminations */
  sobs: { sobId: string; processSide: string | null; front: SideChoice; back: SideChoice }[];
  /** Its rows: a product laminated alone is laminated as its separated sheets */
  rows: { sobId: string; orderNumber: string; productName: string; separatedWidthIn?: number | string | null; separatedLengthIn?: number | string | null; separatedSheetsPerParent?: number | null }[];
  /** The sheet's PDF readings (a drip-off's primer leaves its gloss bare) */
  readings: Partial<Record<InkSide, string | null>>;
}

/**
 * The coating and lamination of a job (owner 2026-12-10; 2026-12-12 "everything from the PDF"), as the ink calculator
 * does the ink: each side's Coating and Lamination options, the rows of Master › Coating & Lamination for them (the
 * owner's document's figures), the job's printing sheets, its paper's size and cut, coated or uncoated as the ink has
 * it, and a drip-off's gloss read from the PDF. A line for each item an MR asks; what can't be worked out is said
 */
@Injectable()
export class FinishCalculatorService {
  constructor(
    private readonly options: ProcessOptionsService,
    private readonly standards: FinishStandardsService,
    private readonly ink: InkCalculatorService,
    private readonly itemsService: ItemsService,
    private readonly settings: SettingsService,
  ) {}

  async plan(ctx: Ctx, given: FinishInput) {
    const input = { ...given, sobs: await withoutNoFinish(ctx, given.sobs) };
    const empty = { rows: [], lines: [], notes: [] as string[], uncoated: null as boolean | null, sheetSqm: null as number | null };
    const asked = new Set(input.sobs.flatMap((s) => sidesOf(s.processSide).flatMap((side) => [...(s[side]?.coatingIds ?? []), ...(s[side]?.laminationIds ?? [])])));
    if (!asked.size || input.sheets <= 0) return empty;
    const options = new Map((await this.options.getMany(ctx, [...asked])).map((o) => [o.id, o]));
    const paper = await this.itemsService.get(ctx, input.paperItemId);
    const a = paper.attributes as { widthIn?: number | string; lengthIn?: number | string; quality?: string };
    const widthIn = Number(a.widthIn);
    const lengthIn = Number(a.lengthIn);
    if (!(widthIn > 0 && lengthIn > 0)) {
      return { ...empty, notes: [`${paper.name} has no width and length in the Item master: its coating and lamination can't be worked out`] };
    }
    const passes: FinishPass[] = [];
    const notes: string[] = [];
    const { coats, films } = await this.standards.forOptions(ctx, [...asked]);
    const glossBySide = new Map<InkSide, number | null>();
    const glossOfSide = async (side: InkSide) => {
      if (!glossBySide.has(side)) {
        const reading = await this.ink.reading(ctx, input.readings[side]);
        glossBySide.set(side, reading ? glossOf(reading.plates as { name: string; kind: string; inkedSqm: number }[]) : null);
      }
      return glossBySide.get(side) ?? null;
    };
    const everySob = new Set(input.sobs.map((s) => s.sobId));
    for (const side of INK_SIDES) {
      const onSide = input.sobs.filter((s) => sidesOf(s.processSide).includes(side));
      for (const kind of ['coating', 'lamination'] as const) {
        const ids = [...new Set(onSide.flatMap((s) => (kind === 'coating' ? s[side]?.coatingIds : s[side]?.laminationIds) ?? []))];
        for (const id of ids) {
          const option = options.get(id);
          if (!option) { notes.push(`A ${kind} of the ${side} is no longer in Master › Process Options: nothing is worked out for it`); continue; }
          const forIt = { coats: kind === 'coating' ? coats.filter((c) => c.optionIds.includes(id)) : [], films: kind === 'lamination' ? films.filter((f) => f.optionIds.includes(id)) : [] };
          const askers = onSide.filter((s) => ((kind === 'coating' ? s[side]?.coatingIds : s[side]?.laminationIds) ?? []).includes(id)).map((s) => s.sobId);
          let stacks: SeparatedStack[] | null = null;
          // A lamination of only some products: theirs are separated first and laminated as separated sheets
          if (kind === 'lamination' && askers.length < everySob.size) {
            stacks = [];
            for (const r of input.rows.filter((x) => askers.includes(x.sobId))) {
              const w = Number(r.separatedWidthIn);
              const l = Number(r.separatedLengthIn);
              const n = Number(r.separatedSheetsPerParent);
              if (w > 0 && l > 0 && n > 0) stacks.push({ label: `${r.orderNumber} ${r.productName}`.trim(), widthIn: w, lengthIn: l, perSheet: n });
              else notes.push(`${r.orderNumber} is laminated (${option.name}) and other products on this sheet are not: give its separated sheet size on the Job Sheet, or its film can't be worked out`);
            }
            if (!stacks.length) continue;
          }
          const glossSqm = forIt.coats.some((c) => c.covers === 'outside_gloss') ? await glossOfSide(side) : null;
          passes.push({ side, kind, option: option.name, ...forIt, glossSqm, stacks, needsPlate: kind === 'coating' && option.needsPlate });
        }
      }
    }
    if (!passes.length) return { ...empty, notes };
    const itemIds = [...new Set(passes.flatMap((p) => [...p.coats.map((c) => c.itemId), ...p.films.flatMap((f) => [f.filmItemId, f.glueItemId])]).filter((x): x is string => !!x))];
    const found = itemIds.length ? await ctx.tx.select({ id: items.id, name: items.name, status: items.status, itemType: items.itemType }).from(items).where(inArray(items.id, itemIds)) : [];
    const itemOf = (id: string): { id: string; name: string } | string => {
      const item = found.find((f) => f.id === id);
      if (!item) return 'An item set in Master › Coating & Lamination is no longer in the Item master';
      if (item.itemType === 'paper' || item.itemType === 'finished') return `${item.name} is ${item.itemType === 'paper' ? 'paper' : 'a finished good'}: change it in Master › Coating & Lamination`;
      return item.status === 1 ? { id: item.id, name: item.name } : `${item.name} is inactive: change it in Master › Coating & Lamination`;
    };
    const uncoated = await this.ink.paperUncoated(ctx, input.plantId, input.paperItemId, a.quality);
    const cut = Math.max(1, input.cut);
    // The printing sheet's own size: the paper uncut, else the page of its read PDF (a cut sheet's sides aren't otherwise known)
    let page: { widthIn: number; lengthIn: number } | null = null;
    for (const side of INK_SIDES) {
      if (page) break;
      const read: { pageWidthIn: number | null; pageLengthIn: number | null } | null = await this.ink.reading(ctx, input.readings[side]);
      if (read && Number(read.pageWidthIn) > 0 && Number(read.pageLengthIn) > 0) page = { widthIn: Number(read.pageWidthIn), lengthIn: Number(read.pageLengthIn) };
    }
    const sheet = printingSheetOf({ widthIn, lengthIn }, cut, page)?.size ?? null;
    const rule = (await this.settings.get<FilmRollRule>(ctx, FILM_ROLL, { plantId: input.plantId ?? undefined })).value ?? DEFAULT_FILM_ROLL;
    const done = finishOf({ sheets: input.sheets, paper: { widthIn, lengthIn }, cut, uncoated, withFixed: input.withFixed, passes, itemOf, roll: { rule, sheet } });
    return { rows: done.rows, lines: done.lines, notes: [...new Set([...notes, ...done.notes])], uncoated, sheetSqm: Math.round((widthIn * lengthIn * 0.00064516 / cut) * 10000) / 10000 };
  }
}
