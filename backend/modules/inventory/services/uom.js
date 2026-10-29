/**
 * Units of measure (#36, R7). Stock is kept in ONE unit per item (the item master's stockUom: paper in Sheets, ink
 * in its unitSymbol); a document line may be in another unit with a conversionFactor so that
 *   stockQty = quantity × conversionFactor.
 * Factors come from the master's purchase units, or for paper from the standard paper maths
 * (kg per sheet = GSM × length(m) × width(m) / 1000, sheet sizes on the master are in inches: "23.00 (584.20 mm)").
 */
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');

const ALIASES = {
  sheets: 'Sheets', sheet: 'Sheets', sht: 'Sheets', shts: 'Sheets',
  kg: 'Kg', kgs: 'Kg', kilogram: 'Kg', kilograms: 'Kg',
  g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g',
  pcs: 'Pcs', pc: 'Pcs', piece: 'Pcs', pieces: 'Pcs', nos: 'Pcs', no: 'Pcs', unit: 'Pcs', units: 'Pcs', each: 'Pcs',
  ltr: 'Ltr', l: 'Ltr', litre: 'Ltr', liter: 'Ltr', litres: 'Ltr', liters: 'Ltr',
  ml: 'ml',
  ream: 'Ream', reams: 'Ream',
  box: 'Box', boxes: 'Box', bag: 'Bag', bags: 'Bag', can: 'Can', cans: 'Can', drum: 'Drum', roll: 'Roll', rolls: 'Roll',
  m: 'm', mtr: 'm', meter: 'm', metre: 'm', meters: 'm', metres: 'm', sqm: 'sqm', ton: 'Ton', tons: 'Ton', tonne: 'Ton',
};

/** Canonical spelling of a unit ("kgs" → "Kg"); unknown units keep their trimmed text */
const normalizeUom = (u) => {
  const t = String(u || '').trim();
  if (!t) return '';
  return ALIASES[t.toLowerCase()] || t;
};
const sameUom = (a, b) => normalizeUom(a).toLowerCase() === normalizeUom(b).toLowerCase();

/** First number in a size string: "23.00 (584.20 mm)" → 23 (inches) */
const inches = (v) => {
  const m = String(v ?? '').match(/[\d.]+/);
  return m ? Number(m[0]) : null;
};

/** Weight of one sheet in kg from GSM and the sheet size in inches, or null when something is missing */
const paperKgPerSheet = (gsm, lengthIn, widthIn) => {
  const g = Number(gsm); const l = Number(lengthIn); const w = Number(widthIn);
  if (!(g > 0 && l > 0 && w > 0)) return null;
  return (g * (l * 0.0254) * (w * 0.0254)) / 1000;
};

/** The unit an item is stocked in, from its master */
const stockUomOf = (master, itemModel) => {
  if (master?.stockUom) return normalizeUom(master.stockUom);
  if (itemModel === 'Paper') return 'Sheets';
  if (itemModel === 'InkAndChemical') return normalizeUom(master?.unitSymbol || 'Kg');
  return '';
};

/**
 * Factor from a document unit to the item's stock unit (quantity × factor = stock quantity), or null when there is
 * no known conversion.
 */
const factorFor = (master, itemModel, uom, stockUom) => {
  if (!stockUom || sameUom(uom, stockUom)) return 1;
  const listed = (master?.purchaseUoms || []).find((p) => sameUom(p.uom, uom) && Number(p.conversionFactor) > 0);
  if (listed) return Number(listed.conversionFactor);
  if (itemModel === 'Paper') {
    const from = normalizeUom(uom);
    if (from === 'Kg') {
      const kgPerSheet = paperKgPerSheet(master?.gsm, inches(master?.sizeLength), inches(master?.sizeWidth));
      return kgPerSheet ? 1 / kgPerSheet : null; // 1 kg = (1 / kg per sheet) sheets
    }
    if (from === 'Ton') {
      const kgPerSheet = paperKgPerSheet(master?.gsm, inches(master?.sizeLength), inches(master?.sizeWidth));
      return kgPerSheet ? 1000 / kgPerSheet : null;
    }
    if (from === 'Ream') return Number(master?.unitPerPacking) > 0 ? Number(master.unitPerPacking) : 500;
  }
  if (itemModel === 'InkAndChemical' && normalizeUom(uom) === 'g' && stockUom === 'Kg') return 0.001;
  if (itemModel === 'InkAndChemical' && normalizeUom(uom) === 'ml' && stockUom === 'Ltr') return 0.001;
  return null;
};

/**
 * Resolve unit, conversion factor and stock unit on document lines (mutates them). A line with a master item is
 * refused when its unit has no conversion to the item's stock unit; a line without a master keeps its unit as
 * the stock unit (factor 1).
 */
const resolveLineFactors = async (lines = [], session = null) => {
  const byModel = new Map();
  lines.forEach((line) => {
    if (!line || !line.item || !line.itemModel) return;
    const model = String(line.itemModel?._id || line.itemModel);
    if (!byModel.has(model)) byModel.set(model, new Set());
    byModel.get(model).add(String(line.item?._id || line.item));
  });
  const masters = new Map();
  for (const [model, ids] of byModel) {
    if (!mongoose.modelNames().includes(model)) continue;
    const q = mongoose.model(model).find({ _id: { $in: [...ids] } }).select('stockUom purchaseUoms unitSymbol gsm sizeLength sizeWidth unitPerPacking paperName materialName');
    if (session) q.session(session);
    // eslint-disable-next-line no-await-in-loop
    (await q.lean()).forEach((m) => masters.set(`${model}:${m._id}`, m));
  }
  lines.forEach((line) => {
    if (!line) return;
    line.unit = normalizeUom(line.unit) || line.unit;
    const model = line.itemModel ? String(line.itemModel?._id || line.itemModel) : null;
    const master = model && line.item ? masters.get(`${model}:${String(line.item?._id || line.item)}`) : null;
    const stockUom = master ? stockUomOf(master, model) : normalizeUom(line.stockUom || line.unit);
    const factor = master ? factorFor(master, model, line.unit, stockUom) : (sameUom(line.unit, stockUom) ? 1 : Number(line.conversionFactor) || null);
    if (!(factor > 0)) {
      throw ApiError.badRequest(`"${line.itemName || master?.paperName || master?.materialName || 'Item'}" is stocked in ${stockUom}; there is no conversion from ${line.unit}. Use ${stockUom}, or add ${line.unit} as a purchase unit on the item master.`);
    }
    line.stockUom = stockUom;
    line.conversionFactor = Math.round(factor * 1e9) / 1e9;
  });
  return lines;
};

/**
 * A quantity of one document line expressed in another line's unit, through their factors to the stock unit
 * (17.5 on a PO line in Ream (factor 100) = 1,750 on an MR line in Sheets (factor 1)). Lines in the same unit, or
 * older lines without a resolved factor, keep the quantity as it is.
 */
const qtyInUnitOf = (qty, fromLine, toLine) => {
  const from = Number(fromLine?.conversionFactor) || 1;
  const to = Number(toLine?.conversionFactor) || 1;
  if (sameUom(fromLine?.unit, toLine?.unit) || from === to) return Math.round((Number(qty) || 0) * 1e6) / 1e6;
  return Math.round(((Number(qty) || 0) * from / to) * 1e6) / 1e6;
};

/** Stock-unit quantity of a line quantity */
const toStockQty = (qty, factor) => Math.round((Number(qty) || 0) * (Number(factor) || 1) * 1e6) / 1e6;
/** Line-unit quantity of a stock-unit quantity */
const fromStockQty = (stockQty, factor) => Math.round(((Number(stockQty) || 0) / (Number(factor) || 1)) * 1e6) / 1e6;

/** The canonical spellings, in the order screens list them */
const CANONICAL_UOMS = ['Sheets', 'Ream', 'Kg', 'g', 'Ltr', 'ml', 'Pcs', 'Box', 'Bag', 'Roll', 'Can', 'Drum', 'm', 'sqm', 'Ton'];

module.exports = { ALIASES, CANONICAL_UOMS, normalizeUom, sameUom, inches, paperKgPerSheet, stockUomOf, factorFor, resolveLineFactors, qtyInUnitOf, toStockQty, fromStockQty };
