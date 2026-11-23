/**
 * Material Requisition form helpers (pure): item templates per type, units, the items a Job Card needs,
 * and the API payload. Used by MaterialRequisitionDoc and MrItemsGrid.
 */

import { STOCK_UNITS } from "../../../../config/inventoryConstants";
import { getTodayForInput } from "../../../../utils/dateHelpers";

// Empty item per type (the unit default follows the type: paper Sheets, ink Kg, others Pcs; the stock spellings)
export const ITEM_TEMPLATES = {
  paper: { itemType: "paper", item: "", itemName: "", paperType: "", length: "", width: "", gsm: "", quantity: "", unit: "Sheets", remarks: "" },
  ink: { itemType: "ink", item: "", itemName: "", itemCode: "", specification: "", colour: "", quantity: "", unit: "Kg", remarks: "" },
  films: { itemType: "films", item: "", itemName: "", filmType: "", width: "", quantity: "", unit: "Pcs", remarks: "" },
  packing: { itemType: "packing", item: "", itemName: "", specification: "", quantity: "", unit: "Pcs", remarks: "" },
  other: { itemType: "other", item: "", itemName: "", description: "", quantity: "", unit: "Pcs", remarks: "" },
};

export const UNITS_BY_TYPE = {
  // Fallback only: the screens read these from the server (useInventoryEnums().unitOptions)
  paper: ["Sheets", "Ream", "Kg"],
  ink: ["Kg", "g", "Ltr", "ml", "Can", "Drum", "Pcs"],
  films: ["Pcs", "Roll", "m", "sqm"],
  packing: ["Pcs", "Box", "Bag", "Roll", "m", "Kg"],
  other: STOCK_UNITS,
};

export const FILM_TYPES = ["Gloss", "Matte"];

/** A new row of a type; the quantity carries over when the type of an existing row changes */
// A new row has its own key (_k, never sent): rows keyed by their place hand a removed row's typed state to the one below
let rowSeq = 0;
export const newItem = (type = "paper", keep = {}) => ({ ...ITEM_TEMPLATES[type] || ITEM_TEMPLATES.other, ...keep, _k: `n${++rowSeq}` });

/** C / M / Y / K made from a Job Card: no master record, shown as text */
export const isProcessColour = (item) => item?.itemType === "ink" && !item.item && item.specification === "Process Color";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
export const idOf = (v) => (v && typeof v === "object" ? v._id : v) || "";

/** Paper master label in the dropdown: "Maplitho - 70 GSM - 23×36 - Mill" */
export const paperLabel = (paper) => {
  const parts = [];
  if (paper.quality) parts.push(paper.quality);
  if (paper.gsm) parts.push(`${paper.gsm} GSM`);
  if (paper.sizeWidth && paper.sizeLength) parts.push(`${paper.sizeWidth}×${paper.sizeLength}`);
  if (paper.mill) parts.push(paper.mill);
  return parts.join(" - ") || paper._id;
};
/** Paper name saved on the MR line (no size) */
export const paperShortName = (paper) => {
  const parts = [];
  if (paper.quality) parts.push(paper.quality);
  if (paper.gsm) parts.push(`${paper.gsm} GSM`);
  if (paper.mill) parts.push(paper.mill);
  return parts.join(" - ") || paper.quality || "Paper";
};
/** Ink / chemical label in the dropdown */
export const inkLabel = (item) => {
  const parts = [];
  if (item.materialName) parts.push(item.materialName);
  if (item.materialQuality) parts.push(item.materialQuality);
  if (item.itemCode) parts.push(`(${item.itemCode})`);
  return parts.join(" - ") || item._id;
};
/** Ink name saved on the MR line */
export const inkShortName = (item) => {
  const parts = [];
  if (item.materialName) parts.push(item.materialName);
  if (item.materialQuality) parts.push(item.materialQuality);
  return parts.join(" - ") || item.materialName || "Ink/Chemical";
};

// "23.00 (584.20 mm)" -> "23.00"
const numericSize = (value) => {
  if (!value) return "";
  const match = String(value).match(/^[\d.]+/);
  return match ? match[0] : String(value);
};

/** The row after picking a paper from the master */
export const withPaper = (row, paper) => ({
  ...row,
  item: String(paper._id),
  itemName: paperShortName(paper),
  itemCode: paper.otherStockCode || "",
  length: numericSize(paper.sizeLength),
  width: numericSize(paper.sizeWidth),
  gsm: paper.gsm || "",
  paperType: paper.quality || "",
  finish: paper.finish || "",
  packing: paper.packing || "",
});

/** The row after picking an ink / chemical from the master */
export const withInk = (row, ink) => ({
  ...row,
  item: String(ink._id),
  itemName: inkShortName(ink),
  itemCode: ink.itemCode || "",
  specification: ink.materialQuality || "",
  unit: ink.unitSymbol || row.unit || "Kg",
});

/** What the Job Card lookup populates to build the MR items */
export const JOB_CARD_POPULATE = [
  { path: "paperType", select: "name" },
  { path: "jobCardNo", select: "jobCardNo jobPaperSize jobSheetQuantity artWorkDetails" },
  { path: "printingFrontSide.pantoneInkCodes", select: "materialName materialQuality itemCode" },
  { path: "printingBackSide.pantoneInkCodes", select: "materialName materialQuality itemCode" },
];

/**
 * MR items from a Job Card: its paper (type, GSM, sheet size, sheets) and the inks it prints with
 * (process colours C / M / Y / K and the Pantone inks of both sides, 1 Kg each).
 */
export const itemsFromJobCard = (jobCard) => {
  const items = [];
  const paperTypeName = jobCard.paperType?.name || "Paper";
  const gsm = jobCard.gsm || jobCard.artWorkDetails?.[0]?.gsm || "";
  const sheetSize = jobCard.sheetSize || jobCard.jobCardNo?.jobPaperSize || jobCard.jobPaperSize || "";
  let length = "";
  let width = "";
  if (sheetSize) {
    const parts = String(sheetSize).split(/[xX×]/);
    if (parts.length >= 2) {
      length = parts[0].trim();
      width = parts[1].trim();
    }
  }
  items.push({
    ...ITEM_TEMPLATES.paper,
    item: null,
    itemName: paperTypeName,
    paperType: paperTypeName,
    gsm,
    length,
    width,
    quantity: jobCard.totalSheet || jobCard.jobSheetQuantity || jobCard.jobCardNo?.jobSheetQuantity || 0,
    remarks: "Paper from Job Card",
  });

  const names = { c: "Cyan", m: "Magenta", y: "Yellow", k: "Black" };
  const front = jobCard.printingFrontSide?.colors || {};
  const back = jobCard.printingBackSide?.colors || {};
  ["c", "m", "y", "k"].forEach((key) => {
    if (!front[key] && !back[key]) return;
    const sides = [front[key] && "Front", back[key] && "Back"].filter(Boolean).join(" & ");
    items.push({
      ...ITEM_TEMPLATES.ink,
      item: null,
      itemName: `${names[key]} (${key.toUpperCase()})`,
      specification: "Process Color",
      colour: names[key],
      quantity: 1,
      remarks: `Static color ink - ${sides} printing`,
    });
  });

  const seen = new Set();
  [["Front", jobCard.printingFrontSide?.pantoneInkCodes], ["Back", jobCard.printingBackSide?.pantoneInkCodes]].forEach(([side, list]) => {
    (list || []).forEach((p) => {
      const key = String(p?._id || "");
      if (!p || seen.has(key)) return;
      seen.add(key);
      const name = p.materialName || p.PANTONENAME || "Pantone";
      items.push({
        ...ITEM_TEMPLATES.ink,
        item: p._id || null,
        itemName: name,
        itemCode: p.itemCode || "",
        specification: p.materialQuality || "Pantone Color",
        colour: name,
        quantity: 1,
        remarks: `Pantone color - ${side} printing`,
      });
    });
  });
  return items;
};

// Decimals each unit keeps and the largest quantity a line may ask: the server's (masters/domain/units.ts, mr-rules)
const UNIT_DECIMALS = { Sheets: 0, Ream: 3, Kg: 3, g: 0, Ltr: 3, ml: 0, Nos: 0, Pcs: 0, Box: 0, Pkt: 0, Roll: 0, Mtr: 2, Sqm: 3, Set: 0 };
const MAX_LINE_QUANTITY = 10000000;

/** What is wrong with a typed quantity for its unit ("" when fine): the server refuses these, never rounds them */
export const quantityProblem = (quantity, unit) => {
  if (quantity === "" || quantity === null || quantity === undefined) return "Qty is required";
  const n = Number(quantity);
  if (!Number.isFinite(n) || !(n > 0)) return "Qty must be more than 0";
  if (n > MAX_LINE_QUANTITY) return "Qty can't be more than 1,00,00,000";
  const decimals = UNIT_DECIMALS[unit];
  if (decimals === undefined) return "";
  const places = (String(quantity).trim().split(".")[1] || "").replace(/0+$/, "").length;
  if (places > decimals) return decimals ? `Qty can have at most ${decimals} decimals in ${unit}` : `Qty must be a whole number in ${unit}`;
  return "";
};

/** A line is filled in enough to be saved (blank rows are dropped) */
export const isFilledLine = (item) => !!(item.itemType && (item.item || item.itemName || item.paperType) && item.quantity);

/** MR items for the API: type-specific fields only, master link only when it is a real id */
export const itemsPayload = (items) => items.filter(isFilledLine).map((item) => {
  const ref = idOf(item.item);
  const line = {
    // Saved lines keep their id (RFQ / PO lines link to it); new lines have none
    ...(item._id ? { _id: String(item._id) } : {}),
    itemType: item.itemType,
    itemName: item.itemName || item.paperType || "",
    quantity: item.quantity,
    unit: item.unit,
    colour: item.colour || item.color || "",
    availableStock: item.availableStock || 0,
    remarks: item.remarks || "",
  };
  if (ref && OBJECT_ID.test(String(ref))) {
    line.item = String(ref);
    line.itemModel = item.itemType === "paper" ? "Paper" : item.itemType === "ink" ? "InkAndChemical" : undefined;
  }
  if (item.itemType === "paper") {
    Object.assign(line, {
      paperType: item.paperType || "", gsm: item.gsm || undefined, length: item.length || "", width: item.width || "",
      itemCode: item.itemCode || "", finish: item.finish || "", packing: item.packing || "",
    });
  }
  if (item.itemType === "ink") Object.assign(line, { itemCode: item.itemCode || "", specification: item.specification || "" });
  // The server keeps a line's item, quantity, unit and specification only: a film's type and width, and an "other"
  // item's description, go in the specification (typed ones; a saved line keeps the specification it has)
  if (item.itemType === "films") Object.assign(line, { filmType: item.filmType || "", width: item.width || "", ...(item.filmType || item.width ? { specification: [item.filmType, item.width ? `${item.width} mm` : ""].filter(Boolean).join(" · ") } : {}) });
  if (item.itemType === "packing") Object.assign(line, { specification: item.specification || "" });
  if (item.itemType === "other") Object.assign(line, { description: item.description || "", ...(String(item.description || "").trim() ? { specification: String(item.description).trim() } : {}) });
  return line;
});

/**
 * The same item twice in one MR (user decision 2026-10-26; the server refuses it on create, edit, submit and resubmit:
 * backend services/mrDuplicateLines.js, the same key): item master (else type + name, spaces and case ignored) + the
 * line's specification (for a line without a master also a paper's GSM and size, a film's type and width, an "other"
 * item's description).
 * @param {Array} items - the form's lines (blank rows are skipped)
 * @param {Function} [numberOf] - (index) => the line number shown to the user (default index + 1)
 * @returns {Object} { [index]: "<Item> is already on line N. Change its quantity instead." } for every later line
 */
const normKey = (v) => {
  const t = String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return t !== "" && Number.isFinite(Number(t)) ? String(Number(t)) : t;
};
export const lineKeyOf = (line) => {
  // An "other" item (free-text goods) is known by its name: a line saved with its master and one typed again are
  // the same item when their names match (spaces and case aside)
  const ref = (line?.itemType || "other") === "other" ? null : idOf(line?.item);
  const spec = [line?.specification];
  if (!ref) {
    if (line?.itemType === "paper") spec.push(line.gsm, line.length, line.width);
    if (line?.itemType === "films") spec.push(line.filmType, line.width);
    if ((line?.itemType || "other") === "other") spec.push(line.description);
  }
  const itemPart = ref ? `item:${ref}` : `name:${line?.itemType || "other"}:${normKey(line?.itemName || line?.paperType)}`;
  return `${itemPart}#${spec.map(normKey).join("|")}`;
};
export const duplicateLines = (items = [], numberOf = (i) => i + 1) => {
  const first = new Map();
  const out = {};
  (items || []).forEach((line, i) => {
    if (!line || !(line.item || line.itemName || line.paperType)) return;
    const key = lineKeyOf(line);
    if (first.has(key)) out[i] = `${line.itemName || line.paperType || "This item"} is already on line ${numberOf(first.get(key))}. Change its quantity instead.`;
    else first.set(key, i);
  });
  return out;
};

/**
 * Validation on Save (UI standard §5): { field: message } for the header fields and row_<i>_<field> for
 * the items, plus `items` when there is no item at all. allowOnSubmit: an approved MR (only Required by).
 */
export const validateMr = (form, { allowOnSubmit = false } = {}) => {
  const errors = {};
  if (!form.requiredDate) errors.requiredDate = "Required by is required";
  // A typed or pasted past day passes the picker's min: the server refuses it (also for a remarks-only save)
  else if (String(form.requiredDate).slice(0, 10) < getTodayForInput()) errors.requiredDate = "Required by can't be in the past";
  if (allowOnSubmit) return errors;
  if (!form.requestingDepartment) errors.requestingDepartment = "Department is required";
  if (!form.urgencyLevel) errors.urgencyLevel = "Urgency is required";
  const items = form.items || [];
  if (!items.some(isFilledLine)) errors.items = "Add at least one item";
  items.forEach((item, i) => {
    const touched = item.item || item.itemName || item.paperType || item.quantity;
    if (!touched) return;
    if (!item.item && !item.itemName && !item.paperType) errors[`row_${i}_item`] = "Item is required";
    const qtyProblem = quantityProblem(item.quantity, item.unit);
    if (qtyProblem) errors[`row_${i}_quantity`] = qtyProblem;
    if (!item.unit) errors[`row_${i}_unit`] = "Unit is required";
  });
  // The same item twice: the later line says where the item already is
  Object.entries(duplicateLines(items)).forEach(([i, message]) => { if (!errors[`row_${i}_item`]) errors[`row_${i}_item`] = message; });
  return errors;
};

/** The one line under the grid: "Row 2: Qty is required." (first row with an error) */
export const gridErrorLine = (errors) => {
  if (errors?.items) return `${errors.items}.`;
  const key = Object.keys(errors || {}).filter((k) => /^row_\d+_/.test(k))
    .sort((a, b) => Number(a.split("_")[1]) - Number(b.split("_")[1]))[0];
  if (!key) return "";
  return `Row ${Number(key.split("_")[1]) + 1}: ${errors[key]}.`;
};
