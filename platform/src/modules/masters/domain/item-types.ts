import { z } from 'zod';
import { DomainError } from '../../../core/domain-error';

/**
 * Item types (domain): what each type's details are, its default stock unit and code pattern. The current app's
 * five inventory types; a new type is a new entry here, never a new table.
 */
const text = z.string().trim().min(1).max(100).optional();

export const ITEM_TYPES = {
  paper: {
    label: 'Paper',
    stockUom: 'Sheets',
    codePattern: 'PAP{#####}',
    attributes: z.object({
      quality: z.string().trim().min(1).max(100),
      gsm: z.number().int().min(1).max(2000),
      mill: text,
      finish: text,
      // Sheet size in inches, as the current paper master keeps it (23 × 36)
      widthIn: z.number().positive().max(200).optional(),
      lengthIn: z.number().positive().max(200).optional(),
      caliper: text,
      packing: text,
      unitPerPacking: text,
      isStandardPaper: z.boolean().optional(),
    }).strict(),
  },
  ink: {
    label: 'Ink & chemical',
    stockUom: 'Kg',
    codePattern: 'INK{#####}',
    attributes: z.object({ kind: z.enum(['ink', 'chemical']).optional(), materialQuality: text, density: text, packing: text }).strict(),
  },
  films: {
    label: 'Films',
    stockUom: 'Nos',
    codePattern: 'FLM{#####}',
    attributes: z.object({ material: text, thicknessMicron: z.number().positive().max(10000).optional(), size: text }).strict(),
  },
  packing: {
    label: 'Packing material',
    stockUom: 'Nos',
    codePattern: 'PKG{#####}',
    attributes: z.object({ material: text, size: text }).strict(),
  },
  other: {
    label: 'Other',
    stockUom: 'Nos',
    codePattern: 'OTH{#####}',
    attributes: z.object({}).strict(),
  },
} as const;

export type ItemType = keyof typeof ITEM_TYPES;
export type PaperAttributes = z.infer<typeof ITEM_TYPES.paper.attributes>;

export const itemTypeOf = (value: string): ItemType => {
  if (!(value in ITEM_TYPES)) throw new DomainError(`Unknown item type "${value}" (use one of: ${Object.keys(ITEM_TYPES).join(', ')})`, 422);
  return value as ItemType;
};

/** The type's details, checked: unknown fields are refused, so stored data stays clean */
export const parseAttributes = (type: ItemType, attributes: unknown): Record<string, unknown> => {
  const parsed = ITEM_TYPES[type].attributes.safeParse(attributes ?? {});
  if (!parsed.success) {
    throw new DomainError(`${ITEM_TYPES[type].label} details: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'details'} ${i.message}`).join('; ')}`, 422);
  }
  return parsed.data as Record<string, unknown>;
};

/** A paper's name as the current app shows it: "Art Card - 300 GSM - ITC" */
export const paperName = (a: PaperAttributes): string => [a.quality, `${a.gsm} GSM`, a.mill].filter(Boolean).join(' - ');

/** Sheets in 1 kg of this paper: 1000 g ÷ (GSM × sheet area in m²) */
export const paperSheetsPerKg = (gsm: number, widthIn: number, lengthIn: number): number => {
  const area = (widthIn * 0.0254) * (lengthIn * 0.0254);
  return Math.round((1000 / (gsm * area)) * 1e6) / 1e6;
};

/**
 * The purchase units a type has by default when the item names none: paper in Sheets is bought by the Ream
 * (500 sheets) and, when its size is known, by the Kg
 */
export const defaultPurchaseUoms = (type: ItemType, stockUom: string, attributes: Record<string, unknown>): { uom: string; factor: number }[] => {
  if (type !== 'paper' || stockUom !== 'Sheets') return [];
  const a = attributes as PaperAttributes;
  return [
    { uom: 'Ream', factor: 500 },
    ...(a.widthIn && a.lengthIn ? [{ uom: 'Kg', factor: paperSheetsPerKg(a.gsm, a.widthIn, a.lengthIn) }] : []),
  ];
};
