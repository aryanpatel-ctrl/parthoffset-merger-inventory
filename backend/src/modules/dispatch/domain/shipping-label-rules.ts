import { DomainError } from '../../../core/domain-error';
import { optionalText } from '../../../common/fields';

/**
 * Shipping label rules (domain: no database), as the current app's Shipping Label form, controller and PDF have
 * them: the receiver, sender, product, packing, quantity and shippers required; NOS (pieces per bundle) and Bundle
 * (bundles per shipper) both or neither, each at least 1; with both, the shippers are worked out from the quantity
 * (a part-filled last shipper kept separate, or its pieces added to the last full one: say which when the quantity
 * is not a whole number of shippers) and each box shows its own quantity and packing. The layout the PDF prints:
 * the setting dispatch.label_layout (95 × 67 mm labels, 2 × 4 on an A4 page to start).
 */
export const PARTIAL_HANDLING = ['separate', 'add_to_last'] as const;
export type PartialHandling = (typeof PARTIAL_HANDLING)[number];
export const LABEL_LAYOUT = { page: 'A4', columns: 2, rows: 4, perPage: 8, labelWidthMm: 95, labelHeightMm: 67, gapMm: 5 } as const;
/** The setting (owner 2026-11-22: the sheet was typed): labels across and down an A4 page, their size and the gap */
export const LABEL_LAYOUT_SETTING = 'dispatch.label_layout';
export interface LabelLayoutSetting { columns: number; rows: number; labelWidthMm: number; labelHeightMm: number; gapMm: number }
export type LabelLayout = LabelLayoutSetting & { page: 'A4'; perPage: number };
export const A4_MM = { width: 210, height: 297 };
/** A layout that fits on an A4 page (the grid and its gaps) */
export const fitsA4 = (l: LabelLayoutSetting) =>
  l.columns * l.labelWidthMm + (l.columns - 1) * l.gapMm <= A4_MM.width && l.rows * l.labelHeightMm + (l.rows - 1) * l.gapMm <= A4_MM.height;
/** The layout the PDF prints: the setting's, else the starting one */
export const labelLayoutOf = (l: LabelLayoutSetting | null | undefined): LabelLayout => {
  const v = l && fitsA4(l) ? l : LABEL_LAYOUT;
  return { page: 'A4', columns: v.columns, rows: v.rows, labelWidthMm: v.labelWidthMm, labelHeightMm: v.labelHeightMm, gapMm: v.gapMm, perPage: v.columns * v.rows };
};

export interface LabelInput {
  companyName?: unknown; senderCompanyName?: unknown; contact?: unknown; productName?: unknown; packing?: unknown; quantity?: unknown;
  nos?: unknown; bundle?: unknown; shipperDimension?: unknown; netWt?: unknown; grossWt?: unknown; shippingAddress?: unknown; deliveryAtType?: unknown;
  consigneeName?: unknown; consigneeAddress?: unknown; consigneeGst?: unknown; billingAddress?: unknown; totalBoxes?: unknown; partialShipperHandling?: unknown;
}

const required = (value: unknown, message: string, max: number, tooLong: string): string => {
  const text = optionalText(value, message, Number.MAX_SAFE_INTEGER);
  if (!text) throw new DomainError(message, 422);
  if (text.length > max) throw new DomainError(tooLong, 422);
  return text;
};

/** A whole number from a number or a numeric text ("5000"); none when empty */
const wholeOf = (value: unknown, message: string): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (!(typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 1_000_000_000)) throw new DomainError(message, 422);
  return n;
};

/** Shippers for this quantity at nos × bundle a shipper (the current form's sum): the part-filled one counted, or added to the last */
export const shippersFor = (quantity: number, perShipper: number, handling: PartialHandling | null): number => {
  const full = Math.floor(quantity / perShipper);
  if (quantity % perShipper > 0 && handling === 'add_to_last') return Math.max(1, full);
  return Math.ceil(quantity / perShipper);
};

/** A label's fields, checked; NOS and Bundle give the packing (when not typed) and the shippers */
export const checkLabel = (input: LabelInput) => {
  const companyName = required(input.companyName, 'Company Name is required.', 100, 'Company Name cannot exceed 100 characters.');
  const senderCompanyName = required(input.senderCompanyName, 'Company Name is required.', 100, 'Company Name cannot exceed 100 characters.');
  const contact = optionalText(input.contact, 'Batch Number', 50);
  const productName = required(input.productName, 'Product Name is required.', 200, 'Product Name cannot exceed 200 characters.');
  const shippingAddress = required(input.shippingAddress, 'Receiver is required.', 1000, 'The receiver\'s address cannot exceed 1000 characters.');
  const billingAddress = required(input.billingAddress, 'Sender is required.', 1000, 'The sender\'s address cannot exceed 1000 characters.');
  const quantity = wholeOf(input.quantity, 'The quantity is a whole number of pieces, more than 0');
  if (quantity === null) throw new DomainError('Quantity is required.', 422);
  const hasNos = !(input.nos === undefined || input.nos === null || input.nos === '');
  const hasBundle = !(input.bundle === undefined || input.bundle === null || input.bundle === '');
  if (hasNos !== hasBundle) throw new DomainError('Please provide both NOS and Bundle, or leave both empty.', 422);
  const nos = hasNos ? wholeOf(input.nos, 'NOS must be a valid number greater than 0.') : null;
  const bundle = hasBundle ? wholeOf(input.bundle, 'Bundle must be a valid number greater than 0.') : null;
  const handlingText = optionalText(input.partialShipperHandling, 'Partial shipper handling', 20);
  if (handlingText && !(PARTIAL_HANDLING as readonly string[]).includes(handlingText)) throw new DomainError(`The leftover pieces go in a separate shipper or are added to the last (${PARTIAL_HANDLING.join(' or ')})`, 422);
  let handling = handlingText as PartialHandling | null;
  let totalBoxes = wholeOf(input.totalBoxes, 'Total boxes must be a valid number greater than or equal to 1');
  let packing = optionalText(input.packing, 'Packing', 100);
  if (nos !== null && bundle !== null) {
    const per = nos * bundle;
    if (quantity % per !== 0 && !handling) throw new DomainError('Please select how to handle the leftover pieces.', 422);
    if (quantity % per === 0) handling = null;
    const boxes = shippersFor(quantity, per, handling);
    if (totalBoxes !== null && totalBoxes !== boxes) throw new DomainError(`${quantity} pieces at ${per} a shipper (${nos} Nos x ${bundle} Bundle) are ${boxes} shippers, not ${totalBoxes}`, 422);
    totalBoxes = boxes;
    packing = packing ?? `${nos} Nos x ${bundle} Bundle`;
  }
  if (!packing) throw new DomainError('Packing is required.', 422);
  if (totalBoxes === null) throw new DomainError('Shipper Number is required.', 422);
  if (totalBoxes > 10_000) throw new DomainError('At most 10000 shippers on one label set', 422);
  return {
    companyName, senderCompanyName, contact, productName, packing, quantity, nos, bundle, totalBoxes, partialShipperHandling: handling,
    shipperDimension: optionalText(input.shipperDimension, 'Shipper size', 50),
    netWt: optionalText(input.netWt, 'Net weight', 20),
    grossWt: optionalText(input.grossWt, 'Gross weight', 20),
    shippingAddress, billingAddress,
    deliveryAtType: optionalText(input.deliveryAtType, 'Delivery at', 20),
    consigneeName: optionalText(input.consigneeName, 'Consignee name', 200),
    consigneeAddress: optionalText(input.consigneeAddress, 'Consignee address', 1000),
    consigneeGst: optionalText(input.consigneeGst, 'Consignee GST', 20),
  };
};

export interface LabelBox { boxNo: number; totalBoxes: number; quantity: number; quantityText: string; packing: string }

/**
 * Each shipper's quantity and packing, as the current PDF prints them. With NOS and Bundle: full shippers of
 * nos × bundle, and the leftover either in a last shipper of its own ("100 Nos x 2 Bundle + 50 Box") or added to
 * the last full one ("1000 + 50 = 1050"); without them every box shows the whole quantity. (A leftover added when
 * there is no full shipper is that shipper alone: the current PDF counted the full shipper's bundles in too.)
 */
export const labelBoxes = (l: { quantity: number; nos: number | null; bundle: number | null; packing: string; totalBoxes: number; partialShipperHandling: string | null }): LabelBox[] => {
  const boxes: LabelBox[] = [];
  const per = l.nos && l.bundle ? l.nos * l.bundle : null;
  const box = (i: number, quantity: number, quantityText = String(quantity), packing = l.packing) => boxes.push({ boxNo: i + 1, totalBoxes: l.totalBoxes, quantity, quantityText, packing });
  for (let i = 0; i < l.totalBoxes; i += 1) {
    if (!per || !l.nos) {
      box(i, l.quantity);
      continue;
    }
    const full = Math.floor(l.quantity / per);
    const rest = l.quantity % per;
    const bundlesOf = (pieces: number) => ({ whole: Math.floor(pieces / (l.nos as number)), loose: pieces % (l.nos as number) });
    if (rest > 0 && l.partialShipperHandling === 'add_to_last') {
      if (i < l.totalBoxes - 1) {
        box(i, per);
      } else if (full === 0) {
        const b = bundlesOf(rest);
        box(i, rest, String(rest), `${l.nos} Nos x ${b.whole} Bundle${b.loose ? ` + ${b.loose} Box` : ''}`);
      } else {
        const b = bundlesOf(rest);
        const bundles = (l.bundle as number) + b.whole;
        const last = per + rest;
        if (b.loose) box(i, last, `${l.nos * bundles} + ${b.loose} = ${last}`, `${l.nos} Nos x ${bundles} Bundle + ${b.loose} Box`);
        else box(i, last, String(last), `${l.nos} Nos x ${bundles} Bundle`);
      }
    } else if (i === full && rest > 0) {
      const b = bundlesOf(rest);
      box(i, rest, String(rest), `${l.nos} Nos x ${b.whole} Bundle${b.loose ? ` + ${b.loose} Box` : ''}`);
    } else {
      box(i, per);
    }
  }
  return boxes;
};

/** "30x20x15 Cm" from "30 * 20 * 15 cm" (as the PDF prints the shipper size); none when empty */
export const shipperSizeText = (raw: string | null): string | null => {
  const s = (raw || '').trim().replace(/\s*[*xX]\s*/g, 'x').replace(/\s*cm$/gi, '').trim();
  return s ? `${s} Cm` : null;
};

/** "12.5 Kg" from "12.5 kgs" (as the PDF prints the weights); none when empty */
export const weightText = (raw: string | null): string | null => {
  const s = (raw || '').trim().replace(/\s*kgs?\.?/gi, '').trim();
  return s ? `${s} Kg` : null;
};

/** An address on one line, its lines joined by commas (as the PDF prints it) */
export const addressLine = (raw: string): string => raw.replace(/\\n/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean).join(', ').replace(/,\s*,/g, ',').replace(/\s+/g, ' ');
