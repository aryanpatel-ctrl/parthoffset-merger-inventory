/**
 * Folder-gluer pasting glue (owner's master-table PDF, 2026-12-24 baby step 7). Measured by the carton on the floor is
 * impractical, so it is worked out from the glue seam:
 *
 *   Glue (Kg) = seam length (mm) × bead width (mm) × g/m² × cartons ÷ 1,000,000,000 × the pasting's factor
 *
 * The seam is the carton's height plus the glue flap; a side seam is the factor 1, a crash-lock (a side seam and two
 * bottom tracks) about 2.2, said on each pasting option. Floor bulk: worked out for the job, never asked on its MR (the
 * floor is topped up from its min / max). Rules only, no database
 */
export interface GlueRates {
  /** The nozzle's bead width (mm): the PDF's 4 */
  beadWidthMm: number;
  /** Wet glue a m² of bead: the PDF's 120 */
  gsm: number;
  /** The glue flap added to the carton's height (mm): the PDF's 15 */
  flapMm: number;
}
export const DEFAULT_GLUE_RATES: GlueRates = { beadWidthMm: 4, gsm: 120, flapMm: 15 };

/** The PDF's factor for the pasting patterns it names (0318); Four Corner, Pocket Type and the rest stay unset for the owner */
export const PDF_GLUE_FACTORS: Record<string, number> = { side: 1, bottom: 1.2, 'side+bottom': 2.2 };
export const pdfGlueFactorOf = (name: string): number | null => PDF_GLUE_FACTORS[name.trim().toLowerCase().replace(/\s*\+\s*/g, '+')] ?? null;

/** A carton's height from the SOB's size "L x W x H" (mm): the third figure; null when there is none */
export const heightMmOf = (size: string | null | undefined): number | null => {
  const parts = String(size ?? '').trim().split(/\s*[x×X*]\s*/).filter(Boolean);
  if (parts.length !== 3) return null;
  const h = Number(parts[2]);
  return Number.isFinite(h) && h > 0 ? h : null;
};

const words = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

/** The Kg (up to the whole gram, as the coating's) and its working in words */
export const glueOf = (ask: { heightMm: number; factor: number; cartons: number }, rates: GlueRates) => {
  const grams = ((ask.heightMm + rates.flapMm) * rates.beadWidthMm * rates.gsm * ask.cartons / 1_000_000) * ask.factor;
  const kg = Math.ceil(Math.round(grams * 1000) / 1000) / 1000;
  const how = `(${words(ask.heightMm)} + ${words(rates.flapMm)}) mm × ${words(rates.beadWidthMm)} mm × ${words(rates.gsm)} g/m² × ${words(ask.cartons)} cartons ÷ 10⁹${ask.factor === 1 ? '' : ` × ${words(ask.factor)}`}`;
  return { kg, how };
};
