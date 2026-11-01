/** Round to `decimals` places, half away from zero (a stock unit's decimals: Sheets whole; money to 4 places) */
export const roundTo = (value: number, decimals: number): number => {
  const f = 10 ** decimals;
  // Half away from zero on both sides (Math.round alone rounds -2.5 to -2): an issue and its reversal round alike
  const r = Math.round((Math.abs(value) + Number.EPSILON) * f) / f;
  return r === 0 ? 0 : (value < 0 ? -r : r);
};
