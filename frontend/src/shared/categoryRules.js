import { useCallback } from "react";
import { useMasterData } from "../Admin/context/MasterDataContext";

/**
 * A category's own settings (owner 2026-11-21: "all the thing from the master, not anything hard coded"): what its
 * order's Process Selection shows (Master › Category: Process form) and whether its size has a height (Size measures).
 * Never decided from the category's name: a renamed or new category ("Corrugated Box") follows what is set on it
 */
export const processFormOf = (category) => category?.processForm || "general";
export const isThreeDimensional = (category) => Number(category?.sizeDimensions) === 3;

const idOf = (v) => (v && typeof v === "object" ? v._id || v.id || "" : v || "");
const nameKey = (v) => String(v || "").trim().replace(/\s+/g, " ").toLowerCase();

/** The category among the master's: by id (or an object carrying one), else by name (a screen that knows only the name) */
export const findCategory = (categories, ref, name) => {
  const list = Array.isArray(categories) ? categories : [];
  const id = String(idOf(ref) || "");
  const byId = id ? list.find((c) => String(c._id || c.id) === id) : null;
  if (byId) return byId;
  const wanted = nameKey(name || (ref && typeof ref === "object" ? ref.name || ref.categoryName : typeof ref === "string" ? ref : ""));
  return wanted ? list.find((c) => nameKey(c.name || c.categoryName) === wanted) || null : null;
};

/** The categories the app shell loads (with their Process form and Size measures): (ref, name) → the category, or null */
export const useCategoryLookup = () => {
  const { get } = useMasterData();
  const categories = get("categories");
  return useCallback((ref, name) => findCategory(categories, ref, name), [categories]);
};
