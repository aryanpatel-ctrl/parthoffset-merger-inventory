import { PDFDocument, PDFFont, PDFPage, rgb, StandardFonts } from 'pdf-lib';
import { clean } from '../../integration/pdf/pdf-writer';
import { LabelBox, LabelLayout } from './domain/shipping-label-rules';

/**
 * The shipping labels' PDF (the current app's main:backend/modules/shippingLabel/utils/generateShippingLabelPdf.js, with
 * pdf-lib instead of pdfkit): 95 × 67 mm labels, 2 × 4 on an A4 page, centred, one label per shipper, each with the
 * product, batch, its own packing and quantity, the shipper size, "Box n of N", the weights, the receiver and the
 * sender with their addresses on one line. Renders what ShippingLabelService.printData gives; nothing is worked out here.
 */
export interface LabelPrint {
  fileName: string;
  sender: { name: string; address: string };
  receiver: { name: string; address: string };
  productName: string;
  batchNo: string | null;
  shipperSize: string | null;
  netWt: string | null;
  grossWt: string | null;
  totalBoxes: number;
  boxes: LabelBox[];
  /** The sheet: labels across and down, their size and gap (setting dispatch.label_layout) */
  layout: LabelLayout;
}

const MM = 72 / 25.4;
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const BLACK = rgb(0, 0, 0);
const GREY = rgb(0.53, 0.53, 0.53);

type Fonts = { regular: PDFFont; bold: PDFFont };

/** Text split into lines that fit a width (long words cut) */
const wrap = (font: PDFFont, value: string, size: number, maxWidth: number): string[] => {
  const lines: string[] = [];
  let current = '';
  for (const word of clean(value).split(/\s+/).filter(Boolean)) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) current = next;
    else {
      if (current) lines.push(current);
      let w = word;
      while (font.widthOfTextAtSize(w, size) > maxWidth && w.length > 1) w = w.slice(0, -1);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
};

/** "Label: value" on one line, the label bold; the value cut to the width left */
const pair = (page: PDFPage, f: Fonts, x: number, y: number, label: string, value: string, size: number, maxWidth: number, boldValue = false) => {
  page.drawText(label, { x, y, size, font: f.bold, color: BLACK });
  const lw = f.bold.widthOfTextAtSize(label, size);
  const font = boldValue ? f.bold : f.regular;
  let v = clean(value);
  while (v && font.widthOfTextAtSize(v, size) > maxWidth - lw) v = v.slice(0, -1);
  if (v) page.drawText(v, { x: x + lw, y, size, font, color: BLACK });
};

const hline = (page: PDFPage, x1: number, x2: number, y: number, dashed = false) => page.drawLine({
  start: { x: x1, y }, end: { x: x2, y }, thickness: dashed ? 0.5 : 0.6, color: dashed ? GREY : BLACK, ...(dashed ? { dashArray: [1.5, 1.5] } : {}),
});

/** One label: its top-left corner at (x, top) */
const drawLabel = (page: PDFPage, f: Fonts, x: number, top: number, print: LabelPrint, box: LabelBox) => {
  const width = print.layout.labelWidthMm * MM;
  const height = print.layout.labelHeightMm * MM;
  const padX = 8;
  const inner = width - 2 * padX;
  const tx = x + 10;
  let y = top - 7 - 9.5;

  // Product (bold, wrapped under its label on two lines at most) and batch
  const productLines = wrap(f.bold, `Product: ${print.productName}`, 9.5, inner - 4).slice(0, 2);
  for (const l of productLines) { page.drawText(l, { x: tx, y, size: 9.5, font: f.bold, color: BLACK }); y -= 12; }
  y -= 2;
  if (print.batchNo) { pair(page, f, tx, y, 'Batch No: ', print.batchNo, 8.5, inner - 4); y -= 12; }

  // The table: packing | qty, shipper size | box n of N
  const tableTop = y + 8.5 + 3.5;
  const rowH = 16.5;
  const col2 = x + padX + 166;
  const packSize = box.packing.length > 24 ? 7.5 : 8.5;
  pair(page, f, tx, tableTop - 3.5 - 8.5, 'Packing: ', box.packing, packSize, col2 - tx - 2);
  const qtySize = box.quantityText.length > 15 ? 7 : box.quantityText.length > 10 ? 7.5 : 8.5;
  pair(page, f, col2 + 4, tableTop - 3.5 - 8.5, 'Qty: ', box.quantityText, qtySize, x + width - padX - col2 - 4);
  const line1 = tableTop - rowH;
  hline(page, x + padX, x + padX + inner, line1);
  if (print.shipperSize) pair(page, f, tx, line1 - 3.5 - 8.5, 'Shipper Size : ', print.shipperSize, 8.5, col2 - tx - 2);
  pair(page, f, col2 + 4, line1 - 3.5 - 8.5, 'Box : ', `${box.boxNo} of ${box.totalBoxes}`, 8.5, x + width - padX - col2 - 4, true);
  const line2 = line1 - rowH;
  hline(page, x + padX, x + padX + inner, line2);
  page.drawLine({ start: { x: col2, y: tableTop }, end: { x: col2, y: line2 }, thickness: 0.6, color: BLACK });
  y = line2 - 4 - 8.5;

  // Weights
  pair(page, f, tx, y, 'Net Wt: ', `${print.netWt ?? ''}  |  `, 8.5, inner);
  const after = tx + f.bold.widthOfTextAtSize('Net Wt: ', 8.5) + f.regular.widthOfTextAtSize(clean(`${print.netWt ?? ''}  |  `), 8.5);
  pair(page, f, after, y, 'Gross Wt: ', print.grossWt ?? '', 8.5, x + width - padX - after);
  y -= 5;
  hline(page, x + padX, x + padX + inner, y, true);
  y -= 5 + 8.5;

  // Receiver and sender, their addresses on one line each (wrapped)
  for (const [label, party] of [['Receiver : ', print.receiver], ['Sender : ', print.sender]] as const) {
    pair(page, f, tx, y, label, party.name, 8.5, inner - 4, true);
    y -= 11;
    for (const l of wrap(f.regular, party.address, 7.5, inner - 4)) {
      if (y < top - height + 4) break;
      page.drawText(l, { x: tx, y, size: 7.5, font: f.regular, color: BLACK });
      y -= 8.5;
    }
    y -= 4;
  }

  page.drawRectangle({ x, y: top - height, width, height, borderColor: BLACK, borderWidth: 0.75 });
};

/** The labels' PDF. `at`: the label's own time, also the file's (the same label always gives the same file) */
export const renderShippingLabels = async (print: LabelPrint, at: Date): Promise<Buffer> => {
  const doc = await PDFDocument.create();
  doc.setCreationDate(at);
  doc.setModificationDate(at);
  doc.setTitle(clean(`Shipping labels: ${print.productName}`));
  doc.setAuthor(clean(print.sender.name));
  doc.setCreator('ParthOffset platform');
  doc.setProducer('pdf-lib');
  const f: Fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const { columns, rows, perPage, labelWidthMm, labelHeightMm, gapMm } = print.layout;
  const gridW = columns * labelWidthMm * MM + (columns - 1) * gapMm * MM;
  const gridH = rows * labelHeightMm * MM + (rows - 1) * gapMm * MM;
  const marginX = (PAGE_W - gridW) / 2;
  const marginY = (PAGE_H - gridH) / 2;
  let page: PDFPage | null = null;
  print.boxes.forEach((box, i) => {
    const slot = i % perPage;
    if (slot === 0) page = doc.addPage([PAGE_W, PAGE_H]);
    const r = Math.floor(slot / columns);
    const c = slot % columns;
    drawLabel(page as unknown as PDFPage, f, marginX + c * (labelWidthMm + gapMm) * MM, PAGE_H - marginY - r * (labelHeightMm + gapMm) * MM, print, box);
  });
  if (!page) doc.addPage([PAGE_W, PAGE_H]);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
};
