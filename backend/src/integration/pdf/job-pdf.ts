import { day, qty } from '../mail/format';
import { Letterhead } from '../mail/letterhead';
import type { Logo } from './document-pdfs';
import { GREY, LINE, PAGE, PdfWriter } from './pdf-writer';

/**
 * The Job Plan and the Work Order on paper (owner 2026-12-26: the old Job Card's print, for the floor): the job and its
 * sheet, each side's colours and finishes, the processes after printing, the products with their batches, then the route
 * and the materials. No money on it
 */
export interface JobPdfData {
  company: Letterhead; logo: Logo | null; timeZone: string;
  title: 'JOB PLAN' | 'WORK ORDER'; number: string; date: Date; cancelled: boolean;
  /** Label / value pairs, three to a line; an empty value is written "-" */
  head: [string, string | number | null | undefined][];
  /** What, front, back */
  sides: [string, string, string][];
  processes: [string, string][];
  products: { artworkNumber: string | null; productName: string; sobNumber: string | null; poNo: string | null; boxStyle: string | null; nvz: string | null; ups: number; batch: string | null; orderQty: number | null; productionQty: number }[];
  route: { seq: number; label: string; takes: string; gives: string; where?: string }[];
  materials: { itemName: string; step: string; quantity: string }[];
  notes: string | null;
}

export const jobPdf = async (d: JobPdfData): Promise<Buffer> => {
  const w = await PdfWriter.create(`${d.title === 'JOB PLAN' ? 'Job Plan' : 'Work Order'} ${d.number}`, d.company.name, d.date);
  await w.letterhead(d.company, d.logo, d.title, d.number, `Date: ${day(d.date, d.timeZone)}`);
  if (d.cancelled) { w.text('CANCELLED: do not work from it', PAGE.margin, w.y, { size: 10, bold: true, color: GREY }); w.y -= 16; }

  const third = w.width / 3;
  for (let i = 0; i < d.head.length; i += 3) {
    const cells = d.head.slice(i, i + 3).map(([label, value]) => ({ label, lines: w.wrap(value === null || value === undefined || value === '' ? '-' : typeof value === 'number' ? qty(value) : value, third - 8, 9) }));
    const height = 11 + Math.max(...cells.map((c) => c.lines.length)) * 11;
    w.ensure(height + 4);
    cells.forEach((c, x) => {
      w.text(c.label, PAGE.margin + x * third, w.y, { size: 7.5, color: GREY });
      c.lines.forEach((l, n) => w.text(l, PAGE.margin + x * third, w.y - 11 - n * 11, { size: 9 }));
    });
    w.y -= height + 4;
  }
  w.y -= 4;

  const wide = (cols: { title: string; w: number }[], rows: string[][]) => {
    const head = () => {
      w.rect(PAGE.margin, w.y - 5, w.width, 17);
      let x = PAGE.margin + 4;
      for (const c of cols) { w.text(c.title, x, w.y, { size: 8, bold: true, color: GREY }); x += c.w; }
      w.y -= 18;
    };
    w.ensure(50);
    head();
    for (const r of rows) {
      const cells = r.map((v, i) => w.wrap(v || '-', cols[i].w - 8, 8.5));
      const height = Math.max(...cells.map((c) => c.length)) * 10.5 + 5;
      w.ensure(height, head);
      let x = PAGE.margin + 4;
      cells.forEach((lines, i) => { lines.forEach((l, n) => w.text(l, x, w.y - n * 10.5, { size: 8.5, bold: i === 0 })); x += cols[i].w; });
      w.y -= height;
      w.hr(w.y + 8, LINE);
      w.y -= 3;
    }
    w.y -= 8;
  };
  if (d.sides.length) {
    w.heading('Front and back');
    wide([{ title: '', w: 100 }, { title: 'Front', w: (w.width - 100) / 2 }, { title: 'Back', w: (w.width - 100) / 2 }], d.sides);
  }
  if (d.processes.length) {
    w.heading('After printing');
    w.paragraph(d.processes.map(([k, v]) => (v === 'Yes' ? k : `${k}: ${v}`)).join('   |   '), 9);
    w.y -= 8;
  }
  w.heading('Products');
  wide([{ title: 'Art Work No', w: 62 }, { title: 'Product', w: 118 }, { title: 'SOB', w: 56 }, { title: 'PO No', w: 56 }, { title: 'Box style', w: 52 }, { title: 'NVZ', w: 36 }, { title: 'UPS', w: 28 }, { title: 'Batch', w: 44 }, { title: 'Order', w: 36 }, { title: 'To make', w: w.width - 488 }],
    d.products.map((p) => [p.artworkNumber ?? '', p.productName, p.sobNumber ?? '', p.poNo ?? '', p.boxStyle ?? '', p.nvz ?? '', String(p.ups), p.batch ?? '', p.orderQty === null ? '' : qty(p.orderQty), qty(p.productionQty)]));
  w.heading('Route');
  const where = d.route.some((r) => r.where);
  wide([{ title: 'Step', w: 34 }, { title: 'Process', w: 150 }, { title: 'Takes', w: 110 }, { title: 'Gives', w: 110 }, ...(where ? [{ title: 'Where', w: w.width - 408 }] : [])],
    d.route.map((r) => [String(r.seq), r.label, r.takes, r.gives, ...(where ? [r.where ?? ''] : [])]));
  if (d.materials.length) {
    w.heading('Materials');
    wide([{ title: 'Item', w: 270 }, { title: 'For step', w: 130 }, { title: 'Quantity', w: w.width - 404 }], d.materials.map((m) => [m.itemName, m.step, m.quantity]));
  }
  if (d.notes) w.notes([['Notes', d.notes]]);
  w.signLines(['Prepared by', 'Checked by', 'Production']);
  return w.save(`${d.number}  |  ${d.company.name}`);
};
