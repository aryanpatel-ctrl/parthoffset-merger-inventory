import { DomainError } from '../../../core/domain-error';

/**
 * One separated plate, as Ghostscript's tiffsep device writes it (8-bit grey, uncompressed): its size in pixels and the
 * share of the page it inks (%). Read here so the backend needs no image library for it. No database.
 */
export const plateOfTiff = (tiff: Buffer): { width: number; height: number; inkPct: number } => {
  const order = tiff.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') throw new DomainError('A plate of the PDF could not be read', 422);
  const le = order === 'II';
  const u16 = (at: number) => (le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number) => (le ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const tags = new Map<number, number[]>();
  const directory = u32(4);
  for (let i = 0; i < u16(directory); i += 1) {
    const entry = directory + 2 + i * 12;
    const size = u16(entry + 2) === 3 ? 2 : 4;
    const n = u32(entry + 4);
    const from = n * size <= 4 ? entry + 8 : u32(entry + 8);
    tags.set(u16(entry), Array.from({ length: n }, (_, k) => (size === 2 ? u16(from + k * 2) : u32(from + k * 4))));
  }
  const one = (tag: number) => tags.get(tag)?.[0] ?? 0;
  if (one(258) !== 8 || one(259) !== 1) throw new DomainError('A plate of the PDF could not be read', 422);
  let sum = 0;
  let pixels = 0;
  (tags.get(273) ?? []).forEach((at, i) => {
    const end = at + (tags.get(279)?.[i] ?? 0);
    for (let p = at; p < end; p += 1) sum += tiff[p];
    pixels += end - at;
  });
  if (!pixels) throw new DomainError('A plate of the PDF could not be read', 422);
  const mean = (sum / pixels / 255) * 100;
  // Photometric 1: 0 is black, so 255 is no ink; 0: the other way round
  return { width: one(256), height: one(257), inkPct: one(262) === 0 ? mean : 100 - mean };
};
