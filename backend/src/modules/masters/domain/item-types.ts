import { z } from 'zod';
import { zId } from '../../../common/fields';
import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';

/**
 * Item types (domain): what each type's details are, its default stock unit and code pattern. The current app's
 * five inventory types, which are bought; and finished goods (M0e, decision 6: one per product, made by the platform
 * from it), which are made, never bought. A new type is a new entry here, never a new table.
 */
const text = z.string().trim().min(1).max(100).optional();

export const ITEM_TYPES = {
  paper: {
    label: 'Paper',
    stockUom: 'Sheets',
    codePattern: 'PAP{#####}',
    attributes: z.object({
      quality: z.string().trim().min(1).max(100),
      gsm: z.number().int().min(1).max(2000), // MAX_GSM (masters/domain/products)
      mill: text,
      finish: text,
      // Sheet size in inches, as the current paper master keeps it (23 × 36), whatever unit it was given in; sizeUnit
      // the unit the paper form shows and takes it in (owner 2026-11-03: some papers come in cm; none: inches)
      widthIn: z.number().positive().max(200).optional(),
      lengthIn: z.number().positive().max(200).optional(),
      sizeUnit: z.enum(['in', 'cm']).optional(),
      caliper: text,
      packing: text,
      unitPerPacking: text,
      isStandardPaper: z.boolean().optional(),
      // Its Paper Type is the item's own link (items.paper_type_id, SCHEMA-14), not a detail here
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
  // A product's finished goods (SAP: material type FERT): its product, and how the pieces are packed (the client and
  // the name are the product's, read from it); kept in pieces, its batches the order batch or the Job Card number
  finished: {
    label: 'Finished goods',
    stockUom: 'Pcs',
    codePattern: 'FG{#####}',
    attributes: z.object({
      productId: zId(),
      piecesPerBox: z.number().int().min(1).max(1000000).optional(),
      piecesPerBundle: z.number().int().min(1).max(1000000).optional(),
    }).strict(),
  },
} as const;

/** The types bought (MRs, RFQs, POs, suppliers, reorder levels): every type but finished goods */
export const PURCHASED_ITEM_TYPES = ['paper', 'ink', 'films', 'packing', 'other'] as const;

/**
 * Which inventory an item belongs to (owner 2026-11-05; SAP: a component kept in a production supply area): floor
 * material is bought in big packs for many jobs (ink) and may sit on the production floor; the rest stays in the store
 */
export const STOCK_SECTIONS = ['store', 'floor'] as const;
export type StockSection = (typeof STOCK_SECTIONS)[number];
export const STOCK_SECTION_LABELS: Record<StockSection, string> = { store: 'Store Inventory', floor: 'Floor Inventory' };
export const defaultStockSection = (type: string): StockSection => (type === 'ink' ? 'floor' : 'store');
export const stockSectionOf = (value: unknown): StockSection => {
  if (!STOCK_SECTIONS.includes(value as StockSection)) throw new DomainError(`Inventory is one of: ${STOCK_SECTIONS.join(', ')}`, 422);
  return value as StockSection;
};
export type PurchasedItemType = (typeof PURCHASED_ITEM_TYPES)[number];

export type ItemType = keyof typeof ITEM_TYPES;
export type PaperAttributes = z.infer<typeof ITEM_TYPES.paper.attributes>;

export const itemTypeOf = (value: string): ItemType => {
  if (!(value in ITEM_TYPES)) throw new DomainError(`Unknown item type "${value}" (use one of: ${Object.keys(ITEM_TYPES).join(', ')})`, 422);
  return value as ItemType;
};

/** A type that is bought (a supplier's, a purchase list's): finished goods are refused */
export const purchasedItemTypeOf = (value: string): PurchasedItemType => {
  const type = itemTypeOf(value);
  if (!(PURCHASED_ITEM_TYPES as readonly string[]).includes(type)) throw new DomainError(`${ITEM_TYPES[type].label} are made, not bought (an item type that is bought: ${PURCHASED_ITEM_TYPES.join(', ')})`, 422);
  return type as PurchasedItemType;
};

/**
 * An item that may be asked for on an MR, bought, or given a reorder level: never a finished goods item, never a template
 * (ERPNext: a template can't be transacted; its variants are; the database refuses one on any line too, 0208)
 */
export const assertBought = (item: { name: string; itemType: string; hasVariants?: boolean }, at?: string) => {
  if (!(PURCHASED_ITEM_TYPES as readonly string[]).includes(item.itemType)) {
    throw new DomainError(`${at ? `${at}: ` : ''}${item.name} is a finished goods item: it is made by production, never asked for on an MR or bought`, 422);
  }
  if (item.hasVariants) throw new DomainError(`${at ? `${at}: ` : ''}${item.name} is a template: choose one of its variants (a template is never bought, stocked or put on a line)`, 422);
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

/** A sheet size given in inches or cm, in inches (1 in = 2.54 cm), to 6 decimals */
export const sizeInInches = (value: number, unit: 'in' | 'cm'): number => (unit === 'cm' ? Math.round((value / 2.54) * 1e6) / 1e6 : value);

/**
 * Sheets in 1 kg of this paper: 1000 g ÷ (GSM × sheet area in m²); the trade's L × W × GSM ÷ 15500 (inches) or
 * L × W × GSM × 0.00001 (cm) is the weight of 100 sheets, the same figure
 */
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

/**
 * What one pack of an ink holds, in its stock unit (its packing in the ink master; SAP: the rounding value), or null: a
 * paper's packing is a count of sheets to a ream, not a pack it must be bought in, and an ink with no packing has none
 */
export const packSizeOf = (item: { itemType: string; attributes?: unknown }): number | null => {
  if (item.itemType !== 'ink') return null;
  const pack = Number((item.attributes as { packing?: unknown } | null | undefined)?.packing);
  return Number.isFinite(pack) && pack > 0 ? pack : null;
};

/** Up to the next whole pack: a tin can't be bought in part. The MR keeps the exact need; what is left over stays free stock */
export const inWholePacks = (quantity: number, pack: number) => roundTo(Math.ceil(roundTo(quantity / pack, 6)) * pack, 3);

/** How an item is bought beyond its shortage: its pack, and a floor item's Reorder Quantity */
export interface BuyLot { pack: number | null; reorderQty: number | null; floor: boolean; moq?: number | null }

/**
 * What a shortage is bought as (SAP: net requirement first, then the lot size, rounding last): a floor item, bought in
 * big packs for many jobs, at least its Reorder Quantity; then whole packs. What is more than the shortage goes to stock
 */
export const buyLot = (short: number, lot: BuyLot) => {
  if (short <= 0) return 0;
  const wanted = Math.max(lot.floor && lot.reorderQty ? Math.max(short, lot.reorderQty) : short, lot.moq ?? 0);
  return lot.pack ? inWholePacks(wanted, lot.pack) : wanted;
};
