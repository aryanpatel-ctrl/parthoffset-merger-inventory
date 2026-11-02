// Node smoke test (npm run test:process-side): a SOB saved without its process side gets the side its saved processes
// are on (reported 2026-11-02: a completed SOB's Front / Back / Both was not shown in Process Selection)
import assert from "node:assert/strict";
const SRC = new URL("../src", import.meta.url).href;
const { savedProcessSide } = await import(`${SRC}/modules/order/utils/processSide.js`);

const none = { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] };
const cmyk = { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] };

assert.equal(savedProcessSide({}), "");
assert.equal(savedProcessSide({ printingFrontSide: none, printingBackSide: none, frontCoating: [], backLamination: [] }), "");
assert.equal(savedProcessSide({ printingFrontSide: cmyk, printingBackSide: none }), "front");
assert.equal(savedProcessSide({ printingFrontSide: none, printingBackSide: { colors: { k: true } } }), "back");
assert.equal(savedProcessSide({ printingFrontSide: cmyk, printingBackSide: { colors: { k: true } } }), "both");
// Any process counts, not only printing: coating, lamination, foils (details or the yes flag), spot UV, inks
assert.equal(savedProcessSide({ backCoating: ["c1"] }), "back");
assert.equal(savedProcessSide({ frontLamination: ["Gloss Thermal"] }), "front");
assert.equal(savedProcessSide({ foilsBackSideDetails: ["gold"] }), "back");
assert.equal(savedProcessSide({ foilsFrontSide: "yes" }), "front");
assert.equal(savedProcessSide({ spotUvBackSide: "yes", printingFrontSide: cmyk }), "both");
assert.equal(savedProcessSide({ printingBackSide: { colors: {}, pantoneInkCodes: ["p186"] } }), "back");
// "no" flags and empty values are not processes
assert.equal(savedProcessSide({ foilsFrontSide: "no", spotUvFrontSide: "no", frontCoating: [], frontLamination: "" }), "");

console.log("process side: all checks passed");
