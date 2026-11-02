// The SOB's process side (Front / Back / Both) worked out from its saved processes

const toArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);

/** Whether a SOB holds any process on one side: printing colours or inks, coating, lamination, foils, spot UV */
export const hasSideProcess = (sob, side) => {
  const S = side === "front" ? "Front" : "Back";
  const printing = sob?.[`printing${S}Side`] || {};
  const colors = printing.colors || {};
  return Boolean(
    colors.c || colors.m || colors.y || colors.k || colors.pantone || toArray(printing.pantoneInkCodes).length
    || toArray(sob?.[`${side}Coating`]).length || toArray(sob?.[`${side}Lamination`]).length
    || toArray(sob?.[`foils${S}SideDetails`]).length || sob?.[`foils${S}Side`] === "yes" || sob?.[`spotUv${S}Side`] === "yes"
  );
};

/**
 * The process side of a SOB saved without one (made before the side was asked, or through the API), from where its
 * saved processes are: "front", "back", "both", or "" when it has none
 */
export const savedProcessSide = (sob) => {
  const front = hasSideProcess(sob, "front");
  const back = hasSideProcess(sob, "back");
  if (front && back) return "both";
  return front ? "front" : back ? "back" : "";
};
