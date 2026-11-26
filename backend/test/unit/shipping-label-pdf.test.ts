/**
 * The shipping labels' PDF (src/modules/dispatch/shipping-label-pdf.ts), pure: the print data rendered as the current
 * app's PDF lays it out (95 × 67 mm labels, 2 × 4 on an A4 page): one label per box, the pages it needs, a file that
 * opens, the same file for the same label and time.
 */
import { PDFDocument } from 'pdf-lib';
import { describe, expect, test } from 'vitest';
import { fitsA4, labelBoxes, labelLayoutOf } from '../../src/modules/dispatch/domain/shipping-label-rules';
import { LabelPrint, renderShippingLabels } from '../../src/modules/dispatch/shipping-label-pdf';

const print = (totalBoxes: number, over: Partial<LabelPrint> = {}): LabelPrint => ({
  fileName: `shipping_labels_${totalBoxes}_boxes.pdf`,
  sender: { name: 'Parth Offset Pvt Ltd', address: 'Plot 12, Example Industrial Estate, Ring Road, Sampleville, Gujarat 380001' },
  receiver: { name: 'Acme Pharma Ltd', address: '17 B Example Industrial Estate, Mumbai, Maharashtra 400093' },
  productName: 'Demo 40 carton 300 GSM with a long name that has to wrap on the label',
  batchNo: 'B-2611', shipperSize: '30x20x15 Cm', netWt: '12 Kg', grossWt: '12.8 Kg', totalBoxes,
  boxes: labelBoxes({ quantity: totalBoxes * 500 - 250, nos: 100, bundle: 5, packing: '100 Nos x 5 Bundle', totalBoxes, partialShipperHandling: 'separate' }),
  layout: labelLayoutOf(null),
  ...over,
});
const at = new Date('2026-10-31T06:30:00Z');

describe('the shipping labels\' PDF', () => {
  test('8 labels to an A4 page: 1, 8, 9 and 17 boxes take 1, 1, 2 and 3 pages', async () => {
    for (const [boxes, pages] of [[1, 1], [8, 1], [9, 2], [17, 3]]) {
      const pdf = await PDFDocument.load(await renderShippingLabels(print(boxes), at));
      expect([boxes, pdf.getPageCount()]).toEqual([boxes, pages]);
      const { width, height } = pdf.getPage(0).getSize();
      expect([Math.round(width), Math.round(height)]).toEqual([595, 842]);
    }
  });

  test('a file that opens, dated and titled; the same label and time give the same bytes; symbols outside Latin-1 do not break it', async () => {
    const a = await renderShippingLabels(print(9), at);
    expect(a.subarray(0, 5).toString()).toBe('%PDF-');
    const doc = await PDFDocument.load(a);
    expect([doc.getTitle(), doc.getCreationDate()?.toISOString()]).toEqual(['Shipping labels: Demo 40 carton 300 GSM with a long name that has to wrap on the label', at.toISOString()]);
    expect((await renderShippingLabels(print(9), at)).equals(a)).toBe(true);
    const odd = await renderShippingLabels(print(2, { receiver: { name: 'Mehta ₹ “Pharma” – Unit 2', address: 'अहमदाबाद, Gujarat' }, batchNo: null, shipperSize: null, netWt: null, grossWt: null }), at);
    expect((await PDFDocument.load(odd)).getPageCount()).toBe(1);
  });

  test('the sheet is the setting\'s (dispatch.label_layout): 3 × 7 smaller labels give fewer pages; one that does not fit A4 falls back', async () => {
    const small = labelLayoutOf({ columns: 3, rows: 7, labelWidthMm: 63, labelHeightMm: 38, gapMm: 2 });
    expect(small.perPage).toBe(21);
    const pdf = await PDFDocument.load(await renderShippingLabels(print(30, { layout: small }), at));
    expect(pdf.getPageCount()).toBe(2);
    expect(fitsA4({ columns: 3, rows: 4, labelWidthMm: 95, labelHeightMm: 67, gapMm: 5 })).toBe(false);
    expect(labelLayoutOf({ columns: 3, rows: 4, labelWidthMm: 95, labelHeightMm: 67, gapMm: 5 }).perPage).toBe(8);
  });
});
