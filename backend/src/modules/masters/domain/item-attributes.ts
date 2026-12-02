/**
 * Item Attribute and item variants (domain: no database; ERPNext: Item Attribute, Item Variant Attribute, Item Variant
 * Settings; migrations 0207, 0208). A value is once per attribute however it is cased, spaced or punctuated: its key is
 * its letters, digits and decimal points, lower case ('Sinar  Mas', 'SINAR MAS' and 'Sinar-Mas.' are one; '23.5 x 18 in'
 * keeps its point), as the database's attribute_value_key works it out and keeps unique.
 */

/** The paper details a built-in attribute holds (items.attributes keeps their words for the readers) */
export const PAPER_FIELDS = {
  quality: { attribute: 'Paper Quality', label: 'Paper quality' },
  mill: { attribute: 'Paper Mill', label: 'Paper mill' },
  gsm: { attribute: 'GSM', label: 'GSM' },
  size: { attribute: 'Size', label: 'Size' },
} as const;
export type PaperField = keyof typeof PAPER_FIELDS;

/** The key a value is unique by in its attribute (null: it has no letter or digit) */
export const attributeValueKey = (value: unknown): string | null => {
  const key = String(value ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}.]+|\.(?!\d)|(?<!\d)\./gu, '');
  return key || null;
};

/** A value as typed, tidied: one space between words, trimmed (null: empty) */
export const attributeValueName = (value: unknown): string | null => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 140) || null;

/** A number as the words keep it: no trailing zeros (23.50 → 23.5) */
const plain = (n: number) => String(Number(n.toFixed(3)));

/** A sheet size as the Size attribute names it: "23 x 36 in" (inches); null when either side is missing */
export const sizeValue = (widthIn: unknown, lengthIn: unknown): string | null => {
  const w = Number(widthIn);
  const l = Number(lengthIn);
  return widthIn !== undefined && widthIn !== null && lengthIn !== undefined && lengthIn !== null && w > 0 && l > 0 ? `${plain(w)} x ${plain(l)} in` : null;
};

/** A Size value's width and length in inches, or null when it is not one ("23 x 36 in") */
export const sizeOf = (value: string): { widthIn: number; lengthIn: number } | null => {
  const m = /^(\d+(?:\.\d+)?) x (\d+(?:\.\d+)?) in$/.exec(value.trim());
  return m ? { widthIn: Number(m[1]), lengthIn: Number(m[2]) } : null;
};

/** A Size value's abbreviation: "23X36" */
export const sizeAbbr = (value: string) => value.replace(/ in$/, '').replace(/\s+/g, '').toUpperCase();

/**
 * The setting: a value, HSN code or type typed on an item (or a machine, a tool) that its master lacks is added to the
 * master (true, the default: as before, when they were typed text), or refused until it is added there (false)
 */
export const ADD_TYPED_VALUES = 'masters.add_typed_values';

/**
 * ERPNext's Item Variant Settings: the fields a variant copies from its template when it is made (and, with
 * VARIANT_UPDATE on, whenever the template changes). The item's own: code, name, attributes, stock and documents never
 */
export const VARIANT_FIELDS = 'masters.item_variant_fields';
export const VARIANT_FIELD_CHOICES = ['description', 'stockUom', 'itemGroupId', 'hsnCode', 'taxes', 'purchaseUom', 'paperTypeId', 'shelfLifeDays', 'stockSection', 'overDeliveryReceiptAllowance'] as const;
export type VariantField = (typeof VARIANT_FIELD_CHOICES)[number];
/** ERPNext's do_not_update_variants, the other way round: on (the default), a template's change reaches its variants */
export const VARIANT_UPDATE = 'masters.item_variant_update';
