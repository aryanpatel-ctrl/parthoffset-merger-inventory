import { describe, expect, it } from 'vitest';
import { DEFAULT_GLUE_RATES, glueOf, heightMmOf } from '../../src/modules/production/domain/glue-rules';

describe('pasting glue from the seam (owner\'s master-table PDF)', () => {
  it('the carton\'s height is the third figure of the SOB\'s size; none when it has no three', () => {
    expect(heightMmOf('101 x 101 x 76.2')).toBe(76.2);
    expect(heightMmOf('50x35x70')).toBe(70);
    expect(heightMmOf('30 × 25.5 × 125')).toBe(125);
    expect([heightMmOf(''), heightMmOf(null), heightMmOf('250 x 15'), heightMmOf('a x b x c'), heightMmOf('10 x 10 x 0')]).toEqual([null, null, null, null, null]);
  });

  it('the Burger box: (76.2 + 15) mm × 4 mm × 120 g/m² × 5,000 cartons ÷ 10⁹ × 2.2 = 481.5 g → 0.482 Kg', () => {
    const r = glueOf({ heightMm: 76.2, factor: 2.2, cartons: 5000 }, DEFAULT_GLUE_RATES);
    expect(r).toEqual({ kg: 0.482, how: '(76.2 + 15) mm × 4 mm × 120 g/m² × 5,000 cartons ÷ 10⁹ × 2.2' });
    // A side seam: no factor said; the PDF's own figures, a 100 mm carton: 115 × 4 × 120 × 1,000 ÷ 10⁹ = 0.0552 Kg
    expect(glueOf({ heightMm: 100, factor: 1, cartons: 1000 }, DEFAULT_GLUE_RATES)).toEqual({ kg: 0.056, how: '(100 + 15) mm × 4 mm × 120 g/m² × 1,000 cartons ÷ 10⁹' });
    // The rates are the setting's
    expect(glueOf({ heightMm: 100, factor: 1, cartons: 1000 }, { beadWidthMm: 6, gsm: 200, flapMm: 20 }).kg).toBe(0.144);
  });
});
