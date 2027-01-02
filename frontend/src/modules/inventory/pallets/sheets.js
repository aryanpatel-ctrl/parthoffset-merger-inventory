/**
 * Paper is counted in sheets, whatever unit the vendor sells it in (owner 2027-01-01): the Kg of the PO follows the
 * sheets and nobody checks it
 */
export const isPaperLine = (l) => l?.itemType === "paper" && !!l.stockUom;
/** Bought in another unit than its sheets (Kg, Ream) */
export const boughtByWeight = (l) => isPaperLine(l) && l.unit !== l.stockUom;
const factorOf = (l) => Number(l?.conversionFactor) || 1;
export const toSheets = (l, quantity) => Math.round((Number(quantity) || 0) * factorOf(l));
/** So many sheets in the PO's unit, to three decimals */
export const fromSheets = (l, sheets) => (boughtByWeight(l) ? Math.round(((Number(sheets) || 0) / factorOf(l)) * 1000) / 1000 : Number(sheets) || 0);
export const n = (v, d = 3) => Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: d });
/** What QC accepted, as counted (the count's difference from the weight goes with the accepted sheets) */
export const acceptedSheets = (l) => (l.acceptedStockQty > 0 ? l.acceptedStockQty + (l.countedSheets - l.expectedStockQty) : 0);
/** A rate per sheet, for paper whose vendor asks it per Kg (owner 2027-01-01: Kg is said on the RFQ and the PO only) */
export const sheetRate = (l) => (boughtByWeight(l) ? Math.round(((Number(l.rate) || 0) / factorOf(l)) * 100) / 100 : l.rate);
