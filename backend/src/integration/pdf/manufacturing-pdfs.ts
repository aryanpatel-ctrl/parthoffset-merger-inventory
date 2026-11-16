import { day, inWords, qty } from '../mail/format';
import { Letterhead } from '../mail/letterhead';
import { clean, GREY, PAGE, PdfWriter, plain, RED } from './pdf-writer';
import { Logo, Party, partyLines } from './document-pdfs';

/**
 * The manufacturing papers as PDFs (A4, on the letterhead), each a plain function of what its page shows: the job work
 * challan that travels with the goods (GST Rule 55), the finished goods QC report, the in-process check and the store's
 * pick list. ERPNext prints every document from its own print format; these are ours (backend/docs/erp-ui-analytics-plan.md
 * gap 1: the browser's print of the page came out blank)
 */

interface Head { company: Letterhead; logo: Logo | null; timeZone: string }

const banner = (w: PdfWriter, text: string) => {
  w.text(text, PAGE.margin, w.y, { size: 10, bold: true, color: RED });
  w.y -= 16;
};

// ------------------------------------------------------------------ job work challan

export interface JobWorkChallanPdfData extends Head {
  number: string; challanDate: string; dueBack: string | null; cancelled: boolean;
  jobWorker: Party; jobNumber: string; opcNumber: string; operation: string; vehicleNo: string | null; note: string | null;
  lines: { description: string; itemName: string; hsn: string | null; batch: string | null; quantity: number; uom: string; value: number }[];
}

export const jobWorkChallanPdf = async (d: JobWorkChallanPdfData): Promise<Buffer> => {
  const w = await PdfWriter.create(`Job Work Challan ${d.number}`, d.company.name, new Date(`${d.challanDate}T00:00:00Z`));
  await w.letterhead(d.company, d.logo, 'DELIVERY CHALLAN', d.number, `Date: ${day(d.challanDate, d.timeZone)}`);
  if (d.cancelled) banner(w, 'CANCELLED: this challan no longer applies');
  w.text('For job work, not for sale (section 143 of the CGST Act, 2017; rule 55 of the CGST Rules)', PAGE.margin, w.y, { size: 9, bold: true, color: GREY });
  w.y -= 16;
  w.blocks('JOB WORKER (CONSIGNEE)', partyLines(d.jobWorker), 'DETAILS', [
    ['Work', d.operation],
    ['Job', d.jobNumber],
    ['Operation Card', d.opcNumber],
    ['Due back by', day(d.dueBack, d.timeZone)],
    ...(d.vehicleNo ? [['Vehicle', d.vehicleNo] as [string, string]] : []),
    ...(d.jobWorker.state ? [['Place of supply', d.jobWorker.state] as [string, string]] : []),
  ]);
  w.table([
    { key: '#', w: 20 }, { key: 'Description', w: 225 }, { key: 'HSN', w: 50 }, { key: 'Qty', w: 70, align: 'right' }, { key: 'Unit', w: 50 }, { key: 'Value', w: w.width - 415, align: 'right' },
  ], d.lines.map((l, i) => ({
    cells: [String(i + 1), l.description || l.itemName, l.hsn || '-', qty(l.quantity), l.uom, plain(l.value)],
    sub: [l.description && l.description !== l.itemName ? l.itemName : null, l.batch ? `batch ${l.batch}` : null].filter(Boolean).join(' · ') || undefined,
  })));
  const total = Math.round(d.lines.reduce((t, l) => t + l.value, 0) * 100) / 100;
  w.totals([], ['Taxable value', total]);
  w.paragraph(`Value in words: ${inWords(total)}`);
  w.y -= 8;
  w.notes([
    ...(d.note ? [['Note', d.note] as [string, string]] : []),
    ['Please note', `These goods are sent to you for job work only and stay ours. Send the processed goods back, with what is left of the material and any waste, quoting challan ${d.number}, by ${day(d.dueBack, d.timeZone)}.`],
  ]);
  w.signLines(['Received by (job worker)', 'Date']);
  w.signature(d.company.name);
  return w.save(`${clean(d.number)}  |  Delivery challan for job work (rule 55). Not a tax invoice.`);
};

// ------------------------------------------------------------------ quality checks

interface Check { parameter: string; spec?: string | null; numeric?: boolean; readings?: (number | null)[] | null; value?: string | null; manual?: boolean; result: string; note?: string | null }

const RESULT: Record<string, string> = { pass: 'Pass', fail: 'Fail', na: 'Not applicable' };
const readingOf = (c: Check) => (c.numeric ? (c.readings ?? []).filter((x) => x !== null).map((x) => qty(x)).join(', ') : c.value || (c.manual ? 'By hand' : '')) || '-';

const checksTable = (w: PdfWriter, checks: Check[]) => {
  if (!checks.length) { w.paragraph('No checks recorded.'); w.y -= 6; return; }
  w.table([
    { key: '#', w: 20 }, { key: 'Parameter', w: 200 }, { key: 'Reading', w: 120 }, { key: 'Result', w: 70 }, { key: 'Note', w: w.width - 410 },
  ], checks.map((c, i) => ({ cells: [String(i + 1), c.parameter, readingOf(c), RESULT[c.result] ?? c.result, c.note || ''], sub: c.spec && c.spec !== 'Judged by hand' ? c.spec : undefined })));
};

export interface FgQcPdfData extends Head {
  number: string; inspectionDate: string; cancelled: boolean; inspector: string | null; sampleSize: number | null; note: string | null;
  receiptNumber: string; jobNumber: string;
  lines: { itemName: string; orderNumber: string | null; batch: string | null; quantity: number; accepted: number; rejected: number; rejectReason: string | null; checkListName: string | null; checks: Check[] }[];
}

export const fgQcPdf = async (d: FgQcPdfData): Promise<Buffer> => {
  const w = await PdfWriter.create(`Quality Check ${d.number}`, d.company.name, new Date(`${d.inspectionDate}T00:00:00Z`));
  await w.letterhead(d.company, d.logo, 'QUALITY CHECK REPORT', d.number, `Date: ${day(d.inspectionDate, d.timeZone)}`);
  if (d.cancelled) banner(w, 'CANCELLED: this check no longer counts');
  const sum = (k: 'quantity' | 'accepted' | 'rejected') => d.lines.reduce((t, l) => t + l[k], 0);
  w.blocks('INSPECTED', [{ t: `Production Receipt ${d.receiptNumber}`, b: true }, { t: `Job ${d.jobNumber}` }], 'RESULT', [
    ['Inspected', qty(sum('quantity'))],
    ['Accepted', qty(sum('accepted'))],
    ['Rejected', qty(sum('rejected'))],
    ['Sample', d.sampleSize === null ? '-' : qty(d.sampleSize)],
    ['Inspected by', d.inspector || '-'],
  ]);
  w.heading('Lots');
  w.table([
    { key: '#', w: 20 }, { key: 'Finished goods', w: 170 }, { key: 'Order', w: 75 }, { key: 'Inspected', w: 60, align: 'right' }, { key: 'Accepted', w: 60, align: 'right' }, { key: 'Rejected', w: 55, align: 'right' }, { key: 'Reason', w: w.width - 440 },
  ], d.lines.map((l, i) => ({ cells: [String(i + 1), l.itemName, l.orderNumber || '-', qty(l.quantity), qty(l.accepted), qty(l.rejected), l.rejectReason || ''], sub: l.batch ? `batch ${l.batch}` : undefined })));
  for (const l of d.lines) {
    w.heading(`${l.itemName}: ${l.checkListName ? `check list ${l.checkListName}` : 'the default carton checks'}`);
    checksTable(w, l.checks);
  }
  if (d.note) w.notes([['Note', d.note]]);
  w.signLines(['Inspected by', 'Approved by']);
  return w.save(`${clean(d.number)}  |  Finished goods quality check`);
};

export interface ProcessQcPdfData extends Head {
  number: string; inspectionDate: string; cancelled: boolean; rejected: boolean; inspector: string | null; sampleSize: number | null; note: string | null;
  opcNumber: string; operation: string | null; jobNumber: string; checkListName: string | null; checks: Check[];
}

export const processQcPdf = async (d: ProcessQcPdfData): Promise<Buffer> => {
  const w = await PdfWriter.create(`In-process Check ${d.number}`, d.company.name, new Date(`${d.inspectionDate}T00:00:00Z`));
  await w.letterhead(d.company, d.logo, 'IN-PROCESS QUALITY CHECK', d.number, `Date: ${day(d.inspectionDate, d.timeZone)}`);
  if (d.cancelled) banner(w, 'CANCELLED: this check no longer counts');
  w.blocks('CHECKED', [{ t: `Operation Card ${d.opcNumber}`, b: true }, ...(d.operation ? [{ t: d.operation }] : []), { t: `Job ${d.jobNumber}` }], 'RESULT', [
    ['Result', d.rejected ? 'Rejected' : 'Accepted'],
    ['Check list', d.checkListName || '-'],
    ['Sample', d.sampleSize === null ? '-' : qty(d.sampleSize)],
    ['Checked by', d.inspector || '-'],
  ]);
  w.heading('Readings');
  checksTable(w, d.checks);
  if (d.note) w.notes([['Note', d.note]]);
  w.signLines(['Checked by', 'Approved by']);
  return w.save(`${clean(d.number)}  |  In-process quality check`);
};

// ------------------------------------------------------------------ pick list

export interface PickListPdfData extends Head {
  jobNumber: string; today: string;
  walk: { locationName: string; itemName: string; mrNumber: string; lineNo: number; batch: string | null; quantity: number; uom: string }[];
  short: { itemName: string; mrNumber: string; lineNo: number; short: number; uom: string }[];
}

export const pickListPdf = async (d: PickListPdfData): Promise<Buffer> => {
  const w = await PdfWriter.create(`Pick List ${d.jobNumber}`, d.company.name, new Date(`${d.today}T00:00:00Z`));
  await w.letterhead(d.company, d.logo, 'PICK LIST', d.jobNumber, `Date: ${day(d.today, d.timeZone)}`);
  if (!d.walk.length) w.paragraph('Nothing to pick: everything its MRs ask is issued.');
  else {
    w.table([
      { key: 'Bin', w: 90 }, { key: 'Item', w: 190 }, { key: 'Batch', w: 80 }, { key: 'To pick', w: 75, align: 'right' }, { key: 'Picked', w: w.width - 435 },
    ], d.walk.map((p) => ({ cells: [p.locationName, p.itemName, p.batch || '-', `${qty(p.quantity)} ${p.uom}`, '______'], sub: `${p.mrNumber} · line ${p.lineNo}` })));
  }
  if (d.short.length) {
    w.heading('Short (waits for its stock)');
    w.table([{ key: '#', w: 20 }, { key: 'Item', w: 300 }, { key: 'Not in stock', w: w.width - 320, align: 'right' }],
      d.short.map((s, i) => ({ cells: [String(i + 1), s.itemName, `${qty(s.short)} ${s.uom}`], sub: `${s.mrNumber} · line ${s.lineNo}` })));
  }
  w.signLines(['Picked by', 'Checked by']);
  return w.save(`Pick List ${clean(d.jobNumber)}  |  Issue what was picked on a Material Issue`);
};
