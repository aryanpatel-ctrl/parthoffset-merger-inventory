// Node smoke test (npm run test:progress) for the progress bar's arithmetic (shared/doc/progress.js)
import assert from "node:assert/strict";
const SRC = new URL("../src", import.meta.url).href;
const { progressOf, progressWords } = await import(`${SRC}/shared/doc/progress.js`);

// Parts of the total, the rest empty
const p = progressOf({ total: 1000, parts: [{ key: "made", label: "received", value: 800 }, { key: "wip", label: "in process", value: 150 }, { key: "lost", label: "lost", value: 50 }] });
assert.deepEqual(p.parts.map((x) => [x.key, x.value, x.pct]), [["made", 800, 80], ["wip", 150, 15], ["lost", 50, 5]]);
assert.equal(p.rest, 0);
assert.equal(p.over, 0);
assert.equal(progressWords(p, { unit: "Pcs" }), "800 received, 150 in process, 50 lost of 1,000 Pcs");

// Not started: no parts, all rest
const none = progressOf({ total: 500, parts: [{ key: "made", value: 0 }] });
assert.deepEqual([none.parts.length, none.rest, none.restPct], [0, 500, 100]);
assert.equal(progressWords(none, { unit: "Sheets" }), "None of 500 Sheets yet");

// Above the total: the bar is full, the words say by how much
const over = progressOf({ total: 1000, parts: [{ key: "made", label: "received", value: 1050 }] });
assert.equal(over.parts[0].pct, 100);
assert.equal(over.over, 50);
assert.equal(progressWords(over), "1,050 received of 1,000 (50 over)");

// Nonsense in: never below 0, never NaN
const odd = progressOf({ total: "x", parts: [{ key: "a", value: -5 }, { key: "b", value: "7" }] });
assert.deepEqual([odd.total, odd.parts.map((x) => [x.key, x.value, x.pct]), odd.over], [0, [["b", 7, 100]], 7]);
assert.deepEqual(progressOf({ total: 0, parts: [] }), { total: 0, parts: [], rest: 0, restPct: 0, over: 0 });

console.log("progress smoke: all assertions passed");
