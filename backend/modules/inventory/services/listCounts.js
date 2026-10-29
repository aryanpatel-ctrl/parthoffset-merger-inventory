/**
 * Counts for a list's status buttons (GET /<doctype>/counts): one $group by the status field over the documents
 * the list shows (never a soft-deleted one, status 2). Every status of the schema enum is present (0 when none), so
 * a button's count can be summed from the statuses it filters on and always equals its list.
 *
 *   statusCounts(GRN, 'grnStatus')
 *     → { total: 9, byStatus: { draft: 2, pending_qc: 3, … } }
 *   statusCounts(GRN, 'grnStatus', { retestPending: { $eq: ['$retestPending', true] } })
 *     → { total, byStatus, retestPending: { posted: 1, draft: 0, … } }   per status, the documents matching it
 */
const DELETED = 2;

const statusCounts = async (Model, field, extra = {}) => {
  const path = Model.schema.path(field);
  const values = path?.enumValues || [];
  // A document stored without the field counts under the schema's default (e.g. "draft"), as mongoose reads it
  const fallback = typeof path?.defaultValue === 'function' ? null : path?.defaultValue ?? null;
  const sums = Object.fromEntries(Object.entries(extra).map(([key, cond]) => [key, { $sum: { $cond: [cond, 1, 0] } }]));
  const rows = await Model.aggregate([
    { $match: { status: { $ne: DELETED } } },
    { $group: { _id: `$${field}`, n: { $sum: 1 }, ...sums } },
  ]);
  const zeros = () => Object.fromEntries(values.map((v) => [v, 0]));
  const out = { total: 0, byStatus: zeros(), ...Object.fromEntries(Object.keys(extra).map((key) => [key, zeros()])) };
  rows.forEach((row) => {
    const status = row._id ?? fallback;
    out.total += row.n;
    if (status === null || status === undefined) return;
    out.byStatus[status] = (out.byStatus[status] || 0) + row.n;
    Object.keys(extra).forEach((key) => { out[key][status] = (out[key][status] || 0) + (row[key] || 0); });
  });
  return out;
};

/** "a,b" or ["a", "b"] → a Mongo condition on one status field ($in), or undefined when nothing is asked */
const statusParam = (value) => {
  if (value === undefined || value === null || value === '' || value === 'all') return undefined;
  const list = (Array.isArray(value) ? value : String(value).split(',')).map((s) => String(s).trim()).filter(Boolean);
  if (!list.length) return undefined;
  return list.length === 1 ? list[0] : { $in: list };
};

module.exports = { statusCounts, statusParam };
