import { PDFDocument, PDFFont, PDFImage, PDFPage, rgb, StandardFonts } from 'pdf-lib';
import { companyLines, Letterhead } from '../mail/letterhead';

/**
 * A4 pages written with pdf-lib (pure JavaScript, runs in Node without a browser; the current app's PO PDF used it
 * too). Its standard fonts cover Latin-1 only, so the rupee sign is written "Rs." and other symbols are mapped or
 * dropped, as the current app did.
 */
export const PAGE = { width: 595.28, height: 841.89, margin: 36 };
export const GREY = rgb(0.38, 0.42, 0.48);
export const DARK = rgb(0.1, 0.12, 0.17);
export const LINE = rgb(0.85, 0.87, 0.9);
export const HEAD_BG = rgb(0.95, 0.96, 0.97);
export const BRAND = rgb(0.17, 0.32, 0.51);
export const RED = rgb(0.7, 0.14, 0.09);

/** Standard PDF fonts only cover Latin-1: map common symbols and drop the rest */
export const clean = (value: unknown): string => String(value ?? '')
  .replace(/₹/g, 'Rs.')
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[–—]/g, '-')
  .replace(/×/g, 'x')
  .replace(/[\r\n\t]+/g, ' ')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');

export const money = (v: unknown) => `Rs. ${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const plain = (v: unknown) => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface TextOptions { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; maxWidth?: number }

export class PdfWriter {
  page!: PDFPage;
  y = 0;
  readonly pages: PDFPage[] = [];
  readonly width = PAGE.width - PAGE.margin * 2;

  private constructor(readonly doc: PDFDocument, private readonly font: PDFFont, private readonly bold: PDFFont) {}

  /** `date`: the document's own date, also the file's (the same document always gives the same file) */
  static async create(title: string, author: string, date: Date): Promise<PdfWriter> {
    const doc = await PDFDocument.create();
    doc.setCreationDate(date);
    doc.setModificationDate(date);
    doc.setTitle(clean(title));
    doc.setAuthor(clean(author));
    doc.setCreator('ParthOffset platform');
    doc.setProducer('pdf-lib');
    const w = new PdfWriter(doc, await doc.embedFont(StandardFonts.Helvetica), await doc.embedFont(StandardFonts.HelveticaBold));
    w.newPage();
    return w;
  }

  fontOf(bold = false) { return bold ? this.bold : this.font; }

  widthOf(value: unknown, size = 9, bold = false) { return this.fontOf(bold).widthOfTextAtSize(clean(value), size); }

  text(value: unknown, x: number, y: number, { size = 9, bold = false, color = DARK, maxWidth }: TextOptions = {}) {
    const f = this.fontOf(bold);
    let t = clean(value);
    // Cut text that does not fit its column
    if (maxWidth) while (t && f.widthOfTextAtSize(t, size) > maxWidth) t = t.slice(0, -1);
    if (t) this.page.drawText(t, { x, y, size, font: f, color });
  }

  right(value: unknown, xRight: number, y: number, opts: TextOptions = {}) {
    this.text(value, xRight - this.widthOf(value, opts.size ?? 9, opts.bold), y, opts);
  }

  /** Text split into lines that fit a width */
  wrap(value: unknown, maxWidth: number, size = 9, bold = false): string[] {
    const f = this.fontOf(bold);
    const lines: string[] = [];
    let current = '';
    for (const w of clean(value).split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) <= maxWidth) current = next;
      else { if (current) lines.push(current); current = w; }
    }
    if (current) lines.push(current);
    return lines.length ? lines : [''];
  }

  hr(y: number, color = LINE) {
    this.page.drawLine({ start: { x: PAGE.margin, y }, end: { x: PAGE.width - PAGE.margin, y }, thickness: 0.7, color });
  }

  rect(x: number, y: number, width: number, height: number, color = HEAD_BG) {
    this.page.drawRectangle({ x, y, width, height, color });
  }

  newPage() {
    this.page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.pages.push(this.page);
    this.y = PAGE.height - PAGE.margin;
  }

  /** A new page when `needed` points do not fit (onBreak: e.g. the table's head again) */
  ensure(needed: number, onBreak?: () => void) {
    if (this.y - needed < PAGE.margin + 30) {
      this.newPage();
      if (onBreak) onBreak();
    }
  }

  async image(content: Buffer, mimeType: string): Promise<PDFImage | null> {
    try {
      return mimeType === 'image/png' ? await this.doc.embedPng(content) : await this.doc.embedJpg(content);
    } catch {
      return null;
    }
  }

  /**
   * The letterhead: the logo (or the name in blue) with our address / phone | email / GSTIN on the left; the
   * document's title, number and date on the right; then a rule
   */
  async letterhead(company: Letterhead, logo: { content: Buffer; mimeType: string } | null, title: string, number: string, dateLine: string, { draft = false } = {}) {
    const top = this.y;
    let hy = top - 14;
    const img = logo ? await this.image(logo.content, logo.mimeType) : null;
    if (img) {
      const scale = Math.min(150 / img.width, 42 / img.height);
      this.page.drawImage(img, { x: PAGE.margin, y: top - img.height * scale, width: img.width * scale, height: img.height * scale });
      hy = top - img.height * scale - 12;
    } else {
      this.text(company.name, PAGE.margin, top - 14, { size: 16, bold: true, color: BRAND });
      hy = top - 28;
    }
    if (company.legalName && company.legalName !== company.name) { this.text(company.legalName, PAGE.margin, hy, { size: 8, bold: true, color: GREY }); hy -= 10; }
    for (const line of companyLines(company)) {
      for (const l of this.wrap(line, this.width * 0.55, 8)) { this.text(l, PAGE.margin, hy, { size: 8, color: GREY }); hy -= 10; }
    }
    this.right(title, PAGE.width - PAGE.margin, top - 14, { size: 14, bold: true });
    this.right(number, PAGE.width - PAGE.margin, top - 30, { size: 11, bold: true, color: draft ? RED : BRAND });
    this.right(dateLine, PAGE.width - PAGE.margin, top - 44, { size: 9, color: GREY });
    this.y = Math.min(hy, top - 52) - 6;
    this.hr(this.y);
    this.y -= 16;
  }

  /** Two blocks side by side: label / value rows on the right */
  blocks(leftTitle: string, left: { t: string; b?: boolean }[], rightTitle: string, right: [string, string][]) {
    const colW = this.width / 2 - 10;
    const leftX = PAGE.margin;
    const rightX = PAGE.margin + this.width / 2 + 10;
    this.text(leftTitle, leftX, this.y, { size: 8, bold: true, color: GREY });
    this.text(rightTitle, rightX, this.y, { size: 8, bold: true, color: GREY });
    this.y -= 13;
    const top = this.y;
    for (const l of left) {
      for (const w of this.wrap(l.t, colW, 9, l.b)) { this.text(w, leftX, this.y, { size: 9, bold: l.b }); this.y -= 12; }
    }
    let ry = top;
    for (const [k, v] of right) {
      this.text(k, rightX, ry, { size: 9, color: GREY });
      this.text(v, rightX + 95, ry, { size: 9, maxWidth: colW - 95 });
      ry -= 12;
    }
    this.y = Math.min(this.y, ry) - 8;
  }

  /** A table: columns with widths (the last takes the rest), right-aligned where asked; rows of cell text */
  table(cols: { key: string; w: number; align?: 'left' | 'right' }[], rows: { cells: string[]; sub?: string }[]) {
    const drawHead = () => {
      this.rect(PAGE.margin, this.y - 5, this.width, 17);
      let x = PAGE.margin + 4;
      for (const col of cols) {
        if (col.align === 'right') this.right(col.key, x + col.w - 8, this.y, { size: 8, bold: true, color: GREY });
        else this.text(col.key, x, this.y, { size: 8, bold: true, color: GREY });
        x += col.w;
      }
      this.y -= 18;
    };
    drawHead();
    for (const r of rows) {
      const nameLines = this.wrap(r.cells[1], cols[1].w - 8, 9, true);
      const subLines = r.sub ? this.wrap(r.sub, cols[1].w - 8, 7.5) : [];
      const height = Math.max(14, nameLines.length * 11 + subLines.length * 9 + 4);
      this.ensure(height + 4, drawHead);
      let x = PAGE.margin + 4;
      cols.forEach((col, ci) => {
        if (ci === 1) {
          let ly = this.y;
          for (const l of nameLines) { this.text(l, x, ly, { size: 9, bold: true }); ly -= 11; }
          for (const l of subLines) { this.text(l, x, ly, { size: 7.5, color: GREY }); ly -= 9; }
        } else if (col.align === 'right') this.right(r.cells[ci], x + col.w - 8, this.y, { size: 9 });
        else this.text(r.cells[ci], x, this.y, { size: 9, maxWidth: col.w - 6 });
        x += col.w;
      });
      this.y -= height;
      this.hr(this.y + 9);
      this.y -= 3;
    }
    this.y -= 6;
  }

  /** Money rows on the right and the grand total under them */
  totals(rows: [string, number][], grand: [string, number]) {
    this.ensure(rows.length * 13 + 50);
    const labelX = PAGE.width - PAGE.margin - 210;
    for (const [label, value] of rows) {
      this.text(label, labelX, this.y, { size: 9, color: GREY });
      this.right(money(value), PAGE.width - PAGE.margin, this.y, { size: 9 });
      this.y -= 13;
    }
    this.page.drawLine({ start: { x: labelX, y: this.y + 6 }, end: { x: PAGE.width - PAGE.margin, y: this.y + 6 }, thickness: 0.7, color: LINE });
    this.y -= 6;
    this.text(grand[0], labelX, this.y, { size: 11, bold: true });
    this.right(money(grand[1]), PAGE.width - PAGE.margin, this.y, { size: 11, bold: true, color: BRAND });
    this.y -= 16;
  }

  /** Titled paragraphs (terms, notes) */
  notes(list: [string, string][]) {
    for (const [title, body] of list) {
      this.ensure(28);
      this.text(title, PAGE.margin, this.y, { size: 9, bold: true });
      this.y -= 12;
      for (const l of this.wrap(body, this.width, 8.5)) { this.ensure(12); this.text(l, PAGE.margin, this.y, { size: 8.5, color: GREY }); this.y -= 11; }
      this.y -= 6;
    }
  }

  paragraph(value: string, size = 8.5) {
    for (const l of this.wrap(value, this.width, size)) { this.ensure(12); this.text(l, PAGE.margin, this.y, { size, color: GREY }); this.y -= 11; }
  }

  /** A small heading over a part of the page (a section of a report) */
  heading(value: string) {
    this.ensure(40);
    this.text(value, PAGE.margin, this.y, { size: 9.5, bold: true });
    this.y -= 15;
  }

  /** Lines to sign side by side, a label under each (picked by / checked by) */
  signLines(labels: string[]) {
    this.ensure(60);
    this.y -= 34;
    const colW = this.width / labels.length;
    labels.forEach((label, i) => {
      const x = PAGE.margin + i * colW;
      this.page.drawLine({ start: { x, y: this.y + 10 }, end: { x: x + colW - 24, y: this.y + 10 }, thickness: 0.7, color: LINE });
      this.text(label, x, this.y, { size: 8.5, color: GREY });
    });
    this.y -= 14;
  }

  signature(companyName: string) {
    this.ensure(50);
    this.y -= 20;
    this.right(`For ${companyName}`, PAGE.width - PAGE.margin, this.y, { size: 9, bold: true });
    this.y -= 30;
    this.right('Authorised Signatory', PAGE.width - PAGE.margin, this.y, { size: 8.5, color: GREY });
  }

  /** The footer on every page, then the file */
  async save(footer: string): Promise<Buffer> {
    this.pages.forEach((p, i) => {
      this.page = p;
      this.text(footer, PAGE.margin, PAGE.margin - 14, { size: 7.5, color: GREY });
      this.right(`Page ${i + 1} of ${this.pages.length}`, PAGE.width - PAGE.margin, PAGE.margin - 14, { size: 7.5, color: GREY });
    });
    return Buffer.from(await this.doc.save({ useObjectStreams: false }));
  }
}
