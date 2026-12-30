import type { PrintSide } from '../../../db/schema';
import { saysNone } from '../../masters/domain/process-option-rules';

/**
 * What a job is made of, as the old Job Card showed it (owner 2026-12-26: its good parts come into the Job Plan and go
 * on to the Work Order, the Shop Floor and Job Work): each side's colours, plates, coatings, laminations, foils and spot
 * UV, the processes after printing, and what of it each operation's operator needs to read. Rules only, no database
 */

export const JOB_TYPE_WORDS: Record<string, string> = { new: 'New Job', repeat: 'Repeat Job' };

export interface OptionFact { name: string; needsPlate: boolean }
export interface SideDetails {
  /** Anything at all is done on this side */
  used: boolean;
  colours: string[];
  pantones: string[];
  /** The colours it prints, the Pantones counted; one printing plate each */
  colourCount: number;
  printingPlates: number;
  coatings: string[];
  /** Its coatings that need a plate (Master › Process Options) */
  coatingPlates: number;
  laminations: string[];
  foils: string[];
  spotUv: boolean;
  pages: string | null;
}

const COLOURS: [keyof PrintSide['colors'], string][] = [['c', 'C'], ['m', 'M'], ['y', 'Y'], ['k', 'K']];
const namesOf = (ids: string[] | undefined, names: Map<string, string>) => (ids ?? []).map((id) => names.get(id) ?? 'removed from the master');

/** One side of an SOB in words, with its counts. A side that asks Pantone without naming the ink still prints one */
export const sideDetails = (side: Partial<PrintSide> | null | undefined, options: Map<string, OptionFact>, inks: Map<string, string>): SideDetails => {
  const colours = COLOURS.filter(([k]) => side?.colors?.[k]).map(([, word]) => word);
  const named = namesOf(side?.pantoneInkIds, inks);
  const pantones = named.length ? named : side?.colors?.pantone ? ['Pantone (ink not named)'] : [];
  const optionNames = new Map([...options].map(([id, o]) => [id, o.name]));
  const coatings = namesOf(side?.coatingIds, optionNames).filter((n) => !saysNone(n));
  const laminations = namesOf(side?.laminationIds, optionNames).filter((n) => !saysNone(n));
  const foils = side?.foils ? (side.foilsDetails?.length ? side.foilsDetails : ['Yes']) : [];
  const colourCount = colours.length + pantones.length;
  return {
    used: colourCount > 0 || coatings.length > 0 || laminations.length > 0 || foils.length > 0 || !!side?.spotUv,
    colours, pantones, colourCount, printingPlates: colourCount, coatings,
    coatingPlates: (side?.coatingIds ?? []).filter((id) => options.get(id)?.needsPlate && !saysNone(options.get(id)?.name ?? '')).length,
    laminations, foils, spotUv: !!side?.spotUv, pages: side?.pages ?? null,
  };
};

export interface JobProcesses {
  dieCut: boolean; emboss: string[]; dieCutEmboss: boolean; pasting: string | null; backToBackPasting: boolean; windowPasting: boolean;
  cutting: boolean; folding: boolean; binding: string[]; other: string[];
}

/** "18x23" (inches) in centimetres: "45.72 x 58.42"; null when it is not a size */
export const cmOf = (inches: string | null | undefined): string | null => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i.exec(inches ?? '');
  if (!m) return null;
  const cm = (v: string) => String(Math.round(Number(v) * 254) / 100);
  return `${cm(m[1])} x ${cm(m[2])}`;
};

export interface Fact { label: string; value: string }
export interface OperationSource {
  front: SideDetails; back: SideDetails; processes: JobProcesses;
  paper: string; sheetSize: string | null; ups: number; boxStyles: string[]; sizesMm: string[]; machine: string | null;
  /** From its Job Plan: how the paper sheet is cut into job sheets */
  paperSize: string | null; paperCut: string | null; trimWaste: string | null;
}

const words = (list: string[]) => list.join(', ');
/** "4 (C M Y K)" / "5 (C M Y K + Pantone 485 C)" */
export const colourWords = (s: SideDetails): string => (s.colourCount ? `${s.colourCount} (${[s.colours.join(' '), ...s.pantones].filter(Boolean).join(' + ')})` : '');

/**
 * What the operator (or the job worker) of one operation reads: only that operation's own details, each side named, then
 * the sheet's paper and size (a sheet step) or the piece's style and size (a step on pieces). Nothing asked: nothing said
 */
export const operationFacts = (operation: string, s: OperationSource): Fact[] => {
  const out: Fact[] = [];
  const add = (label: string, value: string | number | null | undefined) => { if (value) out.push({ label, value: String(value) }); };
  const sides = (label: string, of: (x: SideDetails) => string) => { add(`Front ${label}`, of(s.front)); add(`Back ${label}`, of(s.back)); };
  const p = s.processes;
  const sheet = () => { add('Paper', s.paper); add('Sheet size (inch)', s.sheetSize); };
  const piece = () => { add('Box style', words(s.boxStyles)); add('Size (mm)', words(s.sizesMm)); };
  switch (operation) {
    case 'sheeting': add('Paper', s.paper); add('Paper size (inch)', s.paperSize); add('Paper cut', s.paperCut); add('Job sheet size (inch)', s.sheetSize); add('Trim waste', s.trimWaste); break;
    case 'printing': sides('colours', colourWords); sides('plates', (x) => (x.printingPlates ? String(x.printingPlates) : '')); add('Press on the Job Sheet', s.machine); sheet(); break;
    case 'coating': sides('coating', (x) => words(x.coatings)); sides('coating plates', (x) => (x.coatingPlates ? String(x.coatingPlates) : '')); sheet(); break;
    case 'lamination': sides('lamination', (x) => words(x.laminations)); sheet(); break;
    case 'foil': sides('foil', (x) => words(x.foils)); sheet(); break;
    case 'spot_uv': sides('spot UV', (x) => (x.spotUv ? 'Yes' : '')); sheet(); break;
    case 'emboss': add('Emboss', words(p.emboss)); sheet(); break;
    case 'die_cut': case 'die_cut_emboss': case 'guillotine':
      if (operation === 'die_cut_emboss') add('Emboss', words(p.emboss));
      add('UPS', s.ups); sheet(); piece(); break;
    case 'pasting': case 'back_to_back':
      add('Pasting', p.pasting); add('Back to back pasting', p.backToBackPasting ? 'Yes' : ''); add('Window pasting', p.windowPasting ? 'Yes' : ''); piece(); break;
    case 'binding': add('Binding', words(p.binding)); piece(); break;
    case 'stripping': case 'folding': case 'packing': piece(); break;
    default: sheet(); piece();
  }
  return out;
};

export interface ProgressStep { key: string; label: string; percent: number; says: string }
/** A share in whole %: never 100 until all of it is there, never 0 once some of it is */
export const percentOf = (done: number, all: number): number => {
  if (!(all > 0) || done >= all) return all > 0 ? 100 : 0;
  return done > 0 ? Math.min(99, Math.max(1, Math.round((done / all) * 100))) : 0;
};
/** The whole job: each of its steps counts the same */
export const overallOf = (steps: ProgressStep[]): number => (steps.length ? (steps.every((s) => s.percent === 100) ? 100 : Math.min(99, Math.floor(steps.reduce((t, s) => t + s.percent, 0) / steps.length))) : 0);
