const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { supplierOf, companyOf } = require('./partySnapshot');

/**
 * Purchase Order as a PDF (A4), attached to the PO email and downloadable by staff and the supplier.
 * Built with pdf-lib's standard fonts, so text is limited to the Latin-1 range ("Rs." instead of the rupee sign).
 */

const PAGE = { width: 595.28, height: 841.89, margin: 36 };
const GREY = rgb(0.38, 0.42, 0.48);
const DARK = rgb(0.1, 0.12, 0.17);
const LINE = rgb(0.85, 0.87, 0.9);
const HEAD_BG = rgb(0.95, 0.96, 0.97);
const BRAND = rgb(0.17, 0.32, 0.51);

// One list of payment terms for every screen and document (enums.js); { net_30: 'Net 30 days', ... }
const PAYMENT_TERMS = Object.fromEntries(require('./enums').PAYMENT_TERMS.map((o) => [o.value, o.label]));
// The RFQ the supplier quoted on: this PO's own, or an earlier RFQ whose quotation was reused (re-order / increase)
const rfqNumberOf = (po) => po?.linkedRfq?.rfqNumber || po?.source?.rfq?.rfqNumber || po?.sourceQuote?.vendorRFQ?.rfqNumber || '';
const TRANSPORT = { road: 'Road', rail: 'Rail', air: 'Air', sea: 'Sea', courier: 'Courier', other: 'Other' };

// Standard PDF fonts only cover Latin-1: map common symbols and drop the rest
const clean = (value) => String(value ?? '')
  .replace(/₹/g, 'Rs.')
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[–—]/g, '-')
  .replace(/×/g, 'x')
  .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');

const money = (v) => `Rs. ${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plain = (v) => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const day = (v) => (v ? DAY.format(new Date(v)) : '-');

// Indian number words: 49790.5 -> "Forty Nine Thousand Seven Hundred Ninety Rupees and Fifty Paise Only"
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const twoDigits = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const threeDigits = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', twoDigits(n % 100)].filter(Boolean).join(' ');
const inWords = (amount) => {
  const total = Math.round((Number(amount) || 0) * 100);
  let rupees = Math.floor(total / 100);
  const paise = total % 100;
  if (rupees === 0 && paise === 0) return 'Zero Rupees Only';
  const parts = [];
  const crore = Math.floor(rupees / 1e7); rupees %= 1e7;
  const lakh = Math.floor(rupees / 1e5); rupees %= 1e5;
  const thousand = Math.floor(rupees / 1e3); rupees %= 1e3;
  if (crore) parts.push(`${crore >= 100 ? threeDigits(crore) : twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rupees) parts.push(threeDigits(rupees));
  const words = parts.join(' ');
  return `${words ? `${words} Rupees` : ''}${paise ? `${words ? ' and ' : ''}${twoDigits(paise)} Paise` : ''} Only`;
};

/** Requisition numbers of a PO: its MR, or all MRs of a combined PO (#9) */
const requisitionNos = (po) => [...new Set([po.materialRequisition?.requisitionNo, ...(po.materialRequisitions || []).map((m) => m?.requisitionNo)].filter(Boolean))].join(', ');

/**
 * The supplier block of a PO as the PO holds it (point-in-time rule 2026-10-24): its own copy of the supplier and its
 * own GSTIN / address; never the master's current values. Only a PO made before the copies existed falls back to the
 * master (what supplierOf gives it) where it holds nothing itself.
 */
const supplierBlockOf = (po) => {
  const party = supplierOf(po);
  const old = party.fromMaster;
  return {
    name: party.name || '-',
    address: po.supplierAddress || (old ? party.address : '') || '',
    gstNo: po.supplierGstNo || (old ? party.gstNo : '') || '',
  };
};

/**
 * @param {Object} po - PO (plain object) with supplier, materialRequisition, linkedRfq, sourceQuote populated where
 *   available; an earlier version is passed as the PO with that version's snapshot laid over it (versionOf)
 * @returns {Promise<Buffer>}
 */
const buildPoPdf = async (po) => {
  const c = companyOf(po);
  const doc = await PDFDocument.create();
  doc.setTitle(`Purchase Order ${po.poNumber}`);
  doc.setAuthor(c.name);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page;
  let y;
  const pages = [];
  const width = PAGE.width - PAGE.margin * 2;

  const text = (value, x, yy, { size = 9, f = font, color = DARK, maxWidth } = {}) => {
    let t = clean(value);
    // Cut text that does not fit its column
    if (maxWidth) while (t && f.widthOfTextAtSize(t, size) > maxWidth) t = t.slice(0, -1);
    page.drawText(t, { x, y: yy, size, font: f, color });
  };
  const right = (value, xRight, yy, opts = {}) => {
    const size = opts.size || 9;
    const f = opts.f || font;
    text(value, xRight - f.widthOfTextAtSize(clean(value), size), yy, opts);
  };
  // Split text into lines that fit a width
  const wrap = (value, maxWidth, size = 9, f = font) => {
    const words = clean(value).split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';
    words.forEach((w) => {
      const next = current ? `${current} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) <= maxWidth) current = next;
      else { if (current) lines.push(current); current = w; }
    });
    if (current) lines.push(current);
    return lines.length ? lines : [''];
  };
  const hr = (yy, color = LINE) => page.drawLine({ start: { x: PAGE.margin, y: yy }, end: { x: PAGE.width - PAGE.margin, y: yy }, thickness: 0.7, color });

  const newPage = () => {
    page = doc.addPage([PAGE.width, PAGE.height]);
    pages.push(page);
    y = PAGE.height - PAGE.margin;
  };
  const ensure = (needed, onBreak) => {
    if (y - needed < PAGE.margin + 30) {
      newPage();
      if (onBreak) onBreak();
    }
  };

  // ---------------- header
  newPage();
  text(c.name, PAGE.margin, y - 14, { size: 16, f: bold, color: BRAND });
  let hy = y - 28;
  [c.address, [c.phone, c.email].filter(Boolean).join('  |  '), c.gstin ? `GSTIN: ${c.gstin}` : ''].filter(Boolean).forEach((line) => {
    wrap(line, width * 0.55, 8).forEach((l) => { text(l, PAGE.margin, hy, { size: 8, color: GREY }); hy -= 10; });
  });
  right('PURCHASE ORDER', PAGE.width - PAGE.margin, y - 14, { size: 14, f: bold });
  right(po.revision > 0 ? `${po.poNumber}  Rev ${po.revision}` : po.poNumber, PAGE.width - PAGE.margin, y - 30, { size: 11, f: bold, color: BRAND });
  // The order's date is the day it was submitted (a draft can be days older); a draft PDF shows the draft's date
  right(`Date: ${day(po.submittedAt || po.createdAt)}`, PAGE.width - PAGE.margin, y - 44, { size: 9, color: GREY });
  y = Math.min(hy, y - 52) - 6;
  hr(y);
  y -= 16;

  // ---------------- supplier / order details
  const colW = width / 2 - 10;
  const leftX = PAGE.margin;
  const rightX = PAGE.margin + width / 2 + 10;
  text('SUPPLIER', leftX, y, { size: 8, f: bold, color: GREY });
  text('ORDER DETAILS', rightX, y, { size: 8, f: bold, color: GREY });
  y -= 13;
  const supplier = supplierBlockOf(po);
  const leftLines = [
    { t: supplier.name, b: true },
    ...wrap(supplier.address, colW, 9).map((t) => ({ t })),
    supplier.gstNo ? { t: `GSTIN: ${supplier.gstNo}` } : null,
    po.contactPerson || po.contactPhone ? { t: `Contact: ${[po.contactPerson, po.contactPhone].filter(Boolean).join(', ')}` } : null,
  ].filter(Boolean);
  const refs = [
    // The PO's own date (what was ordered, as in the email); the supplier's promise is a separate, labelled value
    ['Expected delivery', day(po.expectedDeliveryDate)],
    po.confirmedDeliveryDate && day(po.confirmedDeliveryDate) !== day(po.expectedDeliveryDate) ? ['Promised by supplier', day(po.confirmedDeliveryDate)] : null,
    ['Payment terms', PAYMENT_TERMS[po.paymentTerms] || po.paymentTerms || '-'],
    po.modeOfTransport ? ['Transport', TRANSPORT[po.modeOfTransport] || po.modeOfTransport] : null,
    requisitionNos(po) ? ['Requisition', requisitionNos(po)] : null,
    rfqNumberOf(po) ? ['RFQ', rfqNumberOf(po)] : null,
    po.sourceQuote?.quoteNumber ? ['Your quotation', po.sourceQuote.quoteNumber] : null,
  ].filter(Boolean);
  const blockTop = y;
  leftLines.forEach((l) => { text(l.t, leftX, y, { size: 9, f: l.b ? bold : font }); y -= 12; });
  let ry = blockTop;
  refs.forEach(([k, v]) => { text(k, rightX, ry, { size: 9, color: GREY }); text(v, rightX + 95, ry, { size: 9, maxWidth: colW - 95 }); ry -= 12; });
  y = Math.min(y, ry);
  if (po.deliveryAddress) {
    y -= 2;
    text('Deliver to', leftX, y, { size: 9, color: GREY });
    y -= 12;
    wrap(po.deliveryAddress, width, 9).forEach((l) => { text(l, leftX, y); y -= 12; });
  }
  y -= 8;

  // ---------------- items table
  const cols = [
    { key: '#', w: 20, align: 'left' },
    { key: 'Item', w: 190, align: 'left' },
    { key: 'HSN', w: 46, align: 'left' },
    { key: 'Qty', w: 50, align: 'right' },
    { key: 'Unit', w: 38, align: 'left' },
    { key: 'Rate', w: 56, align: 'right' },
    { key: 'GST %', w: 34, align: 'right' },
    { key: 'Amount', w: width - 434, align: 'right' },
  ];
  const drawHead = () => {
    page.drawRectangle({ x: PAGE.margin, y: y - 5, width, height: 17, color: HEAD_BG });
    let x = PAGE.margin + 4;
    cols.forEach((col) => {
      if (col.align === 'right') right(col.key, x + col.w - 8, y, { size: 8, f: bold, color: GREY });
      else text(col.key, x, y, { size: 8, f: bold, color: GREY });
      x += col.w;
    });
    y -= 18;
  };
  drawHead();
  (po.items || []).forEach((item, i) => {
    const nameLines = wrap(item.itemName, cols[1].w - 8, 9, bold);
    const specLines = item.specification ? wrap(item.specification, cols[1].w - 8, 7.5) : [];
    const rowHeight = Math.max(14, nameLines.length * 11 + specLines.length * 9 + 4);
    ensure(rowHeight + 4, drawHead);
    let x = PAGE.margin + 4;
    const values = [String(i + 1), null, item.hsnCode || '-', plain(item.quantity).replace(/\.00$/, ''), item.unit || '', plain(item.rate), `${item.gstPercent ?? 0}`, plain(item.taxableAmount ?? item.amount)];
    cols.forEach((col, ci) => {
      if (ci === 1) {
        let ly = y;
        nameLines.forEach((l) => { text(l, x, ly, { size: 9, f: bold }); ly -= 11; });
        specLines.forEach((l) => { text(l, x, ly, { size: 7.5, color: GREY }); ly -= 9; });
      } else if (col.align === 'right') right(values[ci], x + col.w - 8, y, { size: 9 });
      else text(values[ci], x, y, { size: 9, maxWidth: col.w - 6 });
      x += col.w;
    });
    y -= rowHeight;
    hr(y + 9);
    y -= 3;
  });
  y -= 6;

  // ---------------- totals
  const rows = [
    ['Subtotal', po.subtotal],
    po.discountAmount > 0 ? ['Discount', -po.discountAmount] : null,
    ['Taxable value', po.taxableAmount],
    ...(po.isInterState || po.igstAmount > 0 ? [['IGST', po.igstAmount]] : [['CGST', po.cgstAmount], ['SGST', po.sgstAmount]]),
    po.freightCharges > 0 ? ['Freight', po.freightCharges] : null,
    po.packingCharges > 0 ? ['Packing', po.packingCharges] : null,
    po.otherCharges > 0 ? ['Other charges', po.otherCharges] : null,
  ].filter(Boolean);
  ensure(rows.length * 13 + 50);
  const labelX = PAGE.width - PAGE.margin - 210;
  rows.forEach(([label, value]) => {
    text(label, labelX, y, { size: 9, color: GREY });
    right(money(value), PAGE.width - PAGE.margin, y, { size: 9 });
    y -= 13;
  });
  page.drawLine({ start: { x: labelX, y: y + 6 }, end: { x: PAGE.width - PAGE.margin, y: y + 6 }, thickness: 0.7, color: LINE });
  y -= 6;
  text('Grand Total', labelX, y, { size: 11, f: bold });
  right(money(po.totalAmount), PAGE.width - PAGE.margin, y, { size: 11, f: bold, color: BRAND });
  y -= 16;
  wrap(`Amount in words: ${inWords(po.totalAmount)}`, width, 8.5).forEach((l) => { ensure(12); text(l, PAGE.margin, y, { size: 8.5, color: GREY }); y -= 11; });
  y -= 8;

  // ---------------- terms
  const notes = [
    po.revision > 0 ? [`Revision ${po.revision}`, `This revised order replaces all earlier versions of ${po.poNumber}.${po.revisionReason ? ` Change: ${po.revisionReason}` : ''}`] : null,
    po.termsAndConditions ? ['Terms and conditions', po.termsAndConditions] : null,
    po.specialInstructions ? ['Special instructions', po.specialInstructions] : null,
    ['Please note', 'Quote our PO number on your invoice and delivery challan. Goods are accepted subject to inspection at our store.'],
  ].filter(Boolean);
  notes.forEach(([title, body]) => {
    ensure(28);
    text(title, PAGE.margin, y, { size: 9, f: bold });
    y -= 12;
    wrap(body, width, 8.5).forEach((l) => { ensure(12); text(l, PAGE.margin, y, { size: 8.5, color: GREY }); y -= 11; });
    y -= 6;
  });

  ensure(50);
  y -= 20;
  right(`For ${c.name}`, PAGE.width - PAGE.margin, y, { size: 9, f: bold });
  y -= 30;
  right('Authorised Signatory', PAGE.width - PAGE.margin, y, { size: 8.5, color: GREY });

  // ---------------- footer on every page
  pages.forEach((p, i) => {
    page = p;
    text(`${po.poNumber}${po.revision > 0 ? ` Rev ${po.revision}` : ''}  |  This is a computer generated purchase order.`, PAGE.margin, PAGE.margin - 14, { size: 7.5, color: GREY });
    right(`Page ${i + 1} of ${pages.length}`, PAGE.width - PAGE.margin, PAGE.margin - 14, { size: 7.5, color: GREY });
  });

  return Buffer.from(await doc.save());
};

/**
 * An earlier version of a PO exactly as it was sent: the PO with that version's snapshot (revisions[]) laid over it,
 * for its PDF and the "View version N" panel. null when the PO keeps no such version. A version kept before
 * 2026-10-24 has no party header of its own; the PO's current one then shows (the only one there is).
 */
const versionOf = (po, revision) => {
  const entry = (po?.revisions || []).find((r) => Number(r.revision) === Number(revision));
  if (!entry || !entry.snapshot) return null;
  return { ...po, ...entry.snapshot, revision: entry.revision, revisions: undefined, replacedAt: entry.replacedAt, replacedReason: entry.replacedReason };
};

module.exports = { buildPoPdf, inWords, PAYMENT_TERMS, versionOf, supplierBlockOf, rfqNumberOf };
