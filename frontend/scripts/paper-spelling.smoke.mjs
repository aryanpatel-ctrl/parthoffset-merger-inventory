// Node smoke test for the Paper form's spelling warning (src/modules/master/pages/Paper/paperSpelling.js)
import assert from "node:assert/strict";
const { spellingClash } = await import(new URL("../src/modules/master/pages/Paper/paperSpelling.js", import.meta.url).href);

assert.equal(spellingClash("CART LUMINA", ["Cart Lumina"]), "Cart Lumina");
assert.equal(spellingClash("cartlumina", ["Cart Lumina"]), "Cart Lumina");
assert.equal(spellingClash("Cart  Lumina ", ["Cart Lumina", "Ultima"]), "Cart Lumina");
assert.equal(spellingClash("Cart Lumina", ["Cart Lumina"]), null);
assert.equal(spellingClash("Cart Lumina", ["Cart LUmina", "Cart Lumina", "CART LUMINA"]), null);
assert.equal(spellingClash("Ultima", ["Cart Lumina"]), null);
assert.equal(spellingClash("", ["Cart Lumina"]), null);
assert.equal(spellingClash("Cart", ["Cart Lumina"]), null);
console.log("paper spelling ok");
