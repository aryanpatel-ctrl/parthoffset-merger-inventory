import { day, inWords, qty } from '../mail/format';
import { Letterhead, wordOf } from '../mail/letterhead';
import { clean, GREY, PAGE, PdfWriter, plain } from './pdf-writer';

/**
 * The PO, RFQ and debit note as PDFs (A4, on the letterhead), each a plain function of the document's data as it
 * was frozen: the PO's supplier and company copies from when it was sent, its lines (never edited once sent), the
 * debit note's amounts and supplier copy from when it was raised. Layout of the PO follows the current app's
 * poPdf.service.js.
 */

export interface Party { name: string; code?: string | null; address?: string | null; city?: string | null; state?: string | null; pincode?: string | null; gstin?: string | null; phone?: string | null; email?: string | null }
export interface Logo { content: Buffer; mimeType: string }

export const partyLines = (p: Party): { t: string; b?: boolean }[] => [
  { t: p.name, b: true },
  ...(p.address ? [{ t: p.address }] : []),
  ...([p.city, p.state, p.pincode].filter(Boolean).length ? [{ t: [p.city, p.state, p.pincode].filter(Boolean).join(', ') }] : []),
  ...(p.gstin ? [{ t: `GSTIN: ${p.gstin}` }] : []),
  ...(p.phone || p.email ? [{ t: [p.phone, p.email].filter(Boolean).join('  |  ') }] : []),
];

/** The MRs a PO buys for, in order; past two (a line of the box holds about two), the first and how many more */
export const requisitionsShown = (numbers: string[]): string => {
  const sorted = [...numbers].sort();
  return sorted.length <= 2 ? sorted.join(', ') : `${sorted[0]} and ${sorted.length - 1} more`;
};

/** The GST lines: IGST for another state, CGST + SGST for ours */
const gstRows = (d: { isInterState: boolean; igstAmount: number; cgstAmount: number; sgstAmount: number }): [string, number][] => (d.isInterState || d.igstAmount > 0
  ? [['IGST', d.igstAmount]]
  : [['CGST', d.cgstAmount], ['SGST', d.sgstAmount]]);

// ------------------------------------------------------------------ PO

export interface PoPdfData {
  company: Letterhead; logo: Logo | null; timeZone: string;
  number: string | null; draft: boolean; date: Date; supplier: Party;
  deliveryDate: string | null; paymentTermsLabel: string | null; modeOfTransportLabel: string | null; requisitions: string[]; rfqNumber: string | null; quoteNumbers: string[];
  /** The plant the goods go to (its name and address); none: the letterhead's */
  deliverTo?: { name: string; address: string | null } | null;
  /** inStock: what it comes to in the unit it is stocked in, for a line bought in another ("= 3,000 Sheets") */
  lines: { itemName: string; hsnCode: string | null; quantity: number; uom: string; rate: number; gstPercent: number; taxableAmount: number; specification?: string | null; inStock?: string | null }[];
  subtotal: number; discountAmount: number; taxableAmount: number; cgstAmount: number; sgstAmount: number; igstAmount: number; isInterState: boolean;
  freightCharges: number; packingCharges: number; otherCharges: number; totalAmount: number; remarks: string | null;
  onHold: boolean; cancelled: boolean;
}

export const poPdf = async (d: PoPdfData): Promise<Buffer> => {
  const label = d.number || 'DRAFT';
  const w = await PdfWriter.create(`Purchase Order ${label}`, d.company.name, d.date);
  await w.letterhead(d.company, d.logo, 'PURCHASE ORDER', d.draft ? 'DRAFT (not sent)' : label, `Date: ${day(d.date, d.timeZone)}`, { draft: d.draft });
  if (d.cancelled || d.onHold) {
    w.text(d.cancelled ? 'CANCELLED: please do not dispatch' : 'ON HOLD: please do not dispatch until we tell you to go ahead', PAGE.margin, w.y, { size: 10, bold: true, color: GREY });
    w.y -= 16;
  }
  w.blocks('SUPPLIER', partyLines(d.supplier), 'ORDER DETAILS', [
    ['Delivery by', day(d.deliveryDate, d.timeZone)],
    ['Payment terms', d.paymentTermsLabel || '-'],
    ...(d.modeOfTransportLabel ? [['Transport', d.modeOfTransportLabel] as [string, string]] : []),
    ...(d.requisitions.length ? [['Requisition', requisitionsShown(d.requisitions)] as [string, string]] : []),
    ...(d.rfqNumber ? [['RFQ', d.rfqNumber] as [string, string]] : []),
    ...(d.quoteNumbers.length ? [['Your quotation', d.quoteNumbers.join(', ')] as [string, string]] : []),
  ]);
  // Where the goods go: the PO's plant (owner 2026-11-22: a second plant's PO said the head office), else the letterhead's
  const deliverTo = d.deliverTo ? [d.deliverTo.name, d.deliverTo.address].filter(Boolean).join(', ') : d.company.address ? `${d.company.name}, ${d.company.address}` : null;
  if (deliverTo) {
    w.text('Deliver to', PAGE.margin, w.y, { size: 9, color: GREY });
    w.y -= 12;
    for (const l of w.wrap(deliverTo, w.width, 9)) { w.text(l, PAGE.margin, w.y); w.y -= 12; }
    w.y -= 8;
  }
  w.table([
    { key: '#', w: 20 }, { key: 'Item', w: 190 }, { key: 'HSN', w: 46 }, { key: 'Qty', w: 50, align: 'right' }, { key: 'Unit', w: 38 },
    { key: 'Rate', w: 56, align: 'right' }, { key: 'GST %', w: 34, align: 'right' }, { key: 'Amount', w: w.width - 434, align: 'right' },
  ], d.lines.map((l, i) => ({ cells: [String(i + 1), l.itemName, l.hsnCode || '-', qty(l.quantity), l.uom, plain(l.rate), String(l.gstPercent), plain(l.taxableAmount)], sub: [l.specification, l.inStock].filter(Boolean).join(' · ') || undefined })));
  w.totals([
    ['Subtotal', d.subtotal],
    ...(d.discountAmount > 0 ? [['Discount', -d.discountAmount] as [string, number]] : []),
    ['Taxable value', d.taxableAmount],
    ...gstRows(d),
    ...(d.freightCharges > 0 ? [['Freight', d.freightCharges] as [string, number]] : []),
    ...(d.packingCharges > 0 ? [['Packing', d.packingCharges] as [string, number]] : []),
    ...(d.otherCharges > 0 ? [['Other charges', d.otherCharges] as [string, number]] : []),
  ], ['Grand Total', d.totalAmount]);
  w.paragraph(`Amount in words: ${inWords(d.totalAmount)}`);
  w.y -= 8;
  w.notes([
    ...(d.remarks ? [['Special instructions', d.remarks] as [string, string]] : []),
    ['Please note', wordOf(d.company, 'poNote')],
  ]);
  w.signature(d.company.name);
  return w.save(`${clean(label)}  |  This is a computer generated purchase order.`);
};

// ------------------------------------------------------------------ RFQ

export interface RfqPdfData {
  company: Letterhead; logo: Logo | null; timeZone: string;
  number: string; draft: boolean; date: Date; supplier: Party | null; quoteDeadline: string | null; paymentTermsLabel: string | null;
  deliveryTerms: string | null; validityDays: number | null; remarks: string | null;
  lines: { itemName: string; specification: string | null; quantity: number; uom: string; inStock?: string | null }[];
}

export const rfqPdf = async (d: RfqPdfData): Promise<Buffer> => {
  const w = await PdfWriter.create(`Request for Quotation ${d.number}`, d.company.name, d.date);
  await w.letterhead(d.company, d.logo, 'REQUEST FOR QUOTATION', d.draft ? `${d.number} (DRAFT)` : d.number, `Date: ${day(d.date, d.timeZone)}`, { draft: d.draft });
  w.blocks(d.supplier ? 'VENDOR' : 'TO', d.supplier ? partyLines(d.supplier) : [{ t: 'All invited suppliers', b: true }], 'TERMS', [
    ['Quotation due by', day(d.quoteDeadline, d.timeZone)],
    ['Payment terms', d.paymentTermsLabel || '-'],
    ...(d.validityDays ? [['Valid for', `${d.validityDays} days`] as [string, string]] : []),
  ]);
  w.table([{ key: '#', w: 24 }, { key: 'Item', w: 300 }, { key: 'Qty', w: 90, align: 'right' }, { key: 'Unit', w: w.width - 414 }],
    d.lines.map((l, i) => ({ cells: [String(i + 1), l.itemName, qty(l.quantity), l.uom], sub: [l.inStock, l.specification].filter(Boolean).join(' · ') || undefined })));
  w.notes([
    ...(d.deliveryTerms ? [['Delivery terms', d.deliveryTerms] as [string, string]] : []),
    ...(d.remarks ? [['Instructions from the buyer', d.remarks] as [string, string]] : []),
    ['Please note', wordOf(d.company, 'rfqNote')],
  ]);
  w.signature(d.company.name);
  return w.save(`${clean(d.number)}  |  This is a computer generated request for quotation.`);
};

// ------------------------------------------------------------------ debit note

export interface DebitNotePdfData {
  company: Letterhead; logo: Logo | null; timeZone: string;
  number: string; date: Date; supplier: Party; poNumber: string | null; returnNumber: string | null; settled: boolean; settlementReference: string | null;
  /** A charges line (the PO's freight and other charges on the rejected goods) has no quantity */
  lines: { itemName: string; hsnCode?: string | null; quantity: number | null; uom: string | null; reason: string; unitValue: number; taxableAmount: number; gstPercent: number; amount: number }[];
  /** Of the taxable amount, the charges line's */
  chargesAmount: number;
  taxableAmount: number; cgstAmount: number; sgstAmount: number; igstAmount: number; isInterState: boolean; totalAmount: number;
}

export const debitNotePdf = async (d: DebitNotePdfData): Promise<Buffer> => {
  const w = await PdfWriter.create(`Debit Note ${d.number}`, d.company.name, d.date);
  await w.letterhead(d.company, d.logo, 'DEBIT NOTE', d.number, `Date: ${day(d.date, d.timeZone)}`);
  w.blocks('SUPPLIER', partyLines(d.supplier), 'AGAINST', [
    ...(d.poNumber ? [['Purchase order', d.poNumber] as [string, string]] : []),
    ...(d.returnNumber ? [['Purchase return', d.returnNumber] as [string, string]] : []),
    ['Status', d.settled ? `Settled${d.settlementReference ? ` (${d.settlementReference})` : ''}` : 'Open'],
  ]);
  // As the current app's debit note email: what was rejected and why, its value before GST
  w.table([
    { key: '#', w: 20 }, { key: 'Item', w: 140 }, { key: 'HSN', w: 50 }, { key: 'Rejected', w: 70, align: 'right' }, { key: 'Reason', w: 100 }, { key: 'Rate', w: 50, align: 'right' },
    { key: 'GST %', w: 34, align: 'right' }, { key: 'Value', w: w.width - 464, align: 'right' },
  ], d.lines.map((l, i) => ({ cells: [String(i + 1), l.itemName, l.hsnCode || '-', l.quantity === null ? '-' : `${qty(l.quantity)} ${l.uom ?? ''}`.trim(), l.reason, plain(l.unitValue), String(l.gstPercent), plain(l.taxableAmount)] })));
  w.totals([
    ['Value of goods', Math.round((d.taxableAmount - d.chargesAmount) * 100) / 100],
    ...(d.chargesAmount > 0 ? [['Freight and charges', d.chargesAmount] as [string, number]] : []),
    ...gstRows(d),
  ], ['Total', d.totalAmount]);
  w.paragraph(`Amount in words: ${inWords(d.totalAmount)}`);
  w.y -= 8;
  w.notes([['Please note', wordOf(d.company, 'debitNoteNote', { return: d.returnNumber ?? '-' })]]);
  w.signature(d.company.name);
  return w.save(`${clean(d.number)}  |  This is a computer generated debit note.`);
};
