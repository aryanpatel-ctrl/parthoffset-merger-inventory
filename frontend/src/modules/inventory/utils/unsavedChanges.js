/**
 * Unsaved changes: the form now vs the snapshot it was loaded with (pure, used by hooks/useUnsavedChanges).
 *
 * Values are compared as JSON with sorted keys. Blank values (undefined / null / "") are the same, and a
 * number equals its text ("5" typed into a number field is not a change from 5).
 */

const normalize = (value) => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value === "object") {
    const out = {};
    Object.keys(value).sort().forEach((key) => {
      const v = normalize(value[key]);
      if (v !== "") out[key] = v; // a missing field and a blank one are the same
    });
    return out;
  }
  return String(value);
};

/** JSON text of a value with sorted keys and blank / numeric values normalised */
export const stableStringify = (value) => JSON.stringify(normalize(value));

/**
 * Has the form changed since it was loaded?
 * @param {*} current - form state now
 * @param {*} snapshot - form state as loaded (null / undefined: nothing loaded yet -> not dirty)
 * @param {Function} [pick] - the relevant fields: (form) => subset (applied to both)
 */
export const hasUnsavedChanges = (current, snapshot, pick) => {
  if (snapshot === null || snapshot === undefined) return false;
  const select = typeof pick === "function" ? pick : (v) => v;
  return stableStringify(select(current)) !== stableStringify(select(snapshot));
};

/**
 * A detached copy of form values for the snapshot (and for restoring it): forms that change a row in place
 * (items[i].qty = 5) would otherwise change the snapshot too.
 */
export const snapshotOf = (value) => {
  if (value === null || value === undefined) return value;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
};
