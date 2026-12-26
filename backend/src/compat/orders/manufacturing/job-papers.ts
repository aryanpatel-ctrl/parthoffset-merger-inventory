import type { Response } from 'express';
import type { XlsxColumn } from '../../../integration/excel/xlsx';
import type { JobPdfData } from '../../../integration/pdf/job-pdf';
import { colourWords, SideDetails } from '../../../modules/manufacturing/domain/job-details-rules';
import type { JobDetailsService } from '../../../modules/manufacturing/job-details.service';

export type JobDetails = Awaited<ReturnType<JobDetailsService['of']>>;
type Product = JobDetails['products'][number];

/** The rows of the front / back table: only what one of the two sides asks */
export const sideRows = (d: JobDetails): [string, string, string][] => {
  const rows: [string, (s: SideDetails) => string][] = [
    ['Colours', colourWords], ['Printing plates', (s) => (s.printingPlates ? String(s.printingPlates) : '')], ['Coating', (s) => s.coatings.join(', ')],
    ['Coating plates', (s) => (s.coatingPlates ? String(s.coatingPlates) : '')], ['Lamination', (s) => s.laminations.join(', ')], ['Foils', (s) => s.foils.join(', ')],
    ['Spot UV', (s) => (s.spotUv ? 'Yes' : '')], ['Pages', (s) => s.pages ?? ''],
  ];
  return rows.map(([label, of]) => [label, of(d.front), of(d.back)] as [string, string, string]).filter(([, f, b]) => f || b);
};

/** The processes after printing the job asks, each in words */
export const processRows = (d: JobDetails): [string, string][] => {
  const p = d.processes;
  const all: [string, string][] = [
    ['Die cut', p.dieCut ? 'Yes' : ''], ['Emboss', p.emboss.join(', ')], ['Die cut with emboss', p.dieCutEmboss ? 'Yes' : ''], ['Pasting', p.pasting ?? ''], ['Back to back pasting', p.backToBackPasting ? 'Yes' : ''],
    ['Window pasting', p.windowPasting ? 'Yes' : ''], ['Cutting', p.cutting ? 'Yes' : ''], ['Folding', p.folding ? 'Yes' : ''], ['Binding', p.binding.join(', ')], ['Other', p.other.join(', ')],
  ];
  return all.filter(([, v]) => v);
};

/** What both papers say of the job and its sheet */
export const jobHead = (d: JobDetails): JobPdfData['head'] => [
  ['Job Sheet', d.jobSheetNumber], ['Job', d.jobTypeWord], ['Customer', d.clientName], ['Category', d.categoryName], ['Reference ID', d.referenceIds], ['Machine', d.machineName],
  ['Paper type', d.paper.paperTypeName], ['Paper', [d.paper.quality, d.paper.gsm ? `${d.paper.gsm} GSM` : null, d.paper.mill].filter(Boolean).join(', ') || d.paper.name],
  ['Paper size', d.paper.sizeIn ? `${d.paper.sizeIn} inch (${d.paper.sizeCm} cm)` : null], ['Sheet size', d.sheetSizeIn ? `${d.sheetSizeIn} inch${d.sheetSizeCm ? ` (${d.sheetSizeCm} cm)` : ''}` : null],
];

/** The Product-wise Process Excel (the old Job Card's): a row a product and batch, every process in its own column */
export const processColumns = (d: JobDetails): XlsxColumn<Product>[] => {
  const p = d.processes;
  const same = (value: string | null) => () => value || '-';
  const yes = (v: boolean) => same(v ? 'Yes' : '-');
  const colours = (s: SideDetails) => same(s.colours.join(' '));
  return [
    { header: 'Artwork No', value: (r) => r.artworkNumber || '-' }, { header: 'Product', value: 'productName' }, { header: 'Paper', value: (r) => r.paperTypeName || d.paper.name }, { header: 'Box Style', value: (r) => r.boxStyle || '-' },
    { header: 'NVZ', value: (r) => r.nvz || '-' }, { header: 'GSM', value: (r) => r.gsm ?? d.paper.gsm, type: 'number' }, { header: 'PO No', value: (r) => r.poNo || '-' }, { header: 'Ups', value: 'ups', type: 'number' },
    { header: 'Batch No', value: (r) => r.batch || '-' }, { header: 'Order Qty', value: 'orderQty', type: 'number' }, { header: 'Production Qty', value: 'productionQty', type: 'number' },
    { header: 'Printing Front', value: colours(d.front) }, { header: 'Front Pantone', value: same(d.front.pantones.join(', ')) }, { header: 'Printing Back', value: colours(d.back) }, { header: 'Back Pantone', value: same(d.back.pantones.join(', ')) },
    { header: 'Front Coating', value: same(d.front.coatings.join(', ')) }, { header: 'Back Coating', value: same(d.back.coatings.join(', ')) },
    { header: 'Front Lamination', value: same(d.front.laminations.join(', ')) }, { header: 'Back Lamination', value: same(d.back.laminations.join(', ')) },
    { header: 'Front UV', value: yes(d.front.spotUv) }, { header: 'Back UV', value: yes(d.back.spotUv) }, { header: 'Front Foils', value: same(d.front.foils.join(', ')) }, { header: 'Back Foils', value: same(d.back.foils.join(', ')) },
    { header: 'Die Cut', value: yes(p.dieCut || p.dieCutEmboss) }, { header: 'Emboss', value: same(p.emboss.join(', ')) }, { header: 'Pasting', value: same(p.pasting) }, { header: 'Back to Back Pasting', value: yes(p.backToBackPasting) },
    { header: 'Window Pasting', value: yes(p.windowPasting) }, { header: 'Cutting', value: yes(p.cutting) }, { header: 'Folding', value: yes(p.folding) }, { header: 'Binding', value: same(p.binding.join(', ')) },
    { header: 'Artwork Status', value: (r) => { const s = r.artworkStatus.replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); } },
  ];
};

export const sendPdf = (res: Response, name: string, content: Buffer) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf"`);
  res.send(content);
};
