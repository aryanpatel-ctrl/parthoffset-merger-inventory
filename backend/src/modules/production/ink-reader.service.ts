import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import { decodePDFRawStream, EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef } from 'pdf-lib';
import { ENV, Env } from '../../config/env';
import { DomainError } from '../../core/domain-error';
import { InkPlate, inPrintOrder, plateOf } from './domain/ink-rules';
import { plateOfTiff } from './domain/plate-tiff';

const run = promisify(execFile);
/** 300 dpi filtered down to 100: thin text reads true, and a sheet takes seconds */
const RIP_DPI = 300;
const DOWNSCALE = 3;
const PLATE_DPI = RIP_DPI / DOWNSCALE;
const AT_ONCE = 2;
const TIMEOUT_MS = 120_000;
const SQM_PER_SQUARE_PIXEL = (0.0254 / PLATE_DPI) ** 2;

export interface PlateReading { sha256: string; sizeBytes: number; pageAreaSqm: number; pageWidthIn: number; pageLengthIn: number; plates: InkPlate[]; warnings: string[]; preview: Buffer | null }

const name = (v: string) => PDFName.of(v);

/** How many colour components a colour space has (Pantone and other spot images count as press colours), null when unknown */
const componentsOf = (doc: PDFDocument, space: PDFObject | undefined): number | null => {
  const cs = space instanceof PDFRef ? doc.context.lookup(space) : space;
  if (cs === name('DeviceRGB')) return 3;
  if (cs === name('DeviceCMYK')) return 4;
  if (cs === name('DeviceGray')) return 1;
  if (!(cs instanceof PDFArray)) return null;
  const kind = doc.context.lookup(cs.get(0));
  if (kind === name('ICCBased')) {
    const profile = doc.context.lookup(cs.get(1));
    const n = profile instanceof PDFRawStream ? profile.dict.lookup(name('N')) : null;
    return n instanceof PDFNumber ? n.asNumber() : null;
  }
  if (kind === name('CalRGB')) return 3;
  if (kind === name('Indexed')) return componentsOf(doc, cs.get(1));
  return kind === name('Separation') || kind === name('DeviceN') ? 4 : null;
};

/** Whether the page was made in RGB: most of its image pixels, or most of its colours set in drawing, are RGB */
const isRgbFile = (doc: PDFDocument): boolean => {
  let rgbPixels = 0;
  let pressPixels = 0;
  let rgbSets = 0;
  let pressSets = 0;
  const count = (s: PDFRawStream) => {
    let code: string;
    try { code = Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'); } catch { return; }
    rgbSets += code.match(/(?:^|\s)[\d.]+\s+[\d.]+\s+[\d.]+\s+(?:rg|RG)(?=\s)/g)?.length ?? 0;
    pressSets += code.match(/(?:^|\s)[\d.]+\s+[\d.]+\s+[\d.]+\s+[\d.]+\s+[kK](?=\s)|\s(?:scn|SCN)(?=\s)/g)?.length ?? 0;
  };
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue;
    const sub = o.dict.lookup(name('Subtype'));
    if (sub === name('Form')) { count(o); continue; }
    if (sub !== name('Image') || o.dict.lookup(name('ImageMask'))) continue;
    const w = o.dict.lookup(name('Width'));
    const h = o.dict.lookup(name('Height'));
    if (!(w instanceof PDFNumber) || !(h instanceof PDFNumber)) continue;
    const n = componentsOf(doc, o.dict.get(name('ColorSpace')));
    if (n === 3) rgbPixels += w.asNumber() * h.asNumber();
    else if (n === 4) pressPixels += w.asNumber() * h.asNumber();
  }
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    for (const s of contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents]) if (s instanceof PDFRawStream) count(s);
  }
  return rgbPixels > pressPixels || rgbSets > pressSets;
};

/**
 * Reads the plates of a job's PDF with Ghostscript's tiffsep device, the separation a RIP makes: one image per plate,
 * C, M, Y, K and every spot colour by its name, overprint honoured. Embedded colour profiles are overridden so a plate
 * is the file's own CMYK numbers (a press prints those; a profile conversion moved plates by about 2 points on a real
 * job). A separate program, run in a temporary folder on the upload alone, in safe mode, a few at a time, stopped if it
 * hangs. Touches no database: it takes seconds.
 */
@Injectable()
export class InkReaderService {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(@Inject(ENV) private readonly env: Env) {}

  private async turn<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= AT_ONCE) await new Promise<void>((go) => { this.waiting.push(go); });
    else this.running += 1;
    try { return await work(); } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.running -= 1;
    }
  }

  /** One sheet side a PDF: refused unless it is one, one page, and open */
  private async opened(pdf: Buffer): Promise<PDFDocument | null> {
    if (!pdf.subarray(0, 1024).includes('%PDF-')) throw new DomainError('Only a PDF can be uploaded', 422);
    let doc: PDFDocument;
    try {
      doc = await PDFDocument.load(pdf, { updateMetadata: false });
    } catch (e) {
      if (e instanceof EncryptedPDFError) throw new DomainError('This PDF is password protected: export it without a password', 422);
      return null;
    }
    const pages = doc.getPageCount();
    if (pages !== 1) throw new DomainError(`This PDF has ${pages} pages: upload one PDF for each printed side`, 422);
    return doc;
  }

  private async separate(pdf: Buffer, folder: string) {
    const input = join(folder, 'job.pdf');
    await writeFile(input, pdf);
    const args = ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-q', '-sDEVICE=tiffsep', `-r${RIP_DPI}`, `-dDownScaleFactor=${DOWNSCALE}`, '-sCompression=none', '-dOverrideICC=true', '-dFirstPage=1', '-dLastPage=1', `-sOutputFile=${join(folder, 'plate.tif')}`, input];
    try {
      await run(this.env.GHOSTSCRIPT_PATH, args, { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 });
    } catch (e) {
      const failed = e as { code?: string; killed?: boolean };
      if (failed.code === 'ENOENT') throw new DomainError('The ink reader (Ghostscript) is not installed on this server', 422);
      if (failed.killed) throw new DomainError('This PDF took too long to read', 422);
      throw new DomainError('This PDF could not be read: export it again from the design program', 422);
    }
  }

  /** The sheet as an image, so the one PDF also gives the Job Sheet its picture; none if that fails (the plates still count) */
  private async previewOf(folder: string): Promise<Buffer | null> {
    const output = join(folder, 'preview.jpg');
    const args = ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-q', '-sDEVICE=jpeg', `-r${PLATE_DPI}`, '-dJPEGQ=80', '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', '-dFirstPage=1', '-dLastPage=1', `-sOutputFile=${output}`, join(folder, 'job.pdf')];
    try {
      await run(this.env.GHOSTSCRIPT_PATH, args, { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 });
      return await readFile(output);
    } catch {
      return null;
    }
  }

  async read(pdf: Buffer): Promise<PlateReading> {
    const doc = await this.opened(pdf);
    const rgb = doc ? isRgbFile(doc) : false;
    const folder = join(tmpdir(), `ink-${randomUUID()}`);
    await mkdir(folder, { recursive: true });
    try {
      const preview = await this.turn(async () => {
        await this.separate(pdf, folder);
        return this.previewOf(folder);
      });
      const found: { name: string; plate: ReturnType<typeof plateOfTiff> }[] = [];
      for (const file of await readdir(folder)) {
        const m = /^plate\((.+)\)\.tif$/.exec(file);
        if (m) found.push({ name: m[1], plate: plateOfTiff(await readFile(join(folder, file))) });
      }
      if (!found.length) throw new DomainError('This PDF could not be read: export it again from the design program', 422);
      const { width, height } = found[0].plate;
      const pageAreaSqm = width * height * SQM_PER_SQUARE_PIXEL;
      const plates = inPrintOrder(found.map((f) => plateOf(f.name, f.plate.inkPct, pageAreaSqm)));
      const warnings: string[] = [];
      if (rgb) warnings.push('This PDF is in RGB: its plates are a conversion, not the real ones. Export the job in CMYK with its Pantones as spot colours');
      if (plates.every((p) => p.coveragePct === 0)) warnings.push('This PDF prints nothing: every plate is empty');
      return { sha256: createHash('sha256').update(pdf).digest('hex'), sizeBytes: pdf.length, pageAreaSqm: Math.round(pageAreaSqm * 1e5) / 1e5, pageWidthIn: width / PLATE_DPI, pageLengthIn: height / PLATE_DPI, plates, warnings, preview };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}
