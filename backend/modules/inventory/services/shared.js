/**
 * Small helpers every inventory service used to define for itself (identical copies). One place now.
 */
const EPS = 1e-9;
const num = (v) => Number(v) || 0;
/** Quantities: 6 decimals (kg, litres, metres) */
const round = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
/** Money: paise */
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const paise = round2;
const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : null);
const isSet = (v) => v !== undefined && v !== null && v !== '';
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * The quarantine batch of a GRN line's rejected goods: set when the GRN posted (its own batch, else "QC-<GRN no>", so
 * each receipt's rejected goods keep their own row and the rate they came in at); GRNs posted before this have none
 * and kept their goods under the line's batch
 */
const quarantineBatchOf = (line) => (isSet(line?.quarantineBatch) ? line.quarantineBatch : (line?.batchNumber || undefined));

/** Page and page size from a list query: page 1 or more, 1 to 200 rows (PAGINATION.MAX_LIMIT); never a negative skip */
const pageOf = (page, limit, { size = 20, max = 200 } = {}) => {
  const p = Math.max(1, Math.floor(Number(page)) || 1);
  const l = Math.min(max, Math.max(1, Math.floor(Number(limit)) || size));
  return { page: p, limit: l, skip: (p - 1) * l };
};

module.exports = { EPS, num, round, round2, paise, idOf, isSet, escapeRegex, quarantineBatchOf, pageOf };
