/**
 * A coating's own setting (owner 2026-11-21: Master › Process Options › Coating "Needs its own coating plate"), never
 * its name ("Drip Off", "UV Matte" …). `coating`: the coating itself (an object), its id or its name; `coatings`: the
 * master's (the app shell preloads them)
 */
const key = (v) => String(v || "").trim().replace(/\s+/g, " ").toLowerCase();
const idOf = (v) => (v && typeof v === "object" ? v._id || v.id || "" : v || "");

export const coatingNeedsPlate = (coatings, coating) => {
  if (!coating) return false;
  if (typeof coating === "object" && typeof coating.needsPlate === "boolean") return coating.needsPlate;
  const list = Array.isArray(coatings) ? coatings : [];
  const id = String(idOf(coating));
  const name = key(typeof coating === "object" ? coating.name || coating.coatingName || coating.materialName : coating);
  const found = list.find((c) => String(c._id || c.id) === id) || list.find((c) => key(c.name) === name);
  return !!found?.needsPlate;
};
