// Node smoke test (npm run test:designer-option): the Designer dropdown's value for a saved Foils / Emboss entry
// (reported 2026-11-02: the Foils Edit form did not show the designer chosen before)
import assert from "node:assert/strict";
const SRC = new URL("../src", import.meta.url).href;
const { designerOptionId: pick } = await import(`${SRC}/modules/process_approval/utils/designerOption.js`);

const users = [
  { _id: "u1", name: "Riya Designer", userName: "riya" },
  { _id: "u2", name: "Karan Designer", userName: "karan" },
];

// As the server saves it: the name in designerName, the id in designerId (the reported case)
assert.equal(pick({ designerName: "Riya Designer", designerId: "u1" }, users), "u1");
// The id wins over a name two people could share
assert.equal(pick({ designerName: "Karan Designer", designerId: "u1" }, users), "u1");
// Older entries with the name only: matched by name or user name
assert.equal(pick({ designerName: "Karan Designer" }, users), "u2");
assert.equal(pick({ designerName: "karan" }, users), "u2");
// Already the dropdown's value (just picked on the form)
assert.equal(pick({ designerName: "u2" }, users), "u2");
// Populated objects
assert.equal(pick({ designerName: { _id: "u2", name: "Karan Designer" } }, users), "u2");
assert.equal(pick({ designerName: "", designerId: { _id: "u1" } }, users), "u1");
// Nobody matches (a designer no longer in the list), or no designer at all (a Repeat entry)
assert.equal(pick({ designerName: "Old Person" }, users), "");
assert.equal(pick({ designerName: "", designerId: null }, users), "");
assert.equal(pick({}, []), "");

console.log("designer option: all checks passed");
